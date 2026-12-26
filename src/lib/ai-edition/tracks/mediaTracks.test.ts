// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AxcutDocument, documentSchema } from "../schema";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: { save } } }));

import { useProjectStore } from "../store/projectStore";
import { undo } from "../store/undo";
import { addMediaTrack, removeMediaTrack } from "./mediaTracks";

const document = documentSchema.parse({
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
			{
				id: "c",
				assetId: "take",
				timelineStartSec: 0,
				timelineEndSec: 20,
				sourceStartSec: 0,
				sourceEndSec: 20,
				origin: "agent",
			},
		],
	},
});
const open = () => useProjectStore.getState().document as AxcutDocument;

beforeEach(() => {
	save.mockImplementation(async (next: AxcutDocument) => ({ success: true, document: next }));
	useProjectStore.setState({ projectId: "p", document, status: "ready", currentTimeSec: 6 });
	(window as unknown as { electronAPI: unknown }).electronAPI = {
		readMedia: async (path: string) => ({
			file: {
				path,
				label: path.slice(1),
				durationSec: 9,
				video: { width: 1280, height: 720, fps: 30, codec: "h264" },
				soundTracks: 1,
			},
			alignment: null,
			confidence: 0.1,
		}),
	};
});
afterEach(() => vi.clearAllMocks());

describe("addMediaTrack", () => {
	it("saves the track at the playhead, and one undo takes it out", async () => {
		const added = await addMediaTrack("/cam.mov");
		expect(added).toMatchObject({ label: "cam.mov", aligned: false, offsetSec: 6 });
		expect(added.trackIds).toEqual([open().videoTracks[0].id, open().audioTracks[0].id]);

		expect(undo()).toBe(true);
		expect(open()).toEqual(document);
	});

	it("keeps both of two files dropped together", async () => {
		await Promise.all([addMediaTrack("/a.mov"), addMediaTrack("/b.mov")]);
		expect(open().videoTracks.map((t) => t.label)).toEqual(["a.mov", "b.mov"]);
		await removeMediaTrack(open().videoTracks[0].id);
		expect(open().videoTracks.map((t) => t.label)).toEqual(["b.mov"]);
		expect(open().assets.map((a) => a.label)).toEqual(["take", "b.mov"]);
	});

	it("says so when the file cannot be read, and still adds the next one", async () => {
		const { readMedia } = window.electronAPI;
		window.electronAPI.readMedia = async () => {
			throw new Error("no picture");
		};
		await expect(addMediaTrack("/x.mov")).rejects.toThrow("no picture");
		window.electronAPI.readMedia = readMedia;
		await addMediaTrack("/cam.mov", { atSec: 2 });
		expect(open().videoTracks[0].startMs).toBe(2000);
	});
});
