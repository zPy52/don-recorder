export type Area = { x: number; y: number; width: number; height: number };
export const MIN_AREA = 48;
export function isValidArea(area: Area, display: Pick<Area, "width" | "height">) {
	return (
		[area.x, area.y, area.width, area.height].every(Number.isInteger) &&
		area.x >= 0 &&
		area.y >= 0 &&
		area.width >= MIN_AREA &&
		area.height >= MIN_AREA &&
		area.x + area.width <= display.width &&
		area.y + area.height <= display.height
	);
}
const clamp = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(v, max)));

/** A pointer can cross the edge while it has pointer capture. Clamp both
 * endpoints and snap fractional Retina coordinates to display points. */
export function drawArea(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	w: number,
	h: number,
): Area | null {
	const x = clamp(Math.min(x1, x2), 0, w);
	const y = clamp(Math.min(y1, y2), 0, h);
	const rect = {
		x,
		y,
		width: clamp(Math.max(x1, x2), 0, w) - x,
		height: clamp(Math.max(y1, y2), 0, h) - y,
	};
	return isValidArea(rect, { width: w, height: h }) ? rect : null;
}

export function dragArea(
	base: Area,
	handle: string,
	dx: number,
	dy: number,
	w: number,
	h: number,
): Area {
	if (handle === "move")
		return {
			...base,
			x: clamp(base.x + dx, 0, w - base.width),
			y: clamp(base.y + dy, 0, h - base.height),
		};
	const right = base.x + base.width,
		bottom = base.y + base.height;
	const x = handle.includes("w") ? clamp(base.x + dx, 0, right - MIN_AREA) : base.x;
	const y = handle.includes("n") ? clamp(base.y + dy, 0, bottom - MIN_AREA) : base.y;
	return {
		x,
		y,
		width: (handle.includes("e") ? clamp(right + dx, x + MIN_AREA, w) : right) - x,
		height: (handle.includes("s") ? clamp(bottom + dy, y + MIN_AREA, h) : bottom) - y,
	};
}

/** What the capture frame draws on one display. `area` is relative to that display. */
export interface CaptureFrameState {
	kind: "area" | "screen" | "window";
	/** Null while editing on a display that has no region yet. */
	area: Area | null;
	/** Quiet: one of the app's own windows is in front, so nothing outside is darkened. */
	tone: "idle" | "quiet" | "recording" | "paused";
	/** The region can be drawn, moved and resized. */
	editing: boolean;
}
