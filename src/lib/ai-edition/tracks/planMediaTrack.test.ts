import { describe, expect, it } from "vitest";
import { type AxcutDocument, documentSchema } from "../schema";
import { assetCanCarrySpeech } from "../transcription/status";
import { type AddedFile, planMediaTrack, removeMediaTrackFrom } from "./planMediaTrack";

/** Source 0 to 10 of the take at the start of the ruler, then source 12 to 20. */
function take(): AxcutDocument {
	return documentSchema.parse({
		schemaVersion: 9,
		project: {
			id: "p",
			title: "t",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: "take",
		},
		assets: [{ id: "take", label: "take", originalPath: "/take.mp4", durationSec: 20 }],
		timeline: {
			clips: [
				[0, 5, 0],
				[5, 10, 5],
				[10, 18, 12],
			].map(([start, end, source]) => ({
				id: `c${start}`,
				assetId: "take",
				timelineStartSec: start,
				timelineEndSec: end,
				sourceStartSec: source,
				sourceEndSec: source + end - start,
				origin: "agent",
			})),
		},
	});
}

const camera: AddedFile = {
	path: "/cam.mov",
	label: "cam.mov",
	durationSec: 60,
	video: { width: 1920, height: 1080, fps: 30, codec: "h264" },
	soundTracks: 1,
};
const sound: AddedFile = { ...camera, path: "/mic.wav", label: "mic.wav", video: undefined };
const heard = (lagSec: number, pieces?: { fromSec: number; toSec: number; lagSec: number }[]) => ({
	assetId: "take",
	lagSec,
	confidence: 1,
	driftPpm: 0,
	pieces: pieces ?? [{ fromSec: -Infinity, toSec: Infinity, lagSec }],
});
const spans = (plan: { videoTracks: AxcutDocument["videoTracks"] }) =>
	plan.videoTracks.map((t) => [t.startMs, t.endMs, t.sourceStartSec]);

describe("planMediaTrack", () => {
	it("follows the take across a stretch that was taken out", () => {
		const plan = planMediaTrack(take(), camera, heard(2.5), 0, "user");
		expect(spans(plan)).toEqual([
			[0, 10000, 2.5],
			[10000, 18000, 14.5],
		]);
		expect(plan).toMatchObject({ aligned: true, offsetSec: -2.5, confidence: 1 });
		expect(documentSchema.parse(plan.document)).toEqual(plan.document);
	});

	it("keeps to what the file covers", () => {
		expect(spans(planMediaTrack(take(), camera, heard(-3.2504), 0, "user"))[0]).toEqual([
			3251, 10000, 0.0006,
		]);
		const short = { ...camera, durationSec: 8 };
		expect(spans(planMediaTrack(take(), short, heard(1), 0, "user"))).toEqual([[0, 7000, 1]]);
	});

	it("starts a piece where a drifting clock needs it", () => {
		const plan = planMediaTrack(
			take(),
			camera,
			heard(2, [
				{ fromSec: -Infinity, toSec: 6, lagSec: 2 },
				{ fromSec: 6, toSec: Infinity, lagSec: 2.03 },
			]),
			0,
			"user",
		);
		expect(spans(plan)).toEqual([
			[0, 6000, 2],
			[6000, 10000, 8.03],
			[10000, 18000, 14.03],
		]);
	});

	it("brings a camera's sound along muted, and a sound file to be heard", () => {
		const withCamera = planMediaTrack(take(), camera, heard(2.5), 0, "user");
		expect(withCamera.audioTracks.every((t) => t.muted)).toBe(true);
		expect(withCamera.audioTracks[0]).toMatchObject({ startMs: 0, offsetMs: 2500 });
		const withMic = planMediaTrack(take(), sound, heard(2.5), 0, "user");
		expect(withMic.videoTracks).toEqual([]);
		expect(withMic.asset.kind).toBe("audio");
		expect(withMic.audioTracks.every((t) => !t.muted && t.kind === "voiceover")).toBe(true);
	});

	it("puts a file nothing matches at the playhead, and says so", () => {
		const plan = planMediaTrack(take(), camera, null, 4, "user");
		expect(spans(plan)).toEqual([[4000, 18000, 0]]);
		expect(plan).toMatchObject({ aligned: false, offsetSec: 4, confidence: 0 });
		expect(planMediaTrack(take(), sound, null, 4, "user").audioTracks[0].kind).toBe("music");
	});

	it("does the same when the part it matches is not on the timeline", () => {
		expect(planMediaTrack(take(), camera, heard(-19.99), 3, "user")).toMatchObject({
			aligned: false,
			offsetSec: 3,
		});
	});

	it("comes out again whole, and leaves a sound that was switched on", () => {
		const before = take();
		const plan = planMediaTrack(before, camera, heard(2.5), 0, "user");
		expect(removeMediaTrackFrom(plan.document, plan.videoTracks[1].id)).toEqual(before);
		const switched = {
			...plan.document,
			audioTracks: plan.document.audioTracks.map((t) => ({ ...t, muted: false })),
		};
		const left = removeMediaTrackFrom(switched, plan.videoTracks[0].id);
		expect(left.videoTracks).toEqual([]);
		expect(left.audioTracks).toHaveLength(plan.audioTracks.length);
		expect(left.assets).toHaveLength(2);
	});
});

describe("transcription", () => {
	it("leaves an added camera out until its sound is switched on", () => {
		const { document, asset } = planMediaTrack(take(), camera, heard(2.5), 0, "user");
		expect(assetCanCarrySpeech(document, "take")).toBe(true);
		expect(assetCanCarrySpeech(document, asset.id)).toBe(false);
		const audioTracks = document.audioTracks.map((track) => ({ ...track, muted: false }));
		expect(assetCanCarrySpeech({ ...document, audioTracks }, asset.id)).toBe(true);
	});
});
