import { describe, expect, it } from "vitest";
import type { CursorRecordingData } from "../../../../src/native/contracts";
import { compactCursorTelemetryPauseRanges, startCursorTelemetryAt } from "./cursorPauseRanges";

function recording(...times: number[]): CursorRecordingData {
	return {
		version: 2,
		provider: "none",
		samples: times.map((timeMs) => ({ timeMs, cx: 0.5, cy: 0.5 })),
		assets: [],
	};
}

describe("compactCursorTelemetryPauseRanges", () => {
	it("removes paused samples and shifts later samples across repeated pauses", () => {
		const compacted = compactCursorTelemetryPauseRanges(recording(100, 250, 500, 650, 900), [
			{ startMs: 200, endMs: 400 },
			{ startMs: 600, endMs: 800 },
		]);

		expect(compacted.samples.map((sample) => sample.timeMs)).toEqual([100, 300, 500]);
	});

	it("ignores invalid ranges without replacing the recording", () => {
		const input = recording(100, 200);

		expect(
			compactCursorTelemetryPauseRanges(input, [
				{ startMs: 100, endMs: 100 },
				{ startMs: Number.NaN, endMs: 200 },
			]),
		).toBe(input);
	});
});

describe("startCursorTelemetryAt", () => {
	const sample = (timeMs: number, cx: number, interactionType?: "click" | "move") => ({
		timeMs,
		cx,
		cy: 0.5,
		...(interactionType ? { interactionType } : {}),
	});
	const at = (samples: ReturnType<typeof sample>[], startMs: number) =>
		startCursorTelemetryAt({ version: 2, provider: "native", samples, assets: [] }, startMs)
			.samples;

	it("keeps nothing of the countdown but where the pointer was when it ended", () => {
		expect(
			at(
				[sample(0, 0.1), sample(1500, 0.2, "click"), sample(2990, 0.3, "click"), sample(3010, 0.4)],
				3000,
			),
		).toEqual([
			{ timeMs: 0, cx: 0.3, cy: 0.5 },
			{ timeMs: 10, cx: 0.4, cy: 0.5 },
		]);
	});

	it("still says where a pointer that never moved again is", () => {
		expect(at([sample(100, 0.7)], 3000)).toEqual([{ timeMs: 0, cx: 0.7, cy: 0.5 }]);
	});

	it("invents no position when nothing was sampled before the start", () => {
		expect(at([sample(3200, 0.4, "click")], 3000)).toEqual([
			{ timeMs: 200, cx: 0.4, cy: 0.5, interactionType: "click" },
		]);
		expect(at([], 3000)).toEqual([]);
	});
});
