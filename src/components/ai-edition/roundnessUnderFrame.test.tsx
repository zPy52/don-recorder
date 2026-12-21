// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { createEmptyDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { VideoEffectsPane } from "./RightPanes";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
afterEach(() => {
	cleanup();
	useProjectStore.setState({ document: null });
	localStorage.clear();
});
describe("Full-bleed video", () => {
	it("starts with a flat frame and no surrounding artwork", () => {
		const doc = createEmptyDocument({ title: "Don Recorder", projectId: "abc" });
		expect(getEditorSettings(doc)).toMatchObject({
			padding: 0,
			borderRadius: 0,
			wallpaper: "#000000",
		});
	});
	it.each([
		"none",
		"laptop",
	])("keeps the editor minimal and preserves imported frame %s until removed", async (frame) => {
		const doc = createEmptyDocument({ title: "Don Recorder", projectId: "abc" });
		const legacyEditor = { borderRadius: 32, frame, padding: 12 };
		useProjectStore.setState({ document: { ...doc, legacyEditor } });
		render(
			<I18nProvider>
				<VideoEffectsPane />
			</I18nProvider>,
		);
		for (const name of ["Roundness", "Padding", "Shadow"])
			expect(screen.queryByRole("slider", { name })).toBeNull();
		expect(screen.getByRole("button", { name: /HTML effects/ })).toBeEnabled();
		expect(useProjectStore.getState().document?.legacyEditor).toEqual(legacyEditor);
		fireEvent.click(screen.getByRole("button", { name: "Remove framing" }));
		await waitFor(() =>
			expect(useProjectStore.getState().document?.legacyEditor).toMatchObject({
				frame: "none",
				padding: 0,
				borderRadius: 0,
				wallpaper: "#000000",
			}),
		);
	});
});
