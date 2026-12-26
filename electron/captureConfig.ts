import { type Area, isValidArea, MIN_AREA } from "../src/lib/captureArea";

/**
 * What the recorder last recorded, so the next launch starts from it: the kind of source, the
 * display it is on, and the region drawn on each display. A window is remembered apart, as
 * `lastSource` in the same settings file.
 */
export interface CaptureConfig {
	mode: "area" | "window" | "screen";
	displayId: string | null;
	areas: Record<string, SavedArea>;
}

/** A region, with the size of the display it was drawn on: resolutions change. */
export interface SavedArea {
	rect: Area;
	width: number;
	height: number;
}

export interface CaptureDisplay {
	id: number;
	bounds: { width: number; height: number };
}

export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = { mode: "screen", displayId: null, areas: {} };

export function parseCaptureConfig(value: unknown): CaptureConfig | null {
	if (!value || typeof value !== "object") return null;
	const { mode, displayId, areas } = value as Record<string, unknown>;
	if (mode !== "area" && mode !== "window" && mode !== "screen") return null;
	const saved: Record<string, SavedArea> = {};
	for (const [id, entry] of Object.entries(areas && typeof areas === "object" ? areas : {})) {
		if (isSavedArea(entry)) saved[id] = entry;
	}
	return { mode, displayId: typeof displayId === "string" ? displayId : null, areas: saved };
}

function isSavedArea(value: unknown): value is SavedArea {
	const entry = value as SavedArea | null;
	return (
		!!entry?.rect &&
		Number.isInteger(entry.width) &&
		Number.isInteger(entry.height) &&
		isValidArea(entry.rect, entry)
	);
}

/** The region drawn on this display, rescaled when its size has changed since. */
export function savedAreaOn(config: CaptureConfig, display: CaptureDisplay): Area | null {
	const saved = config.areas[String(display.id)];
	if (!saved) return null;
	const { width, height } = display.bounds;
	if (saved.width === width && saved.height === height) return saved.rect;
	const scaleX = width / saved.width;
	const scaleY = height / saved.height;
	const w = Math.min(width, Math.max(MIN_AREA, Math.round(saved.rect.width * scaleX)));
	const h = Math.min(height, Math.max(MIN_AREA, Math.round(saved.rect.height * scaleY)));
	const rect = {
		x: Math.min(width - w, Math.round(saved.rect.x * scaleX)),
		y: Math.min(height - h, Math.round(saved.rect.y * scaleY)),
		width: w,
		height: h,
	};
	return isValidArea(rect, display.bounds) ? rect : null;
}

/** Where a region starts on a display that has none yet: 16:9, centred. */
export function defaultArea(display: CaptureDisplay): Area {
	const { width, height } = display.bounds;
	const w = Math.round(Math.min(width * 0.8, (height * 0.8 * 16) / 9));
	const h = Math.round((w * 9) / 16);
	return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), width: w, height: h };
}

/**
 * The remembered region or screen on the displays connected now. A display that is gone gives
 * way to the primary one, with its own region if it has one and whole otherwise.
 */
export function resolveCapture<T extends CaptureDisplay>(
	config: CaptureConfig,
	displays: readonly T[],
	primary: T,
): { display: T; area: Area | null } {
	const display =
		displays.find((candidate) => String(candidate.id) === config.displayId) ?? primary;
	return { display, area: config.mode === "area" ? savedAreaOn(config, display) : null };
}

/**
 * Regions the picker kept in the renderer's localStorage before the main process owned them,
 * keyed by display size ("1440x900"). Only the displays that have no region yet take one.
 */
export function importLegacyAreas(
	config: CaptureConfig,
	legacy: Record<string, unknown>,
	displays: readonly CaptureDisplay[],
	primary: CaptureDisplay,
): CaptureConfig {
	const areas = { ...config.areas };
	for (const { id, bounds } of displays) {
		const rect = legacy[`${bounds.width}x${bounds.height}`] as Area | undefined;
		if (areas[String(id)] || !rect || !isValidArea(rect, bounds)) continue;
		areas[String(id)] = { rect, width: bounds.width, height: bounds.height };
	}
	const adopted =
		displays.find(({ id }) => id === primary.id && areas[String(id)]) ??
		displays.find(({ id }) => areas[String(id)]);
	return adopted ? { mode: "area", displayId: String(adopted.id), areas } : config;
}
