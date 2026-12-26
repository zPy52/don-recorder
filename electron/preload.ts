import { contextBridge, ipcRenderer, sharedTexture, webUtils } from "electron";
import type { Area, CaptureFrameState } from "../src/lib/captureArea";
import type { EditorMenuAction } from "../src/lib/editorMenu";
import type { NativeLinuxRecordingRequest } from "../src/lib/nativeLinuxRecording";
import type {
	NativeMacPresenterOverlayEvent,
	NativeMacRecordingRequest,
} from "../src/lib/nativeMacRecording";
import type { NativeWindowsRecordingRequest } from "../src/lib/nativeWindowsRecording";
import type { RecordingSession, StoreRecordedSessionInput } from "../src/lib/recordingSession";
import type {
	AiEditionMcpHostRequest,
	AiEditionMcpHostResponse,
	CompositorSharedFrameMeta,
} from "../src/native/contracts";
import {
	AI_EDITION_MCP_HOST_CHANNEL,
	AI_EDITION_MCP_REQUEST_CHANNEL,
	AI_EDITION_MCP_RESPONSE_CHANNEL,
	AI_EDITION_OPEN_PROJECT_CHANNEL,
	NATIVE_BRIDGE_CHANNEL,
	type NativeBridgeRequest,
} from "../src/native/contracts";
import type { UpdateBadge } from "./background-update";
import type { RecordingPrefs } from "./ipc/handlers";
import type {
	SttStatusEvent,
	SttTranscribeRequest,
	SttTranscribeResponse,
} from "./stt/transcriptionContract";

// Asset base URL is passed from the main process via webPreferences.additionalArguments
// (see windows.ts). Sandboxed preloads cannot import node:path / node:url, so we
// can't compute it here.
const ASSET_BASE_URL_ARG_PREFIX = "--asset-base-url=";
const assetBaseUrlArg = process.argv.find((arg) => arg.startsWith(ASSET_BASE_URL_ARG_PREFIX));
const assetBaseUrl = assetBaseUrlArg ? assetBaseUrlArg.slice(ASSET_BASE_URL_ARG_PREFIX.length) : "";

// Renderer side: process.platform is the same Node global as in the main process,
// so a synchronous read here saves the renderer's every-call IPC round-trip.
const PLATFORM = process.platform;

// Preview frames the main process hands over as shared GPU textures (see
// `compositorViewService`). Electron gives up on a send after 1 s without a receiver, so it is
// registered here, at load, and forwards to whichever listener the page has set.
type CompositorFrameListener = (frame: VideoFrame, meta: CompositorSharedFrameMeta) => void;
let compositorFrameListener: CompositorFrameListener | null = null;
sharedTexture?.setSharedTextureReceiver(async ({ importedSharedTexture }, meta) => {
	const frame = importedSharedTexture.getVideoFrame();
	try {
		compositorFrameListener?.(frame, meta as CompositorSharedFrameMeta);
	} finally {
		// The page drew from its own copy (contextBridge clones the frame) and closed it. Closing
		// ours and releasing the import is what lets the native ring write the slot again.
		frame.close();
		importedSharedTexture.release();
	}
});

// A menu item can open the editor window, so its action may arrive before the page listens.
let onEditorMenuAction: ((action: EditorMenuAction) => void) | null = null;
let waitingMenuAction: EditorMenuAction | null = null;
ipcRenderer.on("editor-menu", (_event, action: EditorMenuAction) => {
	if (onEditorMenuAction) onEditorMenuAction(action);
	else waitingMenuAction = action;
});

contextBridge.exposeInMainWorld("electronAPI", {
	assetBaseUrl,

	// The renderer's navigator.clipboard.writeText is denied by Electron's
	// permission gate (clipboard-sanitized-write), which failed every
	// copy (issue #738). Main's clipboard
	// module has no such gate, so the write crosses here.
	copyToClipboard: (text: string) =>
		ipcRenderer.invoke("clipboard:write-text", text) as Promise<void>,

	/** Native (D3D) export progress — frames encoded so far, pushed at ~10 Hz max while
	 *  `compositor.export`/`compositor.exportMulti` runs. Distinct from `exportOnFrameAck`
	 *  above, which is the OLD web/CPU pipeline's per-frame ack, not a progress signal. */
	onNativeExportProgress: (cb: (frames: number, exportId?: string) => void) => {
		const handler = (_e: unknown, frames: number, exportId?: string) => cb(frames, exportId);
		ipcRenderer.on("export:native-progress", handler);
		return () => ipcRenderer.off("export:native-progress", handler);
	},
	onCompositorFrame: (listener: CompositorFrameListener) => {
		compositorFrameListener = listener;
		return () => {
			if (compositorFrameListener === listener) {
				compositorFrameListener = null;
			}
		};
	},
	invokeNativeBridge: <TData>(request: NativeBridgeRequest) => {
		return ipcRenderer.invoke(NATIVE_BRIDGE_CHANNEL, request) as Promise<TData>;
	},
	hudOverlayHide: () => {
		ipcRenderer.send("hud-overlay-hide");
	},
	hudOverlayClose: () => {
		ipcRenderer.send("hud-overlay-close");
	},
	setHudOverlayIgnoreMouseEvents: (ignore: boolean) => {
		ipcRenderer.send("hud-overlay-ignore-mouse-events", ignore);
	},
	onHudOverlayCursor: (callback: (x: number, y: number) => void) => {
		const listener = (_e: Electron.IpcRendererEvent, x: number, y: number) => callback(x, y);
		ipcRenderer.on("hud-overlay-cursor", listener);
		return () => ipcRenderer.removeListener("hud-overlay-cursor", listener);
	},
	beginHudOverlayDrag: () => {
		ipcRenderer.send("hud-overlay-drag-start");
	},
	dragHudOverlayTo: (deltaX: number, deltaY: number) => {
		ipcRenderer.send("hud-overlay-drag-to", deltaX, deltaY);
	},
	endHudOverlayDrag: () => {
		ipcRenderer.send("hud-overlay-drag-end");
	},
	setHudNotificationHeight: (height: number) => ipcRenderer.send("hud-notification-height", height),
	onHudNotificationsClosed: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("hud-notifications-closed", listener);
		return () => ipcRenderer.removeListener("hud-notifications-closed", listener);
	},
	setHudOverlaySize: (
		width: number,
		height: number,
		content: { x: number; y: number; width: number; height: number },
	) => {
		ipcRenderer.send("hud-overlay-set-size", width, height, content);
	},
	setHudOverlayContent: (content: { x: number; y: number; width: number; height: number }) => {
		ipcRenderer.send("hud-overlay-content", content);
	},
	getSources: async (opts: Electron.SourcesOptions) => {
		return await ipcRenderer.invoke("get-sources", opts);
	},
	donEdit: (id: string, action: string, version?: string) =>
		ipcRenderer.invoke("don:edit", id, action, version),
	pickMedia: () => ipcRenderer.invoke("don:pick-media"),
	readMedia: (filePath: string, project: object) =>
		ipcRenderer.invoke("don:read-media", filePath, project),
	openArea: () => ipcRenderer.invoke("don:open-area"),
	finishArea: (choice?: Area | "screen") => ipcRenderer.send("don:finish-area", choice),
	claimArea: () => ipcRenderer.send("don:claim-area"),
	importAreas: (areas: Record<string, unknown>) => ipcRenderer.invoke("don:import-areas", areas),
	selectScreen: () => ipcRenderer.invoke("don:select-screen"),
	ensureSource: () => ipcRenderer.invoke("don:ensure-source"),
	holdKeyboard: (hold: boolean) => ipcRenderer.send("don:hold-keyboard", hold),
	setRecorderState: (recording: boolean, paused: boolean) =>
		ipcRenderer.send("don:recorder-state", recording, paused),
	getCaptureFrame: () => ipcRenderer.invoke("don:frame-state"),
	onCaptureFrame: (callback: (state: CaptureFrameState | null) => void) => {
		const listener = (_event: unknown, state: CaptureFrameState | null) => callback(state);
		ipcRenderer.on("don:frame", listener);
		return () => ipcRenderer.removeListener("don:frame", listener);
	},
	onRecordingReady: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("don:recording-ready", listener);
		return () => {
			ipcRenderer.removeListener("don:recording-ready", listener);
		};
	},
	switchToEditor: (recordingReady = false) => {
		return ipcRenderer.invoke("switch-to-editor", recordingReady);
	},
	switchToHud: () => {
		return ipcRenderer.invoke("switch-to-hud");
	},
	startNewRecording: () => {
		return ipcRenderer.invoke("start-new-recording");
	},
	openSourceSelector: () => {
		return ipcRenderer.invoke("open-source-selector");
	},
	prepareCameraPreviewCapture: () =>
		ipcRenderer.invoke("camera-preview:prepare-capture") as Promise<number | undefined>,
	restoreCameraPreviewCapture: (token: number) =>
		ipcRenderer.invoke("camera-preview:restore-capture", token) as Promise<void>,
	onCameraPreviewAvailability: (callback: (available: boolean) => void) => {
		const listener = (_event: Electron.IpcRendererEvent, available: boolean) => callback(available);
		ipcRenderer.on("camera-preview:availability", listener);
		return () => ipcRenderer.removeListener("camera-preview:availability", listener);
	},
	configureCameraPreview: (enabled: boolean, visible: boolean): Promise<void> =>
		ipcRenderer.invoke("camera-preview:configure", enabled, visible),
	sendCameraPreviewFrame: (jpeg: string, aspectRatio: number): Promise<void> =>
		ipcRenderer.invoke("camera-preview:frame", jpeg, aspectRatio),
	resizeCameraPreview: (width: number): Promise<void> =>
		ipcRenderer.invoke("camera-preview:resize", width),
	hideCameraPreview: (): Promise<void> => ipcRenderer.invoke("camera-preview:hide"),
	onCameraPreviewFrame: (callback: (jpeg: string) => void) => {
		const listener = (_event: Electron.IpcRendererEvent, jpeg: string) => callback(jpeg);
		ipcRenderer.on("camera-preview:frame", listener);
		return () => ipcRenderer.removeListener("camera-preview:frame", listener);
	},
	onCameraPreviewHidden: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("camera-preview:hidden", listener);
		return () => ipcRenderer.removeListener("camera-preview:hidden", listener);
	},
	openNotes: () => {
		return ipcRenderer.invoke("open-notes");
	},
	selectSource: (source: ProcessedDesktopSource, options?: { persist?: boolean }) => {
		return ipcRenderer.invoke("select-source", source, options);
	},
	getSelectedSource: () => {
		return ipcRenderer.invoke("get-selected-source");
	},
	getRecordingPrefs: () => {
		return ipcRenderer.invoke("get-recording-prefs");
	},
	setRecordingPrefs: (prefs: Partial<RecordingPrefs>) => {
		return ipcRenderer.invoke("set-recording-prefs", prefs);
	},
	onRecordingPrefsChanged: (callback: (prefs: RecordingPrefs) => void) => {
		const listener = (_event: unknown, prefs: RecordingPrefs) => callback(prefs);
		ipcRenderer.on("recording-prefs-changed", listener);
		return () => ipcRenderer.removeListener("recording-prefs-changed", listener);
	},
	onSelectedSourceChanged: (callback: (source: ProcessedDesktopSource | null) => void) => {
		const listener = (_event: unknown, source: ProcessedDesktopSource | null) => callback(source);
		ipcRenderer.on("selected-source-changed", listener);
		return () => ipcRenderer.removeListener("selected-source-changed", listener);
	},
	onAutoStartRecording: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("hud-auto-start-recording", listener);
		return () => ipcRenderer.removeListener("hud-auto-start-recording", listener);
	},
	requestCameraAccess: () => {
		return ipcRenderer.invoke("request-camera-access");
	},
	permissions: {
		get: () => ipcRenderer.invoke("permissions:get"),
		request: (kind: string) => ipcRenderer.invoke("permissions:request", kind),
		openSettings: (kind: string) => ipcRenderer.invoke("permissions:open-settings", kind),
		relaunch: () => ipcRenderer.invoke("permissions:relaunch"),
		close: () => ipcRenderer.invoke("permissions:close"),
	},
	requestNativeMacCursorAccess: () => {
		return ipcRenderer.invoke("request-native-mac-cursor-access");
	},
	storeRecordedSession: (payload: StoreRecordedSessionInput) => {
		return ipcRenderer.invoke("store-recorded-session", payload);
	},
	openRecordingStream: (fileName: string) => {
		return ipcRenderer.invoke("open-recording-stream", fileName);
	},
	appendRecordingChunk: (fileName: string, chunk: ArrayBuffer) => {
		return ipcRenderer.invoke("append-recording-chunk", fileName, chunk);
	},
	closeRecordingStream: (fileName: string) => {
		return ipcRenderer.invoke("close-recording-stream", fileName);
	},

	reportRecordingOutcome: (outcome: import("../src/lib/recordingSession").RecordingOutcome) =>
		ipcRenderer.invoke("recording-outcome", outcome),

	setRecordingState: (
		recording: boolean,
		recordingId?: number,
		cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode,
		reserveOnly?: boolean,
	) => {
		return ipcRenderer.invoke(
			"set-recording-state",
			recording,
			recordingId,
			cursorCaptureMode,
			reserveOnly,
		);
	},
	isNativeWindowsCaptureAvailable: () => {
		return ipcRenderer.invoke("is-native-windows-capture-available");
	},
	isNativeMacCaptureAvailable: () => {
		return ipcRenderer.invoke("is-native-mac-capture-available");
	},
	isNativeLinuxCaptureAvailable: () => {
		return ipcRenderer.invoke("is-native-linux-capture-available");
	},
	prepareNativeLinuxRecording: (request: NativeLinuxRecordingRequest) => {
		return ipcRenderer.invoke("prepare-native-linux-recording", request);
	},
	cancelNativeLinuxPrepare: () => {
		return ipcRenderer.invoke("cancel-native-linux-prepare");
	},
	startNativeLinuxRecording: (request: NativeLinuxRecordingRequest) => {
		return ipcRenderer.invoke("start-native-linux-recording", request);
	},
	pauseNativeLinuxRecording: () => {
		return ipcRenderer.invoke("pause-native-linux-recording");
	},
	resumeNativeLinuxRecording: () => {
		return ipcRenderer.invoke("resume-native-linux-recording");
	},
	stopNativeLinuxRecording: (discard?: boolean) => {
		return ipcRenderer.invoke("stop-native-linux-recording", discard);
	},
	attachNativeLinuxWebcamRecording: (payload: {
		screenVideoPath: string;
		recordingId: number;
		webcam: { fileName: string; videoData: ArrayBuffer };
		cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
		durationMs?: number;
		webcamOffsetMs?: number;
	}) => {
		return ipcRenderer.invoke("attach-native-linux-webcam-recording", payload);
	},
	startNativeWindowsRecording: (request: NativeWindowsRecordingRequest) => {
		return ipcRenderer.invoke("start-native-windows-recording", request);
	},
	stopNativeWindowsRecording: (discard?: boolean) => {
		return ipcRenderer.invoke("stop-native-windows-recording", discard);
	},
	pauseNativeWindowsRecording: () => {
		return ipcRenderer.invoke("pause-native-windows-recording");
	},
	resumeNativeWindowsRecording: () => {
		return ipcRenderer.invoke("resume-native-windows-recording");
	},
	prepareNativeMacRecording: (request: NativeMacRecordingRequest) => {
		return ipcRenderer.invoke("prepare-native-mac-recording", request);
	},
	cancelNativeMacPrepare: () => {
		return ipcRenderer.invoke("cancel-native-mac-prepare");
	},
	startNativeMacRecording: (request: NativeMacRecordingRequest) => {
		return ipcRenderer.invoke("start-native-mac-recording", request);
	},
	onNativeMacPresenterOverlayChanged: (
		callback: (event: NativeMacPresenterOverlayEvent) => void,
	) => {
		const listener = (_: unknown, event: NativeMacPresenterOverlayEvent) => callback(event);
		ipcRenderer.on("native-mac-presenter-overlay-changed", listener);
		return () => ipcRenderer.removeListener("native-mac-presenter-overlay-changed", listener);
	},
	onNativeMacSystemAudioUnavailable: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("native-mac-system-audio-unavailable", listener);
		return () => ipcRenderer.removeListener("native-mac-system-audio-unavailable", listener);
	},
	pauseNativeMacRecording: () => {
		return ipcRenderer.invoke("pause-native-mac-recording");
	},
	resumeNativeMacRecording: () => {
		return ipcRenderer.invoke("resume-native-mac-recording");
	},
	stopNativeMacRecording: (discard?: boolean) => {
		return ipcRenderer.invoke("stop-native-mac-recording", discard);
	},
	attachNativeMacWebcamRecording: (payload: {
		screenVideoPath: string;
		recordingId: number;
		webcam: { fileName: string; videoData: ArrayBuffer };
		cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
		durationMs?: number;
		webcamOffsetMs?: number;
	}) => {
		return ipcRenderer.invoke("attach-native-mac-webcam-recording", payload);
	},
	discardCursorTelemetry: (recordingId: number) => {
		return ipcRenderer.invoke("discard-cursor-telemetry", recordingId);
	},
	onStopRecordingFromTray: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("stop-recording-from-tray", listener);
		return () => ipcRenderer.removeListener("stop-recording-from-tray", listener);
	},
	pickExportSavePath: (fileName: string, exportFolder?: string) => {
		return ipcRenderer.invoke("pick-export-save-path", fileName, exportFolder);
	},
	writeExportToPath: (videoData: ArrayBuffer, filePath: string) => {
		return ipcRenderer.invoke("write-export-to-path", videoData, filePath);
	},
	openVideoFilePicker: () => {
		return ipcRenderer.invoke("open-video-file-picker");
	},
	stageClickSoundHit: (name: string, data: ArrayBuffer) => {
		return ipcRenderer.invoke("stage-click-sound-hit", name, data);
	},
	setCurrentVideoPath: (path: string) => {
		return ipcRenderer.invoke("set-current-video-path", path);
	},
	setCurrentRecordingSession: (session: RecordingSession | null) => {
		return ipcRenderer.invoke("set-current-recording-session", session);
	},
	getCurrentVideoPath: () => {
		return ipcRenderer.invoke("get-current-video-path");
	},
	getCurrentRecordingSession: () => {
		return ipcRenderer.invoke("get-current-recording-session");
	},
	findRecordingCamera: (videoPath: string) => {
		return ipcRenderer.invoke("find-recording-camera", videoPath);
	},
	readBinaryFile: (filePath: string) => {
		return ipcRenderer.invoke("read-binary-file", filePath);
	},
	getReadableFileInfo: (filePath: string) => {
		return ipcRenderer.invoke("get-readable-file-info", filePath);
	},
	/** Native waveform peaks, disk-cached. See electron/media/audioPeaks.ts. */
	getAudioPeaks: (filePath: string, durationSec: number) => {
		return ipcRenderer.invoke("get-audio-peaks", filePath, durationSec);
	},
	readFileChunk: (filePath: string, offset: number, length: number) => {
		return ipcRenderer.invoke("read-file-chunk", filePath, offset, length);
	},
	preparePreviewAudioTrack: (filePath: string) => {
		return ipcRenderer.invoke("prepare-preview-audio-track", filePath);
	},
	/** Loudness-normalisation gain the export applies to a voice file. See the handler. */
	getLoudnessGain: (filePath: string) => {
		return ipcRenderer.invoke("get-loudness-gain", filePath);
	},
	clearCurrentVideoPath: () => {
		return ipcRenderer.invoke("clear-current-video-path");
	},
	saveProjectFile: (projectData: unknown, suggestedName?: string, existingProjectPath?: string) => {
		return ipcRenderer.invoke("save-project-file", projectData, suggestedName, existingProjectPath);
	},
	loadDonExample: () => ipcRenderer.invoke("don:open-example"),
	loadProjectFile: (projectFolder?: string) => {
		return ipcRenderer.invoke("load-project-file", projectFolder);
	},
	loadProjectFileFromPath: (filePath: string) => {
		return ipcRenderer.invoke("load-project-file-from-path", filePath);
	},
	getPathForFile: (file: File) => {
		try {
			return webUtils.getPathForFile(file);
		} catch {
			return "";
		}
	},
	loadCurrentProjectFile: () => {
		return ipcRenderer.invoke("load-current-project-file");
	},
	onEditorMenu: (callback: (action: EditorMenuAction) => void) => {
		onEditorMenuAction = callback;
		if (waitingMenuAction) callback(waitingMenuAction);
		waitingMenuAction = null;
		return () => {
			onEditorMenuAction = null;
		};
	},
	setAutoTranscribe: (enabled: boolean) => {
		ipcRenderer.send("auto-transcribe-changed", enabled);
	},
	// The Edit menu's Undo/Redo. On macOS this is the ONLY way Cmd+Z reaches the
	// renderer: AppKit matches the menu's key equivalent before the key event is
	// delivered to the web contents, so the document-level keydown handler never
	// runs. See `electron/edit-menu.ts`.
	onMenuUndo: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-undo", listener);
		return () => ipcRenderer.removeListener("menu-undo", listener);
	},
	onMenuRedo: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-redo", listener);
		return () => ipcRenderer.removeListener("menu-redo", listener);
	},
	getPlatform: () => PLATFORM,
	/** The OS version, as the main process reads it: "14.6.1" on macOS, not the Darwin
	 *  kernel's "23.6.0" that `os.release()` gives. Part of the sandboxed preload's `process`. */
	getSystemVersion: () => process.getSystemVersion(),
	/** App identity for the HUD's settings panel: the running version, and whether this copy
	 *  may offer an update check at all — a Store/Flathub/Snap/Nix install may not, see
	 *  electron/install-channel.ts. */
	getAppInfo: () =>
		ipcRenderer.invoke("get-app-info") as Promise<{
			version: string;
			canCheckForUpdates: boolean;
		}>,
	/** Resolves once the check has a verdict. The dialogs that verdict leads to — download,
	 *  restart — are the main process's conversation, not the caller's. */
	checkForUpdates: () => ipcRenderer.invoke("check-for-updates") as Promise<void>,
	/** Opens the main process's About box (or the native panel on macOS). Resolves as soon as
	 *  the box is up, NOT when it is dismissed — there is no verdict to wait for, unlike
	 *  `checkForUpdates` above. */
	showAbout: () => ipcRenderer.invoke("show-about") as Promise<void>,
	/** The full update veto, asked fresh. `getAppInfo().canCheckForUpdates` answers only the
	 *  permanent half; this one also answers "not mid-take", so it is only correct for a caller
	 *  that asks at the moment it shows the affordance. */
	canCheckForUpdatesNow: () => ipcRenderer.invoke("can-check-for-updates-now") as Promise<boolean>,
	/** The update button's state: null hides it. Found by the main process's background check. */
	getUpdateBadge: () => ipcRenderer.invoke("get-update-badge") as Promise<UpdateBadge | null>,
	onUpdateBadgeChanged: (callback: (badge: UpdateBadge | null) => void) => {
		const listener = (_event: unknown, badge: UpdateBadge | null) => callback(badge);
		ipcRenderer.on("update-badge-changed", listener);
		return () => ipcRenderer.removeListener("update-badge-changed", listener);
	},
	/** The button's click. Resolves at once; the dialogs or the restart that follow are the main
	 *  process's. */
	applyUpdate: () => ipcRenderer.invoke("apply-update") as Promise<void>,
	revealInFolder: (filePath: string) => {
		return ipcRenderer.invoke("reveal-in-folder", filePath);
	},
	checkRecordingStorage: () => {
		return ipcRenderer.invoke("check-recording-storage") as Promise<
			{ success: true } | { success: false; error: string }
		>;
	},
	setLocale: (locale: string) => {
		return ipcRenderer.invoke("set-locale", locale);
	},
	setHasUnsavedChanges: (hasChanges: boolean) => {
		ipcRenderer.send("set-has-unsaved-changes", hasChanges);
	},
	showCountdownOverlay: (value: number, runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-show", value, runId);
	},
	setCountdownOverlayValue: (value: number, runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-set-value", value, runId);
	},
	hideCountdownOverlay: (runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-hide", runId);
	},
	onCountdownOverlayValue: (callback: (value: number | null, runId: number) => void) => {
		const listener = (_event: unknown, value: number | null, runId: number) =>
			callback(value, runId);
		ipcRenderer.on("countdown-overlay-value", listener);
		ipcRenderer.send("countdown-overlay-ready");
		return () => ipcRenderer.removeListener("countdown-overlay-value", listener);
	},
	notifyCountdownOverlayCleared: (runId: number) => {
		ipcRenderer.send("countdown-overlay-cleared", runId);
	},
	onRequestCloseConfirm: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("request-close-confirm", listener);
		return () => ipcRenderer.removeListener("request-close-confirm", listener);
	},
	sendCloseConfirmResponse: (close: boolean) => {
		ipcRenderer.send("close-confirm-response", close);
	},
	// ponytail: forward renderer console output to main-process stdout so
	// recorder diagnostics land next to the main-process logs in dev output.
	// One-way fire-and-forget; we deliberately don't await the IPC.
	rendererConsole: (channel: "log" | "warn" | "error", args: unknown[]) => {
		ipcRenderer.send(`renderer-console-${channel}`, ...args);
	},
	// The editor answers the MCP server's reads and writes of the live document.
	// Subscribing is what makes this window the one the server asks; the
	// returned unsubscribe withdraws it. See electron/mcp/editor-document-host.ts.
	onAiEditionMcpRequest: (
		callback: (request: AiEditionMcpHostRequest) => Promise<AiEditionMcpHostResponse["result"]>,
	) => {
		const listener = (_e: unknown, request: AiEditionMcpHostRequest) => {
			void callback(request).then(
				(result) =>
					ipcRenderer.send(AI_EDITION_MCP_RESPONSE_CHANNEL, {
						requestId: request.requestId,
						result,
					}),
				() =>
					ipcRenderer.send(AI_EDITION_MCP_RESPONSE_CHANNEL, {
						requestId: request.requestId,
						result: null,
					}),
			);
		};
		ipcRenderer.on(AI_EDITION_MCP_REQUEST_CHANNEL, listener);
		ipcRenderer.send(AI_EDITION_MCP_HOST_CHANNEL, true);
		return () => {
			ipcRenderer.removeListener(AI_EDITION_MCP_REQUEST_CHANNEL, listener);
			ipcRenderer.send(AI_EDITION_MCP_HOST_CHANNEL, false);
		};
	},
	// The project the editor holds, for `openscreen mcp` in another process (#1138).
	setAiEditionOpenProject: (projectId: string | null) => {
		ipcRenderer.send(AI_EDITION_OPEN_PROJECT_CHANNEL, projectId);
	},
	stt: {
		transcribe: (request: SttTranscribeRequest): Promise<SttTranscribeResponse> => {
			return ipcRenderer.invoke("stt:transcribe", request) as Promise<SttTranscribeResponse>;
		},
		/** Stop the running transcription at its next chunk boundary. */
		cancel: (): Promise<void> => ipcRenderer.invoke("stt:cancel") as Promise<void>,
		onStatus: (callback: (event: SttStatusEvent) => void) => {
			const listener = (_event: unknown, payload: SttStatusEvent) => callback(payload);
			ipcRenderer.on("stt:status", listener);
			return () => ipcRenderer.removeListener("stt:status", listener);
		},
	},
	// --- CLI mode (hidden runner windows; see electron/cli/) ---
	cliGetRequest: (): Promise<import("../src/lib/cliContracts").CliRequest> => {
		return ipcRenderer.invoke("cli-get-request");
	},
	cliProgress: (progress: import("../src/lib/cliContracts").CliProgressEvent) => {
		ipcRenderer.send("cli-progress", progress);
	},
	cliLog: (level: "info" | "error", message: string) => {
		ipcRenderer.send("cli-log", level, message);
	},
	cliDone: (result: import("../src/lib/cliContracts").CliDoneResult) => {
		return ipcRenderer.invoke("cli-done", result);
	},
	// The export runner's own files, in chunks. See electron/cli/runnerHost.ts.
	cliExportFileSize: (file: import("../src/lib/cliContracts").CliExportFile) => {
		return ipcRenderer.invoke("cli-export-file-size", file);
	},
	cliExportFileRead: (
		file: import("../src/lib/cliContracts").CliExportFile,
		offset: number,
		length: number,
	) => {
		return ipcRenderer.invoke("cli-export-file-read", file, offset, length);
	},
	cliExportFileWrite: (data: Uint8Array, position: number) => {
		return ipcRenderer.invoke("cli-export-file-write", data, position);
	},
	cliExportFileCommit: () => {
		return ipcRenderer.invoke("cli-export-file-commit");
	},
	onCliStopRecording: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("cli-stop-recording", listener);
		return () => ipcRenderer.removeListener("cli-stop-recording", listener);
	},
});
