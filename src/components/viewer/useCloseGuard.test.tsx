// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const flushProject = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("@/lib/ai-edition/store/donFiles", () => ({ flushProject }));

import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useCloseGuard } from "./useCloseGuard";

let close: () => void;
const electronAPI = {
	setHasUnsavedChanges: vi.fn(),
	sendCloseConfirmResponse: vi.fn(),
	onRequestCloseConfirm: vi.fn((callback: () => void) => {
		close = callback;
		return () => undefined;
	}),
};

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window, { electronAPI });
	useProjectStore.setState({ dirty: true });
});

it("saves the pending change and closes", async () => {
	flushProject.mockResolvedValue(true);
	renderHook(useCloseGuard);
	expect(electronAPI.setHasUnsavedChanges).toHaveBeenCalledWith(true);
	await act(async () => close());
	expect(electronAPI.sendCloseConfirmResponse).toHaveBeenCalledWith(true);
});

it("stays open once when the change does not save, then lets go", async () => {
	flushProject.mockResolvedValue(false);
	renderHook(useCloseGuard);
	await act(async () => close());
	await act(async () => close());
	expect(electronAPI.sendCloseConfirmResponse.mock.calls).toEqual([[false], [true]]);
});
