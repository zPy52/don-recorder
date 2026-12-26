/**
 * Where the native preview view is, against where the app's playhead is.
 *
 * While playing, the view runs its own clock and crosses clip boundaries by itself, so the
 * app does not drive it frame by frame. It used to guess whether the view had drifted from
 * the wall clock, assuming 1× speed: inside a 2× speed region the guess was 100 ms off every
 * 100 ms, and the view was re-seeked ten times a second. Each frame now says where the view
 * really is (`clipIndex`, `sourceTimeSec`), and this compares that with the playhead on the
 * one timeline both share: programme time, the trim-compressed one, where a cut is no jump.
 */

import type { NativeSegment } from "@/lib/ai-edition/tracks/videoTracks";

/** A segment of the trim-compressed programme, as `resolveVisibleClips` lays them out. */
export type ProgrammeSegment = Pick<NativeSegment, "timelineStartSec" | "sourceStartSec" | "added">;

/** Where a frame is: the active clip in the scene and the frame's time in its source file. */
export interface NativePosition {
	clipIndex: number;
	sourceTimeSec: number;
}

/** The position the view last reported, and when it reached the renderer. */
export interface ReportedNativePosition extends NativePosition {
	receivedAtMs: number;
}

/** Beyond this the view and the playhead are in different places: re-anchor the view with a
 *  seek. Anything smaller is a clock to trim (`trimClock`). */
export const NATIVE_DRIFT_TOLERANCE_SEC = 0.4;
/** The gap must hold this long: right at a cut the view and the playhead cross it a frame or
 *  two apart, and a scene edit re-indexes the clips for a frame before both agree again. */
export const NATIVE_DRIFT_PERSIST_MS = 100;
/** After a re-anchor the view needs a seek and a first frame before it reports the new place. */
export const NATIVE_RESYNC_COOLDOWN_MS = 500;
/** A frame older than this is not late but stalled: aging it further would keep a frozen view
 *  level with the playhead for good. Two frames of the CPU compositor's ~8 fps. */
export const NATIVE_FRAME_MAX_AGE_MS = 250;

/** `sourceTimeSec` of segment `clipIndex`, on the programme timeline. `null` for a segment the
 *  layout does not have (the scene and the document briefly disagree after an edit). */
export function programmeTimeSec(
	segments: readonly ProgrammeSegment[],
	position: NativePosition,
): number | null {
	const segment = segments[position.clipIndex];
	if (!segment) {
		return null;
	}
	const recordingSec = position.sourceTimeSec - (segment.added?.picture?.shiftSec ?? 0);
	return segment.timelineStartSec + (recordingSec - segment.sourceStartSec);
}

/** How far ahead of the playhead the view is now, in seconds of playback (negative: behind).
 *  Inside a speed region the programme runs `speed` times faster than playback: a frame or
 *  two of delay at 16× is a second of programme, and still only a frame or two to the eye.
 *  The last frame is aged by the wall time since it arrived, up to `NATIVE_FRAME_MAX_AGE_MS`.
 *  `null` when either position cannot be placed. */
export function nativeLeadSec(
	native: ReportedNativePosition | null,
	app: NativePosition,
	segments: readonly ProgrammeSegment[],
	speed: number,
	nowMs: number,
): number | null {
	if (!native) {
		return null;
	}
	const nativeSec = programmeTimeSec(segments, native);
	const appSec = programmeTimeSec(segments, app);
	if (nativeSec === null || appSec === null) {
		return null;
	}
	const ageMs = Math.min(Math.max(0, nowMs - native.receivedAtMs), NATIVE_FRAME_MAX_AGE_MS);
	return (nativeSec - appSec) / speed + ageMs / 1000;
}

export interface DriftWatch {
	/** Since when the view has been out of tolerance, `null` while it is in. */
	outSinceMs: number | null;
	lastResyncMs: number;
}

export const IDLE_DRIFT_WATCH: DriftWatch = {
	outSinceMs: null,
	lastResyncMs: Number.NEGATIVE_INFINITY,
};

/** Whether to re-anchor the view now, given its lead. Only for a gap that holds, and not again
 *  before the last re-anchor has had time to land. */
export function watchDrift(
	watch: DriftWatch,
	leadSec: number | null,
	nowMs: number,
): { watch: DriftWatch; resync: boolean } {
	if (leadSec === null || Math.abs(leadSec) <= NATIVE_DRIFT_TOLERANCE_SEC) {
		return { watch: { ...watch, outSinceMs: null }, resync: false };
	}
	const outSinceMs = watch.outSinceMs ?? nowMs;
	if (
		nowMs - outSinceMs < NATIVE_DRIFT_PERSIST_MS ||
		nowMs - watch.lastResyncMs < NATIVE_RESYNC_COOLDOWN_MS
	) {
		return { watch: { ...watch, outSinceMs }, resync: false };
	}
	return { watch: { outSinceMs: null, lastResyncMs: nowMs }, resync: true };
}

/** A picture this close to its sound is left alone: about a frame of the preview. Lip sync is
 *  noticed from ~45 ms when the picture leads (ITU-R BT.1359). */
export const NATIVE_TRIM_START_SEC = 0.015;
/** From a frame's arrival to the display. The view runs this far ahead of the sound, which its
 *  element already reports as heard. On captures of the display it took next to nothing on an
 *  idle Mac and about 25 ms on a busy one; this keeps both within a frame. */
export const NATIVE_PAINT_SEC = 0.01;
/** Each reading is a frame or so off, so a trim takes the median of this many. */
export const NATIVE_TRIM_SAMPLES = 7;
/** A gap this size stands out of that noise, so three readings are enough: right after a cut. */
export const NATIVE_TRIM_FAST_SEC = 0.045;
const NATIVE_TRIM_FAST_SAMPLES = 3;
/** How long a trim takes to show in the frames that come back. */
export const NATIVE_TRIM_SETTLE_MS = 100;
/** A frame is only a reading while it is fresh. The view sends none while its picture stands
 *  still, and an old one says nothing about where its clock is now. */
const NATIVE_TRIM_MAX_AGE_MS = 100;

export interface TrimWatch {
	leads: readonly number[];
	/** Arrival of the last frame read: each one counts once. Frames that arrive before a trim
	 *  shows are not read, so after one this lies in the future. */
	readUntilMs: number;
}

export const IDLE_TRIM_WATCH: TrimWatch = { leads: [], readUntilMs: Number.NEGATIVE_INFINITY };

/** How far to move the view's clock now, in seconds of playback: 0 almost always. `leadSec` is
 *  the view's lead according to the frame that arrived at `frameAtMs`.
 *
 *  The view and the media elements run on separate clocks. At every cut the elements stop to
 *  seek, for 80 to 250 ms on a laptop, and the view does not; a sound that starts late is then
 *  sped up over two seconds. Measured on a take with ten cuts, the picture ended up from 260 ms
 *  behind its sound to 110 ms ahead of it, a different amount in every clip, all of it inside
 *  the tolerance that a seek needs. A trim has no such floor: the view holds its frame for a
 *  moment, or skips a few. */
export function trimClock(
	watch: TrimWatch,
	leadSec: number | null,
	frameAtMs: number,
	nowMs: number,
): { watch: TrimWatch; trimSec: number } {
	if (leadSec === null || Math.abs(leadSec) > NATIVE_DRIFT_TOLERANCE_SEC) {
		return { watch: { ...watch, leads: [] }, trimSec: 0 };
	}
	if (frameAtMs <= watch.readUntilMs || nowMs - frameAtMs > NATIVE_TRIM_MAX_AGE_MS) {
		return { watch, trimSec: 0 };
	}
	const leads = [...watch.leads, leadSec].slice(-NATIVE_TRIM_SAMPLES);
	const middle = (values: readonly number[]) =>
		[...values].sort((a, b) => a - b)[values.length >> 1];
	const latest = leads.slice(-NATIVE_TRIM_FAST_SAMPLES);
	const fast =
		latest.length === NATIVE_TRIM_FAST_SAMPLES &&
		Math.min(...latest.map((lead) => lead * Math.sign(latest[0]))) > NATIVE_TRIM_FAST_SEC;
	const gapSec = middle(fast ? latest : leads);
	if (!fast && (leads.length < NATIVE_TRIM_SAMPLES || Math.abs(gapSec) < NATIVE_TRIM_START_SEC)) {
		return { watch: { leads, readUntilMs: frameAtMs }, trimSec: 0 };
	}
	// A view that was ahead holds its frame for that long before it moves again.
	const readUntilMs = nowMs + NATIVE_TRIM_SETTLE_MS + Math.max(0, gapSec) * 1000;
	return { watch: { leads: [], readUntilMs }, trimSec: -gapSec };
}

/** Source time of what the listener hears now: the recording's sound when it has one, the
 *  playback clock otherwise, `null` while either is stopped or on its way to a new place. Read
 *  live, because the playhead in the store is a render behind. */
type PlaybackClock = () => number | null;
let playbackClock: PlaybackClock | null = null;

export function setPlaybackClock(clock: PlaybackClock | null): void {
	playbackClock = clock;
}

export function readPlaybackClock(): number | null {
	return playbackClock?.() ?? null;
}

let reported: ReportedNativePosition | null = null;

/** Records where the view's latest frame is, as it reaches the renderer. `null` forgets it: the
 *  view is gone, or its addon predates positions — then nothing here may steer it. */
export function publishNativePosition(
	position: Partial<NativePosition> | null | undefined,
	receivedAtMs = performance.now(),
): void {
	reported =
		position && typeof position.clipIndex === "number" && typeof position.sourceTimeSec === "number"
			? { clipIndex: position.clipIndex, sourceTimeSec: position.sourceTimeSec, receivedAtMs }
			: null;
}

/** The position the view last reported, `null` before its first frame or without one. */
export function getNativePosition(): ReportedNativePosition | null {
	return reported;
}
