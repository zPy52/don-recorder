/**
 * Geometry for the HUD overlay. Measure the bar and visible content, and cap them
 * against the screen, not `window.innerWidth` or `window.innerHeight`. Measuring
 * viewport-sized content here creates a loop: resizing reflows the content,
 * ResizeObserver fires again, and the bar flickers or jumps.
 *
 * Windows and macOS reserve panel space up front. On X11 the window fits the
 * visible stack and re-anchors after resizing. The compact Wayland window
 * keeps settings, menus, and notifications outside the bar.
 */

/** Gap between the window's bottom edge and the bar's bottom edge. */
export const HUD_BAR_BOTTOM = 20;
/** Hard minimum breathing room on every edge, so drop shadows aren't clipped. */
export const HUD_EDGE_SLACK = 24;
/** Vertical gap between the bar and the popover stack floating above it. */
export const HUD_POPOVER_GAP = 8;
/** Gap between stacked floating elements (popover, notices). */
export const HUD_STACK_GAP = 10;
/** Width of the notices, the widest thing that floats above the bar. */
export const HUD_STACK_WIDTH = 360;
/**
 * Scroll cap for the menu, the tallest thing that floats above the bar. Windows and macOS
 * reserve this height, so opening it resizes nothing and the bar does not jump. X11 only fits
 * its height while it is open.
 */
export const HUD_MENU_MAX_HEIGHT = 420;
export const HUD_MENU_MIN_HEIGHT = 200;
/**
 * Slack granted *beyond* what is strictly required, on each axis. This is pure
 * hysteresis: the bar can grow by this much (recording controls appearing, a
 * longer window name) before the window has to resize at all, which is what
 * keeps the common interactions completely free of native window churn.
 */
export const HUD_GROWTH_RESERVE = 120;
/**
 * Growth reserve for a platform. Windows and macOS can make the overhang
 * click-through; X11 and the compact Wayland window would intercept clicks there.
 * Linux therefore takes a discrete resize when the bar grows past its current size.
 */
export function hudGrowthReserve(platform: string): number {
	return platform === "linux" ? 0 : HUD_GROWTH_RESERVE;
}
/** Floor shared with the native HUD's minimum width. */
export const HUD_MIN_WINDOW_WIDTH = 120;
/**
 * Room left for desktop panels the platform never reported: GNOME's 32px top bar plus a
 * bottom dock at Ubuntu's largest icon size, with some to spare.
 */
export const HUD_UNREPORTED_PANELS_ALLOWANCE = 128;

/**
 * The height the HUD budgets its window against: the work area, as the platform reports it.
 *
 * Wayland reports none. No protocol tells a client where the shell's panels are, so
 * Chromium's `screen.availHeight` there is the display's full height, even on a GNOME
 * desktop whose top bar and dock take part of it. Budgeted below the display's height, the
 * window fits under them and can be dragged fully on screen.
 *
 * Linux only, and only when nothing was reported: on X11 the panels are in `availHeight`
 * already, and on Windows a full-height work area is an auto-hidden taskbar.
 */
export function computeHudAvailableHeight(
	screen: { availHeight: number; height: number },
	platform: string,
): number {
	if (platform === "linux" && screen.availHeight >= screen.height) {
		return Math.max(0, screen.availHeight - HUD_UNREPORTED_PANELS_ALLOWANCE);
	}
	return screen.availHeight;
}

export interface HudSize {
	width: number;
	height: number;
}

export interface HudSizeInput {
	barWidth: number;
	barHeight: number;
	/** 0 when no notice is on screen. */
	noticeHeight: number;
	/** Work-area height of the display, NOT the window height. */
	availableHeight: number;
	/** Room reserved above the bar: the tallest surface that can float there. */
	stackMaxHeight: number;
	/**
	 * Measured height of the stack open above the bar right now, the gap to the bar
	 * included. When set it replaces `stackMaxHeight` and `noticeHeight`: the window
	 * hugs what is visible instead of reserving the tallest panel. Linux does this
	 * because its HUD is not click-through, so an empty reserve intercepts desktop
	 * clicks; the window has to shrink again when a panel closes.
	 */
	openStackHeight?: number;
	/** Height of the toast stack on screen, 0 when none. */
	toastsHeight?: number;
	/** Only relevant when panels and tooltips are not inside the HUD window. */
	compactStackWidth?: number;
	/** Slack to grant on each axis; defaults to `HUD_GROWTH_RESERVE`. */
	growthReserve?: number;
}

/** How tall the menu may be: on a short screen it gives way rather than leave the display. */
export function computeHudMenuMaxHeight(barHeight: number, availableHeight: number): number {
	const room = availableHeight - HUD_BAR_BOTTOM - barHeight - HUD_POPOVER_GAP - HUD_EDGE_SLACK * 2;
	return Math.round(Math.min(HUD_MENU_MAX_HEIGHT, Math.max(HUD_MENU_MIN_HEIGHT, room)));
}

/**
 * `required` is the smallest window that shows everything without clipping;
 * `granted` is what we actually ask for. The gap between them is the hysteresis
 * that stops small content changes from resizing the window.
 */
export function computeHudWindowSize(input: HudSizeInput): {
	required: HudSize;
	granted: HudSize;
} {
	const stackWidth = Math.max(
		Math.ceil(input.barWidth),
		input.compactStackWidth ?? HUD_STACK_WIDTH,
	);
	const requiredWidth = Math.max(HUD_MIN_WINDOW_WIDTH, Math.ceil(stackWidth) + HUD_EDGE_SLACK * 2);

	const noticeBlock = input.noticeHeight > 0 ? HUD_STACK_GAP + Math.ceil(input.noticeHeight) : 0;
	// Toasts float above the whole stack, so they need room whenever one is on
	// screen — on Linux with no growth reserve that room has to be asked for
	// explicitly or the window cuts the toast off.
	const toastBlock =
		input.toastsHeight && input.toastsHeight > 0
			? HUD_STACK_GAP + Math.ceil(input.toastsHeight)
			: 0;
	// `openStackHeight` already contains the gap to the bar and any notice, so it
	// stands in for both the reserve and the notice block on its own.
	const stackBlock =
		input.openStackHeight !== undefined
			? Math.max(0, Math.ceil(input.openStackHeight))
			: HUD_POPOVER_GAP + Math.ceil(input.stackMaxHeight) + noticeBlock;
	const rawHeight =
		HUD_BAR_BOTTOM + Math.ceil(input.barHeight) + stackBlock + toastBlock + HUD_EDGE_SLACK;

	// The main process clamps the whole window to the work area on Linux, so clamp here too:
	// otherwise the caller would record an allocation the window never actually
	// got, then skip a resize it genuinely needs later on.
	const ceiling = input.availableHeight > 0 ? input.availableHeight : Number.POSITIVE_INFINITY;
	const requiredHeight = Math.min(rawHeight, ceiling);
	const reserve = input.growthReserve ?? HUD_GROWTH_RESERVE;

	return {
		required: { width: requiredWidth, height: requiredHeight },
		granted: {
			width: requiredWidth + reserve * 2,
			height: Math.min(rawHeight + reserve, ceiling),
		},
	};
}

/** Sonner's toast width (its TOAST_WIDTH), which a centred toast takes whatever it says. */
export const HUD_TOAST_WIDTH = 356;
/** How far sonner lifts each toast behind the front one in its collapsed stack (its GAP). */
export const HUD_TOAST_LIFT = 14;
/** How many toasts sonner shows at once (its VISIBLE_TOASTS_AMOUNT). */
export const HUD_TOAST_VISIBLE = 3;

/**
 * Where the HUD's toasts sit: their bottom edge this far above the window's bottom edge,
 * which is above the whole stack (the bar and anything open over it).
 *
 * Sonner's default corner of the window is where the bar is, so a toast covered Record,
 * Pause and Stop, and since sonner holds a toast while the pointer is over it, it stayed as
 * long as the user was reaching for the controls under it (#1149). Above the stack is the
 * reserve the window keeps for floating surfaces anyway.
 */
export function computeHudToastBottom(stackHeight: number): number {
	return HUD_BAR_BOTTOM + Math.ceil(stackHeight) + HUD_STACK_GAP;
}

/**
 * Height of sonner's collapsed stack: the front toast, plus one lift per toast behind it.
 * Zero when nothing is up, or before sonner has measured the front toast.
 */
export function computeHudToastsHeight(frontHeight: number, count: number): number {
	if (count <= 0 || !(frontHeight > 0)) return 0;
	return Math.ceil(frontHeight) + (Math.min(count, HUD_TOAST_VISIBLE) - 1) * HUD_TOAST_LIFT;
}

/**
 * The stack plus the toasts floating above it: what has to stay on screen. Both are centred
 * on the window, so only the width and the height grow.
 */
export function addHudToastsToStack(stack: HudSize, toastsHeight: number): HudSize {
	if (toastsHeight <= 0) return stack;
	return {
		width: Math.max(stack.width, HUD_TOAST_WIDTH),
		height: stack.height + HUD_STACK_GAP + Math.ceil(toastsHeight),
	};
}
