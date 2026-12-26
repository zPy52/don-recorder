// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SourceSelector } from "./SourceSelector";

const terminal = {
	id: "window:42:0",
	name: "Terminal",
	thumbnail: null,
	display_id: "",
	appIcon: null,
};
const api = { getSources: vi.fn(), selectSource: vi.fn() };

beforeEach(() => {
	api.getSources.mockReset().mockResolvedValue([terminal]);
	api.selectSource.mockReset();
	window.electronAPI = api as unknown as typeof window.electronAPI;
});
afterEach(cleanup);

it("chooses a window with one click, thumbnail or not", async () => {
	render(<SourceSelector />);
	fireEvent.click(await screen.findByRole("button", { name: "Terminal" }));
	expect(api.selectSource).toHaveBeenCalledWith(terminal);
	expect(api.getSources).toHaveBeenCalledWith(expect.objectContaining({ types: ["window"] }));
});

it("closes on Escape without choosing", () => {
	const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
	render(<SourceSelector />);
	fireEvent.keyDown(window, { key: "Escape" });
	expect(close).toHaveBeenCalled();
	expect(api.selectSource).not.toHaveBeenCalled();
	close.mockRestore();
});

it.each([
	["No open windows.", () => api.getSources.mockResolvedValueOnce([])],
	["The windows could not be listed.", () => api.getSources.mockRejectedValueOnce(new Error("x"))],
])("offers another try: %s", async (message, arrange) => {
	const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
	arrange();
	render(<SourceSelector />);
	await screen.findByText(message);
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await screen.findByText("Terminal")).toBeTruthy();
	error.mockRestore();
});
