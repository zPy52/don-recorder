// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CaptureFrameState } from "@/lib/captureArea";
import { CaptureFrame } from "./CaptureFrame";

const area = { x: 100, y: 80, width: 640, height: 360 };
const api = { finishArea: vi.fn(), claimArea: vi.fn() };
let push: (state: CaptureFrameState | null) => void = () => undefined;

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
	HTMLElement.prototype.setPointerCapture = vi.fn();
	window.electronAPI = {
		...api,
		getCaptureFrame: async () => null,
		onCaptureFrame: (callback: typeof push) => {
			push = callback;
			return () => undefined;
		},
	} as unknown as typeof window.electronAPI;
});
afterEach(cleanup);

async function show(state: Partial<CaptureFrameState>) {
	const view = render(<CaptureFrame />);
	await act(async () => undefined);
	act(() => push({ kind: "area", area, tone: "idle", editing: false, ...state }));
	return view;
}
const drag = (target: Element, from: [number, number], to: [number, number]) => {
	fireEvent.pointerDown(target, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
	fireEvent.pointerMove(target, { clientX: to[0], clientY: to[1], pointerId: 1 });
	fireEvent.lostPointerCapture(target, { pointerId: 1 });
};

it("shows the region with its size, and nothing to press", async () => {
	const { container } = await show({});
	expect(screen.getByText("640 × 360")).toBeTruthy();
	expect(container.querySelectorAll("b")).toHaveLength(4);
	expect(screen.queryByRole("button")).toBeNull();
});

it.each(["screen", "window"] as const)("darkens nothing around a %s", async (kind) => {
	const { container } = await show({ kind });
	expect(container.querySelector("b")).toBeNull();
	expect(screen.queryByText("640 × 360")).toBeNull();
});

it("starts choosing from the region in use, and moves or resizes it", async () => {
	const { container } = await show({ editing: true });
	const line = container.querySelector('[data-handle="move"]') as HTMLElement;
	drag(line, [200, 200], [230, 210]);
	fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
	drag(container.querySelector('[data-handle="se"]') as HTMLElement, [0, 0], [10, 20]);
	fireEvent.click(screen.getByRole("button", { name: "Use area" }));
	expect(api.finishArea).toHaveBeenCalledWith({ x: 140, y: 90, width: 650, height: 380 });
	expect(api.claimArea).not.toHaveBeenCalled();
});

it("takes an exact size, kept on the display", async () => {
	await show({ editing: true });
	fireEvent.click(screen.getByRole("button", { name: "640 × 360" }));
	fireEvent.change(screen.getByLabelText("Width"), { target: { value: "1400" } });
	fireEvent.click(screen.getByRole("button", { name: "Apply" }));
	fireEvent.keyDown(window, { key: "Enter" });
	expect(api.finishArea).toHaveBeenCalledWith({ x: 40, y: 80, width: 1400, height: 360 });
});

it("cancels on Escape, and takes the whole screen by name", async () => {
	await show({ editing: true });
	fireEvent.keyDown(window, { key: "Escape" });
	expect(api.finishArea).toHaveBeenLastCalledWith(undefined);
	fireEvent.click(screen.getByRole("button", { name: "Entire screen" }));
	expect(api.finishArea).toHaveBeenLastCalledWith("screen");
});

it("claims the region when it is drawn on another display, and lets go when asked", async () => {
	const { container } = await show({ editing: true, area: null });
	expect(screen.queryByRole("button")).toBeNull();
	drag(container.firstElementChild as Element, [10, 10], [510, 310]);
	expect(api.claimArea).toHaveBeenCalledOnce();
	expect(screen.getByRole("button", { name: "500 × 300" })).toBeTruthy();
	act(() => push({ kind: "area", area: null, tone: "idle", editing: true }));
	expect(screen.queryByRole("button")).toBeNull();
});
