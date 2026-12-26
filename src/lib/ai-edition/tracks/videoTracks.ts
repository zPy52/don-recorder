/**
 * Added video tracks: a file laid over a stretch of the ruler, as the camera or as the main
 * picture (`videoTrackSchema`).
 *
 * The compositor plays one list of clips, each a screen file and a camera file, so an added
 * track is a cut in that list: the kept segments are split where a track starts or ends, and
 * the pieces under it name its file. Only the picture changes there. The pieces keep the
 * recording's own source window, so the ruler, the cuts and the sound are read as before.
 */
import type { CompositorClipInput } from "@/native/contracts";
import type { AxcutAsset, AxcutClip, AxcutDocument, AxcutVideoTrack } from "../schema";
import { assetCameraSource } from "../timeline/camera";
import { findRawClipForSegment } from "../timeline/virtual-preview";

/** Edges closer than this are one edge: no piece is shorter than a frame could show. */
const EDGE_SEC = 0.001;

/** What an added track changes on a piece of a kept segment. */
export interface AddedMedia {
	/** The track that takes the presenter's place. Its offset is against the recording's time. */
	camera?: { asset: AxcutAsset; offsetSec: number };
	/** The track that takes the main picture's place: file time = recording time + `shiftSec`. */
	picture?: { asset: AxcutAsset; shiftSec: number };
	/** The recording plays on from the previous piece: nothing was cut here. */
	continues: boolean;
}

/** A kept segment, or the piece of one an added track covers. */
export type NativeSegment = AxcutClip & { added?: AddedMedia };

/** Ruler seconds a track really covers: it stops where its file does. */
function trackSpan(track: AxcutVideoTrack, asset: AxcutAsset) {
	const startSec = track.startMs / 1000;
	const endSec = track.endMs / 1000;
	const leftSec = asset.durationSec ? asset.durationSec - track.sourceStartSec : Infinity;
	return { startSec, endSec: Math.min(endSec, startSec + leftSec) };
}

/** Split the kept segments at the edges of the visible video tracks. `keptIndex[i]` is the
 *  segment piece `i` came from. Without a video track the segments come back as they are. */
export function splitAtVideoTracks(
	document: AxcutDocument,
	kept: AxcutClip[],
): { clips: NativeSegment[]; keptIndex: number[] } {
	const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
	const tracks = document.videoTracks.flatMap((track) => {
		const asset = assets.get(track.assetId);
		if (!track.visible || !asset?.originalPath) return [];
		const span = trackSpan(track, asset);
		return span.endSec > span.startSec ? [{ track, asset, ...span }] : [];
	});
	// Later entries win where they overlap.
	tracks.reverse();
	if (tracks.length === 0) return { clips: kept, keptIndex: kept.map((_, index) => index) };

	type Track = (typeof tracks)[number];
	const clips: NativeSegment[] = [];
	const keptIndex: number[] = [];
	kept.forEach((segment, index) => {
		const raw = findRawClipForSegment(segment, document.timeline.clips);
		const sourceEndSec = segment.sourceEndSec ?? segment.sourceStartSec;
		const push = (clip: NativeSegment) => {
			clips.push(clip);
			keptIndex.push(index);
		};
		if (!raw || sourceEndSec <= segment.sourceStartSec) return push(segment);
		// Within one clip the ruler and the recording's own time are a constant apart.
		const rulerToSource = raw.sourceStartSec - raw.timelineStartSec;
		const edges = [
			segment.sourceStartSec,
			...tracks
				.flatMap(({ startSec, endSec }) => [startSec + rulerToSource, endSec + rulerToSource])
				.sort((a, b) => a - b),
			sourceEndSec,
		].filter(
			(edge, i, all) =>
				i === 0 ||
				i === all.length - 1 ||
				(edge > segment.sourceStartSec + EDGE_SEC &&
					edge < sourceEndSec - EDGE_SEC &&
					edge > all[i - 1] + EDGE_SEC),
		);
		const pieces: { startSec: number; endSec: number; camera?: Track; picture?: Track }[] = [];
		for (let i = 0; i + 1 < edges.length; i++) {
			const middle = (edges[i] + edges[i + 1]) / 2 - rulerToSource;
			const over = (role: AxcutVideoTrack["role"]) =>
				tracks.find((t) => t.track.role === role && middle >= t.startSec && middle < t.endSec);
			const [camera, picture] = [over("camera"), over("screen")];
			const last = pieces[pieces.length - 1];
			if (last && last.camera === camera && last.picture === picture) last.endSec = edges[i + 1];
			else pieces.push({ startSec: edges[i], endSec: edges[i + 1], camera, picture });
		}
		if (pieces.length === 1 && !pieces[0].camera && !pieces[0].picture) return push(segment);
		// File time − recording time.
		const shiftOf = ({ track, startSec }: Track) => track.sourceStartSec - startSec - rulerToSource;
		pieces.forEach(({ startSec, endSec, camera, picture }, i) => {
			push({
				...segment,
				// Still matched to its clip by `findRawClipForSegment`.
				id: `${segment.id === raw.id ? `${raw.id}_seg0` : segment.id}p${i + 1}`,
				sourceStartSec: startSec,
				sourceEndSec: endSec,
				timelineStartSec: segment.timelineStartSec + startSec - segment.sourceStartSec,
				timelineEndSec: segment.timelineStartSec + endSec - segment.sourceStartSec,
				// The crop and the turn were made on the recording.
				...(picture ? { cropRegion: undefined, rotation: undefined } : {}),
				added: {
					...(camera ? { camera: { asset: camera.asset, offsetSec: -shiftOf(camera) } } : {}),
					...(picture ? { picture: { asset: picture.asset, shiftSec: shiftOf(picture) } } : {}),
					continues: i > 0,
				},
			});
		});
	});
	return { clips, keptIndex };
}

/** File time of the main picture − time in the recording: 0 unless an added file replaces it. */
export function pictureShiftSec(segment: NativeSegment): number {
	return segment.added?.picture?.shiftSec ?? 0;
}

/** The asset whose file is the main picture of `segment`. */
export function pictureAsset(segment: NativeSegment, recording: AxcutAsset): AxcutAsset;
export function pictureAsset(
	segment: NativeSegment,
	recording: AxcutAsset | undefined,
): AxcutAsset | undefined;
export function pictureAsset(segment: NativeSegment, recording: AxcutAsset | undefined) {
	return segment.added?.picture?.asset ?? recording;
}

/** The camera of `segment`, as the compositor reads it: its offset is against the main
 *  picture's time. `path: ""` means none (see `assetCameraSource`). */
export function cameraOf(segment: NativeSegment, recording: AxcutAsset | undefined) {
	const camera = segment.added?.camera;
	const { path, offsetSec } = camera
		? { path: camera.asset.originalPath, offsetSec: camera.offsetSec }
		: assetCameraSource(recording);
	return {
		path,
		offsetSec: path ? offsetSec + pictureShiftSec(segment) : 0,
		size: camera ? camera.asset.video : recording?.cameraTrack,
		added: Boolean(camera),
	};
}

/** `segment` as the compositor plays it. `sourceEndSec` is the recording's. */
export function nativeClipInput(
	segment: NativeSegment,
	recording: AxcutAsset,
	sourceEndSec: number,
	hasAudio: boolean,
): CompositorClipInput {
	const camera = cameraOf(segment, recording);
	const shift = pictureShiftSec(segment);
	return {
		screenPath: pictureAsset(segment, recording).originalPath,
		webcamPath: camera.path,
		sourceStartSec: segment.sourceStartSec + shift,
		sourceEndSec: sourceEndSec + shift,
		webcamOffsetSec: camera.offsetSec,
		hasAudio,
		...(segment.added?.picture
			? { soundPath: recording.originalPath, soundOffsetSec: -shift }
			: {}),
		...(segment.added?.continues ? { soundContinues: true } : {}),
	};
}

/** What is wrong with the video tracks of an edited file, in words its author can act on. */
export function videoTrackProblems(document: AxcutDocument): string[] {
	const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
	return document.videoTracks.flatMap((track) => {
		const name = `videoTracks "${track.id}"`;
		const asset = assets.get(track.assetId);
		if (!asset)
			return [`${name}: assetId "${track.assetId}" is not in assets. Add the file there.`];
		if (asset.kind === "audio") {
			return [`${name}: "${asset.label}" is a sound file. Put it in audioTracks instead.`];
		}
		if (asset.durationSec && track.sourceStartSec >= asset.durationSec) {
			return [
				`${name}: sourceStartSec ${track.sourceStartSec} is past the end of "${asset.label}" (${asset.durationSec} s).`,
			];
		}
		return [];
	});
}
