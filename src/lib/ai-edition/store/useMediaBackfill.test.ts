// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AxcutDocument } from "../schema";
import { axcutSchemaVersion } from "../schema";
import { useProjectStore } from "./projectStore";
import { useMediaBackfill } from "./useMediaBackfill";

const renderBackfill = () => renderHook(() => useMediaBackfill());

const probeVideoDurationMock = vi.hoisted(() => vi.fn());
const probeVideoDimensionsMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue({ width: 1920, height: 1080 }),
);
const probeAudioDurationMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const toastErrorMock = vi.hoisted(() => vi.fn());
// Real implementation unless a test forces an answer (the backfill's timeout branch).
const waitForDocumentSavesMock = vi.hoisted(() => vi.fn());

vi.mock("./projectStore", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./projectStore")>();
	waitForDocumentSavesMock.mockImplementation(actual.waitForDocumentSaves);
	return { ...actual, waitForDocumentSaves: waitForDocumentSavesMock };
});

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

vi.mock("../timeline/duration", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../timeline/duration")>();
	return {
		...actual,
		probeVideoDuration: probeVideoDurationMock,
		probeVideoDimensions: probeVideoDimensionsMock,
		probeAudioDuration: probeAudioDurationMock,
	};
});

const bridgeMocks = vi.hoisted(() => ({
	get: vi.fn(),
	create: vi.fn(),
	save: vi.fn(),
	addAsset: vi.fn(),
	removeAsset: vi.fn(),
	listProjects: vi.fn(),
}));

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		aiEdition: {
			get: bridgeMocks.get,
			create: bridgeMocks.create,
			save: bridgeMocks.save,
			addAsset: bridgeMocks.addAsset,
			removeAsset: bridgeMocks.removeAsset,
			listProjects: bridgeMocks.listProjects,
		},
	},
}));

const sampleDoc: AxcutDocument = {
	// ponytail: the bridge contract after the migration hoist is the CURRENT version —
	// every load site (DocumentService, browserShim) runs `migrateRawDocumentToCurrent`
	// before returning, and the renderer's `parseDocument` is a pure current-version
	// validator. Test fixtures model the post-hoist contract, so they read the version
	// off `axcutSchemaVersion` instead of restating it.
	// Annotated `AxcutDocument` rather than left to inference: the document type
	// pins `schemaVersion` to the LITERAL 8 and `kind` to `"video"`, both of which
	// an unannotated object literal widens — and the annotation makes every
	// required field (`cameraTrack`) a compile error when it is missing instead of
	// a fixture that silently drifts from the schema.
	schemaVersion: axcutSchemaVersion,
	project: {
		id: "proj_test",
		title: "Test",
		createdAt: "2026-06-25T10:00:00.000Z",
		updatedAt: "2026-06-25T10:00:00.000Z",
		primaryAssetId: "asset_1",
	},
	assets: [
		{
			id: "asset_1",
			kind: "video",
			label: "screen.webm",
			originalPath: "/tmp/screen.webm",
			durationSec: 30,
			video: { codec: "unknown", width: 1920, height: 1080, fps: 0 },
			// No webcam was recorded alongside this screen capture.
			cameraTrack: null,
		},
	],
	transcript: null,
	transcripts: [],
	timeline: {
		clips: [
			{
				id: "clip_a",
				assetId: "asset_1",
				sourceStartSec: 0,
				sourceEndSec: 10,
				timelineStartSec: 0,
				timelineEndSec: 10,
				wordRefs: [],
				origin: "user",
				reason: "",
			},
		],
		gaps: [],
		trimRanges: [],
		muteRanges: [],
		speedRanges: [],
		captionRanges: [],
	},
	annotations: [],
	zoomRanges: [],
	videoTracks: [],
	audioTracks: [],
	legacyEditor: null,
};

describe("useMediaBackfill fills in missing source dimensions on load", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeVideoDimensionsMock.mockReset();
		probeVideoDimensionsMock.mockResolvedValue({ width: 1920, height: 1080 });
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	// The reported bug: a project saved with a duration but no probed `video` dims (nothing
	// re-probes it on open) drops that clip from everything reading asset.video — the ratio
	// picker's ORIGINAL list, the output resolution, the export badges.
	it("probes a used asset that has a duration but no video dims, and persists them", async () => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [{ ...sampleDoc.assets[0], video: undefined }],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1);
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	// A fresh recording: the document is rewritten (duration, camera link, auto-zoom) while
	// the probe is still out. That re-render used to cancel the probe's write for good.
	it("still persists probed dims when the document changes while the probe is running", async () => {
		let resolveProbe!: (dims: { width: number; height: number }) => void;
		probeVideoDimensionsMock.mockReturnValue(
			new Promise((resolve) => {
				resolveProbe = resolve;
			}),
		);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));
		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await act(async () => {
			resolveProbe({ width: 1080, height: 1920 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1080, height: 1920 });
	});

	// The fresh-recording auto-zooms are saved while the probe is out. The store only takes
	// them once that save returns, so a backfill built on the store before then erased them.
	it("keeps a save that is still in flight when the probe resolves", async () => {
		let resolveProbe!: (dims: { width: number; height: number }) => void;
		probeVideoDimensionsMock.mockReturnValue(
			new Promise((resolve) => {
				resolveProbe = resolve;
			}),
		);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));

		let releaseZoomSave!: () => void;
		const zoomSaveGate = new Promise<void>((resolve) => {
			releaseZoomSave = resolve;
		});
		bridgeMocks.save.mockImplementationOnce(async (doc: typeof sampleDoc) => {
			await zoomSaveGate;
			return { success: true, document: doc };
		});
		const zoomed = {
			...unprobed,
			zoomRanges: [
				{ id: "zoom_1", startMs: 0, endMs: 1000, depth: 3, focus: { cx: 0.5, cy: 0.5 } },
			],
		} as AxcutDocument;
		let zoomSave!: Promise<boolean>;
		act(() => {
			zoomSave = useProjectStore.getState().saveDocument(zoomed, { history: true });
		});
		await act(async () => {
			resolveProbe({ width: 1080, height: 1920 });
			await new Promise((r) => setTimeout(r, 0));
		});
		await act(async () => {
			releaseZoomSave();
			await zoomSave;
		});

		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(2));
		await waitFor(() => {
			const doc = useProjectStore.getState().document;
			expect(doc?.zoomRanges).toHaveLength(1);
			expect(doc?.assets.find((a) => a.id === "asset_1")?.video).toMatchObject({
				width: 1080,
				height: 1920,
			});
		});
	});

	// A wait that times out says nothing about what landed, so the backfill writes nothing.
	// It must not leave the asset marked attempted either, or no later run ever probes it.
	it("probes again on the next document change after the save wait timed out", async () => {
		waitForDocumentSavesMock.mockResolvedValueOnce("timeout");
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(waitForDocumentSavesMock).toHaveBeenCalledTimes(1));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();

		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(2);
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	it("leaves an asset that already has video dims untouched", async () => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc, // asset_1 already carries 1920x1080
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		// Give any stray effect a chance to fire before asserting it didn't.
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(probeVideoDimensionsMock).not.toHaveBeenCalled();
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});

	// #1610: a long fragmented-MP4 take outlasted the 5 s probe, and that one failure was final
	// for the session, so the editor stretched the picture. The backfill waits longer and
	// tries again on a later document change.
	it("waits longer than an insert probe and retries a failed probe on a later change", async () => {
		probeVideoDimensionsMock.mockResolvedValueOnce(null);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock.mock.calls[0][1]).toBeGreaterThanOrEqual(60_000);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();

		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(2);
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	it("stops probing an unreadable file after a bounded number of attempts", async () => {
		probeVideoDimensionsMock.mockResolvedValue(null);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		for (let revision = 2; revision < 8; revision++) {
			await act(async () => {
				await new Promise((r) => setTimeout(r, 0));
			});
			act(() => {
				useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision });
			});
		}
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(3);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});

	// A successful probe whose save was deferred is not a failure: it must not use up the
	// attempts, or a busy save queue would end the backfill for the session.
	it("keeps retrying a successful probe whose save keeps timing out", async () => {
		for (let i = 0; i < 3; i++) waitForDocumentSavesMock.mockResolvedValueOnce("timeout");
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		for (let revision = 2; revision < 5; revision++) {
			await waitFor(() => expect(waitForDocumentSavesMock).toHaveBeenCalledTimes(revision - 1));
			await act(async () => {
				await new Promise((r) => setTimeout(r, 0));
			});
			act(() => {
				useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision });
			});
		}
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(4);
	});

	it("retries a successful probe whose save failed on a later change", async () => {
		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "disk full" });
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(2));
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	// A save that never settles must not hold the batch chain, or the asset stays reserved and
	// no later change ever probes it again.
	it("releases a batch whose save never settles once the deadline passes", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let settleHungSave!: () => void;
		try {
			bridgeMocks.save.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						settleHungSave = () => resolve({ success: false, error: "hung" });
					}),
			);
			const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
			useProjectStore.setState({
				projectId: "proj_test",
				document: unprobed,
				revision: 1,
				status: "ready",
				error: null,
			});
			renderBackfill();
			await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
			await act(async () => {
				await vi.advanceTimersByTimeAsync(10_000);
			});
			act(() => {
				useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
			});
			await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(2));
			// Settle it so the store's in-flight count does not leak into the next test.
			await act(async () => {
				settleHungSave();
				await vi.advanceTimersByTimeAsync(0);
			});
			await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(2));
		} finally {
			vi.useRealTimers();
		}
	});

	// A run started while an earlier asset is still probing must not take a later asset of
	// the first batch: it would be probed twice.
	it("does not probe a queued asset again from a run started while the batch is out", async () => {
		let resolveFirst!: (dims: { width: number; height: number }) => void;
		probeVideoDimensionsMock.mockImplementation((url: string) =>
			url.includes("first")
				? new Promise((resolve) => {
						resolveFirst = resolve;
					})
				: Promise.resolve({ width: 1280, height: 720 }),
		);
		const first = { ...sampleDoc.assets[0], originalPath: "/tmp/first.webm", video: undefined };
		const second = {
			...sampleDoc.assets[0],
			id: "asset_2",
			originalPath: "/tmp/second.webm",
			video: undefined,
		};
		const twoAssets: AxcutDocument = {
			...sampleDoc,
			assets: [first, second],
			timeline: {
				...sampleDoc.timeline,
				clips: [
					...sampleDoc.timeline.clips,
					{ ...sampleDoc.timeline.clips[0], id: "clip_b", assetId: "asset_2" },
				],
			},
		};
		useProjectStore.setState({
			projectId: "proj_test",
			document: twoAssets,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));
		act(() => {
			useProjectStore.setState({ document: { ...twoAssets, zoomRanges: [] }, revision: 2 });
		});
		await act(async () => {
			resolveFirst({ width: 1920, height: 1080 });
			await new Promise((r) => setTimeout(r, 0));
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		const secondCalls = probeVideoDimensionsMock.mock.calls.filter(([url]) =>
			String(url).includes("second"),
		);
		expect(secondCalls).toHaveLength(1);
	});

	// toFileUrl throws on a path it cannot encode. That must count as one failed probe, not
	// strand the batch: the readable asset after it still gets its dims saved.
	it("still saves the rest of the batch when one path cannot be turned into a URL", async () => {
		const broken = {
			...sampleDoc.assets[0],
			originalPath: "/tmp/bad\uD800.webm",
			video: undefined,
		};
		const readable = {
			...sampleDoc.assets[0],
			id: "asset_2",
			originalPath: "/tmp/readable.webm",
			video: undefined,
		};
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [broken, readable],
				timeline: {
					...sampleDoc.timeline,
					clips: [
						...sampleDoc.timeline.clips,
						{ ...sampleDoc.timeline.clips[0], id: "clip_b", assetId: "asset_2" },
					],
				},
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		const assets = useProjectStore.getState().document?.assets;
		expect(assets?.find((a) => a.id === "asset_2")?.video).toMatchObject({ width: 1920 });
		expect(assets?.find((a) => a.id === "asset_1")?.video).toBeUndefined();
	});

	// Two batches that wait on the same save must not both build on the same document: the
	// second save would drop the first one's dimensions while that asset stays marked probed.
	it("keeps both batches' dimensions when their saves would overlap", async () => {
		let releaseSaves!: () => void;
		const saves = new Promise<"drained">((resolve) => {
			releaseSaves = () => resolve("drained");
		});
		waitForDocumentSavesMock.mockImplementationOnce(() => saves);
		waitForDocumentSavesMock.mockImplementationOnce(() => saves);
		const second = {
			...sampleDoc.assets[0],
			id: "asset_2",
			originalPath: "/tmp/second.webm",
			video: undefined,
		};
		const doc: AxcutDocument = {
			...sampleDoc,
			assets: [{ ...sampleDoc.assets[0], video: undefined }, second],
		};
		useProjectStore.setState({
			projectId: "proj_test",
			document: doc,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => expect(waitForDocumentSavesMock).toHaveBeenCalledTimes(1));
		// asset_2 enters the timeline while the first batch waits: a second batch probes it.
		act(() => {
			useProjectStore.setState({
				document: {
					...doc,
					timeline: {
						...doc.timeline,
						clips: [
							...doc.timeline.clips,
							{ ...doc.timeline.clips[0], id: "clip_b", assetId: "asset_2" },
						],
					},
				},
				revision: 2,
			});
		});
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(2));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
			releaseSaves();
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(2));
		const assets = useProjectStore.getState().document?.assets;
		expect(assets?.find((a) => a.id === "asset_1")?.video).toMatchObject({ width: 1920 });
		expect(assets?.find((a) => a.id === "asset_2")?.video).toMatchObject({ width: 1920 });
	});

	it("does not re-probe a used asset with no reachable file more than once", async () => {
		probeVideoDimensionsMock.mockResolvedValue(null); // probe fails (unreadable file)
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [{ ...sampleDoc.assets[0], video: undefined }],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		const { rerender } = renderBackfill();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		rerender();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		// Attempted once; the failure is remembered so a document change doesn't spin it again.
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

describe("useMediaBackfill audio", () => {
	// #350 regression: a failed import-time probe leaves durationSec at 0, which
	// makes the playback window zero-length. The on-load backfill re-probes and
	// stamps the real duration onto the asset AND the track, so it can play again.
	it("backfills a missing audio duration on load", async () => {
		probeAudioDurationMock.mockResolvedValue(12.5);
		// Asset imported with an unknown duration (probe failed), and a track that
		// cached the resulting 0.
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [
					...sampleDoc.assets,
					{
						id: "audio_2",
						kind: "audio",
						label: "bgm.mp3",
						originalPath: "/tmp/bgm.mp3",
						cameraTrack: null,
					},
				],
				audioTracks: [
					{
						id: "trk_2",
						assetId: "audio_2",
						kind: "music" as const,
						startMs: 0,
						endMs: 1,
						durationSec: 0,
						offsetMs: 0,
						gainDb: 0,
						loop: false,
						fadeInMs: 0,
						fadeOutMs: 0,
						muted: false,
						label: "bgm.mp3",
						origin: "user" as const,
					},
				],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderBackfill();
		await waitFor(() => {
			const doc = useProjectStore.getState().document;
			expect(doc?.assets.find((a) => a.id === "audio_2")?.durationSec).toBe(12.5);
			expect(doc?.audioTracks[0]?.durationSec).toBe(12.5);
		});
		expect(probeAudioDurationMock).toHaveBeenCalledTimes(1);
	});
});
