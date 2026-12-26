import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { useAudioPeaks } from "@/hooks/useAudioPeaks";
import styles from "./EditTimeline.module.css";
import type { MediaSegment } from "./model";
import type { Viewport } from "./view";

interface Props {
	path: string;
	fileDurationSec: number;
	/** All from this one file. */
	segments: MediaSegment[];
	view: Viewport;
	height: number;
	playsThrough?: boolean;
}

/** One canvas the size of the visible area, so zooming in never grows it. */
export const Waveform = memo(function Waveform({
	path,
	fileDurationSec,
	segments,
	view,
	height,
	playsThrough = false,
}: Props) {
	const peaks = useAudioPeaks(path ? toFileUrl(path) : undefined, fileDurationSec || undefined);
	const ref = useRef<HTMLCanvasElement>(null);
	const loudest = useMemo(() => {
		// Quiet takes still need a readable shape.
		let level = 0.12;
		for (let i = 0; peaks && i < peaks.length; i++) level = Math.max(level, Math.abs(peaks[i]));
		return level;
	}, [peaks]);
	useLayoutEffect(() => {
		const canvas = ref.current;
		const context = canvas?.getContext("2d");
		if (!canvas || !context) return;
		const ratio = window.devicePixelRatio || 1;
		const width = Math.max(1, Math.round(view.width));
		canvas.width = width * ratio;
		canvas.height = height * ratio;
		context.scale(ratio, ratio);
		context.fillStyle = "#8b8f96";
		const middle = height / 2;
		const blocks = peaks ? peaks.length / 2 : 0;
		const perSec = fileDurationSec > 0 ? blocks / fileDurationSec : 0;
		for (const segment of segments) {
			const left = Math.max(0, Math.floor(view.x(segment.start)));
			const right = Math.min(width, Math.ceil(view.x(segment.end)));
			const head = view.axis.at(segment.start);
			// What a cut takes off the start of music is gone with the picture.
			const skipped = playsThrough ? view.axis.ruler(head) - segment.start : 0;
			const sourceAt = (px: number) =>
				playsThrough
					? skipped + view.start + px / view.pxPerSec - head
					: Math.min(segment.end, Math.max(segment.start, view.sec(px))) - segment.start;
			for (let px = left; px < right; px++) {
				const at = sourceAt(px);
				// A pixel over a seam shows the sound before the cut, not all that was removed.
				const next = Math.min(sourceAt(px + 1), at + 2 / view.pxPerSec);
				const from = Math.max(0, Math.floor((segment.sourceStart + at) * perSec));
				const to = Math.min(blocks, Math.max(from + 1, (segment.sourceStart + next) * perSec));
				let level = 0;
				for (let b = from; peaks && b < to; b++)
					level = Math.max(level, Math.abs(peaks[b * 2]), Math.abs(peaks[b * 2 + 1]));
				const half = Math.max(0.5, (level / loudest) ** 0.75 * (middle - 5));
				context.fillRect(px, middle - half, 1, half * 2);
			}
		}
	}, [peaks, loudest, fileDurationSec, segments, view, height, playsThrough]);
	return <canvas ref={ref} className={styles.wave} style={{ height }} aria-hidden />;
});
