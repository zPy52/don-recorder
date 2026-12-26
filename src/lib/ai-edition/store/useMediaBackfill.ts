// Repairs a loaded document that lacks sizes or lengths it needs to be drawn and exported.

import { useEffect, useRef } from "react";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { probeAudioDuration, probeVideoDimensions } from "../timeline/duration";
import {
	saveInBackground,
	saveWithDeadline,
	useProjectStore,
	waitForDocumentSaves,
} from "./projectStore";

// The on-load dimension backfill runs in the background, so it can wait far longer than an
// insert's 5 s probe. It has to: the Linux recorder writes fragmented MP4 with no index, and
// Chromium walks every fragment before `loadedmetadata`, which takes well past 5 s on a long
// take (#1610). A failure is retried on a later document change, a bounded number of times.
const DIMS_PROBE_TIMEOUT_MS = 60_000;
const DIMS_PROBE_ATTEMPTS = 3;

export function useMediaBackfill(): void {
	const document = useProjectStore((s) => s.document);

	// Backfill missing source dimensions for any USED asset whose `video` was never probed.
	// `probeAndCorrectClip` only populates dims on INSERT, gated on a null duration, so an asset
	// saved with a duration but no dims (e.g. a project migrated from before dims were probed
	// alongside duration) never gets re-probed — opening it triggers no insert. `asset.video` is
	// the single source of truth for a clip's real shape/size: the ratio picker's ORIGINAL list
	// (collectNativeFormats), the output resolution (referenceClipDims) and the export badges all
	// read it, so an unpopulated one silently drops that clip from ALL of them — which is why a
	// cropped clip could show under ORIGINAL while an un-probed 16:9 sibling was missing entirely.
	// Probe once on load and persist via saveDocument with `history: false` (a write the user
	// never made must not be what the next Ctrl+Z reverses), so the fix sticks and every consumer
	// agrees without each re-probing on its own (what the export dialog used to do). A failed
	// probe is tried again on a later document change, up to DIMS_PROBE_ATTEMPTS per session, so
	// one slow open is not final (#1610) and an unreadable file still doesn't spin the effect.
	const probedAssetIdsRef = useRef<Set<string>>(new Set());
	const dimsProbeAttemptsRef = useRef<Map<string, number>>(new Map());
	// Batches write one after another: two that waited on the same save would each re-read the
	// same document, and the second save would drop the first one's dimensions.
	const dimsWriteRef = useRef<Promise<void>>(Promise.resolve());
	useEffect(() => {
		if (!document) return;
		const usedAssetIds = new Set(
			[...document.timeline.clips, ...document.videoTracks].map((used) => used.assetId),
		);
		type Asset = (typeof document.assets)[number];
		const needsScreen = (a: Asset) =>
			Boolean(a.originalPath) && (!a.video || !a.video.width || !a.video.height);
		// The camera is backfilled the same way and for the same reason. The PiP's layout
		// box is derived from these dimensions, so an asset that never carried them was
		// laid out from a hardcoded 4:3 — and differently depending on who was asking: the
		// preview had a mounted <video> reporting the real size, an export had nothing, so
		// a 16:9 camera came out framed one way on screen and another in the file.
		const needsCamera = (a: Asset) =>
			Boolean(a.cameraTrack?.sourcePath) && (!a.cameraTrack?.width || !a.cameraTrack?.height);
		const missing = document.assets.filter(
			(a) =>
				usedAssetIds.has(a.id) &&
				(needsScreen(a) || needsCamera(a)) &&
				!probedAssetIdsRef.current.has(a.id) &&
				(dimsProbeAttemptsRef.current.get(a.id) ?? 0) < DIMS_PROBE_ATTEMPTS,
		);
		if (missing.length === 0) return;
		// No cleanup cancels this. The effect re-runs on EVERY document change, and a fresh
		// recording changes it several times while the probe is out (placeholder seed,
		// measured duration, camera link, auto-zoom). A cancel dropped the result while the
		// asset was already marked attempted, so nothing ever probed it again that session and
		// the take was exported with no dims. The write below re-reads the store instead, and
		// the project check is the only staleness that matters.
		const originatingProjectId = document.project.id;
		void (async () => {
			type Dims = { width: number; height: number };
			const probed: Record<string, { video?: Dims; camera?: Dims }> = {};
			// Reserve the whole batch before the first await: a run triggered while an earlier
			// asset is still probing must not pick up a later one and probe it twice.
			for (const a of missing) probedAssetIdsRef.current.add(a.id);
			// A path toFileUrl cannot encode (a lone surrogate throws) is a failed probe, not a
			// throw that skips the cleanup below and strands the whole reserved batch.
			const probe = async (path: string) => {
				try {
					return await probeVideoDimensions(toFileUrl(path), DIMS_PROBE_TIMEOUT_MS);
				} catch {
					return null;
				}
			};
			for (const a of missing) {
				const entry: { video?: Dims; camera?: Dims } = {};
				let failed = false;
				if (needsScreen(a)) {
					const dims = await probe(a.originalPath);
					if (dims) entry.video = dims;
					else failed = true;
				}
				// Probed independently of the screen: one file being unreadable must not cost
				// the other its dimensions, and a camera-less asset simply skips this.
				if (a.cameraTrack && needsCamera(a)) {
					const dims = await probe(a.cameraTrack.sourcePath);
					if (dims) entry.camera = dims;
					else failed = true;
				}
				if (entry.video || entry.camera) probed[a.id] = entry;
				// Unmarked so a later document change retries what is still missing. Only a failed
				// probe counts toward the limit: a save deferred below must stay retryable.
				if (failed) {
					probedAssetIdsRef.current.delete(a.id);
					dimsProbeAttemptsRef.current.set(a.id, (dimsProbeAttemptsRef.current.get(a.id) ?? 0) + 1);
				}
			}
			if (Object.keys(probed).length === 0) return;
			dimsWriteRef.current = dimsWriteRef.current
				.then(async () => {
					// The store only takes a document once its save returns, so a write still in flight
					// (the fresh-recording auto-zooms, typically) is invisible here. Building on the store
					// before it lands and saving after it would erase it. Wait it out; on a timeout,
					// write nothing and let a later run probe again.
					if ((await waitForDocumentSaves()) === "timeout") {
						for (const id of Object.keys(probed)) probedAssetIdsRef.current.delete(id);
						return;
					}
					// Re-read fresh state so a concurrent edit made while probing isn't stomped.
					const current = useProjectStore.getState().document;
					if (!current || current.project.id !== originatingProjectId) return;
					// `history: false` — see the comment above: a backfill nobody asked for must
					// not become the thing the next Ctrl+Z reverses.
					const saved = await saveWithDeadline(
						useProjectStore.getState().saveDocument(
							{
								...current,
								assets: current.assets.map((a) => {
									const found = probed[a.id];
									if (!found) return a;
									return {
										...a,
										...(found.video
											? { video: { codec: "unknown", fps: 0, ...a.video, ...found.video } }
											: {}),
										...(found.camera && a.cameraTrack
											? { cameraTrack: { ...a.cameraTrack, ...found.camera } }
											: {}),
									};
								}),
							},
							// Loading the edit an agent just made runs this again.
							{ history: false, onFileChanged: () => undefined },
						),
					);
					// A failed save (disk full, say), or one that never settles, leaves the dims unwritten:
					// a later change retries them without counting a failed probe. The deadline keeps a
					// hung save from stalling every batch queued behind it.
					if (saved !== true)
						for (const id of Object.keys(probed)) probedAssetIdsRef.current.delete(id);
				})
				// A failed write must not stall the next batch.
				.catch(() => undefined);
		})();
	}, [document]);

	// Backfill the real duration of imported audio assets (issue #350), the audio
	// counterpart of the dimension backfill above. `addAudioAsset` probes once at
	// import; a transient failure (timeout, a file still being written) would
	// otherwise leave `durationSec` at 0 forever, and a 0-length window is a track
	// that never plays and a pill with no width. Re-probe on load — once per asset
	// per session, success or not — and stamp both the asset AND every track that
	// caches its duration, with `history: false` so the fix is not an undo step.
	const probedAudioAssetIdsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		if (!document) return;
		const usedAssetIds = new Set(document.audioTracks.map((t) => t.assetId));
		const missing = document.assets.filter(
			(a) =>
				a.kind === "audio" &&
				a.originalPath &&
				usedAssetIds.has(a.id) &&
				!(a.durationSec && a.durationSec > 0) &&
				!probedAudioAssetIdsRef.current.has(a.id),
		);
		if (missing.length === 0) return;
		// Mark every candidate BEFORE the first await. Marking each only as its turn
		// came meant a document change that re-entered this effect while asset #1 was
		// still awaiting found #2+ unmarked and probed them a second time.
		for (const a of missing) probedAudioAssetIdsRef.current.add(a.id);
		// Not cancelled by a document change, for the reason given above.
		const originatingProjectId = document.project.id;
		void (async () => {
			const probed: Record<string, number> = {};
			for (const a of missing) {
				const durationSec = await probeAudioDuration(toFileUrl(a.originalPath));
				if (durationSec != null && durationSec > 0) probed[a.id] = durationSec;
			}
			if (Object.keys(probed).length === 0) return;
			if ((await waitForDocumentSaves()) === "timeout") return;
			await saveInBackground((current) =>
				current.project.id === originatingProjectId
					? {
							...current,
							assets: current.assets.map((a) =>
								probed[a.id] ? { ...a, durationSec: probed[a.id] } : a,
							),
							audioTracks: current.audioTracks.map((t) =>
								probed[t.assetId] && !(t.durationSec > 0)
									? { ...t, durationSec: probed[t.assetId] }
									: t,
							),
						}
					: null,
			);
		})();
	}, [document]);
}
