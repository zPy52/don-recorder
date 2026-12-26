// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/I18nContext", () => {
	const translate = (key: string) => key;
	return { useScopedT: () => translate };
});

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/requestCameraAccess", () => ({
	requestCameraAccess: vi.fn(async () => ({ success: true, granted: true, status: "granted" })),
}));

// A webcam recorder that runs until stopped, so a leaked one is visible as still recording.
vi.mock("./recorderHandle", () => ({
	createRecorderHandle: vi.fn(() => {
		const recorder = {
			state: "recording" as RecordingState,
			stop: vi.fn(() => {
				recorder.state = "inactive";
			}),
		};
		return {
			recorder,
			recordedBlobPromise: Promise.resolve(new Blob()),
			isStreaming: () => true,
			discard: vi.fn(async () => undefined),
		};
	}),
}));

import { toast } from "sonner";
import { createRecorderHandle } from "./recorderHandle";
import type { RecordingStartOutcome } from "./useScreenRecorder";
import { useScreenRecorder } from "./useScreenRecorder";

type ElectronAPI = Window["electronAPI"];
type Handle = {
	recorder: { state: RecordingState; stop: ReturnType<typeof vi.fn> };
	discard: ReturnType<typeof vi.fn>;
};

const SOURCE = { id: "screen:0:0", name: "Screen 1", display_id: "1", thumbnail: "" };

let api: Record<string, ReturnType<typeof vi.fn>>;

function stubElectronAPI(platform: "linux" | "darwin") {
	api = {
		getRecordingPrefs: vi.fn(async () => ({
			micEnabled: false,
			micDeviceId: null,
			micDeviceName: null,
			camEnabled: true,
			camDeviceId: null,
			camDeviceName: null,
			camQuality: "1080p",
			systemAudioEnabled: false,
			cursorCaptureMode: "system",
			hideDesktopIcons: false,
			autoZoomEnabled: true,
		})),
		setRecordingPrefs: vi.fn(async () => undefined),
		onRecordingPrefsChanged: vi.fn(() => () => undefined),
		getPlatform: vi.fn(() => platform),
		getSelectedSource: vi.fn(async () => (platform === "linux" ? null : SOURCE)),
		setRecordingState: vi.fn(async () => ({ success: true })),
		isNativeLinuxCaptureAvailable: vi.fn(async () => ({ success: true, available: true })),
		prepareNativeLinuxRecording: vi.fn(async () => ({ success: true, recordingId: 7 })),
		cancelNativeLinuxPrepare: vi.fn(async () => ({ success: true })),
		startNativeLinuxRecording: vi.fn(async () => ({ success: true, recordingId: 7 })),
		stopNativeLinuxRecording: vi.fn(async () => ({ success: true, discarded: true })),
		isNativeMacCaptureAvailable: vi.fn(async () => ({ success: true, available: true })),
		prepareNativeMacRecording: vi.fn(async () => undefined),
		cancelNativeMacPrepare: vi.fn(async () => undefined),
		startNativeMacRecording: vi.fn(async () => ({ success: true, recordingId: 7 })),
		stopNativeMacRecording: vi.fn(async () => ({ success: true, discarded: true })),
		showCountdownOverlay: vi.fn(async () => true),
		setCountdownOverlayValue: vi.fn(async () => true),
		hideCountdownOverlay: vi.fn(async () => true),
	};
	window.electronAPI = api as unknown as ElectronAPI;
	const track = { stop: vi.fn(), onended: null, getSettings: () => ({ width: 1280, height: 720 }) };
	const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: {
			enumerateDevices: vi.fn(async () => [
				{ kind: "videoinput", deviceId: "cam-1", label: "Cam", groupId: "" },
			]),
			getUserMedia: vi.fn(async () => stream),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		},
	});
	vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
}

async function settle(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function pressRecord() {
	const view = renderHook(() => useScreenRecorder());
	await settle();
	await act(async () => {
		view.result.current.toggleRecording();
	});
	await settle(3_500);
	return view;
}

/** The webcam recorders the take created, each of which must end stopped and deleted. */
function webcamHandles(): Handle[] {
	return vi.mocked(createRecorderHandle).mock.results.map((result) => result.value as Handle);
}

function expectEveryWebcamRecorderDiscarded() {
	const handles = webcamHandles();
	expect(handles).toHaveLength(1);
	for (const handle of handles) {
		expect(handle.recorder.state).toBe("inactive");
		expect(handle.discard).toHaveBeenCalledOnce();
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.mocked(createRecorderHandle).mockClear();
	vi.mocked(toast.error).mockClear();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a dismissed source picker cancels the start (rc.3 Linux pass)", () => {
	it("drops the start when the portal picker is dismissed before the countdown", async () => {
		stubElectronAPI("linux");
		api.prepareNativeLinuxRecording.mockResolvedValue({
			success: false,
			reason: "portal-cancelled",
		});

		const view = await pressRecord();

		expect(api.showCountdownOverlay).not.toHaveBeenCalled();
		expect(api.startNativeLinuxRecording).not.toHaveBeenCalled();
		expect(createRecorderHandle).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(view.result.current.recording).toBe(false);
	});

	it("stops and deletes the webcam recording when the start's own picker is dismissed", async () => {
		stubElectronAPI("linux");
		// No prepare (X11, or a prepare that failed): the picker comes with the start.
		api.prepareNativeLinuxRecording.mockResolvedValue({ success: false });
		api.startNativeLinuxRecording.mockResolvedValue({ success: false, cancelled: true });

		const view = await pressRecord();

		expect(api.startNativeLinuxRecording).toHaveBeenCalledOnce();
		expectEveryWebcamRecorderDiscarded();
		expect(toast.error).not.toHaveBeenCalled();
		expect(view.result.current.recording).toBe(false);
	});
});

describe("countdown overlay unavailable", () => {
	it("retries the first digit before sending the rest and starting capture", async () => {
		stubElectronAPI("linux");
		api.showCountdownOverlay.mockResolvedValueOnce(false);

		const view = await pressRecord();

		expect(api.showCountdownOverlay.mock.calls.map(([value]) => value)).toEqual([3, 3]);
		expect(api.setCountdownOverlayValue.mock.calls.map(([value]) => value)).toEqual([2, 1]);
		expect(api.startNativeLinuxRecording).toHaveBeenCalledOnce();
		expect(view.result.current.recording).toBe(true);
	});

	it("cancels the prepared portal session when neither attempt can show the countdown", async () => {
		stubElectronAPI("linux");
		api.showCountdownOverlay.mockResolvedValue(false);

		const view = await pressRecord();

		expect(api.showCountdownOverlay).toHaveBeenCalledTimes(2);
		expect(api.setCountdownOverlayValue).not.toHaveBeenCalled();
		expect(api.startNativeLinuxRecording).not.toHaveBeenCalled();
		expect(api.cancelNativeLinuxPrepare).toHaveBeenCalledOnce();
		expect(view.result.current.recording).toBe(false);
	});
});

describe("a failed native start never leaves the webcam recording", () => {
	it("stops and deletes the webcam recording when the Linux start fails", async () => {
		stubElectronAPI("linux");
		api.startNativeLinuxRecording.mockResolvedValue({ success: false, error: "no PipeWire" });

		const view = await pressRecord();

		expectEveryWebcamRecorderDiscarded();
		expect(toast.error).toHaveBeenCalledWith("no PipeWire");
		expect(view.result.current.recording).toBe(false);
	});

	it("records no webcam of its own when the macOS start fails", async () => {
		stubElectronAPI("darwin");
		api.startNativeMacRecording.mockResolvedValue({
			success: false,
			error: "The user declined TCCs for application, window, display capture",
		});

		const view = await pressRecord();

		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();
		expect(webcamHandles()).toHaveLength(0);
		expect(view.result.current.recording).toBe(false);
	});

	it("keeps the webcam recording of a take that started", async () => {
		stubElectronAPI("linux");

		const view = await pressRecord();

		expect(view.result.current.recording).toBe(true);
		const [handle] = webcamHandles();
		expect(handle.recorder.state).toBe("recording");
		expect(handle.discard).not.toHaveBeenCalled();
	});
});

describe("the immediate start reports its outcome", () => {
	const METADATA_FAILURE =
		"The ScreenCast portal does not advertise METADATA cursor mode, so real cursor positions cannot be obtained on this session.";

	async function startImmediately() {
		const view = renderHook(() => useScreenRecorder());
		await settle();
		let outcome: RecordingStartOutcome | undefined;
		await act(async () => {
			outcome = await view.result.current.startRecordingImmediately();
		});
		await settle();
		return { view, outcome };
	}

	it("returns the recorder's own reason when the native start fails", async () => {
		stubElectronAPI("linux");
		api.startNativeLinuxRecording.mockResolvedValue({ success: false, error: METADATA_FAILURE });

		const { view, outcome } = await startImmediately();

		expect(outcome).toEqual({ kind: "failed", message: METADATA_FAILURE });
		expect(toast.error).toHaveBeenCalledWith(METADATA_FAILURE);
		expect(view.result.current.recording).toBe(false);
	});

	it("returns cancelled, without a toast, when the picker is dismissed", async () => {
		stubElectronAPI("linux");
		api.startNativeLinuxRecording.mockResolvedValue({ success: false, cancelled: true });

		const { view, outcome } = await startImmediately();

		expect(outcome).toEqual({ kind: "cancelled" });
		expect(toast.error).not.toHaveBeenCalled();
		expect(view.result.current.recording).toBe(false);
	});

	it("returns started when the take comes up", async () => {
		stubElectronAPI("linux");

		const { view, outcome } = await startImmediately();

		expect(outcome).toEqual({ kind: "started" });
		expect(view.result.current.recording).toBe(true);
	});
});

describe("startPhase", () => {
	async function press() {
		const view = renderHook(() => useScreenRecorder());
		await settle();
		await act(async () => view.result.current.toggleRecording());
		return view;
	}
	function holdNativeStart() {
		let started: () => void = () => undefined;
		api.startNativeMacRecording.mockImplementation(
			() =>
				new Promise((resolve) => {
					started = () =>
						resolve({ success: true, recordingId: 7, startedAtMs: Date.now() - 2_000 });
				}),
		);
		return () => started();
	}

	it("lasts from the press until the first frame, and the time counts from that frame", async () => {
		stubElectronAPI("darwin");
		const started = holdNativeStart();
		const view = await press();
		expect(view.result.current.startPhase).toBe("starting");
		await settle(8_000);
		expect(view.result.current.startPhase).toBe("starting");
		expect(view.result.current.recording).toBe(false);

		// A second press neither starts another take nor calls this one off.
		await act(async () => view.result.current.toggleRecording());
		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();

		await act(async () => started());
		expect(view.result.current.recording).toBe(true);
		expect(view.result.current.startPhase).toBeNull();
		await settle(1_000);
		expect(view.result.current.elapsedSeconds).toBeGreaterThanOrEqual(2);
	});

	it("can be called off during the countdown, and started again at once", async () => {
		stubElectronAPI("darwin");
		const view = await press();
		await settle(1_200);
		await act(async () => view.result.current.cancelStart());
		expect(view.result.current.startPhase).toBeNull();
		await act(async () => view.result.current.toggleRecording());
		expect(view.result.current.startPhase).toBe("starting");
		await settle(3_500);
		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();
		expect(view.result.current.recording).toBe(true);
	});

	it("throws away a capture that comes up after it was called off", async () => {
		stubElectronAPI("darwin");
		const started = holdNativeStart();
		const view = await press();
		await settle(3_500);
		await act(async () => view.result.current.cancelStart());
		expect(view.result.current.startPhase).toBe("cancelling");
		await act(async () => view.result.current.toggleRecording());
		await settle(4_000);
		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();

		await act(async () => started());
		await settle();
		expect(api.stopNativeMacRecording).toHaveBeenCalledWith(true);
		expect(view.result.current.startPhase).toBeNull();
		expect(view.result.current.recording).toBe(false);
	});
});

describe("opening the macOS capture during the countdown", () => {
	async function press() {
		const view = renderHook(() => useScreenRecorder());
		await settle();
		// Loading the settings re-runs the hook's cleanup, before there is anything to close.
		api.cancelNativeMacPrepare.mockClear();
		await act(async () => view.result.current.toggleRecording());
		await settle();
		return view;
	}

	it("opens at the press and starts that same take when the countdown ends", async () => {
		stubElectronAPI("darwin");
		await press();
		expect(api.prepareNativeMacRecording).toHaveBeenCalledOnce();
		await settle(2_900);
		expect(api.startNativeMacRecording).not.toHaveBeenCalled();

		await settle(150);
		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();
		expect(api.startNativeMacRecording.mock.calls[0][0]).toEqual(
			api.prepareNativeMacRecording.mock.calls[0][0],
		);
	});

	it("closes it at once when the countdown is called off", async () => {
		stubElectronAPI("darwin");
		const view = await press();
		await settle(500);
		await act(async () => view.result.current.cancelStart());
		expect(api.cancelNativeMacPrepare).toHaveBeenCalledOnce();

		await settle(5_000);
		expect(api.startNativeMacRecording).not.toHaveBeenCalled();
	});

	it("never closes the take of a second press with the end of the first", async () => {
		stubElectronAPI("darwin");
		const view = await press();
		await settle(500);
		await act(async () => view.result.current.cancelStart());
		await act(async () => view.result.current.toggleRecording());
		await settle(1_500);
		// The first countdown has noticed by now. Only the press of Cancel may have closed anything.
		expect(api.cancelNativeMacPrepare).toHaveBeenCalledOnce();
		expect(api.prepareNativeMacRecording).toHaveBeenCalledTimes(2);
	});

	it("does not open anything for a press that was called off before it got that far", async () => {
		stubElectronAPI("darwin");
		let answer: () => void = () => undefined;
		api.checkRecordingStorage = vi.fn(
			() =>
				new Promise((resolve) => {
					answer = () => resolve({ success: true });
				}),
		);
		const view = await press();
		await act(async () => view.result.current.cancelStart());
		answer();
		await settle(5_000);
		expect(api.prepareNativeMacRecording).not.toHaveBeenCalled();
		expect(view.result.current.startPhase).toBeNull();
	});

	it("opens it at the start when that failed during the countdown", async () => {
		stubElectronAPI("darwin");
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		api.prepareNativeMacRecording.mockRejectedValue(new Error("gone"));
		await press();
		await settle(3_200);
		expect(api.isNativeMacCaptureAvailable).toHaveBeenCalled();
		expect(api.startNativeMacRecording).toHaveBeenCalledOnce();
	});
});
