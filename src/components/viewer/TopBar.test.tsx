// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/lib/ai-edition/schema";
import { FILE_CONFLICT } from "@/lib/ai-edition/store/donFiles";
import type { AiEditionProjectSummary } from "@/native/contracts";
import { formatDay, formatLength, ProjectList } from "./ProjectList";
import { TopBar } from "./TopBar";

const electronAPI = {
	donEdit: vi.fn(async () => "/projects/take/edit.json"),
	copyToClipboard: vi.fn(async () => undefined),
	switchToHud: vi.fn(),
};
const projects = {
	projects: [] as AiEditionProjectSummary[],
	ready: true,
	refresh: vi.fn(async () => undefined),
	open: vi.fn(async () => undefined),
	browse: vi.fn(async () => undefined),
	openExample: vi.fn(async () => undefined),
	openDropped: vi.fn(async () => undefined),
	reload: vi.fn(async () => undefined),
};
const empty = createEmptyDocument({ title: "Take", projectId: "take" });
const take = {
	...empty,
	assets: [
		{ id: "a", kind: "video" as const, label: "a", originalPath: "/a.mp4", cameraTrack: null },
	],
};
const bar = (props: Partial<React.ComponentProps<typeof TopBar>> = {}) => (
	<TopBar
		document={take}
		fileError=""
		projects={projects}
		job={null}
		onCancelExport={vi.fn()}
		onExport={vi.fn()}
		canExport
		{...props}
	/>
);

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe = vi.fn();
			unobserve = vi.fn();
			disconnect = vi.fn();
		},
	);
	Object.assign(window, { electronAPI });
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("copies the path of edit.json and says so for a moment", async () => {
	vi.useFakeTimers();
	render(bar());
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "edit.json" }));
	});
	expect(electronAPI.copyToClipboard).toHaveBeenCalledWith("/projects/take/edit.json");
	expect(screen.getByRole("status")).toHaveTextContent("Path copied");
	act(() => {
		vi.advanceTimersByTime(1700);
	});
	expect(screen.getByRole("status")).toHaveTextContent("edit.json");
});

it("says what is wrong with the file, and offers its version only on a conflict", () => {
	const { rerender } = render(bar({ fileError: "zoomRanges.0.startMs: expected number" }));
	expect(screen.getByRole("status")).toHaveTextContent(
		"edit.json is not valid: zoomRanges.0.startMs: expected number",
	);
	expect(screen.queryByRole("button", { name: "Load file" })).toBeNull();
	rerender(bar({ fileError: FILE_CONFLICT }));
	fireEvent.click(screen.getByRole("button", { name: "Load file" }));
	expect(projects.reload).toHaveBeenCalledOnce();
});

it("shows a running export and keeps a second one from starting", () => {
	render(bar({ job: { title: "Other take", percent: 40 } }));
	expect(screen.getByRole("progressbar", { name: "Exporting Other take" })).toHaveAttribute(
		"aria-valuenow",
		"40",
	);
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});

it("brings the recorder forward, and leaves both actions to the empty state without media", () => {
	const { rerender } = render(bar());
	fireEvent.click(screen.getByRole("button", { name: "Record" }));
	expect(electronAPI.switchToHud).toHaveBeenCalledOnce();
	rerender(bar({ document: empty }));
	expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
});

it("lists the projects, with a search only when there are many", () => {
	const rows = (count: number) =>
		Array.from({ length: count }, (_, i) => ({
			id: `p${i}`,
			title: `Take ${i}`,
			updatedAt: "2026-01-02T12:00:00.000Z",
			durationSec: 65,
		})) as AiEditionProjectSummary[];
	const list = (count: number) => (
		<ProjectList document={take} projects={{ ...projects, projects: rows(count) }} />
	);
	const { rerender } = render(list(8));
	fireEvent.click(screen.getByTitle("Projects"));
	expect(screen.getAllByRole("listitem")).toHaveLength(8);
	expect(screen.queryByRole("searchbox")).toBeNull();

	rerender(list(9));
	fireEvent.change(screen.getByRole("searchbox"), { target: { value: "take 7" } });
	fireEvent.click(screen.getByRole("button", { name: /^Take 7/ }));
	expect(projects.open).toHaveBeenCalledWith("p7");
	expect(screen.queryByRole("listitem")).toBeNull();
});

it("writes dates and lengths short", () => {
	const now = new Date("2026-06-01T12:00:00Z");
	expect(formatDay("2026-05-03T12:00:00Z", now)).toBe("May 3");
	expect(formatDay("2025-05-03T12:00:00Z", now)).toBe("May 3, 2025");
	expect(formatDay("nonsense", now)).toBe("");
	expect([undefined, 5.4, 65, 3725].map(formatLength)).toEqual(["", "0:05", "1:05", "1:02:05"]);
});
