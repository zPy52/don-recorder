import {
	type MutableRefObject,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { getPlatform } from "@/utils/platformUtils";
import {
	addHudToastsToStack,
	computeHudAvailableHeight,
	computeHudMenuMaxHeight,
	computeHudToastBottom,
	computeHudToastsHeight,
	computeHudWindowSize,
	HUD_BAR_BOTTOM,
	HUD_POPOVER_GAP,
	HUD_STACK_GAP,
	hudGrowthReserve,
} from "./hudGeometry";

// Used only when the renderer can't see a real display (tests, headless).
const FALLBACK_SCREEN_HEIGHT = 1080;

/**
 * Work-area height of the display. Deliberately NOT `window.innerHeight`: the overlay window's
 * own height is what this feeds back into, and reading it here closes a resize feedback loop.
 */
function getAvailableScreenHeight(): number {
	const available = window.screen ? computeHudAvailableHeight(window.screen, getPlatform()) : 0;
	return available > 0 ? available : FALLBACK_SCREEN_HEIGHT;
}

type Rect = { x: number; y: number; width: number; height: number };

/**
 * The recorder bar's window: a transparent overlay larger than the bar. This owns the three
 * things that makes necessary: its size, when it takes the mouse, and dragging it.
 *
 * Sizing. Only the bar and the notices are measured on macOS and Windows; everything that
 * floats above has a capped height whose room is reserved from the first frame, so opening the
 * menu costs no native resize and the bar does not jump. Linux cannot make the reserve
 * click-through, so there the window follows the visible stack.
 */
export function useHudWindow({
	isCompactHud,
	menuOpen,
}: {
	isCompactHud: boolean;
	menuOpen: boolean;
}) {
	const anchorRef = useRef<HTMLDivElement | null>(null);
	const barRef = useRef<HTMLDivElement | null>(null);
	const noticesRef = useRef<HTMLDivElement | null>(null);
	const toasterRef = useRef<HTMLDivElement | null>(null);
	const toastsHeight = useRef(0);
	const [toastBottom, setToastBottom] = useState(() => computeHudToastBottom(0));
	const allocated = useRef({ width: 0, height: 0 });
	// Last stack rect sent to the main process, so an unchanged measurement costs no IPC.
	const lastContent = useRef<Rect | null>(null);
	const dragging = useRef(false);

	useLayoutEffect(() => {
		const style = anchorRef.current?.style;
		style?.setProperty("--hud-bar-bottom", `${HUD_BAR_BOTTOM}px`);
		style?.setProperty("--hud-popover-gap", `${HUD_POPOVER_GAP}px`);
		style?.setProperty("--hud-stack-gap", `${HUD_STACK_GAP}px`);
	}, []);

	const measure = useCallback(() => {
		const bar = barRef.current?.getBoundingClientRect();
		const anchor = anchorRef.current;
		// Mid-drag a resize would fight the position the drag applies frame by frame.
		if (!bar || !anchor || dragging.current || !window.electronAPI?.setHudOverlaySize) return;

		const availableHeight = getAvailableScreenHeight();
		const menuMaxHeight = computeHudMenuMaxHeight(bar.height, availableHeight);
		anchor.style.setProperty("--hud-menu-max-h", `${menuMaxHeight}px`);

		// After the cap: the anchor is the bar plus whatever is open above it.
		const stack = anchor.getBoundingClientRect();
		const stackHeight = stack.height || bar.height;
		const isLinux = getPlatform() === "linux";
		const growthReserve = hudGrowthReserve(getPlatform());
		const { required, granted } = computeHudWindowSize({
			barWidth: bar.width,
			barHeight: bar.height,
			// On Linux the measured stack already contains any notice.
			noticeHeight: isLinux ? 0 : (noticesRef.current?.getBoundingClientRect().height ?? 0),
			availableHeight,
			stackMaxHeight: menuMaxHeight,
			openStackHeight: isLinux ? stackHeight - bar.height : undefined,
			toastsHeight: toastsHeight.current,
			compactStackWidth: isCompactHud ? bar.width : undefined,
			growthReserve,
		});

		// Grow the moment the content stops fitting; shrink only once it is a whole reserve
		// smaller, so the bar changes between idle and recording without a native resize.
		const size = allocated.current;
		const needsResize =
			required.width > size.width ||
			required.height > size.height ||
			granted.width + growthReserve < size.width ||
			granted.height + growthReserve < size.height;

		// The main process keeps this rect on screen, not the mostly transparent window. It is
		// computed from the size granted, never read off the layout: right after a resize the old
		// viewport is still laid out, and its rect would anchor the bar in the wrong place (#951).
		const visible = addHudToastsToStack(
			{ width: stack.width || bar.width, height: stackHeight },
			toastsHeight.current,
		);
		setToastBottom(computeHudToastBottom(stackHeight));
		const next = needsResize ? granted : size;
		const content = {
			x: (next.width - visible.width) / 2,
			y: next.height - HUD_BAR_BOTTOM - visible.height,
			width: visible.width,
			height: visible.height,
		};
		if (needsResize) {
			allocated.current = granted;
			window.electronAPI.setHudOverlaySize(granted.width, granted.height, content);
		} else {
			const last = lastContent.current;
			const same =
				last &&
				last.width === content.width &&
				last.height === content.height &&
				Math.abs(last.x - content.x) < 1 &&
				Math.abs(last.y - content.y) < 1;
			if (same) return;
			window.electronAPI.setHudOverlayContent?.(content);
		}
		lastContent.current = content;
	}, [isCompactHud]);

	const observer = useRef<ResizeObserver | null>(null);
	useEffect(() => {
		const sizes = new ResizeObserver(() => measure());
		observer.current = sizes;
		for (const { current } of [barRef, noticesRef, anchorRef]) if (current) sizes.observe(current);
		measure();
		// The caps follow the display the bar is on. TypeScript's DOM lib does not know yet that
		// Chromium's Screen is an EventTarget.
		const display = window.screen as Screen & Partial<EventTarget>;
		display.addEventListener?.("change", measure);
		return () => {
			sizes.disconnect();
			observer.current = null;
			display.removeEventListener?.("change", measure);
		};
	}, [measure]);

	const observe = useCallback(
		(ref: MutableRefObject<HTMLDivElement | null>, el: HTMLDivElement | null) => {
			if (ref.current) observer.current?.unobserve(ref.current);
			ref.current = el;
			if (el) observer.current?.observe(el);
			measure();
		},
		[measure],
	);
	const setBar = useCallback((el: HTMLDivElement | null) => observe(barRef, el), [observe]);
	const setNotices = useCallback((el: HTMLDivElement | null) => observe(noticesRef, el), [observe]);

	// Sonner's toasts are absolutely positioned, so no ResizeObserver sees them. What does change
	// is its markup: a toast added or removed, and the front toast's height written on the list.
	useEffect(() => {
		const toaster = toasterRef.current;
		if (!toaster) return;
		const onChange = () => {
			const list = toaster.querySelector<HTMLElement>("[data-sonner-toaster]");
			const count =
				list?.querySelectorAll("[data-sonner-toast]:not([data-removed='true'])").length ?? 0;
			const front = Number.parseFloat(list?.style.getPropertyValue("--front-toast-height") ?? "");
			const height = computeHudToastsHeight(front, count);
			if (height === toastsHeight.current) return;
			toastsHeight.current = height;
			measure();
		};
		const changes = new MutationObserver(onChange);
		changes.observe(toaster, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["style", "data-removed"],
		});
		onChange();
		return () => changes.disconnect();
	}, [measure]);

	// Click-through everywhere but on what is painted. Linux ignores the call, so it is not made.
	const ignoring = useRef<boolean | undefined>(undefined);
	const takeMouse = useCallback((take: boolean) => {
		const ignore = !take && getPlatform() !== "linux";
		if (ignoring.current === ignore) return;
		ignoring.current = ignore;
		window.electronAPI?.setHudOverlayIgnoreMouseEvents?.(ignore);
	}, []);
	useEffect(() => () => takeMouse(true), [takeMouse]);
	// Held while the menu is open: the gap between it and the bar would otherwise let go midway.
	useEffect(() => takeMouse(menuOpen), [menuOpen, takeMouse]);
	// The way back out: while click-through this page gets no pointer events at all, so the main
	// process samples the cursor and pushes it here. It only ever turns the mouse on; the DOM
	// handlers below, which work again by then, turn it off.
	useEffect(
		() =>
			window.electronAPI?.onHudOverlayCursor?.((x, y) => {
				if (document.elementFromPoint(x, y)?.closest("[data-hud-interactive='true']")) {
					takeMouse(true);
				}
			}),
		[takeMouse],
	);
	const mouse = {
		onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
			if (dragging.current) return;
			const target = event.target as HTMLElement | null;
			takeMouse(menuOpen || !!target?.closest("[data-hud-interactive='true']"));
		},
		onPointerLeave: () => {
			if (!menuOpen && !dragging.current) takeMouse(false);
		},
	};

	// Travel since pointerdown, not per-frame steps: rounding cannot add up, and a lost message
	// corrects itself with the next one. Wayland cannot place its own windows, so Linux drags
	// natively instead (`electronDrag` on the handle).
	const origin = useRef<{ x: number; y: number } | null>(null);
	const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!origin.current) return;
		origin.current = null;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		dragging.current = false;
		window.electronAPI?.endHudOverlayDrag?.();
		measure();
	};
	const drag = {
		onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
			if (event.button !== 0) return;
			event.preventDefault();
			takeMouse(true);
			event.currentTarget.setPointerCapture(event.pointerId);
			origin.current = { x: event.screenX, y: event.screenY };
			dragging.current = true;
			window.electronAPI?.beginHudOverlayDrag?.();
		},
		onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
			if (!origin.current) return;
			window.electronAPI?.dragHudOverlayTo?.(
				event.screenX - origin.current.x,
				event.screenY - origin.current.y,
			);
		},
		onPointerUp: endDrag,
		onPointerCancel: endDrag,
	};

	return { anchorRef, setBar, setNotices, toasterRef, toastBottom, mouse, drag };
}
