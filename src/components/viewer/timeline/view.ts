import type { OutputClock } from "./model";

export interface Range {
	start: number;
	end: number;
}

/** What the horizontal axis counts. Items keep their ruler seconds on either one. */
export interface Axis {
	durationSec: number;
	at(rulerSec: number): number;
	ruler(axisSec: number): number;
}

/** The recording as it was made: a cut takes up its own length. */
export function rawAxis(durationSec: number): Axis {
	const inside = (sec: number) => Math.max(0, Math.min(durationSec, sec));
	return { durationSec, at: inside, ruler: inside };
}

/** The finished video: a cut has no length, and speed is applied. */
export function foldedAxis(clock: OutputClock): Axis {
	const { durationSec } = clock;
	const inside = (sec: number) => Math.max(0, Math.min(durationSec, sec));
	return {
		durationSec,
		at: (sec) => inside(clock.toOutput(sec)),
		ruler: (sec) => clock.toRuler(inside(sec)),
	};
}

/** The visible stretch of the axis. */
export interface Viewport {
	/** Axis seconds. */
	start: number;
	end: number;
	/** The same edges in ruler seconds. */
	from: number;
	until: number;
	width: number;
	pxPerSec: number;
	axis: Axis;
	/** Pixels from the left edge of the visible area. */
	x(rulerSec: number): number;
	/** The ruler second under a pixel. */
	sec(x: number): number;
}

const MIN_SPAN_SEC = 1;

export function viewport(range: Range | null, axis: Axis, width: number): Viewport {
	const total = Math.max(axis.durationSec, 0.001);
	const { start, end } =
		range && range.end - range.start < total ? clampRange(range, total) : { start: 0, end: total };
	const pxPerSec = width / (end - start);
	return {
		start,
		end,
		from: axis.ruler(start),
		until: axis.ruler(end),
		width,
		pxPerSec,
		axis,
		x: (sec) => (axis.at(sec) - start) * pxPerSec,
		sec: (x) => axis.ruler(start + x / pxPerSec),
	};
}

/** Zoom by `factor` keeping `at` under the pointer. Null means the whole take. */
export function zoomRange(
	{ start, end }: Range,
	durationSec: number,
	at: number,
	factor: number,
): Range | null {
	const span = Math.max(Math.min(MIN_SPAN_SEC, durationSec), (end - start) * factor);
	if (span >= durationSec) return null;
	const share = (at - start) / (end - start);
	return clampRange({ start: at - share * span, end: at + (1 - share) * span }, durationSec);
}

export function clampRange({ start, end }: Range, durationSec: number): Range {
	const from = Math.max(0, Math.min(start, durationSec - (end - start)));
	return { start: from, end: from + end - start };
}

/** Items on screen. One that a cut removed whole has no place on the folded axis. */
export function inView<T extends Range>(items: T[], { from, until, axis }: Viewport): T[] {
	return items.filter(
		({ start, end }) => end >= from && start <= until && axis.at(end) - axis.at(start) > 1e-4,
	);
}

/** Pixel box of an item. Anything off either side is trimmed, so its label stays in sight. */
export function box({ start, end }: Range, view: Viewport, minWidth = 2) {
	const left = Math.max(-4, view.x(start));
	const right = Math.min(view.width + 4, view.x(end));
	return { left, width: Math.max(minWidth, right - left) };
}

const SEAM_PX = 4;
const SEAM_HIT_PX = 9;

/**
 * Where folded cuts are drawn. Each keeps to a third of the room around it, so the material
 * between two cuts stays visible however many there are.
 */
export function seams<T extends Range>(cuts: T[], view: Viewport) {
	const { axis, from, until, width } = view;
	const near = cuts.filter((cut) => cut.end >= from && cut.start <= until);
	const xs = near.map((cut) => view.x(cut.start));
	return near.map((cut, i) => {
		const room = Math.min(xs[i] - (xs[i - 1] ?? -99), (xs[i + 1] ?? width + 99) - xs[i]);
		const gap = Math.max(1, Math.min(SEAM_PX, room / 3));
		const hit = Math.max(gap, Math.min(SEAM_HIT_PX, room));
		// A cut at either end of the take has nothing on its other side.
		const at = axis.at(cut.start);
		const middle = at <= 0 ? gap / 2 : at >= axis.durationSec ? width - gap / 2 : xs[i];
		return { cut, left: middle - hit / 2, hit, gap };
	});
}
