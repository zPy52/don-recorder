import { describe, expect, it } from "vitest";
import {
	buildNativeClipList,
	buildSceneDescription,
	resolveVisibleClips,
} from "@/native/sceneDescription";
import { type AxcutDocument, documentSchema } from "../schema";
import { resolveNativePosition } from "../timeline/timelineMap";
import { videoTrackProblems } from "./videoTracks";

/** A 20 s take laid on the ruler as [0, 12] and, from source 14, [12, 18]. 5 to 6 s is cut. */
function take(patch: Record<string, unknown> = {}): AxcutDocument {
	return documentSchema.parse({
		schemaVersion: 9,
		project: {
			id: "p",
			title: "t",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: "take",
		},
		assets: [
			{
				id: "take",
				label: "take",
				originalPath: "/take.mp4",
				durationSec: 20,
				video: { width: 1920, height: 1080 },
			},
			{
				id: "cam",
				label: "cam",
				originalPath: "/cam.mov",
				durationSec: 30,
				video: { width: 1080, height: 1920 },
			},
			{
				id: "demo",
				label: "demo",
				originalPath: "/demo.mp4",
				durationSec: 6,
				video: { width: 1280, height: 720 },
			},
		],
		timeline: {
			clips: [
				{
					id: "a",
					assetId: "take",
					sourceStartSec: 0,
					sourceEndSec: 12,
					timelineStartSec: 0,
					timelineEndSec: 12,
					origin: "user",
				},
				{
					id: "b",
					assetId: "take",
					sourceStartSec: 14,
					sourceEndSec: 20,
					timelineStartSec: 12,
					timelineEndSec: 18,
					origin: "user",
				},
			],
			trimRanges: [
				{ id: "cut", assetId: "take", clipId: "a", startSec: 5, endSec: 6, origin: "user" },
			],
		},
		...patch,
	});
}

const track = (patch: Record<string, unknown>) => ({
	id: "t",
	assetId: "cam",
	startMs: 0,
	endMs: 18000,
	sourceStartSec: 3,
	...patch,
});

describe("video tracks", () => {
	it("leaves a document without them as it was", () => {
		const document = take();
		expect(resolveVisibleClips(document).map((c) => c.id)).toEqual(["a_seg1", "a_seg2", "b"]);
		expect(buildNativeClipList(document)[0]).toEqual({
			screenPath: "/take.mp4",
			webcamPath: "",
			sourceStartSec: 0,
			sourceEndSec: 5,
			webcamOffsetSec: 0,
			hasAudio: true,
		});
	});

	it("gives the take a camera, in time on both sides of a cut and of a clip boundary", () => {
		const clips = buildNativeClipList(take({ videoTracks: [track({})] }));
		expect(clips.map((c) => [c.screenPath, c.webcamPath, c.soundContinues])).toEqual(
			Array(3).fill(["/take.mp4", "/cam.mov", undefined]),
		);
		// Camera time at a clip's start = ruler + 3 (the ruler keeps the place of the cut).
		expect(clips.map((c) => c.sourceStartSec - c.webcamOffsetSec)).toEqual([3, 9, 15]);
	});

	it("splits where a track starts and ends, and lets the recording's sound run on", () => {
		const document = take({ videoTracks: [track({ startMs: 2000, endMs: 8000 })] });
		const clips = buildNativeClipList(document);
		expect(
			clips.map((c) => [c.sourceStartSec, c.sourceEndSec, c.webcamPath, c.soundContinues ?? false]),
		).toEqual([
			[0, 2, "", false],
			[2, 5, "/cam.mov", true],
			[6, 8, "/cam.mov", false],
			[8, 12, "", true],
			[14, 20, "", false],
		]);
		expect(buildSceneDescription(document).clips).toEqual(clips);
		// The pieces stay on the compressed programme, back to back.
		expect(resolveVisibleClips(document).map((c) => c.timelineStartSec)).toEqual([0, 2, 5, 7, 11]);
	});

	it("shows another file as the main picture and keeps the take's sound", () => {
		const document = take({
			videoTracks: [
				track({ assetId: "demo", role: "screen", startMs: 7000, endMs: 9000, sourceStartSec: 1 }),
			],
		});
		const clips = buildNativeClipList(document);
		expect(clips[2]).toEqual({
			screenPath: "/demo.mp4",
			webcamPath: "",
			sourceStartSec: 1,
			sourceEndSec: 3,
			webcamOffsetSec: 0,
			hasAudio: true,
			soundPath: "/take.mp4",
			soundOffsetSec: 6,
			soundContinues: true,
		});
		const raw = document.timeline.clips;
		const at = resolveNativePosition(8, resolveVisibleClips(document), raw);
		expect([at?.clipIndex, at?.sourceTimeSec]).toEqual([2, 2]);
	});

	it("keeps a camera in time under another main picture", () => {
		const clips = buildNativeClipList(
			take({
				videoTracks: [
					track({}),
					track({ id: "d", assetId: "demo", role: "screen", startMs: 7000, endMs: 9000 }),
				],
			}),
		);
		const piece = clips[2];
		expect(piece.webcamPath).toBe("/cam.mov");
		expect(piece.sourceStartSec - piece.webcamOffsetSec).toBeCloseTo(10);
	});

	it("lets the later entry win, skips hidden ones, and stops at the end of the file", () => {
		const clips = buildNativeClipList(
			take({
				videoTracks: [
					track({ endMs: 4000 }),
					track({ id: "d", assetId: "demo", startMs: 2000, endMs: 18000, sourceStartSec: 4 }),
					track({ id: "h", visible: false }),
				],
			}),
		);
		// demo has 2 s left from 4 s in: it covers [2, 4] only.
		expect(clips.slice(0, 3).map((c) => [c.sourceStartSec, c.webcamPath])).toEqual([
			[0, "/cam.mov"],
			[2, "/demo.mp4"],
			[4, ""],
		]);
	});

	it("hands an effect in flight to both sides of a split, whole", () => {
		const scene = buildSceneDescription(
			take({
				videoTracks: [
					track({ assetId: "demo", role: "screen", startMs: 7000, endMs: 9000, sourceStartSec: 1 }),
				],
				zoomRanges: [
					{ id: "z", startMs: 6500, endMs: 8000, focus: { cx: 0.5, cy: 0.5 }, depth: 2 },
				],
				layoutRegions: [
					{ id: "l", startMs: 6500, endMs: 11000, preset: "picture-in-picture", transitionMs: 400 },
				],
			}),
		);
		const spans = (list: { clipIndex?: number; startSec: number; endSec: number }[]) =>
			list.map((r) => [r.clipIndex, r.startSec, r.endSec]);
		// Clip 2 is the demo file: ruler 7 is second 1 of it, so everything there is 6 s earlier.
		expect(spans(scene.zoomRegions)).toEqual([
			[1, 6.5, 8],
			[2, 0.5, 2],
			[3, 6.5, 8],
		]);
		const layouts = (scene.layoutRegions ?? []).filter((r) => r.startSec !== 0 && r.clipIndex < 4);
		expect(spans(layouts).filter(([, start]) => start === 6.5 || start === 0.5)).toEqual([
			[1, 6.5, 11],
			[2, 0.5, 5],
			[3, 6.5, 11],
		]);
	});

	it("lays a phone's upright camera out in its own shape", () => {
		const scene = buildSceneDescription(
			take({ videoTracks: [track({})], legacyEditor: { webcamMaskShape: "rectangle" } }),
		);
		const box = scene.layout.layoutByClip?.[0]?.webcamRect;
		expect(box).toBeTruthy();
		const ratio =
			((box?.width ?? 0) * scene.output.width) / ((box?.height ?? 1) * scene.output.height);
		expect(ratio).toBeCloseTo(1080 / 1920, 1);
	});

	it("says what is wrong with an entry", () => {
		expect(() => take({ videoTracks: [track({ endMs: 0 })] })).toThrow(/endMs must be greater/);
		expect(
			videoTrackProblems(
				take({ videoTracks: [track({ assetId: "nope" }), track({ id: "u", sourceStartSec: 30 })] }),
			),
		).toEqual([
			'videoTracks "t": assetId "nope" is not in assets. Add the file there.',
			'videoTracks "u": sourceStartSec 30 is past the end of "cam" (30 s).',
		]);
	});
});
