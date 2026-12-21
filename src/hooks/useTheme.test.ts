// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "./useTheme";

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
	document.documentElement.removeAttribute("data-theme");
	document.documentElement.classList.remove("dark");
});

function expectDarkMode(enabled: boolean) {
	expect(document.documentElement.dataset.theme).toBe(enabled ? "dark" : undefined);
	expect(document.documentElement.classList.contains("dark")).toBe(enabled);
}

describe("useTheme", () => {
	it("starts dark on first launch", () => {
		const { result } = renderHook(useTheme);
		expect(result.current.theme).toBe("dark");
		expectDarkMode(true);
	});

	it("starts dark even if the previous editor automatically saved light", () => {
		localStorage.setItem("openscreen-theme", "light");
		renderHook(useTheme);
		expectDarkMode(true);
		expect(localStorage.getItem("openscreen-theme")).toBe("light");
	});

	it("remembers a switch to light and back across launches", () => {
		const first = renderHook(useTheme);
		act(() => first.result.current.toggle());
		expectDarkMode(false);
		first.unmount();

		const second = renderHook(useTheme);
		expect(second.result.current.theme).toBe("light");
		expectDarkMode(false);
		act(() => second.result.current.setTheme("dark"));
		second.unmount();

		renderHook(useTheme);
		expectDarkMode(true);
	});

	it("keeps dark mode usable without storage", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("storage unavailable");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("storage unavailable");
		});
		const { result } = renderHook(useTheme);
		expectDarkMode(true);
		act(() => result.current.toggle());
		expectDarkMode(false);
	});
});
