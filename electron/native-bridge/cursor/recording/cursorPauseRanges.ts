import type { CursorRecordingData, CursorRecordingSample } from "../../../../src/native/contracts";

export interface CursorPauseRange {
	startMs: number;
	endMs: number;
}

export function compactCursorTelemetryPauseRanges(
	recording: CursorRecordingData,
	ranges: CursorPauseRange[],
): CursorRecordingData {
	if (ranges.length === 0) return recording;

	const normalizedRanges = ranges
		.map((range) => ({
			startMs: Math.max(0, Math.min(range.startMs, range.endMs)),
			endMs: Math.max(0, Math.max(range.startMs, range.endMs)),
		}))
		.filter((range) => Number.isFinite(range.startMs) && Number.isFinite(range.endMs))
		.filter((range) => range.endMs > range.startMs)
		.sort((a, b) => a.startMs - b.startMs);

	if (normalizedRanges.length === 0) return recording;

	return {
		...recording,
		samples: recording.samples
			.map((sample) => {
				let pausedBeforeSampleMs = 0;
				for (const range of normalizedRanges) {
					if (sample.timeMs >= range.startMs && sample.timeMs <= range.endMs) {
						return null;
					}
					if (sample.timeMs > range.endMs) {
						pausedBeforeSampleMs += range.endMs - range.startMs;
					}
				}

				return { ...sample, timeMs: Math.max(0, sample.timeMs - pausedBeforeSampleMs) };
			})
			.filter((sample): sample is CursorRecordingSample => Boolean(sample))
			.sort((a, b) => a.timeMs - b.timeMs),
	};
}

/**
 * Moves the start of the telemetry to `startMs`. The pointer is sampled before the first frame
 * is captured, through the whole countdown on macOS. Of that only where it was at the start
 * remains: a click made before the take is not part of it.
 */
export function startCursorTelemetryAt(
	recording: CursorRecordingData,
	startMs: number,
): CursorRecordingData {
	const sorted = [...recording.samples].sort((a, b) => a.timeMs - b.timeMs);
	const first = sorted.findIndex((sample) => sample.timeMs >= startMs);
	const taken = (first < 0 ? [] : sorted.slice(first)).map((sample) => ({
		...sample,
		timeMs: sample.timeMs - startMs,
	}));
	const before = first < 0 ? sorted[sorted.length - 1] : sorted[first - 1];
	if (!before) return { ...recording, samples: taken };
	const { interactionType: _, ...position } = before;
	return { ...recording, samples: [{ ...position, timeMs: 0 }, ...taken] };
}
