// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AxcutClip } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTransport } from "./useTransport";

const CLIPS: AxcutClip[] = [
	{
		id: "a",
		assetId: "take",
		sourceStartSec: 3,
		sourceEndSec: 8,
		timelineStartSec: 0,
		timelineEndSec: 5,
		wordRefs: [],
		origin: "user",
		reason: "",
	},
];

function fakeVideo() {
	const video = document.createElement("video");
	let paused = true;
	Object.defineProperty(video, "paused", { get: () => paused });
	video.play = vi.fn(async () => {
		paused = false;
		video.dispatchEvent(new Event("play"));
	});
	video.pause = vi.fn(() => {
		paused = true;
		video.dispatchEvent(new Event("pause"));
	});
	return video;
}

const playhead = () => useProjectStore.getState().currentTimeSec;

beforeEach(() => useProjectStore.setState({ currentTimeSec: 0, playing: false }));

describe("useTransport", () => {
	it("steps within the ruler", () => {
		const { result } = renderHook(() => useTransport(CLIPS));
		act(() => result.current.step(-1));
		expect(playhead()).toBe(0);
		act(() => result.current.step(4.5));
		act(() => result.current.step(1));
		expect(playhead()).toBe(5);
		expect(result.current.seekTarget).toMatchObject({ timeSec: 5, requestId: 3 });
	});

	it("reports what the video does, not what was asked", async () => {
		const video = fakeVideo();
		const { result } = renderHook(() => useTransport(CLIPS));
		act(() => result.current.setVideo(video));
		await act(async () => result.current.toggle());
		expect(useProjectStore.getState().playing).toBe(true);
		await act(async () => result.current.toggle());
		expect(useProjectStore.getState().playing).toBe(false);
	});

	it("plays again from the start when the playhead is at the end", async () => {
		const video = fakeVideo();
		const { result } = renderHook(() => useTransport(CLIPS));
		act(() => result.current.setVideo(video));
		act(() => result.current.toEnd());
		await act(async () => result.current.toggle());
		expect(playhead()).toBe(0);
		expect(video.currentTime).toBe(3);
		expect(video.play).toHaveBeenCalledOnce();
	});
});
