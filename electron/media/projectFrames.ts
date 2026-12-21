import {
	programmeDurationSec,
	projectRawTimelineSecToPlayback,
	readSpeedRegions,
} from "../../src/lib/ai-edition/document/timeline";
import type { AxcutDocument } from "../../src/lib/ai-edition/schema";

/** The same default grid for headless exports, Don Recorder frame and MCP frame previews. */
export const EXPORT_FPS = 60;

/** Project ruler seconds through cuts and playback speed to the exported movie clock. */
export function programmeSecOf(document: AxcutDocument, rulerSec: number): number {
	return projectRawTimelineSecToPlayback(
		document.timeline.clips,
		document.timeline.trimRanges,
		rulerSec,
		readSpeedRegions(document),
	);
}

export function projectFrameIndices(document: AxcutDocument, times: number[], fps = EXPORT_FPS) {
	// At an exact clip boundary choose the incoming frame. The very end has no
	// incoming frame, so clamp on the output grid, after speed and trim mapping.
	const last = Math.max(0, Math.ceil(programmeDurationSec(document) * fps - 1e-6) - 1);
	return times.map((sec) => Math.min(Math.floor(programmeSecOf(document, sec) * fps + 1e-6), last));
}
