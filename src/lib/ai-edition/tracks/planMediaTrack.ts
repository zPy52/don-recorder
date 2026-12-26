/**
 * Where an added file goes in the document. Pure, so the editor and `don align` place it alike.
 */

import { anchorAudioTrackFragments } from "../document/audioTracks";
import { createId } from "../document/ids";
import {
	type AxcutAsset,
	type AxcutAudioTrack,
	type AxcutDocument,
	type AxcutVideoTrack,
	audioTrackSchema,
	createAudioTrack,
	videoTrackSchema,
} from "../schema";

/** A file read and, where the compositor needed it, converted (`electron/media/addedMedia.ts`). */
export interface AddedFile {
	path: string;
	label: string;
	durationSec: number;
	sizeBytes?: number;
	/** The picture as it is shown, upright. Absent for a sound file. */
	video?: { width: number; height: number; fps: number; codec: string };
	soundTracks: number;
}

/** How a file lines up with one recording: `SoundAlignment`, and which recording. */
export interface FileAlignment {
	assetId: string;
	/** Time in the file − time in the recording. */
	lagSec: number;
	confidence: number;
	driftPpm: number;
	/** One lag per stretch of the recording; more than one only corrects a drift. */
	pieces: { fromSec: number; toSec: number; lagSec: number }[];
}

export interface MediaPlan {
	document: AxcutDocument;
	/** What was added to it. */
	asset: AxcutAsset;
	videoTracks: AxcutVideoTrack[];
	audioTracks: AxcutAudioTrack[];
	aligned: boolean;
	/** Ruler second at which the file starts: negative when it was already running. */
	offsetSec: number;
	confidence: number;
}

interface Span {
	startSec: number;
	endSec: number;
	/** File time at `startSec`. */
	fileSec: number;
}

/** Shorter than this a stretch is a rounding leftover, not something to see. */
const MIN_SPAN_SEC = 0.05;

/** The stretches of the ruler on which an aligned file plays. A clip moved on the ruler takes its
 *  part of the file along; what the file does not cover, or no clip plays, is left out. */
function alignedSpans(document: AxcutDocument, file: AddedFile, alignment: FileAlignment): Span[] {
	const runs: { startSec: number; endSec: number; toRuler: number }[] = [];
	const clips = document.timeline.clips
		.filter((clip) => clip.assetId === alignment.assetId)
		.sort((a, b) => a.timelineStartSec - b.timelineStartSec);
	for (const clip of clips) {
		const toRuler = clip.timelineStartSec - clip.sourceStartSec;
		const last = runs[runs.length - 1];
		if (
			last &&
			Math.abs(last.endSec - clip.timelineStartSec) < 0.001 &&
			Math.abs(last.toRuler - toRuler) < 0.001
		) {
			last.endSec = clip.timelineEndSec;
		} else {
			runs.push({ startSec: clip.timelineStartSec, endSec: clip.timelineEndSec, toRuler });
		}
	}
	return runs.flatMap((run) =>
		alignment.pieces.flatMap((piece) => {
			// File time = ruler time − toRuler + lag.
			const toFile = piece.lagSec - run.toRuler;
			const startSec = Math.max(run.startSec, piece.fromSec + run.toRuler, -toFile);
			const endSec = Math.min(run.endSec, piece.toSec + run.toRuler, file.durationSec - toFile);
			if (endSec - startSec < MIN_SPAN_SEC) return [];
			// The ruler counts in ms: what the rounding moves the start by, the file moves too.
			const startMs = Math.max(0, Math.ceil(startSec * 1000 - 1e-6));
			return [{ startSec: startMs / 1000, endSec, fileSec: startMs / 1000 + toFile }];
		}),
	);
}

/** Add `file` to `document`: in time with the take when `alignment` says where, at `atSec`
 *  otherwise. Its sound comes along muted under a video, so nothing is heard twice until the
 *  owner picks it over the recording's; a sound file is there to be heard. */
export function planMediaTrack(
	document: AxcutDocument,
	file: AddedFile,
	alignment: FileAlignment | null,
	atSec: number,
	origin: AxcutVideoTrack["origin"],
): MediaPlan {
	const rulerEndSec = Math.max(0, ...document.timeline.clips.map((clip) => clip.timelineEndSec));
	if (rulerEndSec < MIN_SPAN_SEC) throw new Error("Record something first: the timeline is empty.");
	let spans = alignment ? alignedSpans(document, file, alignment) : [];
	const aligned = spans.length > 0;
	if (!aligned) {
		const startSec = atSec >= 0 && atSec < rulerEndSec - MIN_SPAN_SEC ? atSec : 0;
		spans = [{ startSec, endSec: Math.min(rulerEndSec, startSec + file.durationSec), fileSec: 0 }];
	}

	const kind = file.video ? "video" : "audio";
	const known = document.assets.find((a) => a.originalPath === file.path && a.kind === kind);
	const asset: AxcutAsset = known ?? {
		id: createId("asset"),
		kind,
		label: file.label,
		originalPath: file.path,
		durationSec: file.durationSec,
		...(file.sizeBytes === undefined ? {} : { sizeBytes: file.sizeBytes }),
		...(file.video ? { video: file.video } : {}),
		cameraTrack: null,
	};
	const videoTracks = file.video
		? spans.map((span) =>
				videoTrackSchema.parse({
					id: createId("video"),
					assetId: asset.id,
					label: file.label,
					startMs: Math.round(span.startSec * 1000),
					endMs: Math.round(span.endSec * 1000),
					sourceStartSec: Math.max(0, Math.round(span.fileSec * 1e4) / 1e4),
					role: "camera",
					origin,
				}),
			)
		: [];
	const audioTracks =
		file.soundTracks > 0
			? spans.flatMap((span) => {
					const track = createAudioTrack({
						assetId: asset.id,
						durationSec: file.durationSec,
						// In time with the take it is the same voice, and loses the words a cut removes.
						// On its own it is a bed under it.
						kind: aligned || file.video ? "voiceover" : "music",
						timelineStartSec: span.startSec,
						spanSec: span.endSec - span.startSec,
						label: file.label,
					});
					return anchorAudioTrackFragments(
						audioTrackSchema.parse({
							...track,
							offsetMs: Math.max(0, Math.round(span.fileSec * 1000)),
							muted: Boolean(file.video),
							origin,
						}),
						document.timeline.clips,
						() => createId("audio"),
					);
				})
			: [];
	return {
		document: {
			...document,
			assets: known ? document.assets : [...document.assets, asset],
			videoTracks: [...document.videoTracks, ...videoTracks],
			audioTracks: [...document.audioTracks, ...audioTracks],
		},
		asset,
		videoTracks,
		audioTracks,
		aligned,
		offsetSec: spans[0].startSec - spans[0].fileSec,
		confidence: alignment?.confidence ?? 0,
	};
}

/** Take an added track out: every stretch of its file, and the sound that came with a picture if
 *  it was never switched on. The file leaves the document when nothing plays it any more. */
export function removeMediaTrackFrom(document: AxcutDocument, id: string): AxcutDocument {
	const video = document.videoTracks.find((track) => track.id === id);
	const audio = document.audioTracks.find((track) => track.id === id || track.trackId === id);
	const assetId = (video ?? audio)?.assetId;
	if (!assetId) return document;
	const videoTracks = video
		? document.videoTracks.filter((track) => track.assetId !== assetId || track.role !== video.role)
		: document.videoTracks;
	const audioTracks = document.audioTracks.filter(
		(track) => track.assetId !== assetId || (video ? !track.muted : track.muted !== audio?.muted),
	);
	const played =
		document.timeline.clips.some((clip) => clip.assetId === assetId) ||
		videoTracks.some((track) => track.assetId === assetId) ||
		audioTracks.some((track) => track.assetId === assetId);
	return {
		...document,
		videoTracks,
		audioTracks,
		assets:
			played || document.project.primaryAssetId === assetId
				? document.assets
				: document.assets.filter((asset) => asset.id !== assetId),
	};
}
