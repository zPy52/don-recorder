// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Library } from "./Library";

vi.mock("@/lib/ai-edition/store/donFiles", () => ({ flushProject: vi.fn() }));

function setup() {
	const items = ["Intro", "Screen", "Outro"].map((title) => ({
		id: title,
		title,
		updatedAt: "2026-03-01T10:00:00Z",
		assetCount: 1,
		durationSec: title === "Screen" ? 4.5 : 63,
	}));
	const props = {
		items,
		dirty: false,
		error: "",
		collapsed: false,
		onToggle: vi.fn(),
		onNew: vi.fn(),
		onOpen: vi.fn(),
		onSelect: vi.fn(),
		onReload: vi.fn(),
	};
	const ui = render(<Library {...props} id="Intro" />);
	return {
		...props,
		show(id: string, collapsed = false) {
			ui.rerender(<Library {...props} id={id} collapsed={collapsed} />);
		},
	};
}

describe("Don Recorder library", () => {
	it("keeps the previous project one click away in compact mode", () => {
		const view = setup();
		view.show("Outro");
		const rows = within(screen.getByRole("navigation")).getAllByRole("button");
		expect(rows[0]).toHaveTextContent("Outro");
		expect(rows[1]).toHaveTextContent("Intro");
		view.show("Screen", true);
		expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Return to Outro" }));
		expect(view.onSelect).toHaveBeenCalledWith("Outro");
	});
	it("shows the edited length and clears a search when a different take opens", () => {
		const view = setup();
		const input = screen.getByRole("textbox", { name: "Find a project" });
		fireEvent.change(input, { target: { value: "  SCREEN" } });
		const row = within(screen.getByRole("navigation")).getByRole("button");
		expect(row).toHaveTextContent("Screen");
		expect(row).toHaveTextContent("0:04.5");
		view.show("Outro");
		expect(input).toHaveValue("");
		expect(
			within(screen.getByRole("navigation")).getByRole("button", { current: true }),
		).toHaveTextContent("Outro");
	});
});
