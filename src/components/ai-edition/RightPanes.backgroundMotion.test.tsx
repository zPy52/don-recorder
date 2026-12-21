// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { LOCALE_STORAGE_KEY } from "@/i18n/config";
import { createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { VideoEffectsPane } from "./RightPanes";

function renderWith(legacyEditor: Record<string, unknown>) {
	const base = createEmptyDocument({ projectId: "project_motion", title: "Motion" });
	useProjectStore.setState({
		projectId: base.project.id,
		document: { ...base, legacyEditor },
		revision: 1,
		status: "ready",
	});
	return render(
		<I18nProvider>
			<VideoEffectsPane />
		</I18nProvider>,
	);
}

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem(LOCALE_STORAGE_KEY, "en");
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	useProjectStore.getState().clear();
});

describe("background animation control", () => {
	it.each([
		"linear-gradient(135deg, #2b3a67, #b8577f)",
		"/wallpapers/wallpaper1.jpg",
	])("does not offer wallpaper or padding controls for legacy %s", (wallpaper) => {
		renderWith({ wallpaper });
		expect(screen.queryByRole("group", { name: "Animation" })).not.toBeInTheDocument();
		expect(screen.queryByText("Padding")).toBeNull();
		expect(useProjectStore.getState().document?.legacyEditor?.wallpaper).toBe(wallpaper);
	});

	it("is not shown on a solid colour, and keeps the stored choice for the next one", () => {
		renderWith({ wallpaper: "#123456", wallpaperMotion: "waves" });
		expect(screen.queryByRole("group", { name: "Animation" })).not.toBeInTheDocument();
		expect(useProjectStore.getState().document?.legacyEditor).toMatchObject({
			wallpaperMotion: "waves",
		});
	});
});
