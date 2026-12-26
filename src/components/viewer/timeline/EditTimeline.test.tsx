// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const tracks = vi.hoisted(() => ({
	addMediaTrack: vi.fn(),
	removeMediaTrack: vi.fn(async () => undefined),
	pickMediaFiles: vi.fn(async () => ["/m/DJI_0042.MP4"]),
}));
vi.mock("@/lib/ai-edition/tracks/mediaTracks", () => tracks);
vi.mock("@/hooks/useAudioPeaks", () => ({ useAudioPeaks: () => null }));

import { type AxcutDocument, documentSchema } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { EditTimeline } from "./EditTimeline";
import { Filmstrip } from "./Filmstrip";
import { rawAxis, viewport } from "./view";

const stamp = "2026-01-01T00:00:00.000Z";
const document = (): AxcutDocument =>
	documentSchema.parse({
		schemaVersion: 9,
		project: { id: "p", title: "Take", createdAt: stamp, updatedAt: stamp },
		assets: [
			{
				id: "screen",
				label: "Screen",
				originalPath: "/m/screen.webm",
				durationSec: 10,
				cameraTrack: { sourcePath: "/m/camera.webm" },
			},
			{ id: "bed", kind: "audio", label: "Bed", originalPath: "/m/bed.mp3", durationSec: 4 },
		],
		timeline: {
			clips: [
				{
					id: "clip",
					assetId: "screen",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					origin: "agent",
				},
			],
			trimRanges: [
				{ id: "cut", assetId: "screen", startSec: 2, endSec: 3, reason: "Pause", origin: "agent" },
			],
		},
		htmlEffects: [{ id: "card", startMs: 4000, endMs: 6000, html: "<b>Hi</b>" }],
		audioTracks: [{ id: "bed1", assetId: "bed", startMs: 5000, endMs: 9000, label: "Bed" }],
	});

const onSeek = vi.fn();
const onTogglePlay = vi.fn();
const mount = () => render(<EditTimeline onSeek={onSeek} onTogglePlay={onTogglePlay} />);
const readout = () => screen.getByRole("status");
const take = () => screen.getByRole("group", { name: "Take" });

beforeAll(() => {
	globalThis.ResizeObserver = class {
		observe = vi.fn();
		unobserve = vi.fn();
		disconnect = vi.fn();
	};
	HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	useProjectStore.setState({ projectId: "p", document: document(), currentTimeSec: 0 });
});
afterEach(cleanup);

it("shows the length of the finished video and the output time of the playhead", () => {
	mount();
	expect(screen.getByText("/ 0:09.0")).toBeInTheDocument();
	act(() => useProjectStore.getState().setCurrentTime(4));
	expect(screen.getByTestId("output-time")).toHaveTextContent("0:03.0");
});

it("selects an item, seeks to its start and says what it is", () => {
	mount();
	fireEvent.click(screen.getByRole("button", { name: "cut 1 s" }));
	// Folded, a cut is where the video goes on after it.
	expect(onSeek).toHaveBeenCalledWith(3);
	expect(readout()).toHaveTextContent("CUT 1 s Pause");
	expect(screen.getByRole("button", { name: "cut 1 s" })).toHaveAttribute("aria-pressed", "true");
});

it("folds cuts to seams, shows them in place on request, and remembers it", () => {
	const { unmount } = mount();
	const cut = () => screen.getByRole("button", { name: "cut 1 s" });
	expect(cut()).toHaveProperty("className", expect.stringContaining("seam"));
	fireEvent.pointerOver(cut());
	expect(readout()).toHaveTextContent("CUT 1 s Pause");
	fireEvent.pointerOver(take());
	expect(readout()).toBeEmptyDOMElement();
	fireEvent.click(screen.getByText("Show cuts"));
	expect(cut()).toHaveProperty("className", expect.stringContaining("cut"));
	fireEvent.click(cut());
	expect(onSeek).toHaveBeenCalledWith(2);
	unmount();
	mount();
	expect(cut()).toHaveProperty("className", expect.stringContaining("cut"));
	fireEvent.click(screen.getByText("Fold cuts"));
	expect(cut()).toHaveProperty("className", expect.stringContaining("seam"));
});

it("offers no switch for a take without cuts", () => {
	const plain = document();
	plain.timeline.trimRanges = [];
	useProjectStore.setState({ document: plain });
	mount();
	expect(screen.queryByText("Show cuts")).toBeNull();
	expect(screen.queryByText("Fold cuts")).toBeNull();
});

it("unfolds and folds the take, and remembers it", async () => {
	const { unmount } = mount();
	expect(screen.queryByText("camera.webm")).toBeNull();
	fireEvent.doubleClick(take());
	expect(screen.getByText("screen.webm")).toBeInTheDocument();
	expect(screen.getByText("camera.webm")).toBeInTheDocument();
	expect(screen.getByText("Add video or audio, or drop files here")).toBeInTheDocument();
	unmount();
	mount();
	expect(screen.getByText("camera.webm")).toBeInTheDocument();
	fireEvent.keyDown(take(), { key: "Escape" });
	await waitFor(() => expect(screen.queryByText("camera.webm")).toBeNull());
	fireEvent.keyDown(take(), { key: "Enter" });
	expect(screen.getByText("camera.webm")).toBeInTheDocument();
});

it("adds picked files and says where they went", async () => {
	tracks.addMediaTrack.mockResolvedValueOnce({
		trackIds: ["v1"],
		label: "Camera 2",
		aligned: true,
		offsetSec: 1.24,
		confidence: 0.9,
	});
	mount();
	act(() => useProjectStore.getState().setCurrentTime(4));
	fireEvent.click(screen.getByText("+ Track"));
	await waitFor(() =>
		expect(readout()).toHaveTextContent("Camera 2 lined up by its sound, +1.24 s"),
	);
	expect(tracks.addMediaTrack).toHaveBeenCalledWith("/m/DJI_0042.MP4", { atSec: 4 });
	tracks.addMediaTrack.mockRejectedValueOnce(new Error("Disk full."));
	fireEvent.click(screen.getByText("+ Track"));
	await waitFor(() =>
		expect(readout()).toHaveTextContent("Could not add DJI_0042.MP4. Disk full."),
	);
});

it("removes a hand-added track with Delete, and nothing else", async () => {
	mount();
	fireEvent.click(screen.getByRole("button", { name: "cut 1 s" }));
	fireEvent.keyDown(screen.getByRole("button", { name: "cut 1 s" }), { key: "Delete" });
	expect(tracks.removeMediaTrack).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "track Bed" }));
	fireEvent.keyDown(screen.getByRole("button", { name: "track Bed" }), { key: "Delete" });
	await waitFor(() => expect(tracks.removeMediaTrack).toHaveBeenCalledWith("bed1"));
	expect(readout()).toHaveTextContent("Bed removed");
});

it("announces and highlights an outside edit once, but not a project switch", () => {
	mount();
	const next = document();
	next.timeline.trimRanges.push({
		...next.timeline.trimRanges[0],
		id: "new",
		startSec: 7,
		endSec: 8.5,
	});
	act(() => useProjectStore.getState().setDocument(next, { history: false }));
	expect(readout()).toHaveTextContent("1 cut added");
	expect(screen.getByRole("button", { name: "cut 1.5 s" })).toHaveAttribute("data-fresh");
	expect(screen.getByRole("button", { name: "cut 1 s" })).not.toHaveAttribute("data-fresh");
	const other = document();
	other.project.id = "q";
	other.htmlEffects = [];
	act(() => useProjectStore.setState({ projectId: "q", document: other }));
	expect(readout()).toBeEmptyDOMElement();
});

it("edits a component without announcing it as the agent's work", async () => {
	const saveDocument = vi.fn(async (doc: AxcutDocument) => {
		useProjectStore.setState({ document: documentSchema.parse(doc) });
		return true;
	});
	useProjectStore.setState({ saveDocument });
	mount();
	fireEvent.doubleClick(screen.getByRole("button", { name: "component card" }));
	fireEvent.change(screen.getByLabelText("End"), { target: { value: "0:01" } });
	fireEvent.click(screen.getByText("Save"));
	expect(screen.getByRole("alert")).toHaveTextContent("The end must come after the start.");
	fireEvent.change(screen.getByLabelText("End"), { target: { value: "0:07" } });
	fireEvent.click(screen.getByText("Save"));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	// Output second 7 is ruler second 8. The start was not touched.
	expect(useProjectStore.getState().document?.htmlEffects?.[0]).toMatchObject({
		startMs: 4000,
		endMs: 8000,
		html: "<b>Hi</b>",
	});
	expect(readout()).toHaveTextContent("COMPONENT card");
	expect(readout()).not.toHaveTextContent("changed");
});

it("reads film frames only while the preview is not playing, and never from a WebM", () => {
	vi.useFakeTimers();
	const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
	getContext.mockReturnValue({ scale: vi.fn() } as never);
	const create = vi.spyOn(globalThis.document, "createElement");
	const opened = () => create.mock.calls.filter(([tag]) => String(tag) === "video").length;
	const film = (path: string, playing: boolean) => (
		<Filmstrip
			path={path}
			segments={[{ start: 0, end: 10, sourceStart: 0 }]}
			view={viewport(null, rawAxis(10), 1000)}
			height={32}
			playing={playing}
		/>
	);
	const { rerender } = render(film("/m/screen.mp4", true));
	vi.advanceTimersByTime(1000);
	expect(opened()).toBe(0);
	rerender(film("/m/screen.mp4", false));
	vi.advanceTimersByTime(1000);
	expect(opened()).toBe(1);
	rerender(film("/m/camera.webm", false));
	vi.advanceTimersByTime(1000);
	expect(opened()).toBe(1);
	vi.useRealTimers();
	vi.restoreAllMocks();
});
