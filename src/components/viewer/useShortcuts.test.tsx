// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FRAME_DURATION_SEC } from "@/lib/frameStep";
import { useShortcuts } from "./useShortcuts";

const transport = {
	seek: vi.fn(),
	step: vi.fn(),
	toEnd: vi.fn(),
	toggle: vi.fn(),
	seekTarget: null,
	setVideo: vi.fn(),
};
const exportVideo = vi.fn();
const openFile = vi.fn();

function Window({ dialog = false }) {
	useShortcuts({ transport, exportVideo, openFile });
	return (
		<>
			<input aria-label="field" />
			{dialog && <div role="dialog" aria-modal="true" />}
		</>
	);
}
const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
	fireEvent.keyDown(target, { key, ...init });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("moves the playhead by a frame, a second, or to an end", () => {
	render(<Window />);
	press("ArrowRight");
	press("ArrowLeft", { shiftKey: true });
	expect(transport.step.mock.calls).toEqual([[FRAME_DURATION_SEC], [-1]]);
	press("Home");
	expect(transport.seek).toHaveBeenCalledWith(0);
	press("End");
	expect(transport.toEnd).toHaveBeenCalledOnce();
});

it("plays once however long Space is held", () => {
	render(<Window />);
	press(" ");
	press(" ", { repeat: true });
	expect(transport.toggle).toHaveBeenCalledOnce();
});

it("exports and opens a file", () => {
	render(<Window />);
	press("e", { metaKey: true });
	press("o", { metaKey: true });
	press("e");
	expect(exportVideo).toHaveBeenCalledOnce();
	expect(openFile).toHaveBeenCalledOnce();
});

it("leaves the keys to a field and to an open dialog", () => {
	const { rerender } = render(<Window />);
	press(" ", {}, screen.getByLabelText("field"));
	rerender(<Window dialog />);
	press(" ");
	press("e", { metaKey: true });
	expect(transport.toggle).not.toHaveBeenCalled();
	expect(exportVideo).not.toHaveBeenCalled();
});
