// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// One translator for every render: the camera's effect depends on it.
const translate = vi.hoisted(() => (key: string) => key);
vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => translate }));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/cameraAvailability", () => ({ canTurnCameraOn: vi.fn(async () => true) }));

const createRecorderHandle = vi.hoisted(() => vi.fn());
vi.mock("./recorderHandle", () => ({ createRecorderHandle }));

import { toast } from "sonner";
import { useScreenRecorder } from "./useScreenRecorder";

const SESSION = {
	screenVideoPath: "/rec/recording-7.mp4",
	webcamVideoPath: "/rec/recording-7-webcam.mp4",
	webcamOffsetMs: -21,
	createdAt: 7,
};

let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
	vi.useFakeTimers();
	const track = {
		label: "FaceTime HD Camera (05ac:8514)",
		getSettings: () => ({ deviceId: "hash", width: 1280, height: 720 }),
		stop: vi.fn(),
	};
	const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
	vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia: vi.fn(async () => stream) },
	});
	createRecorderHandle.mockReset();
	createRecorderHandle.mockReturnValue({
		recorder: { state: "recording", stop: vi.fn() },
		recordedBlobPromise: Promise.resolve(new Blob()),
		isStreaming: () => true,
		discard: vi.fn(async () => undefined),
	});
	vi.mocked(toast.warning).mockClear();
	api = {
		getRecordingPrefs: vi.fn(async () => ({
			micEnabled: false,
			camEnabled: true,
			camDeviceId: "hash",
			camDeviceName: "FaceTime HD Camera (05ac:8514)",
			systemAudioEnabled: false,
			cursorCaptureMode: "system",
		})),
		getPlatform: vi.fn(() => "darwin"),
		getSystemVersion: vi.fn(() => "15.5"),
		getSelectedSource: vi.fn(async () => ({
			id: "screen:0:0",
			name: "Screen 1",
			display_id: "1",
			thumbnail: "",
		})),
		isNativeMacCaptureAvailable: vi.fn(async () => ({ success: true, available: true })),
		startNativeMacRecording: vi.fn(async () => ({
			success: true,
			recordingId: 7,
			startedAtMs: Date.now() - 300,
		})),
		stopNativeMacRecording: vi.fn(async () => ({
			success: true,
			path: SESSION.screenVideoPath,
			session: SESSION,
		})),
		attachNativeMacWebcamRecording: vi.fn(async () => ({ success: true, session: SESSION })),
		setCurrentRecordingSession: vi.fn(async () => undefined),
		switchToEditor: vi.fn(async () => undefined),
		showCountdownOverlay: vi.fn(async () => true),
		setCountdownOverlayValue: vi.fn(async () => true),
		hideCountdownOverlay: vi.fn(async () => true),
	};
	window.electronAPI = api as unknown as Window["electronAPI"];
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function settle(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function startTake() {
	const view = renderHook(() => useScreenRecorder());
	await settle(100);
	await act(async () => {
		view.result.current.toggleRecording();
	});
	await settle(3_500);
	expect(view.result.current.recording).toBe(true);
	return view;
}

describe("useScreenRecorder native macOS camera", () => {
	it("leaves the camera to the helper and keeps its file and offset", async () => {
		const view = await startTake();
		expect(api.startNativeMacRecording).toHaveBeenCalledWith(
			expect.objectContaining({
				webcam: expect.objectContaining({
					enabled: true,
					deviceName: "FaceTime HD Camera (05ac:8514)",
				}),
			}),
		);
		expect(createRecorderHandle).not.toHaveBeenCalled();

		await act(async () => {
			view.result.current.toggleRecording();
		});
		await settle(100);
		expect(api.attachNativeMacWebcamRecording).not.toHaveBeenCalled();
		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith(SESSION);
	});

	it("records the camera in the window, and says so, when the helper cannot open it", async () => {
		api.startNativeMacRecording.mockImplementation(async () => ({
			success: true,
			recordingId: 7,
			startedAtMs: Date.now() - 300,
			cameraUnavailable: "The camera could not be opened: busy.",
		}));
		const view = await startTake();
		expect(createRecorderHandle).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			"recording-7-webcam.webm",
		);
		expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("could not be opened"));

		await act(async () => {
			view.result.current.toggleRecording();
		});
		await settle(100);
		// It started second, so its first frame belongs after the screen's.
		expect(api.attachNativeMacWebcamRecording).toHaveBeenCalledWith(
			expect.objectContaining({ webcamOffsetMs: 300 }),
		);
	});
});
