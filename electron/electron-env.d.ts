/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
	interface ProcessEnv {
		/**
		 * The built directory structure
		 *
		 * ```tree
		 * ├─┬─┬ dist
		 * │ │ └── index.html
		 * │ │
		 * │ ├─┬ dist-electron
		 * │ │ ├── main.js
		 * │ │ └── preload.js
		 * │
		 * ```
		 */
		APP_ROOT: string;
		/** /dist/ or /public/ */
		VITE_PUBLIC: string;
	}
}

// Used in Renderer process, expose in `preload.ts`
interface Window {
	electronAPI: {
		invokeNativeBridge: <TData = unknown>(
			request: import("../src/native/contracts").NativeBridgeRequest,
		) => Promise<import("../src/native/contracts").NativeBridgeResponse<TData>>;
		/** Clipboard write via main (issue #738): Electron denies the renderer's
		 *  navigator.clipboard.writeText, so Copy message crosses to main's
		 *  clipboard module. Optional: shim/web contexts have no bridge. */
		copyToClipboard?: (text: string) => Promise<void>;
		/** Native (D3D) export progress — frames encoded so far, pushed at ~10 Hz max while
		 *  `compositor.export`/`compositor.exportMulti` runs. Distinct from `exportOnFrameAck`,
		 *  the OLD web/CPU pipeline's per-frame ack, not a progress signal. */
		onNativeExportProgress?: (callback: (frames: number, exportId?: string) => void) => () => void;
		/** Preview frames the main process hands over as shared GPU textures (Windows). The
		 *  listener draws `frame` and closes it; one listener at a time. Returns the
		 *  unsubscribe. Optional: shim/web contexts have no bridge. */
		onCompositorFrame?: (
			listener: (
				frame: VideoFrame,
				meta: import("../src/native/contracts").CompositorSharedFrameMeta,
			) => void,
		) => () => void;
		reportRecordingOutcome?: (
			outcome: import("../src/lib/recordingSession").RecordingOutcome,
		) => Promise<{ success: boolean }>;

		getSources: (opts: Electron.SourcesOptions) => Promise<ProcessedDesktopSource[]>;
		switchToEditor: (recordingReady?: boolean) => Promise<void>;
		donEdit?: {
			(id: string, action: "path"): Promise<string>;
			(id: string, action: "reveal"): Promise<void>;
			(id: string, action: "pack"): Promise<string | null>;
			(
				id: string,
				action: "check",
			): Promise<{
				version: string;
				document: import("../src/lib/ai-edition/schema").AxcutDocument;
			} | null>;
			(id: string, action: "accept", version: string): Promise<boolean>;
		};
		pickMedia: () => Promise<string[]>;
		/** Read a file to add to the take, and line it up with the recordings on the timeline. */
		readMedia: (
			filePath: string,
			project: Pick<import("../src/lib/ai-edition/schema").AxcutDocument, "assets" | "timeline">,
		) => Promise<import("./media/addedMedia").ReadMedia>;
		/** macOS: draw, move or resize the recorded region, in place. */
		openArea?: () => Promise<void>;
		/** Ends that: a region, the whole display, or nothing to keep what there was. */
		finishArea?: (choice?: import("../src/lib/captureArea").Area | "screen") => void;
		/** The region is being drawn on this window's display, not on another one. */
		claimArea?: () => void;
		/** Hands over regions saved in localStorage by earlier versions. */
		importAreas?: (areas: Record<string, unknown>) => Promise<void>;
		/** Records the whole display the bar is on; pressed again, the next display. */
		selectScreen?: () => Promise<boolean>;
		/** Before a take: is there something to record, and leave to record it? */
		ensureSource?: () => Promise<"ready" | "blocked" | "window-gone">;
		/** macOS: lends the bar the keyboard of the app in front, or returns it. */
		holdKeyboard?: (hold: boolean) => void;
		setRecorderState?: (recording: boolean, paused: boolean) => void;
		getCaptureFrame?: () => Promise<import("../src/lib/captureArea").CaptureFrameState | null>;
		onCaptureFrame?: (
			callback: (state: import("../src/lib/captureArea").CaptureFrameState | null) => void,
		) => () => void;
		onRecordingReady?: (callback: () => void) => () => void;
		switchToHud: () => Promise<void>;
		startNewRecording: () => Promise<{ success: boolean; error?: string }>;
		openSourceSelector: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		prepareCameraPreviewCapture?: () => Promise<number | undefined>;
		restoreCameraPreviewCapture?: (token: number) => Promise<void>;
		onCameraPreviewAvailability?: (callback: (available: boolean) => void) => () => void;
		configureCameraPreview?: (enabled: boolean, visible: boolean) => Promise<void>;
		sendCameraPreviewFrame?: (jpeg: string, aspectRatio: number) => Promise<void>;
		resizeCameraPreview?: (width: number) => Promise<void>;
		hideCameraPreview?: () => Promise<void>;
		onCameraPreviewFrame?: (callback: (jpeg: string) => void) => () => void;
		onCameraPreviewHidden?: (callback: () => void) => () => void;
		openNotes: () => Promise<{
			opened: boolean;
			reason?: string;
		}>;
		selectSource: (
			source: ProcessedDesktopSource,
			options?: { persist?: boolean },
		) => Promise<ProcessedDesktopSource | null>;
		getSelectedSource: () => Promise<ProcessedDesktopSource | null>;
		onSelectedSourceChanged: (
			callback: (source: ProcessedDesktopSource | null) => void,
		) => () => void;
		getRecordingPrefs: () => Promise<import("./ipc/handlers").RecordingPrefs>;
		setRecordingPrefs: (
			prefs: Partial<import("./ipc/handlers").RecordingPrefs>,
		) => Promise<import("./ipc/handlers").RecordingPrefs>;
		onRecordingPrefsChanged: (
			callback: (prefs: import("./ipc/handlers").RecordingPrefs) => void,
		) => () => void;
		onAutoStartRecording: (callback: () => void) => () => void;
		/** Optional: absent in the browser shim and in tests that stub electronAPI. */
		onAiEditionMcpRequest?: (
			callback: (
				request: import("../src/native/contracts").AiEditionMcpHostRequest,
			) => Promise<import("../src/native/contracts").AiEditionMcpHostResponse["result"]>,
		) => () => void;
		/** Optional for the same reason. */
		setAiEditionOpenProject?: (projectId: string | null) => void;
		requestCameraAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			status: string;
			error?: string;
		}>;
		/** macOS privacy permissions; see electron/permissions/macPermissions.ts. */
		permissions: {
			get: () => Promise<import("./permissions/macPermissions").PermissionsSnapshot>;
			request: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			openSettings: (kind: import("./permissions/macPermissions").PermissionKind) => Promise<void>;
			relaunch: () => Promise<void>;
			close: () => Promise<void>;
		};
		requestNativeMacCursorAccess: () => Promise<{
			success: boolean;
			granted: boolean;
			// "not-determined" is the only genuine denial; the rest mean the helper
			// never got to ask. See macNativeCursorRecordingSession.ts.
			status: "granted" | "not-determined" | "missing-helper" | "error" | "exited" | "timeout";
			accessibilityTrusted: boolean;
			error?: string;
		}>;
		assetBaseUrl: string;
		storeRecordedSession: (
			payload: import("../src/lib/recordingSession").StoreRecordedSessionInput,
		) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		openRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		appendRecordingChunk: (
			fileName: string,
			chunk: ArrayBuffer,
		) => Promise<{ success: boolean; error?: string }>;
		closeRecordingStream: (fileName: string) => Promise<{ success: boolean; error?: string }>;
		setRecordingState: (
			recording: boolean,
			recordingId?: number,
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode,
			reserveOnly?: boolean,
		) => Promise<{ success: boolean; error?: string }>;
		isNativeWindowsCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: string;
			error?: string;
		}>;
		isNativeMacCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		startNativeWindowsRecording: (
			request: import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingRequest,
		) => Promise<import("../src/lib/nativeWindowsRecording").NativeWindowsRecordingStartResult>;
		stopNativeWindowsRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
			/**
			 * A camera was recorded but produced nothing usable, so the session was
			 * saved without it. Still a success — the screen video is intact.
			 */
			webcamDropped?: boolean;
		}>;
		pauseNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeWindowsRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		/** Opens this take while the countdown runs; the start with the same request begins it. */
		prepareNativeMacRecording?: (
			request: import("../src/lib/nativeMacRecording").NativeMacRecordingRequest,
		) => Promise<void>;
		cancelNativeMacPrepare?: () => Promise<void>;
		startNativeMacRecording: (
			request: import("../src/lib/nativeMacRecording").NativeMacRecordingRequest,
		) => Promise<import("../src/lib/nativeMacRecording").NativeMacRecordingStartResult>;
		onNativeMacPresenterOverlayChanged: (
			callback: (
				event: import("../src/lib/nativeMacRecording").NativeMacPresenterOverlayEvent,
			) => void,
		) => () => void;
		onNativeMacSystemAudioUnavailable: (callback: () => void) => () => void;
		pauseNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeMacRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeMacRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			/** The take ended before it was stopped, but its recording was kept. */
			warning?: string;
			/** The stop failed and the recording was recovered from what was on disk. */
			recovered?: boolean;
			error?: string;
		}>;
		attachNativeMacWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		isNativeLinuxCaptureAvailable: () => Promise<{
			success: boolean;
			available: boolean;
			backend?: "x11" | "pipewire";
			helperPath?: string;
			reason?: "unsupported-platform" | "missing-helper" | string;
			error?: string;
		}>;
		/**
		 * Raises the compositor's picker and holds the grant until the recording
		 * actually starts, so a countdown can run AFTER the user has chosen.
		 *
		 * Best-effort: a `success: false` means "start normally", never "fail".
		 */
		prepareNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<{
			success: boolean;
			recordingId?: number;
			sourceKind?: "monitor" | "window" | "virtual" | null;
			reason?: string;
			error?: string;
		}>;
		/** Drops a prepared session when the countdown was abandoned. */
		cancelNativeLinuxPrepare: () => Promise<{ success: boolean }>;
		startNativeLinuxRecording: (
			request: import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingRequest,
		) => Promise<import("../src/lib/nativeLinuxRecording").NativeLinuxRecordingStartResult>;
		pauseNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		resumeNativeLinuxRecording: () => Promise<{
			success: boolean;
			error?: string;
		}>;
		stopNativeLinuxRecording: (discard?: boolean) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			discarded?: boolean;
			error?: string;
		}>;
		attachNativeLinuxWebcamRecording: (payload: {
			screenVideoPath: string;
			recordingId: number;
			webcam: import("../src/lib/recordingSession").RecordedVideoAssetInput;
			cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
			durationMs?: number;
			webcamOffsetMs?: number;
		}) => Promise<{
			success: boolean;
			path?: string;
			session?: import("../src/lib/recordingSession").RecordingSession;
			message?: string;
			error?: string;
		}>;
		discardCursorTelemetry: (recordingId: number) => Promise<void>;
		onStopRecordingFromTray: (callback: () => void) => () => void;
		pickExportSavePath: (
			fileName: string,
			exportFolder?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		writeExportToPath: (
			videoData: ArrayBuffer,
			filePath: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		openVideoFilePicker: () => Promise<{
			success: boolean;
			path?: string;
			// Browser-mode shim only: a blob: URL has no meaningful basename, so
			// the shim carries the picked File's real name here for the label. A
			// picked image carries its own name too: `path` is the still made from it.
			name?: string;
			canceled?: boolean;
			message?: string;
		}>;
		// Stage one of the two bundled click-sound samples where the compositor can read it
		// by path. Only the two names the app ships are accepted, so nothing is sanitised here.
		stageClickSoundHit: (
			name: string,
			data: ArrayBuffer,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			error?: string;
		}>;
		setCurrentVideoPath: (path: string) => Promise<{ success: boolean }>;
		setCurrentRecordingSession: (
			session: import("../src/lib/recordingSession").RecordingSession | null,
		) => Promise<{
			success: boolean;
			session?: import("../src/lib/recordingSession").RecordingSession;
		}>;
		getCurrentVideoPath: () => Promise<{ success: boolean; path?: string }>;
		getCurrentRecordingSession: () => Promise<{
			success: boolean;
			session?: RecordingSession | null;
			canceled?: boolean;
			/** Why this recording ended before it was stopped, when it did. */
			warning?: string;
		}>;
		findRecordingCamera: (videoPath: string) => Promise<{
			success: boolean;
			webcamVideoPath?: string;
			offsetMs?: number;
			error?: string;
		}>;
		readBinaryFile: (filePath: string) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getReadableFileInfo: (filePath: string) => Promise<{
			success: boolean;
			size?: number;
			mtimeMs?: number;
			path?: string;
			message?: string;
			error?: string;
		}>;
		getAudioPeaks: (
			filePath: string,
			durationSec: number,
		) => Promise<import("./media/audioPeaks").AudioPeaksResult>;
		readFileChunk: (
			filePath: string,
			offset: number,
			length: number,
		) => Promise<{
			success: boolean;
			data?: ArrayBuffer;
			bytesRead?: number;
			message?: string;
			error?: string;
		}>;
		preparePreviewAudioTrack: (filePath: string) => Promise<{
			success: boolean;
			path?: string | null;
			message?: string;
			error?: string;
		}>;
		getLoudnessGain: (filePath: string) => Promise<{
			success: boolean;
			gainDb: number;
			message?: string;
		}>;
		clearCurrentVideoPath: () => Promise<{ success: boolean }>;
		saveProjectFile: (
			projectData: unknown,
			suggestedName?: string,
			existingProjectPath?: string,
		) => Promise<{
			success: boolean;
			path?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadDonExample?: () => Promise<{
			success: boolean;
			project?: unknown;
			storedProjectId?: string;
			error?: string;
		}>;
		loadProjectFile: (projectFolder?: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		loadCurrentProjectFile: () => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		getPathForFile: (file: File) => string;
		loadProjectFileFromPath: (filePath: string) => Promise<{
			success: boolean;
			path?: string;
			project?: unknown;
			storedProjectId?: string;
			message?: string;
			canceled?: boolean;
			error?: string;
		}>;
		/** One listener at a time. An action sent before it registers is kept for it. */
		onEditorMenu: (
			callback: (action: import("../src/lib/editorMenu").EditorMenuAction) => void,
		) => () => void;
		/** Tells the menu whether new recordings are transcribed. */
		setAutoTranscribe: (enabled: boolean) => void;
		/** Edit > Undo / Redo. On macOS the menu is the only route Cmd+Z has to the
		 *  renderer at all — see `electron/edit-menu.ts`. */
		onMenuUndo: (callback: () => void) => () => void;
		onMenuRedo: (callback: () => void) => () => void;
		getPlatform: () => string;
		getSystemVersion: () => string;
		getAppInfo: () => Promise<{ version: string; canCheckForUpdates: boolean }>;
		checkForUpdates: () => Promise<void>;
		showAbout: () => Promise<void>;
		canCheckForUpdatesNow: () => Promise<boolean>;
		getUpdateBadge: () => Promise<import("./background-update").UpdateBadge | null>;
		onUpdateBadgeChanged: (
			callback: (badge: import("./background-update").UpdateBadge | null) => void,
		) => () => void;
		applyUpdate: () => Promise<void>;
		revealInFolder: (
			filePath: string,
		) => Promise<{ success: boolean; error?: string; message?: string }>;
		/** Whether a take can start: refused, with the message to show, when the recordings folder
		 *  cannot be reached or its disk is nearly full. */
		checkRecordingStorage: () => Promise<{ success: true } | { success: false; error: string }>;
		hudOverlayHide: () => void;
		hudOverlayClose: () => void;
		setHudOverlayIgnoreMouseEvents: (ignore: boolean) => void;
		/** Window-relative cursor position, pushed while the HUD is click-through and
		 *  therefore receiving no pointer events of its own. Returns an unsubscribe. */
		onHudOverlayCursor: (callback: (x: number, y: number) => void) => () => void;
		/** Pins the overlay's current position as the origin for `dragHudOverlayTo`. */
		beginHudOverlayDrag: () => void;
		/** Total pointer travel since `beginHudOverlayDrag`, not a per-frame delta. */
		dragHudOverlayTo: (deltaX: number, deltaY: number) => void;
		endHudOverlayDrag: () => void;
		setHudNotificationHeight?: (height: number) => void;
		onHudNotificationsClosed?: (callback: () => void) => () => void;
		/** Resizes the overlay and reports the visible stack's window-relative rect. */
		setHudOverlaySize: (
			width: number,
			height: number,
			content: { x: number; y: number; width: number; height: number },
		) => void;
		/** The visible stack's rect changed without a resize (a popover opened, the bar
		 *  grew into its reserve); the overlay is re-clamped by it. */
		setHudOverlayContent: (content: {
			x: number;
			y: number;
			width: number;
			height: number;
		}) => void;
		showCountdownOverlay: (value: number, runId: number) => Promise<boolean>;
		setCountdownOverlayValue: (value: number, runId: number) => Promise<void>;
		hideCountdownOverlay: (runId: number) => Promise<void>;
		onCountdownOverlayValue: (
			callback: (value: number | null, runId: number) => void,
		) => () => void;
		/** The overlay painted a frame without the digit; a Linux hide waits for this. */
		notifyCountdownOverlayCleared: (runId: number) => void;
		setHasUnsavedChanges: (hasChanges: boolean) => void;
		onRequestCloseConfirm: (callback: () => void) => () => void;
		sendCloseConfirmResponse: (close: boolean) => void;
		stt: {
			transcribe: (
				request: import("./stt/transcriptionContract").SttTranscribeRequest,
			) => Promise<import("./stt/transcriptionContract").SttTranscribeResponse>;
			cancel: () => Promise<void>;
			onStatus: (
				callback: (event: import("./stt/transcriptionContract").SttStatusEvent) => void,
			) => () => void;
		};
		// CLI mode (hidden runner windows; see electron/cli/)
		cliGetRequest: () => Promise<import("../src/lib/cliContracts").CliRequest>;
		cliProgress: (progress: import("../src/lib/cliContracts").CliProgressEvent) => void;
		cliLog: (level: "info" | "error", message: string) => void;
		cliDone: (result: import("../src/lib/cliContracts").CliDoneResult) => Promise<void>;
		cliExportFileSize: (file: import("../src/lib/cliContracts").CliExportFile) => Promise<number>;
		/** At most 64 MiB a call; shorter than asked at the end of the file. */
		cliExportFileRead: (
			file: import("../src/lib/cliContracts").CliExportFile,
			offset: number,
			length: number,
		) => Promise<ArrayBuffer>;
		/** Writes into the export's output, which only exists once committed. */
		cliExportFileWrite: (data: Uint8Array, position: number) => Promise<void>;
		cliExportFileCommit: () => Promise<void>;
		onCliStopRecording: (callback: () => void) => () => void;
		setLocale: (locale: string) => Promise<void>;
	};
}

interface ProcessedDesktopSource {
	id: string;
	name: string;
	display_id: string;
	thumbnail: string | null;
	appIcon: string | null;
}

interface CursorTelemetryPoint {
	timeMs: number;
	cx: number;
	cy: number;
}
