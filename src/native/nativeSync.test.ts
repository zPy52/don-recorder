import { describe, expect, it } from "vitest";
import {
	getNativePosition,
	IDLE_DRIFT_WATCH,
	IDLE_TRIM_WATCH,
	NATIVE_DRIFT_PERSIST_MS,
	NATIVE_FRAME_MAX_AGE_MS,
	NATIVE_RESYNC_COOLDOWN_MS,
	NATIVE_TRIM_SAMPLES,
	nativeLeadSec,
	programmeTimeSec,
	publishNativePosition,
	trimClock,
	watchDrift,
} from "./nativeSync";

/** Two segments of one recording around a cut: source 0-5 s, then 7-12 s from programme 5 s. */
const SEGMENTS = [
	{ timelineStartSec: 0, sourceStartSec: 0 },
	{ timelineStartSec: 5, sourceStartSec: 7 },
];

describe("programmeTimeSec", () => {
	it("places a source time on the trim-compressed timeline", () => {
		expect(programmeTimeSec(SEGMENTS, { clipIndex: 1, sourceTimeSec: 8 })).toBe(6);
	});

	it("has no answer for a clip the layout does not have", () => {
		expect(programmeTimeSec(SEGMENTS, { clipIndex: 4, sourceTimeSec: 8 })).toBeNull();
	});
});

describe("nativeLeadSec", () => {
	// Across a cut the source time jumps by the trimmed 2 s; on the programme it does not.
	it("sees no gap when the view and the playhead sit on either side of a cut", () => {
		const lead = nativeLeadSec(
			{ clipIndex: 0, sourceTimeSec: 4.99, receivedAtMs: 1000 },
			{ clipIndex: 1, sourceTimeSec: 7.02 },
			SEGMENTS,
			1,
			1000,
		);
		expect(lead).toBeCloseTo(-0.03, 5);
	});

	it("ages the view's last frame by the time since it arrived", () => {
		const lead = nativeLeadSec(
			{ clipIndex: 1, sourceTimeSec: 8, receivedAtMs: 1000 },
			{ clipIndex: 1, sourceTimeSec: 8.05 },
			SEGMENTS,
			1,
			1050,
		);
		expect(lead).toBeCloseTo(0, 5);
	});

	// At 16× the playhead covers 0.64 s of programme in the 40 ms a frame takes to arrive and
	// be read: in programme seconds that is a view far behind, to the eye it is in step.
	it("measures the gap in seconds of playback inside a speed region", () => {
		const lead = nativeLeadSec(
			{ clipIndex: 1, sourceTimeSec: 8, receivedAtMs: 1000 },
			{ clipIndex: 1, sourceTimeSec: 8.64 },
			SEGMENTS,
			16,
			1030,
		);
		expect(lead).toBeCloseTo(-0.01, 5);
	});

	it("measures a view left behind by a stall", () => {
		const lead = nativeLeadSec(
			{ clipIndex: 0, sourceTimeSec: 2, receivedAtMs: 1000 },
			{ clipIndex: 0, sourceTimeSec: 2.4 },
			SEGMENTS,
			1,
			1000,
		);
		expect(lead).toBeCloseTo(-0.4, 5);
	});

	// Aging the last frame without bound would move a frozen view along with the playhead.
	it("catches a view that froze in step with the playhead", () => {
		const frozen = { clipIndex: 0, sourceTimeSec: 2, receivedAtMs: 1000 };
		let state = watchDrift(IDLE_DRIFT_WATCH, null, 1000);
		let resyncAtMs: number | null = null;
		for (let now = 1000; now <= 2000 && resyncAtMs === null; now += 16) {
			const playhead = { clipIndex: 0, sourceTimeSec: 2 + (now - 1000) / 1000 };
			state = watchDrift(state.watch, nativeLeadSec(frozen, playhead, SEGMENTS, 1, now), now);
			resyncAtMs = state.resync ? now : null;
		}
		expect(resyncAtMs).not.toBeNull();
		expect(resyncAtMs).toBeGreaterThan(1000 + NATIVE_FRAME_MAX_AGE_MS);
	});

	it("says nothing without a reported position", () => {
		expect(nativeLeadSec(null, { clipIndex: 0, sourceTimeSec: 1 }, SEGMENTS, 1, 0)).toBeNull();
	});
});

describe("watchDrift", () => {
	it("leaves a view within tolerance alone", () => {
		const { resync, watch } = watchDrift(IDLE_DRIFT_WATCH, 0.1, 1000);
		expect(resync).toBe(false);
		expect(watch.outSinceMs).toBeNull();
	});

	// Right at a cut, or after an edit re-indexes the clips, the gap lasts a frame or two.
	it("re-anchors only a gap that holds", () => {
		let state = watchDrift(IDLE_DRIFT_WATCH, 0.5, 1000);
		expect(state.resync).toBe(false);
		state = watchDrift(state.watch, 0.5, 1000 + NATIVE_DRIFT_PERSIST_MS - 1);
		expect(state.resync).toBe(false);
		state = watchDrift(state.watch, 0.5, 1000 + NATIVE_DRIFT_PERSIST_MS);
		expect(state.resync).toBe(true);
	});

	it("forgets a gap that closed before it held", () => {
		let state = watchDrift(IDLE_DRIFT_WATCH, 0.5, 1000);
		state = watchDrift(state.watch, 0.01, 1050);
		state = watchDrift(state.watch, 0.5, 1100);
		expect(state.resync).toBe(false);
	});

	it("waits for a re-anchor to land before the next", () => {
		let state = watchDrift(IDLE_DRIFT_WATCH, 0.5, 0);
		state = watchDrift(state.watch, 0.5, NATIVE_DRIFT_PERSIST_MS);
		expect(state.resync).toBe(true);
		const at = NATIVE_DRIFT_PERSIST_MS;
		state = watchDrift(state.watch, 0.5, at + 10);
		state = watchDrift(state.watch, 0.5, at + NATIVE_RESYNC_COOLDOWN_MS - 1);
		expect(state.resync).toBe(false);
		state = watchDrift(state.watch, 0.5, at + NATIVE_RESYNC_COOLDOWN_MS);
		expect(state.resync).toBe(true);
	});
});

describe("trimClock", () => {
	/** Feeds one fresh frame per 60 Hz tick, and returns the trims with their times. */
	function run(leadAt: (nowMs: number) => number | null, untilMs: number) {
		let watch = IDLE_TRIM_WATCH;
		const trims: { atMs: number; trimSec: number }[] = [];
		for (let now = 0; now < untilMs; now += 16) {
			const step = trimClock(watch, leadAt(now), now, now);
			watch = step.watch;
			if (step.trimSec !== 0) trims.push({ atMs: now, trimSec: step.trimSec });
		}
		return trims;
	}

	it("closes the gap a cut leaves in one go, after three frames", () => {
		let lead = 0.11;
		let watch = IDLE_TRIM_WATCH;
		const closedAt: number[] = [];
		for (let now = 0; now < 1000; now += 16) {
			const step = trimClock(watch, lead, now, now);
			watch = step.watch;
			lead += step.trimSec;
			if (step.trimSec !== 0) closedAt.push(now);
		}
		expect(closedAt).toEqual([32]);
		expect(lead).toBeCloseTo(0, 5);
	});

	it("takes more frames over a small gap", () => {
		expect(run(() => 0.02, 200)[0].atMs).toBe(16 * (NATIVE_TRIM_SAMPLES - 1));
	});

	it("does not chase a reading that is off for a frame or two", () => {
		expect(run((now) => (now % 160 <= 16 ? 0.09 : 0.004), 3000)).toEqual([]);
	});

	it("waits for a trim to show, and longer when the picture has to hold", () => {
		const behind = run(() => -0.1, 200);
		const ahead = run(() => 0.1, 200);
		expect(behind).toHaveLength(2);
		expect(ahead).toHaveLength(1);
	});

	// The view publishes nothing while its picture stands still. Aging its last frame past that
	// read as a view 100 ms behind, and pushed a view that was in step 100 ms ahead.
	it("reads each frame once, and never an old one", () => {
		let watch = IDLE_TRIM_WATCH;
		let trimmed = 0;
		for (let now = 0; now < 1000; now += 16) {
			const step = trimClock(watch, -0.1, 0, now);
			watch = step.watch;
			trimmed += step.trimSec;
		}
		expect(trimmed).toBe(0);
		expect(trimClock(IDLE_TRIM_WATCH, -0.1, 0, 300).watch).toBe(IDLE_TRIM_WATCH);
	});

	it("starts over after a seek, and leaves a jump to the re-anchor", () => {
		const [first] = run((now) => (now === 80 ? null : -0.02), 400);
		expect(first.atMs).toBe(80 + 16 * NATIVE_TRIM_SAMPLES);
		expect(run(() => 2, 1000)).toEqual([]);
	});
});

describe("publishNativePosition", () => {
	it("keeps the position a frame reports, with when it arrived", () => {
		publishNativePosition({ clipIndex: 2, sourceTimeSec: 3.5 }, 42);
		expect(getNativePosition()).toEqual({ clipIndex: 2, sourceTimeSec: 3.5, receivedAtMs: 42 });
	});

	// An addon that predates positions must not be steered on a stale one.
	it("forgets the position when a frame reports none", () => {
		publishNativePosition({ clipIndex: 2, sourceTimeSec: 3.5 }, 42);
		publishNativePosition({});
		expect(getNativePosition()).toBeNull();
	});
});
