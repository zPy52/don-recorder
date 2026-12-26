// The recorder and editor are independent windows. The main process queues
// completed takes while the editor is busy. Consume a take after the new
// project links its media so reopening the editor never duplicates it.

import { createId } from "@/lib/ai-edition/document/ids";
import {
	clipAwaitsProbedDuration,
	insertAssetClip,
	PLACEHOLDER_DURATION_SEC,
} from "@/lib/ai-edition/document/timeline";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore, waitForDocumentSaves } from "@/lib/ai-edition/store/projectStore";
import type { RecordingSession } from "@/lib/recordingSession";

// Kept only for the HUD hand-off, never for ordinary media imports or reopened
// projects. Metadata may arrive after importPendingRecording has returned.
let pendingCompletion: {
	session: RecordingSession;
	projectId: string | null;
	seeding: boolean;
} | null = null;

export function isSeedingNativeRecording(document: AxcutDocument | null, assetId: string): boolean {
	const pending = pendingCompletion;
	return (
		pending?.seeding === true &&
		pending.session.screenDurationMs !== undefined &&
		document !== null &&
		document.project.id === pending.projectId &&
		document.assets.some(
			(asset) => asset.id === assetId && asset.originalPath === pending.session.screenVideoPath,
		)
	);
}

// A take becomes ready once its actual clip is on disk, including when a browser
// probe measures the duration after the initial import. A pointer track never
// participates in this handoff.
export async function reportReadyRecording(projectId: string): Promise<void> {
	const pending = pendingCompletion;
	if (!pending || pending.seeding || pending.projectId !== projectId) return;
	const api = window.electronAPI;
	if (!api?.reportRecordingOutcome) return;
	if ((await waitForDocumentSaves()) === "timeout" || pendingCompletion !== pending) return;
	const state = useProjectStore.getState();
	const document = state.document;
	if (!document || state.dirty || document.project.id !== pending.projectId) return;
	const asset = document.assets.find(
		(asset) => asset.originalPath === pending.session.screenVideoPath,
	);
	if (
		!asset?.durationSec ||
		!document.timeline.clips.some((clip) => clip.assetId === asset.id) ||
		document.timeline.clips.some((clip) => clipAwaitsProbedDuration(clip, asset.id))
	)
		return;
	// Two metadata events may both have been waiting for the same save.
	pendingCompletion = null;
	try {
		await api.reportRecordingOutcome({
			recordingId: pending.session.createdAt,
			status: "ready",
			projectId: document.project.id,
		});
	} catch (error) {
		pendingCompletion ??= pending;
		console.warn("[recording] could not report saved project:", error);
	}
}

/**
 * Imports the recording the HUD handed over into a new project, and consumes the
 * hand-off so it is imported exactly once.
 *
 * Returns false when there is nothing pending — the caller then falls back to
 * reopening the most recent project. Throws if the import itself fails, leaving
 * the session in place so a later mount can retry it.
 */
export async function importPendingRecording(
	/**
	 * Called once the import succeeded, with why the take ended before it was
	 * stopped when it did. Surface any warning in the editor alongside the take.
	 */
	onWarning?: (message: string) => void,
): Promise<boolean> {
	const api = window.electronAPI;
	if (!api) return false;

	const result = await api.getCurrentRecordingSession();
	const screenPath = result.success ? result.session?.screenVideoPath : undefined;
	if (!screenPath) return false;
	const pending: typeof pendingCompletion = result.session
		? { session: result.session, projectId: null, seeding: true }
		: null;
	pendingCompletion = pending;
	try {
		const warning = result.success ? result.warning : undefined;
		const screenDurationMs = result.session?.screenDurationMs;

		const label = screenPath.split(/[\\/]/).pop() || "Recording";
		// Keep seconds visible in the narrow library. The row already shows its date.
		const time = new Date(result.session?.createdAt ?? Date.now()).toTimeString().slice(0, 8);
		const created = await useProjectStore.getState().createProject("Recording " + time);
		if (pending) pending.projectId = created.project.id;
		const { addAsset } = useProjectStore.getState();
		// A native take already carries its duration. Waiting for the browser to
		// probe it again delays the first clip on a cold editor launch.
		const imported =
			screenDurationMs === undefined
				? await addAsset(screenPath, label)
				: await addAsset(screenPath, label, { skipDurationProbe: true });
		// Zoom placement is authored explicitly, even on editable-cursor recordings.
		// Consumed: the recording now lives in a project. Cleared here rather than
		// after the timeline seed below so a failure down there can't hand the same
		// recording to the next editor window.
		await api.setCurrentRecordingSession(null);

		const { document: doc, saveDocument } = useProjectStore.getState();
		const asset = doc?.assets.find((item) => item.id === imported?.id);
		if (doc?.project.id === created.project.id && asset && doc.timeline.clips.length === 0) {
			const nativeDurationSec =
				screenDurationMs === undefined ? undefined : screenDurationMs / 1000;
			const durationSec = asset.durationSec || nativeDurationSec;
			const withDuration =
				durationSec === undefined || asset.durationSec === durationSec
					? doc
					: {
							...doc,
							assets: doc.assets.map((item) =>
								item.id === asset.id ? { ...item, durationSec } : item,
							),
						};
			// Insert a provisional clip even if the browser did not report a duration.
			// Later metadata can size it without turning the automatic import into an undo step.
			const seeded = insertAssetClip(withDuration, 0, {
				id: createId("clip"),
				assetId: asset.id,
				sourceStartSec: 0,
				sourceEndSec: durationSec ?? PLACEHOLDER_DURATION_SEC,
				origin: "system",
				reason: "Auto-imported recording",
			});
			const saved = await saveDocument(seeded, { history: false, protectLiveEdits: true });
			// A save superseded by an edit or project switch also returns false.
			if (!saved && useProjectStore.getState().document === doc) {
				throw new Error("Failed to save the recording timeline");
			}
		}
		if (pending) pending.seeding = false;
		await reportReadyRecording(created.project.id);
		if (warning) {
			onWarning?.(warning);
		}
		return true;
	} catch (error) {
		if (pendingCompletion === pending) pendingCompletion = null;
		if (pending) {
			await api
				.reportRecordingOutcome?.({
					recordingId: pending.session.createdAt,
					status: "failed",
					message: `The recording's project could not be prepared: ${String(error)}`,
				})
				.catch(() => undefined);
		}
		throw error;
	}
}
