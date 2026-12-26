import { describe, expect, it } from "vitest";
import {
	addHudToastsToStack,
	computeHudAvailableHeight,
	computeHudMenuMaxHeight,
	computeHudToastBottom,
	computeHudToastsHeight,
	computeHudWindowSize,
	HUD_BAR_BOTTOM,
	HUD_EDGE_SLACK,
	HUD_GROWTH_RESERVE,
	HUD_MENU_MAX_HEIGHT,
	HUD_MENU_MIN_HEIGHT,
	HUD_POPOVER_GAP,
	HUD_STACK_GAP,
	HUD_STACK_WIDTH,
	HUD_TOAST_LIFT,
	HUD_TOAST_VISIBLE,
	HUD_TOAST_WIDTH,
	HUD_UNREPORTED_PANELS_ALLOWANCE,
	hudGrowthReserve,
} from "./hudGeometry";

const SCREEN = 1080;

function size(barWidth: number, barHeight: number, noticeHeight = 0, availableHeight = SCREEN) {
	return computeHudWindowSize({
		barWidth,
		barHeight,
		noticeHeight,
		availableHeight,
		stackMaxHeight: computeHudMenuMaxHeight(barHeight, availableHeight),
	});
}

describe("hudGrowthReserve", () => {
	it("keeps the hysteresis on the platforms whose HUD is click-through", () => {
		expect(hudGrowthReserve("darwin")).toBe(HUD_GROWTH_RESERVE);
		expect(hudGrowthReserve("win32")).toBe(HUD_GROWTH_RESERVE);
	});

	it("is zero on Linux, where reserve outside the content is a dead zone", () => {
		// The Linux HUD is not click-through, so a transparent margin larger than the
		// bar and its popover eats desktop clicks around the bar.
		expect(hudGrowthReserve("linux")).toBe(0);
	});
});

describe("computeHudWindowSize", () => {
	it("grants the growth reserve on each axis by default", () => {
		const { required, granted } = size(520, 48);
		expect(granted.width).toBe(required.width + HUD_GROWTH_RESERVE * 2);
		expect(granted.height).toBe(required.height + HUD_GROWTH_RESERVE);
	});

	it("hugs the required size when the reserve is zero", () => {
		const { required, granted } = computeHudWindowSize({
			barWidth: 520,
			barHeight: 48,
			noticeHeight: 0,
			availableHeight: SCREEN,
			stackMaxHeight: HUD_MENU_MAX_HEIGHT,
			growthReserve: 0,
		});
		expect(granted).toEqual(required);
	});

	it("counts a visible toast in the window height", () => {
		const base = size(520, 48);
		const withToast = computeHudWindowSize({
			barWidth: 520,
			barHeight: 48,
			noticeHeight: 0,
			availableHeight: SCREEN,
			stackMaxHeight: HUD_MENU_MAX_HEIGHT,
			toastsHeight: 64,
		});
		// A toast floats above the whole stack, so it needs its own room above the
		// reserve — on Linux, with no growth reserve, nothing else would cover it.
		expect(withToast.required.height - base.required.height).toBe(HUD_STACK_GAP + 64);
		expect(withToast.granted.height - base.granted.height).toBe(HUD_STACK_GAP + 64);
	});

	it("hugs the measured open stack instead of the reserved maximum", () => {
		const { required } = computeHudWindowSize({
			barWidth: 400,
			barHeight: 56,
			noticeHeight: 0,
			availableHeight: SCREEN,
			stackMaxHeight: HUD_MENU_MAX_HEIGHT,
			openStackHeight: 308,
			growthReserve: 0,
		});
		// No popover gap or panel reserve of its own: the measured height already
		// includes the gap to the bar.
		expect(required.height).toBe(HUD_BAR_BOTTOM + 56 + 308 + HUD_EDGE_SLACK);
	});

	it("does not count a notice twice when the open stack is measured", () => {
		const input = {
			barWidth: 400,
			barHeight: 56,
			availableHeight: SCREEN,
			stackMaxHeight: HUD_MENU_MAX_HEIGHT,
			openStackHeight: 56,
		};
		const withoutNotice = computeHudWindowSize({ ...input, noticeHeight: 0 });
		const withNotice = computeHudWindowSize({ ...input, noticeHeight: 200 });
		// The measured stack already contains the notice; adding noticeHeight as well
		// would reserve it a second time.
		expect(withNotice.required.height).toBe(withoutNotice.required.height);
	});

	it("reserves the menu's full height whether or not it is open", () => {
		// Growing the window as the menu opens would shift the bottom-anchored content, which
		// shows up as judder.
		const { required } = size(520, 48);
		expect(required.height).toBeGreaterThanOrEqual(
			HUD_BAR_BOTTOM + 48 + HUD_POPOVER_GAP + HUD_MENU_MAX_HEIGHT,
		);
	});

	it("reserves room for the widest floating panel even when the bar is narrow", () => {
		const { required } = size(48, 520);
		expect(required.width).toBeGreaterThanOrEqual(HUD_STACK_WIDTH + HUD_EDGE_SLACK * 2);
	});

	it("absorbs bar growth without needing a bigger window", () => {
		// A window's name makes the bar wider. That must fit in
		// the already-granted window, otherwise every record start is a resize.
		const idle = size(520, 48);
		const recording = size(640, 48);
		expect(recording.required.width).toBeLessThanOrEqual(idle.granted.width);
		expect(recording.required.height).toBeLessThanOrEqual(idle.granted.height);
	});

	it("grows for a notice and shrinks back once it is gone", () => {
		const withNotice = size(520, 48, 140);
		const without = size(520, 48, 0);
		expect(withNotice.required.height).toBeGreaterThan(without.required.height);
	});

	it("never asks for more height than the display's work area", () => {
		const shortScreen = 700;
		const { required, granted } = size(48, 560, 0, shortScreen);
		expect(required.height).toBeLessThanOrEqual(shortScreen);
		expect(granted.height).toBeLessThanOrEqual(shortScreen);
	});
});

describe("computeHudAvailableHeight", () => {
	// GNOME 46 Wayland, 1920x1080 at 100 %: the vertical tray's window came out 1080 tall, the
	// budget's ceiling, so Chromium's availHeight was the whole display, top bar and dock included.
	const WAYLAND_1080P = { height: 1080, availHeight: 1080 };

	it("leaves room for the panels a Wayland session never reports", () => {
		expect(computeHudAvailableHeight(WAYLAND_1080P, "linux")).toBe(
			1080 - HUD_UNREPORTED_PANELS_ALLOWANCE,
		);
	});

	it("trusts a work area the platform did report", () => {
		// X11 publishes the panels (_NET_WORKAREA), so availHeight already leaves them out.
		expect(computeHudAvailableHeight({ height: 1080, availHeight: 1048 }, "linux")).toBe(1048);
		// A full-height work area on Windows is an auto-hidden taskbar, and macOS reports the
		// menu bar and the Dock: neither is touched.
		expect(computeHudAvailableHeight({ height: 1080, availHeight: 1080 }, "win32")).toBe(1080);
		expect(computeHudAvailableHeight({ height: 1080, availHeight: 1055 }, "darwin")).toBe(1055);
	});

	it("leaves the bar's window as it was", () => {
		const budget = computeHudAvailableHeight(WAYLAND_1080P, "linux");
		expect(size(528, 54, 0, budget)).toEqual(size(528, 54, 0, WAYLAND_1080P.availHeight));
	});
});

describe("computeHudMenuMaxHeight", () => {
	it("is the design height where there is room, less on a short screen, never useless", () => {
		expect(computeHudMenuMaxHeight(44, SCREEN)).toBe(HUD_MENU_MAX_HEIGHT);
		expect(computeHudMenuMaxHeight(44, 480)).toBeLessThan(HUD_MENU_MAX_HEIGHT);
		expect(computeHudMenuMaxHeight(44, 100)).toBe(HUD_MENU_MIN_HEIGHT);
	});
});

describe("HUD toasts", () => {
	it("sit above the whole stack, not in the corner where the bar is (#1149)", () => {
		// The bar alone, then the bar with a popover open over it.
		expect(computeHudToastBottom(56)).toBe(HUD_BAR_BOTTOM + 56 + HUD_STACK_GAP);
		expect(computeHudToastBottom(56 + HUD_POPOVER_GAP + 300)).toBe(
			HUD_BAR_BOTTOM + 56 + HUD_POPOVER_GAP + 300 + HUD_STACK_GAP,
		);
		// A vertical bar is tall: the toasts clear all of it.
		expect(computeHudToastBottom(480.4)).toBe(HUD_BAR_BOTTOM + 481 + HUD_STACK_GAP);
	});

	it("take the front toast's height plus one lift per toast behind it, up to sonner's three", () => {
		expect(computeHudToastsHeight(0, 0)).toBe(0);
		expect(computeHudToastsHeight(64, 0)).toBe(0);
		// Not measured by sonner yet.
		expect(computeHudToastsHeight(0, 2)).toBe(0);
		expect(computeHudToastsHeight(Number.NaN, 2)).toBe(0);
		expect(computeHudToastsHeight(63.5, 1)).toBe(64);
		expect(computeHudToastsHeight(64, 2)).toBe(64 + HUD_TOAST_LIFT);
		expect(computeHudToastsHeight(64, 7)).toBe(64 + (HUD_TOAST_VISIBLE - 1) * HUD_TOAST_LIFT);
	});

	it("count in the rect kept on screen, as wide as a toast over a narrow vertical bar", () => {
		expect(addHudToastsToStack({ width: 48, height: 480 }, 0)).toEqual({ width: 48, height: 480 });
		expect(addHudToastsToStack({ width: 48, height: 480 }, 64)).toEqual({
			width: HUD_TOAST_WIDTH,
			height: 480 + HUD_STACK_GAP + 64,
		});
		expect(addHudToastsToStack({ width: 600, height: 56 }, 64)).toEqual({
			width: 600,
			height: 56 + HUD_STACK_GAP + 64,
		});
	});
});
