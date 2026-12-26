import type { BrowserWindow, Display, Rectangle } from "electron";
import type { Area, CaptureFrameState } from "../src/lib/captureArea";
import { returnKeyboard, takeKeyboard } from "./macPanel";

/** What is going to be recorded, in screen coordinates for a window. */
export type FrameTarget<D> =
	| { kind: "area"; display: D; area: Area }
	| { kind: "screen"; display: D }
	| { kind: "window"; bounds: Rectangle };

type FrameDisplay = Pick<Display, "id" | "bounds">;

/** Where the frame goes and what it looks like. Null: nothing on screen. */
export function frameView<D extends FrameDisplay>(
	target: FrameTarget<D> | null,
	now: { barVisible: boolean; recording: boolean; paused: boolean; ownWindowFocused: boolean },
	displays: readonly D[],
): { display: D; state: CaptureFrameState } | null {
	if (!target || !(now.barVisible || now.recording)) return null;
	const tone = now.recording
		? now.paused
			? "paused"
			: "recording"
		: now.ownWindowFocused
			? "quiet"
			: "idle";
	if (target.kind !== "window") {
		const { width, height } = target.display.bounds;
		const area = target.kind === "area" ? target.area : { x: 0, y: 0, width, height };
		return { display: target.display, state: { kind: target.kind, area, tone, editing: false } };
	}
	const { x, y, width, height } = target.bounds;
	const inside = (d: D) =>
		x + width / 2 >= d.bounds.x &&
		x + width / 2 < d.bounds.x + d.bounds.width &&
		y + height / 2 >= d.bounds.y &&
		y + height / 2 < d.bounds.y + d.bounds.height;
	const display = displays.find(inside);
	if (!display) return null;
	const area = { x: x - display.bounds.x, y: y - display.bounds.y, width, height };
	return { display, state: { kind: "window", area, tone, editing: false } };
}

interface FrameWindow {
	win: BrowserWindow;
	state: CaptureFrameState | null;
	painted: boolean;
}

/**
 * The windows that draw the frame: one, on the display being recorded, and one per display
 * while the region is being chosen. The same window shows the frame and lets the user adjust
 * it, so nothing moves or flashes between the two.
 */
export class CaptureFrame {
	private readonly windows = new Map<number, FrameWindow>();

	constructor(private readonly createWindow: (bounds: Rectangle) => BrowserWindow) {}

	/** Draws `view`, and nothing on every other display. */
	show(view: { display: FrameDisplay; state: CaptureFrameState } | null): void {
		for (const [id, { win }] of this.windows) {
			if (id !== view?.display.id && !(view === null && this.windows.size === 1)) win.destroy();
		}
		if (view) this.put(view.display, view.state);
		else for (const entry of this.windows.values()) this.apply(entry, null);
	}

	/** Opens every display for editing. The one named first takes the keyboard. */
	edit(views: readonly { display: FrameDisplay; state: CaptureFrameState }[]): void {
		for (const { display, state } of [...views].reverse()) this.put(display, state, true);
	}

	stateOf(webContents: Electron.WebContents): CaptureFrameState | null {
		return this.entryOf(webContents)?.[1].state ?? null;
	}

	displayIdOf(webContents: Electron.WebContents): number | null {
		return this.entryOf(webContents)?.[0] ?? null;
	}

	/** For the capture's exclusion list. */
	mediaSourceIds(): string[] {
		return [...this.windows.values()].map(({ win }) => win.getMediaSourceId());
	}

	private entryOf(webContents: Electron.WebContents) {
		return [...this.windows].find(([, { win }]) => win.webContents === webContents);
	}

	private put(display: FrameDisplay, state: CaptureFrameState, resend = false): void {
		let entry = this.windows.get(display.id);
		if (!entry) {
			const win = this.createWindow(display.bounds);
			const created: FrameWindow = { win, state: null, painted: false };
			this.windows.set(display.id, created);
			win.once("ready-to-show", () => {
				created.painted = true;
				if (this.windows.get(display.id) === created) this.present(created);
			});
			win.once("closed", () => {
				if (this.windows.get(display.id) === created) this.windows.delete(display.id);
			});
			entry = created;
		}
		const bounds = entry.win.getBounds();
		const { x, y, width, height } = display.bounds;
		if (bounds.x !== x || bounds.y !== y || bounds.width !== width || bounds.height !== height) {
			entry.win.setBounds(display.bounds);
		}
		this.apply(entry, state, resend);
	}

	private apply(entry: FrameWindow, state: CaptureFrameState | null, resend = false): void {
		if (!resend && JSON.stringify(entry.state) === JSON.stringify(state)) return;
		entry.state = state;
		entry.win.webContents.send("don:frame", state);
		this.present(entry);
	}

	private present({ win, state, painted }: FrameWindow): void {
		if (!painted) return;
		if (!state) {
			win.hide();
			return;
		}
		win.setIgnoreMouseEvents(!state.editing);
		if (!win.isVisible()) win.showInactive();
		// The display with the region takes the keyboard.
		if (state.editing && state.area) takeKeyboard(win);
		else returnKeyboard(win);
	}
}
