import { describe, expect, it } from "vitest";
import {
	type CaptureConfig,
	defaultArea,
	importLegacyAreas,
	parseCaptureConfig,
	resolveCapture,
	savedAreaOn,
} from "./captureConfig";

const laptop = { id: 1, bounds: { width: 1440, height: 900 } };
const external = { id: 2, bounds: { width: 2560, height: 1440 } };
const rect = { x: 100, y: 100, width: 1280, height: 720 };
const config: CaptureConfig = {
	mode: "area",
	displayId: "2",
	areas: { "2": { rect, width: 2560, height: 1440 } },
};

describe("capture config", () => {
	it("restores the region on its display", () => {
		expect(resolveCapture(config, [laptop, external], laptop)).toEqual({
			display: external,
			area: rect,
		});
	});

	it("falls back to the whole primary display when the region's display is gone", () => {
		expect(resolveCapture(config, [laptop], laptop)).toEqual({ display: laptop, area: null });
	});

	it("falls back to the primary display's own region when it has one", () => {
		const both = {
			...config,
			areas: { ...config.areas, "1": { rect: { ...rect, x: 0 }, width: 1440, height: 900 } },
		};
		expect(resolveCapture(both, [laptop], laptop).area).toEqual({ ...rect, x: 0 });
	});

	it("does not bring the region back while the whole screen is chosen", () => {
		const whole = { ...config, mode: "screen" as const };
		expect(resolveCapture(whole, [laptop, external], laptop)).toEqual({
			display: external,
			area: null,
		});
	});

	it("rescales a region whose display changed size, and keeps it on the display", () => {
		expect(savedAreaOn(config, { id: 2, bounds: { width: 1280, height: 720 } })).toEqual({
			x: 50,
			y: 50,
			width: 640,
			height: 360,
		});
		const corner = {
			...config,
			areas: {
				"2": { rect: { x: 2512, y: 1392, width: 48, height: 48 }, width: 2560, height: 1440 },
			},
		};
		expect(savedAreaOn(corner, { id: 2, bounds: { width: 1280, height: 720 } })).toEqual({
			x: 1232,
			y: 672,
			width: 48,
			height: 48,
		});
	});

	it("starts a first region as a centred 16:9", () => {
		expect(defaultArea(laptop)).toEqual({ x: 144, y: 126, width: 1152, height: 648 });
	});

	it("drops what it cannot read and keeps the rest", () => {
		expect(parseCaptureConfig({ mode: "everything" })).toBeNull();
		expect(parseCaptureConfig(null)).toBeNull();
		expect(
			parseCaptureConfig({
				mode: "area",
				displayId: 7,
				areas: { "2": config.areas["2"], "3": { rect: { x: -4 }, width: 10, height: 10 } },
			}),
		).toEqual({ mode: "area", displayId: null, areas: config.areas });
	});

	it("adopts the regions the old picker saved, by display size", () => {
		const start: CaptureConfig = { mode: "screen", displayId: null, areas: {} };
		expect(importLegacyAreas(start, { "2560x1440": rect }, [laptop, external], laptop)).toEqual(
			config,
		);
		expect(importLegacyAreas(start, { "800x600": rect }, [laptop], laptop)).toBe(start);
		expect(
			importLegacyAreas(config, { "2560x1440": { ...rect, x: 7 } }, [external], external),
		).toEqual(config);
	});
});
