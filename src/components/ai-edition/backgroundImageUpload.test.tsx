// @vitest-environment jsdom
// Cases recovered from the deleted `video-editor/backgroundImageUpload.test.ts`, whose
// module was dropped as dead code in the 2026-07-26 reorg — correctly, since only its own
// test imported it, but the empty-MIME fallback it encoded had never been wired into the
// pane that actually handles the upload. These pin the behaviour to the live code path.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { isSupportedBackgroundImage, VideoEffectsPane } from "./RightPanes";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

afterEach(() => {
	cleanup();
	toastError.mockClear();
});

describe("background image upload validation", () => {
	it("accepts PNG images for custom backgrounds", () => {
		expect(isSupportedBackgroundImage("image/png", "生成画像1.png")).toBe(true);
	});

	it("accepts PNG images by extension when the browser does not provide a MIME type", () => {
		// The regression this guards: Windows reports no MIME type for some files and
		// locales, and the pane used to drop them silently.
		expect(isSupportedBackgroundImage("", "生成画像1.png")).toBe(true);
	});

	it("keeps rejecting non-image uploads", () => {
		expect(isSupportedBackgroundImage("text/plain", "notes.txt")).toBe(false);
	});

	it("does not allow extension fallback for explicit unsupported MIME types", () => {
		expect(isSupportedBackgroundImage("text/plain", "notes.png")).toBe(false);
	});

	it("accepts jpeg and the non-standard image/jpg some systems emit", () => {
		expect(isSupportedBackgroundImage("image/jpeg", "shot.jpeg")).toBe(true);
		expect(isSupportedBackgroundImage("image/jpg", "shot.jpg")).toBe(true);
	});

	it("ignores case and stray whitespace in either field", () => {
		expect(isSupportedBackgroundImage("  IMAGE/PNG  ", "shot.png")).toBe(true);
		expect(isSupportedBackgroundImage("", "  SHOT.PNG  ")).toBe(true);
	});

	it("rejects a blank type with an extension we do not support", () => {
		expect(isSupportedBackgroundImage("", "clip.webp")).toBe(false);
		expect(isSupportedBackgroundImage("", "noextension")).toBe(false);
	});
});

describe("Don Recorder composition pane", () => {
	it("keeps image backgrounds out of the editing workspace", () => {
		const { container } = render(
			<I18nProvider>
				<VideoEffectsPane />
			</I18nProvider>,
		);
		expect(container.querySelector('input[type="file"]')).toBeNull();
		expect(container.textContent).toContain("HTML effects");
	});
});
