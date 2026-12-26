import type { BrowserWindow, Rectangle } from "electron";
import { describe, expect, it, vi } from "vitest";
import { CaptureFrame, frameView } from "./captureFrame";
import { returnKeyboard, takeKeyboard } from "./macPanel";

vi.mock("./macPanel", () => ({ returnKeyboard: vi.fn(), takeKeyboard: vi.fn() }));

const laptop = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 } };
const external = { id: 2, bounds: { x: 1440, y: 0, width: 2560, height: 1440 } };
const displays = [laptop, external];
const area = { x: 10, y: 20, width: 640, height: 360 };
const target = { kind: "area", display: laptop, area } as const;
const now = { barVisible: true, recording: false, paused: false, ownWindowFocused: false };

describe("frameView", () => {
	it("comes and goes with the bar, and stays for a take", () => {
		expect(frameView(target, now, displays)?.state.area).toEqual(area);
		expect(frameView(target, { ...now, barVisible: false }, displays)).toBeNull();
		expect(
			frameView(target, { ...now, barVisible: false, recording: true }, displays),
		).not.toBeNull();
		expect(frameView(null, now, displays)).toBeNull();
	});

	it.each([
		[{}, "idle"],
		[{ ownWindowFocused: true }, "quiet"],
		[{ recording: true, ownWindowFocused: true }, "recording"],
		[{ recording: true, paused: true }, "paused"],
	])("%j looks %s", (change, tone) => {
		expect(frameView(target, { ...now, ...change }, displays)?.state.tone).toBe(tone);
	});

	it("puts a window's outline on the display that holds it, and drops it off all of them", () => {
		const bounds = { x: 1500, y: 100, width: 800, height: 600 };
		expect(frameView({ kind: "window", bounds }, now, displays)).toMatchObject({
			display: { id: 2 },
			state: { kind: "window", area: { x: 60, y: 100, width: 800, height: 600 } },
		});
		expect(
			frameView({ kind: "window", bounds: { ...bounds, x: -5000 } }, now, displays),
		).toBeNull();
	});
});

class FakeWindow {
	handlers = new Map<string, () => void>();
	webContents = { send: vi.fn() };
	visible = false;
	setBounds = vi.fn((bounds: Rectangle) => {
		this.bounds = bounds;
	});
	setIgnoreMouseEvents = vi.fn();
	constructor(public bounds: Rectangle) {}
	once(event: string, handler: () => void) {
		this.handlers.set(event, handler);
	}
	getBounds = () => this.bounds;
	isVisible = () => this.visible;
	show = () => {
		this.visible = true;
	};
	showInactive = this.show;
	hide = () => {
		this.visible = false;
	};
	destroy = () => this.handlers.get("closed")?.();
}

describe("CaptureFrame", () => {
	function setup() {
		const windows: FakeWindow[] = [];
		const frame = new CaptureFrame((bounds) => {
			const win = new FakeWindow(bounds);
			windows.push(win);
			return win as unknown as BrowserWindow;
		});
		return { frame, windows };
	}
	const idle = { kind: "area", area, tone: "idle", editing: false } as const;

	it("never takes the focus or the mouse while it only shows", () => {
		const { frame, windows } = setup();
		frame.show({ display: laptop, state: idle });
		expect(windows[0].visible).toBe(false);
		windows[0].handlers.get("ready-to-show")?.();
		expect(windows[0].visible).toBe(true);
		expect(windows[0].setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
		expect(takeKeyboard).not.toHaveBeenCalled();
		frame.show(null);
		expect(windows[0].visible).toBe(false);
	});

	it("chooses in the same window, with one more per other display, gone afterwards", () => {
		const { frame, windows } = setup();
		frame.show({ display: laptop, state: idle });
		windows[0].handlers.get("ready-to-show")?.();
		frame.edit([
			{ display: laptop, state: { ...idle, editing: true } },
			{ display: external, state: { ...idle, area: null, editing: true } },
		]);
		expect(windows).toHaveLength(2);
		windows[1].handlers.get("ready-to-show")?.();
		expect(vi.mocked(takeKeyboard).mock.calls).toEqual([[windows[0]]]);
		expect(windows[0].setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
		frame.show({ display: laptop, state: idle });
		expect(windows[0].setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
		expect(returnKeyboard).toHaveBeenLastCalledWith(windows[0]);
		expect(frame.displayIdOf(windows[1].webContents as unknown as Electron.WebContents)).toBeNull();
	});

	it("follows its display when that changes size", () => {
		const { frame, windows } = setup();
		frame.show({ display: laptop, state: idle });
		frame.show({
			display: { ...laptop, bounds: { ...laptop.bounds, width: 1680, height: 1050 } },
			state: idle,
		});
		expect(windows).toHaveLength(1);
		expect(windows[0].bounds).toMatchObject({ width: 1680, height: 1050 });
	});
});
