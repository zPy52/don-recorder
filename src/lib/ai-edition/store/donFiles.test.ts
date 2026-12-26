// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "../schema";
import { describeFileError, FILE_CONFLICT, useDonFile } from "./donFiles";
import { useProjectStore } from "./projectStore";

const document = createEmptyDocument({ title: "Take", projectId: "take" });
const donEdit = vi.fn();

beforeEach(() => {
	vi.useFakeTimers();
	donEdit.mockReset();
	Object.assign(window, { electronAPI: { donEdit } });
	useProjectStore.setState({ projectId: "take", document, status: "ready", dirty: false });
});
afterEach(() => vi.useRealTimers());

const poll = () => act(() => vi.advanceTimersByTimeAsync(500));

describe("useDonFile", () => {
	it("loads an outside edit and acknowledges the version it loaded", async () => {
		const edited = { ...document, project: { ...document.project, title: "Agent" } };
		donEdit.mockImplementation(async (_id, action) =>
			action === "check" ? { document: edited, version: "v2" } : true,
		);
		const { result } = renderHook(() => useDonFile("take"));
		await poll();
		expect(useProjectStore.getState()).toMatchObject({ dirty: false, document: edited });
		expect(donEdit).toHaveBeenCalledWith("take", "accept", "v2");
		expect(result.current).toBe("");
	});

	it("names a broken file, then recovers", async () => {
		donEdit.mockRejectedValueOnce(new Error("Error invoking remote method 'x': SyntaxError: bad"));
		donEdit.mockResolvedValue(null);
		const { result } = renderHook(() => useDonFile("take"));
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(result.current).toBe("bad");
		await poll();
		expect(result.current).toBe("");
	});

	it("keeps a local change that disagrees with the file", async () => {
		useProjectStore.setState({ dirty: true });
		donEdit.mockResolvedValue({ document, version: "v2" });
		const { result } = renderHook(() => useDonFile("take"));
		await act(() => vi.advanceTimersByTimeAsync(0));
		expect(result.current).toBe(FILE_CONFLICT);
		expect(donEdit).not.toHaveBeenCalledWith("take", "accept", "v2");
	});
});

it("shortens a schema error to its first field", () => {
	const issues = JSON.stringify([{ path: ["zoomRanges", 0, "startMs"], message: "Required" }]);
	expect(describeFileError(new Error(issues))).toBe("zoomRanges.0.startMs: Required");
});
