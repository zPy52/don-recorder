import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { setPath, getPath, hasSwitch } = vi.hoisted(() => ({
	setPath: vi.fn(),
	getPath: vi.fn(),
	hasSwitch: vi.fn(),
}));
vi.mock("electron", () => ({ app: { setPath, getPath, commandLine: { hasSwitch } } }));

describe("Don Recorder profile selection", () => {
	let base: string;
	let previous: string;
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		base = mkdtempSync(path.join(tmpdir(), "don-profiles-"));
		previous = path.join(base, "Dawn Recorder");
		getPath.mockImplementation((key: string) =>
			key === "appData" ? base : path.join(base, "Don Recorder"),
		);
		hasSwitch.mockReturnValue(false);
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	it("keeps the existing library and browser preferences in place", async () => {
		mkdirSync(previous);
		await import("./userData");
		expect(setPath).toHaveBeenCalledWith("userData", previous);
		expect(setPath).toHaveBeenCalledWith("sessionData", previous);
	});

	it("uses the new profile on a fresh install", async () => {
		await import("./userData");
		expect(setPath).not.toHaveBeenCalled();
	});

	it("respects an explicit profile", async () => {
		mkdirSync(previous);
		hasSwitch.mockReturnValue(true);
		await import("./userData");
		expect(setPath).not.toHaveBeenCalled();
	});

	it("keeps an existing Don library when both profiles exist", async () => {
		mkdirSync(previous);
		mkdirSync(path.join(base, "Don Recorder", "projects"), { recursive: true });
		await import("./userData");
		expect(setPath).not.toHaveBeenCalled();
	});
});
