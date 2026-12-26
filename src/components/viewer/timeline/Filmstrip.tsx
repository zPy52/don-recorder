import { memo, useEffect, useRef } from "react";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import styles from "./EditTimeline.module.css";
import type { MediaSegment } from "./model";
import { inView, type Viewport } from "./view";

const FRAME_PX = 60;
const MAX_KEPT = 400;
const kept = new Map<string, ImageBitmap | null>();

/** WebM recordings here have no seek index, so one frame can mean reading gigabytes. */
export function canPreview(path: string) {
	return /\.(mp4|mov|m4v)$/i.test(path);
}

/** Decode `times` one after another from a single muted element, then let go of the file. */
async function decode(path: string, times: number[], aborted: () => boolean, onFrame: () => void) {
	const video = document.createElement("video");
	video.muted = true;
	video.preload = "metadata";
	const settled = (event: string) =>
		new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => resolve(false), 4000);
			const done = (ok: boolean) => {
				clearTimeout(timer);
				resolve(ok);
			};
			video.addEventListener(event, () => done(true), { once: true });
			video.addEventListener("error", () => done(false), { once: true });
		});
	try {
		const loaded = settled("loadedmetadata");
		video.src = toFileUrl(path);
		if (!(await loaded)) return;
		for (const time of times) {
			if (aborted()) return;
			const seeked = settled("seeked");
			video.currentTime = time;
			const ok = await seeked;
			const frame = ok
				? await createImageBitmap(video, { resizeWidth: 120, resizeQuality: "medium" }).catch(
						() => null,
					)
				: null;
			if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value ?? "");
			kept.set(path + "@" + time, frame);
			onFrame();
		}
	} finally {
		video.removeAttribute("src");
		video.load();
	}
}

interface Props {
	path: string;
	segments: MediaSegment[];
	view: Viewport;
	height: number;
	/** Leave the decoder to the preview while it plays. */
	playing: boolean;
}

export const Filmstrip = memo(function Filmstrip({ path, segments, view, height, playing }: Props) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const canvas = ref.current;
		const context = canvas?.getContext("2d");
		if (!canvas || !context || !canPreview(path)) return;
		// Powers of two on the axis, so zooming in keeps half of the frames it already has.
		const step = 2 ** Math.ceil(Math.log2((FRAME_PX * 2) / view.pxPerSec));
		const frames: { left: number; right: number; time: number }[] = [];
		for (let n = Math.floor(view.start / step); n * step < view.end; n++) {
			const from = view.axis.ruler(n * step);
			const until = view.axis.ruler((n + 1) * step);
			for (const { start, end, sourceStart } of inView(segments, view)) {
				if (end <= from || start >= until) continue;
				const at = Math.max(from, start);
				frames.push({
					left: view.x(at),
					right: view.x(Math.min(until, end)),
					// Tenths, so the same frame is found again.
					time: Math.max(0, Math.round((at - start + sourceStart) * 10) / 10),
				});
			}
		}
		const paint = () => {
			const ratio = window.devicePixelRatio || 1;
			canvas.width = view.width * ratio;
			canvas.height = height * ratio;
			context.scale(ratio, ratio);
			for (const { left, right, time } of frames) {
				const frame = kept.get(path + "@" + time);
				if (!frame) continue;
				const width = (height * frame.width) / frame.height;
				context.save();
				context.beginPath();
				context.rect(left, 0, right - left, height);
				context.clip();
				// One frame stands for its whole stretch, so repeat it instead of leaving a gap.
				for (let x = left; x < right; x += width) context.drawImage(frame, x, 0, width, height);
				context.restore();
			}
		};
		paint();
		const missing = [...new Set(frames.map((f) => f.time))].filter(
			(t) => !kept.has(path + "@" + t),
		);
		if (playing || !missing.length) return;
		let stopped = false;
		const timer = window.setTimeout(
			() =>
				void decode(
					path,
					missing,
					() => stopped,
					() => !stopped && paint(),
				),
			300,
		);
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [path, segments, view, height, playing]);
	return <canvas ref={ref} className={styles.film} style={{ height }} aria-hidden />;
});
