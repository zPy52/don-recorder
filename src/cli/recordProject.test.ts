import { describe, expect, it, vi } from "vitest";
import { parseDocumentFile } from "@/lib/ai-edition/schema";
import { buildNativeClipList, buildSceneDescription } from "@/native/sceneDescription";
import { makeTakeDocument } from "./recordProject";

const session = {
	createdAt: 1700000000000,
	screenVideoPath: "/takes/screencast.mp4",
	screenDurationMs: 6532,
	webcamVideoPath: "/takes/camera.mp4",
	webcamOffsetMs: -125.75,
	cursorCaptureMode: "editable-overlay" as const,
};

describe("CLI recording document", () => {
	it("creates an exportable timeline with measured media and a synced camera", async () => {
		const probe = vi.fn(async (file: string) =>
			file === session.screenVideoPath
				? { width: 1920, height: 1080, durationMs: 6550 }
				: { width: 1280, height: 720, durationMs: 6820 },
		);
		const taken = await makeTakeDocument(session, 7000, probe);
		const doc = parseDocumentFile(JSON.parse(JSON.stringify(taken)));
		expect(doc.project.title).toBe("screencast");
		expect(doc.assets[0]).toMatchObject({
			id: doc.project.primaryAssetId,
			durationSec: 6.532,
			originalPath: session.screenVideoPath,
			video: { width: 1920, height: 1080 },
			cameraTrack: { width: 1280, height: 720, offsetMs: -126, visible: true },
		});
		expect(buildNativeClipList(doc)).toMatchObject([
			{
				screenPath: session.screenVideoPath,
				webcamPath: session.webcamVideoPath,
				webcamOffsetSec: -0.126,
				sourceEndSec: 6.532,
			},
		]);
		expect(buildSceneDescription(doc).zoomRegions).toEqual([]);
		expect(doc.legacyEditor).toMatchObject({
			padding: 0,
			frame: "none",
			autoZoomEnabled: false,
			cursorSize: 0.85,
		});
	});
	it("uses browser metadata without a native duration, and keeps a camera link if probing failed", async () => {
		const doc = await makeTakeDocument(
			{ ...session, screenDurationMs: undefined },
			9000,
			async (file) => {
				if (file !== session.screenVideoPath) throw new Error("offline camera");
				return { width: 1024, height: 768, durationMs: 8150 };
			},
		);
		expect(doc.timeline.clips[0].timelineEndSec).toBe(8.15);
		expect(doc.assets[0].cameraTrack?.sourcePath).toBe(session.webcamVideoPath);
		expect(doc.assets[0].cameraTrack?.width).toBeUndefined();
	});
	it("can seed screen-only WebM from elapsed time when the browser reports no duration", async () => {
		const doc = await makeTakeDocument(
			{ createdAt: 1, screenVideoPath: "C:\\recordings\\take.webm" },
			12500,
			async () => ({ width: 800, height: 600, durationMs: 0 }),
		);
		expect(doc.project.title).toBe("take");
		expect(doc.timeline.clips[0].sourceEndSec).toBe(12.5);
		expect(doc.assets[0].cameraTrack).toBeNull();
	});
});
