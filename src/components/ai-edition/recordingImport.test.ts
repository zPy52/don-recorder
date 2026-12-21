// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	documentAfterProbedDuration,
	PLACEHOLDER_DURATION_SEC,
	replaceTimeline as replaceTimelineOp,
} from "@/lib/ai-edition/document/timeline";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { undo } from "@/lib/ai-edition/store/undo";
import { clearHistory, past } from "@/lib/ai-edition/store/undoStack";
import { probeVideoDuration } from "@/lib/ai-edition/timeline/duration";
import { normalizeRecordingSession } from "@/lib/recordingSession";
import { runLoadedMetadataWrite } from "./NewEditorShell";
import { importPendingRecording, reportReadyRecording } from "./recordingImport";

// The first describe stubs the store actions, so the bridge is never reached
// there. The second one runs the REAL store against these, which is the only way
// to see what the import leaves on the undo stack.
const bridge = vi.hoisted(() => ({
	create: vi.fn(),
	addAsset: vi.fn(),
	save: vi.fn(),
	getTelemetry: vi.fn(async () => []),
}));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		aiEdition: bridge,
		cursor: { getTelemetry: bridge.getTelemetry },
	},
}));

vi.mock("@/lib/ai-edition/timeline/duration", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/ai-edition/timeline/duration")>()),
	probeVideoDuration: vi.fn(async () => null),
}));

// Typed to the store's own action signatures rather than cast through `any`:
// tsconfig.test.json typechecks this file in CI, so a stub that drifts from the
// contract it stands in for should fail there instead of passing silently.
// `createProject` returns a document because the real one does — the import path
// discards it, but a stub that lies about the shape is a stub that stops catching
// the day something starts reading it.
const createProject = vi.fn(
	async (title: string): Promise<AxcutDocument> =>
		createEmptyDocument({ projectId: "proj_stub", title }),
);
const addAsset = vi.fn(async (): Promise<null> => null);
const replaceTimeline = vi.fn(async () => undefined);

// Read before anything stubs them: the first describe replaces these actions on the
// live store, and `clear()` resets the DATA, not the actions.
const realActions = {
	createProject: useProjectStore.getState().createProject,
	addAsset: useProjectStore.getState().addAsset,
	replaceTimeline: useProjectStore.getState().replaceTimeline,
	saveDocument: useProjectStore.getState().saveDocument,
};

/** Stands in for the main-process recording slot: one value, set and read. */
function stubElectronApi(
	screenVideoPath: string | null,
	cursorCaptureMode: "editable-overlay" | "system" = "editable-overlay",
	warning?: string,
	screenDurationMs?: number,
) {
	let session = normalizeRecordingSession({
		screenVideoPath,
		createdAt: 0,
		cursorCaptureMode,
		screenDurationMs,
	});
	const api = {
		getCurrentRecordingSession: vi.fn(async () =>
			session ? { success: true, session, ...(warning ? { warning } : {}) } : { success: false },
		),
		setCurrentRecordingSession: vi.fn(async (next: typeof session) => {
			session = next;
			return { success: true };
		}),
	};
	// biome-ignore lint/suspicious/noExplicitAny: test-only stub of the contextBridge surface
	(window as any).electronAPI = api;
	return api;
}

describe("importPendingRecording", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		useProjectStore.setState({
			document: null,
			createProject,
			addAsset,
			replaceTimeline,
		});
	});

	it("does nothing when no recording is waiting", async () => {
		stubElectronApi(null);
		await expect(importPendingRecording()).resolves.toBe(false);
		expect(createProject).not.toHaveBeenCalled();
	});

	// The editor tells the user about a partial take when it opens the project.
	it("hands over why the take ended early once the import succeeded", async () => {
		stubElectronApi(
			"/recordings/recording-1.mp4",
			"editable-overlay",
			"Recording ended early (stream stopped). The part recorded until then was saved.",
		);
		const onWarning = vi.fn();

		await expect(importPendingRecording(onWarning)).resolves.toBe(true);

		expect(onWarning).toHaveBeenCalledTimes(1);
		expect(onWarning).toHaveBeenCalledWith(
			"Recording ended early (stream stopped). The part recorded until then was saved.",
		);
	});

	it("says nothing about a take that was stopped normally", async () => {
		stubElectronApi("/recordings/recording-1.mp4");
		const onWarning = vi.fn();

		await importPendingRecording(onWarning);

		expect(onWarning).not.toHaveBeenCalled();
	});

	it("imports the recording into a new project and consumes the hand-off", async () => {
		const api = stubElectronApi("C:\\recordings\\recording-1.mp4");

		await expect(importPendingRecording()).resolves.toBe(true);

		expect(createProject).toHaveBeenCalledTimes(1);
		expect(addAsset).toHaveBeenCalledWith("C:\\recordings\\recording-1.mp4", "recording-1.mp4");
		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith(null);
	});

	// The regression: the editor window is destroyed and recreated on every open,
	// so a session left in the slot was imported again — a second project on the
	// same recording, at default settings, with the user's saved ones stranded in
	// the first one.
	it("imports one recording once, however often the editor mounts", async () => {
		stubElectronApi("C:\\recordings\\recording-1.mp4");

		await importPendingRecording();
		await expect(importPendingRecording()).resolves.toBe(false);

		expect(createProject).toHaveBeenCalledTimes(1);
		expect(addAsset).toHaveBeenCalledTimes(1);
	});
});

// The whole hand-off, against the real store: stop the recording, land in the
// editor, press Ctrl+Z.
//
// The user has made no edit at this point -- the editor built this project for
// them, unattended, on mount. The seed below used to record itself as an undo
// step because `projectStore.replaceTimeline` hardcoded `{ history: true }` inside
// itself, where the option was invisible to its caller. So a brand-new project
// opened with `past.length === 1`, the first Ctrl+Z restored the state before the
// seed -- an empty timeline -- and `NewEditorShell`'s post-undo persist wrote that
// empty timeline to disk.
describe("what the recording import leaves on the undo stack", () => {
	const PROJECT_ID = "project_imported";
	const SCREEN_PATH = "/recordings/recording-1.webm";

	/** The document the main process actually returns from `addAsset`: an asset with
	 *  no `durationSec` (it stats the file, it does not probe it). */
	function withAsset(): AxcutDocument {
		const doc = createEmptyDocument({ projectId: PROJECT_ID, title: "Recording" });
		return {
			...doc,
			assets: [
				{
					id: "asset_1",
					kind: "video",
					label: "recording-1.webm",
					originalPath: SCREEN_PATH,
					cameraTrack: null,
				},
			],
			project: { ...doc.project, primaryAssetId: "asset_1" },
		};
	}

	beforeEach(() => {
		vi.clearAllMocks();
		useProjectStore.getState().clear();
		useProjectStore.setState(realActions);
		clearHistory();
		bridge.create.mockImplementation(async () => ({
			success: true,
			document: createEmptyDocument({ projectId: PROJECT_ID, title: "Recording" }),
		}));
		bridge.addAsset.mockImplementation(async () => ({ success: true, document: withAsset() }));
		bridge.save.mockImplementation(async (document: unknown) => ({ success: true, document }));
		stubElectronApi(SCREEN_PATH);
	});

	it("acknowledges the exact HUD take only after its measured duration is saved", async () => {
		const reportRecordingOutcome = vi.fn(async () => ({ success: true }));
		Object.assign(window.electronAPI, { reportRecordingOutcome });
		await importPendingRecording();
		expect(reportRecordingOutcome).not.toHaveBeenCalled();
		const loaded = useProjectStore.getState().document as AxcutDocument;
		const measured = replaceTimelineOp(
			{ ...loaded, assets: loaded.assets.map((a) => ({ ...a, durationSec: 12 })) },
			[{ startSec: 0, endSec: 12 }],
			"Measured",
		);
		let release: () => void = () => undefined;
		bridge.save.mockImplementationOnce(async (document: unknown) => {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			return { success: true, document };
		});
		const saving = useProjectStore.getState().saveDocument(measured, { history: false });
		const ready = Promise.all([reportReadyRecording(PROJECT_ID), reportReadyRecording(PROJECT_ID)]);
		await Promise.resolve();
		expect(reportRecordingOutcome).not.toHaveBeenCalled();
		release();
		await saving;
		await ready;
		expect(reportRecordingOutcome).toHaveBeenCalledExactlyOnceWith({
			recordingId: 0,
			status: "ready",
			projectId: PROJECT_ID,
		});
		await reportReadyRecording(PROJECT_ID);
		expect(reportRecordingOutcome).toHaveBeenCalledTimes(1);
	});

	it("reports an import failure against the originating take", async () => {
		const reportRecordingOutcome = vi.fn(async () => ({ success: true }));
		Object.assign(window.electronAPI, { reportRecordingOutcome });
		bridge.create.mockRejectedValueOnce(new Error("disk full"));
		await expect(importPendingRecording()).rejects.toThrow("disk full");
		expect(reportRecordingOutcome).toHaveBeenCalledExactlyOnceWith({
			recordingId: 0,
			status: "failed",
			message: expect.stringContaining("disk full"),
		});
	});

	it("leaves it empty: the user has not edited anything yet", async () => {
		await importPendingRecording();

		expect(past).toHaveLength(0);
		expect(undo()).toBe(false);
	});

	it.each([
		8.226667, 125.25,
	])("seeds a %s-second native take without browser metadata", async (seconds) => {
		stubElectronApi(SCREEN_PATH, "system", undefined, seconds * 1000);
		await vi.mocked(probeVideoDuration).withImplementation(
			() =>
				new Promise<number | null>(() => {
					// Simulate a browser probe that never settles.
				}),
			async () => {
				await importPendingRecording();
			},
		);

		expect(probeVideoDuration).not.toHaveBeenCalled();
		const imported = useProjectStore.getState().document;
		expect(imported?.assets[0].durationSec).toBeCloseTo(seconds, 6);
		expect(imported?.timeline.clips).toMatchObject([
			{ assetId: "asset_1", sourceEndSec: seconds, timelineEndSec: seconds },
		]);
		expect(past).toHaveLength(0);
	});

	it.each([
		{ metadata: Infinity, expected: 125.25 },
		{ metadata: 124.5, expected: 124.5 },
	])("seeds $expected seconds when metadata reports $metadata during cleanup", async ({
		metadata,
		expected,
	}) => {
		const api = stubElectronApi(SCREEN_PATH, "system", undefined, 125_250);
		api.setCurrentRecordingSession.mockImplementationOnce(async () => {
			await runLoadedMetadataWrite(metadata, "asset_1", PROJECT_ID);
			return { success: true };
		});

		await importPendingRecording();

		const imported = useProjectStore.getState().document;
		expect(imported?.assets[0].durationSec).toBe(expected);
		expect(imported?.timeline.clips).toMatchObject([
			{ assetId: "asset_1", sourceEndSec: expected, timelineEndSec: expected },
		]);
		expect(undo()).toBe(false);
	});

	it("seeds an unknown take immediately and corrects it when metadata arrives", async () => {
		await importPendingRecording();

		expect(probeVideoDuration).toHaveBeenCalledTimes(1);
		const loaded = useProjectStore.getState().document as AxcutDocument;
		expect(loaded.assets[0].durationSec).toBeUndefined();
		expect(loaded.timeline.clips).toMatchObject([
			{ assetId: "asset_1", sourceEndSec: PLACEHOLDER_DURATION_SEC },
		]);
		const clipId = loaded.timeline.clips[0].id;
		const probed = documentAfterProbedDuration(loaded, "asset_1", 42, PROJECT_ID);
		if (!probed) throw new Error("Metadata did not update the recording");
		await useProjectStore.getState().saveDocument(probed, { history: false });

		expect(undo()).toBe(false);
		expect(useProjectStore.getState().document?.timeline.clips).toMatchObject([
			{ id: clipId, sourceEndSec: 42, timelineEndSec: 42 },
		]);
	});

	it("reports failure when early unknown metadata is followed by a failed seed save", async () => {
		const api = stubElectronApi(SCREEN_PATH, "system", undefined, 125_250);
		const reportRecordingOutcome = vi.fn(async () => ({ success: true }));
		Object.assign(window.electronAPI, { reportRecordingOutcome });
		api.setCurrentRecordingSession.mockImplementationOnce(async () => {
			await runLoadedMetadataWrite(Infinity, "asset_1", PROJECT_ID);
			bridge.save.mockRejectedValueOnce(new Error("disk full"));
			return { success: true };
		});

		await expect(importPendingRecording()).rejects.toThrow("Failed to save the recording timeline");
		expect(reportRecordingOutcome).toHaveBeenCalledExactlyOnceWith({
			recordingId: 0,
			status: "failed",
			message: expect.stringContaining("Failed to save the recording timeline"),
		});
		expect(undo()).toBe(false);
	});

	it.each([
		"system",
		"editable-overlay",
	] as const)("completes a %s take without consulting telemetry or generating zooms", async (mode) => {
		stubElectronApi(SCREEN_PATH, mode, undefined, 9000);
		const reportRecordingOutcome = vi.fn(async () => ({ success: true }));
		const getRecordingPrefs = vi.fn(async () => ({ autoZoomEnabled: true }));
		Object.assign(window.electronAPI, { reportRecordingOutcome, getRecordingPrefs });
		await importPendingRecording();
		await runLoadedMetadataWrite(9, "asset_1", PROJECT_ID);
		expect(bridge.getTelemetry).not.toHaveBeenCalled();
		expect(getRecordingPrefs).not.toHaveBeenCalled();
		expect(useProjectStore.getState().document?.zoomRanges ?? []).toEqual([]);
		expect(reportRecordingOutcome).toHaveBeenCalledExactlyOnceWith({
			recordingId: 0,
			status: "ready",
			projectId: PROJECT_ID,
		});
		expect(past).toHaveLength(0);
	});
});
