// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	HUD_BAR_BOTTOM,
	HUD_EDGE_SLACK,
	HUD_MENU_MAX_HEIGHT,
	HUD_POPOVER_GAP,
	HUD_STACK_GAP,
	HUD_TOAST_WIDTH,
} from "./hudGeometry";
import { LaunchWindow } from "./LaunchWindow";

const state = vi.hoisted(() => ({
	platform: "darwin",
	systemVersion: "15.5",
	recorder: {} as Record<string, unknown>,
	cameras: { isReady: true, devices: [] as { deviceId: string; label: string }[] },
	microphones: [] as { deviceId: string; label: string; groupId: string }[],
	microphonesListed: undefined as boolean | undefined,
	meter: vi.fn(),
	locale: "en",
}));

vi.mock("@/hooks/useScreenRecorder", () => ({ useScreenRecorder: () => state.recorder }));
vi.mock("@/hooks/useMicrophoneDevices", async (original) => ({
	...(await original<object>()),
	useMicrophoneDevices: (enabled: boolean) => {
		state.microphonesListed = enabled;
		return {
			devices: state.microphones,
			selectedDeviceId: "default",
			setSelectedDeviceId: vi.fn(),
			isReady: true,
		};
	},
}));
vi.mock("@/hooks/useCameraDevices", () => ({
	useCameraDevices: () => ({
		...state.cameras,
		selectedDeviceId: "",
		setSelectedDeviceId: vi.fn(),
		error: null,
	}),
}));
vi.mock("@/hooks/useAudioLevelMeter", () => ({
	useAudioLevelMeter: (options: unknown) => {
		state.meter(options);
		return { level: 0 };
	},
}));
vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({ locale: state.locale }),
	useScopedT: () => (key: string) => key,
}));

const resizeCallbacks: ResizeObserverCallback[] = [];
class FakeResizeObserver {
	constructor(callback: ResizeObserverCallback) {
		resizeCallbacks.push(callback);
	}
	observe() {
		return undefined;
	}
	unobserve() {
		return undefined;
	}
	disconnect() {
		return undefined;
	}
}

let cursorListeners: ((x: number, y: number) => void)[] = [];
let pushSource: (source: ProcessedDesktopSource | null) => void = () => undefined;
let autoStart: () => void = () => undefined;
const api = () => window.electronAPI as unknown as Record<string, ReturnType<typeof vi.fn>>;

const source = (id: string, name: string) =>
	({ id, name, display_id: "1", thumbnail: null, appIcon: null }) as ProcessedDesktopSource;

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	resizeCallbacks.length = 0;
	cursorListeners = [];
	Object.assign(state, {
		platform: "darwin",
		systemVersion: "15.5",
		locale: "en",
		cameras: { isReady: true, devices: [] },
		microphones: [],
		microphonesListed: undefined,
		recorder: {
			webcamPreviewStream: null,
			recording: false,
			paused: false,
			saving: false,
			elapsedSeconds: 0,
			startPhase: null,
			cancelStart: vi.fn(),
			toggleRecording: vi.fn(),
			togglePaused: vi.fn(),
			canPauseRecording: true,
			cancelRecording: vi.fn(),
			microphoneEnabled: false,
			setMicrophoneEnabled: vi.fn(),
			setMicrophoneDeviceId: vi.fn(),
			setMicrophoneDeviceName: vi.fn(),
			webcamEnabled: false,
			setWebcamEnabled: vi.fn(async () => true),
			setWebcamDeviceId: vi.fn(),
			setWebcamDeviceName: vi.fn(),
			webcamQuality: "2160p",
			setWebcamQuality: vi.fn(),
			systemAudioEnabled: false,
			setSystemAudioEnabled: vi.fn(),
			cursorCaptureMode: "editable-overlay",
			setCursorCaptureMode: vi.fn(),
			presenterOverlay: null,
			softwareEncoderFallbackNoticeVisible: false,
			dismissSoftwareEncoderFallbackNotice: vi.fn(),
			recordingPrefsLoaded: true,
		},
	});
	state.meter.mockClear();
	Object.defineProperty(navigator, "mediaDevices", {
		value: { enumerateDevices: async () => [{ kind: "audioinput" }] },
		configurable: true,
	});
	window.electronAPI = {
		getPlatform: () => state.platform,
		getSystemVersion: () => state.systemVersion,
		isNativeMacCaptureAvailable: async () => ({ success: true, available: true }),
		isNativeLinuxCaptureAvailable: async () => ({ success: true, available: true }),
		getSelectedSource: vi.fn(async () => source("screen:1:0", "Display 1")),
		onSelectedSourceChanged: (callback: typeof pushSource) => {
			pushSource = callback;
			return () => undefined;
		},
		onAutoStartRecording: (callback: () => void) => {
			autoStart = callback;
			return () => undefined;
		},
		ensureSource: vi.fn(async () => "ready"),
		openArea: vi.fn(async () => undefined),
		selectScreen: vi.fn(async () => true),
		openSourceSelector: vi.fn(async () => ({ opened: true })),
		importAreas: vi.fn(async () => undefined),
		setRecorderState: vi.fn(),
		holdKeyboard: vi.fn(),
		setRecordingPrefs: vi.fn(async (prefs) => prefs),
		setHudOverlaySize: vi.fn(),
		setHudOverlayContent: vi.fn(),
		setHudOverlayIgnoreMouseEvents: vi.fn(),
		onHudOverlayCursor: (callback: (x: number, y: number) => void) => {
			cursorListeners.push(callback);
			return () => {
				cursorListeners = cursorListeners.filter((listener) => listener !== callback);
			};
		},
		beginHudOverlayDrag: vi.fn(),
		dragHudOverlayTo: vi.fn(),
		endHudOverlayDrag: vi.fn(),
		hudOverlayHide: vi.fn(),
		hudOverlayClose: vi.fn(),
		openNotes: vi.fn(async () => ({ success: true })),
		switchToEditor: vi.fn(async () => undefined),
	} as unknown as typeof window.electronAPI;
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

async function open(compact = false) {
	const view = render(<LaunchWindow isCompactHud={compact} />);
	await act(async () => undefined);
	return view;
}
const button = (name: string) => screen.getByRole("button", { name });
const openMenu = () => fireEvent.click(button("More"));

/** jsdom has no layout: give the bar and the stack around it a size, and report it. */
function layOut(width: number, height: number, stackHeight = height) {
	const bar = screen.getByTestId("hud-drag-handle").parentElement as HTMLElement;
	const box = (h: number) => () => ({ width, height: h, x: 0, y: 0, top: 0, left: 0 }) as DOMRect;
	bar.getBoundingClientRect = box(height);
	(bar.parentElement as HTMLElement).getBoundingClientRect = box(stackHeight);
	act(() => {
		for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
	});
}

describe("what is recorded", () => {
	it.each([
		["area:1:5", "Area 640 × 360", "Area 640 × 360. Change it"],
		["window:42:0", "Terminal", "Terminal. Change it"],
		["screen:1:0", "Display 1", "Entire screen"],
	])("lights the one choice in use: %s", async (id, name, label) => {
		api().getSelectedSource.mockResolvedValue(source(id, name));
		await open();
		const choices = within(screen.getByRole("group", { name: "What to record" }));
		const lit = choices.getAllByRole("button").filter((b) => b.ariaPressed === "true");
		expect(lit.map((b) => b.getAttribute("aria-label"))).toEqual([label]);
	});

	it("opens each choice, and follows a change made elsewhere", async () => {
		await open();
		fireEvent.click(button("Area"));
		expect(api().openArea).toHaveBeenCalled();
		fireEvent.click(button("Window"));
		expect(api().openSourceSelector).toHaveBeenCalled();
		fireEvent.click(button("Entire screen"));
		expect(api().selectScreen).toHaveBeenCalled();
		act(() => pushSource(source("window:7:0", "Safari")));
		expect(screen.getByText("Safari")).toBeInTheDocument();
	});

	it("hands regions from earlier versions to the main process once", async () => {
		const area = { x: 1, y: 2, width: 300, height: 200 };
		localStorage.setItem("dawn:area:1440x900", JSON.stringify({ ...area, x: 9 }));
		localStorage.setItem("don:area:1440x900", JSON.stringify(area));
		await open();
		expect(api().importAreas).toHaveBeenCalledExactlyOnceWith({ "1440x900": area });
		expect(localStorage.length).toBe(0);
	});

	it("shows no choice on Linux, where the desktop asks when recording starts", async () => {
		state.platform = "linux";
		await open();
		await waitFor(() => expect(screen.queryByRole("group", { name: "What to record" })).toBeNull());
	});
});

describe("Record", () => {
	const record = async () => {
		await act(async () => fireEvent.click(screen.getByTestId("launch-record-button")));
	};

	it("starts at once with what the bar shows", async () => {
		await open();
		await record();
		expect(state.recorder.toggleRecording).toHaveBeenCalledOnce();
	});

	it.each(["blocked", "window-gone"])("does not start when the source is %s", async (answer) => {
		api().ensureSource.mockResolvedValue(answer);
		await open();
		await record();
		expect(state.recorder.toggleRecording).not.toHaveBeenCalled();
		act(() => void toast.dismiss());
	});

	it("waits for the saved devices, and starts one take for two clicks", async () => {
		state.recorder.webcamEnabled = true;
		state.cameras.isReady = false;
		const { rerender } = await open();
		await record();
		expect(screen.queryByTestId("launch-record-button")).toBeNull();
		await act(async () => autoStart());
		expect(state.recorder.toggleRecording).not.toHaveBeenCalled();
		state.cameras.isReady = true;
		rerender(<LaunchWindow />);
		await waitFor(() => expect(state.recorder.toggleRecording).toHaveBeenCalledOnce());
	});

	it("says at once that it is starting, and can be called off before anything runs", async () => {
		state.recorder.webcamEnabled = true;
		state.cameras.isReady = false;
		await open();
		await record();
		expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Starting");
		const cancel = screen.getByRole("button", { name: "Cancel" });
		// The second half of a double click on Record.
		fireEvent.click(cancel);
		expect(screen.getByText("Starting")).toBeInTheDocument();
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1_000);
		fireEvent.click(cancel);
		vi.mocked(Date.now).mockRestore();
		expect(screen.getByTestId("launch-record-button")).toBeInTheDocument();
		await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
		expect(state.recorder.toggleRecording).not.toHaveBeenCalled();
		expect(state.recorder.cancelStart).not.toHaveBeenCalled();
	});

	it("shows the recorder's own start, and calls that off", async () => {
		Object.assign(state.recorder, { startPhase: "starting" });
		const { rerender } = await open();
		expect(screen.getAllByRole("button")).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(state.recorder.cancelStart).toHaveBeenCalledOnce();
		Object.assign(state.recorder, { startPhase: "cancelling" });
		rerender(<LaunchWindow />);
		expect(screen.getByText("Cancelling")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
	});

	it("starts when the editor or an agent asks", async () => {
		await open();
		await act(async () => autoStart());
		expect(state.recorder.toggleRecording).toHaveBeenCalledOnce();
	});

	it("shows only the time, pause, stop and discard while recording", async () => {
		Object.assign(state.recorder, { recording: true, elapsedSeconds: 65 });
		await open();
		expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
			"Pause",
			"Stop",
			"Discard",
		]);
		expect(screen.getByText("01:05")).toBeInTheDocument();
		await record();
		expect(state.recorder.toggleRecording).toHaveBeenCalledOnce();
		expect(api().ensureSource).not.toHaveBeenCalled();
	});

	it("has no system tooltip during a take, which would be recorded", async () => {
		Object.assign(state.recorder, { recording: true });
		await open();
		expect(screen.getAllByRole("button")).toHaveLength(3);
		expect(document.querySelectorAll("[title]")).toHaveLength(0);
	});

	it("asks before it discards a take", async () => {
		state.recorder.recording = true;
		await open();
		fireEvent.click(button("Discard"));
		expect(state.recorder.cancelRecording).not.toHaveBeenCalled();
		fireEvent.click(button("Discard?"));
		expect(state.recorder.cancelRecording).toHaveBeenCalledOnce();
	});

	it("tells the frame when it records and when it is paused", async () => {
		const { rerender } = await open();
		expect(api().setRecorderState).toHaveBeenLastCalledWith(false, false);
		Object.assign(state.recorder, { recording: true, paused: true });
		rerender(<LaunchWindow />);
		expect(api().setRecorderState).toHaveBeenLastCalledWith(true, true);
	});
});

describe("microphone and camera", () => {
	it("switches them on and off, and remembers it", async () => {
		await open();
		await act(async () => fireEvent.click(button("Camera")));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({ camEnabled: true });
		fireEvent.click(button("Microphone"));
		await waitFor(() => expect(state.recorder.setMicrophoneEnabled).toHaveBeenCalledWith(true));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({ micEnabled: true });
	});

	it("does not remember a camera that could not be turned on (#967)", async () => {
		state.recorder.setWebcamEnabled = vi.fn(async () => false);
		await open();
		await act(async () => fireEvent.click(button("Camera")));
		expect(api().setRecordingPrefs).not.toHaveBeenCalled();
	});

	it("keeps the microphone off when the system lists none (#995)", async () => {
		Object.defineProperty(navigator, "mediaDevices", {
			value: { enumerateDevices: async () => [] },
			configurable: true,
		});
		await open();
		await act(async () => fireEvent.click(button("Microphone")));
		await act(async () => undefined);
		expect(state.recorder.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
		act(() => void toast.dismiss());
	});

	it("offers no microphone on macOS 14, which cannot record it (#700)", async () => {
		state.systemVersion = "14.6";
		await open();
		expect(screen.queryByRole("button", { name: "Microphone" })).toBeNull();
		openMenu();
		expect(screen.queryByRole("menuitem", { name: /Microphone/ })).toBeNull();
	});
});

describe("menu", () => {
	it("opens on what is rarely needed, without touching the microphone", async () => {
		await open();
		openMenu();
		expect(screen.getByRole("menu")).toHaveTextContent(/Microphone.*Camera.*System audio.*Notes/);
		expect(state.microphonesListed).toBe(false);
	});

	it("chooses a microphone without switching it on, and shows its level", async () => {
		state.microphones = [{ deviceId: "usb", label: "USB mic", groupId: "" }];
		await open();
		openMenu();
		fireEvent.click(screen.getByRole("menuitem", { name: /Microphone/ }));
		expect(screen.getByRole("meter")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("menuitemradio", { name: "USB mic" }));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({
			micDeviceId: "usb",
			micDeviceName: "USB mic",
		});
		expect(state.recorder.setMicrophoneEnabled).not.toHaveBeenCalled();
		// The pseudo-device is nobody's id: the meter listens to the system's default.
		expect(state.meter).toHaveBeenLastCalledWith({ enabled: true, deviceId: undefined });
	});

	it("chooses a camera and its quality", async () => {
		state.cameras.devices = [{ deviceId: "cam", label: "Desk camera" }];
		await open();
		openMenu();
		fireEvent.click(screen.getByRole("menuitem", { name: /Camera/ }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: "Desk camera" }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: "1080p" }));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({
			camDeviceId: "cam",
			camDeviceName: "Desk camera",
		});
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({ camQuality: "1080p" });
		expect(state.recorder.setWebcamEnabled).not.toHaveBeenCalled();
	});

	it("switches system audio and the cursor", async () => {
		await open();
		openMenu();
		fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "System audio" }));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({ systemAudioEnabled: true });
		fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Separate cursor" }));
		expect(api().setRecordingPrefs).toHaveBeenCalledWith({ cursorCaptureMode: "system" });
	});

	it("offers no cursor choice without the native helper, which it depends on", async () => {
		Object.assign(window.electronAPI, {
			isNativeMacCaptureAvailable: async () => ({ success: true, available: false }),
		});
		await open();
		openMenu();
		expect(screen.queryByRole("menuitemcheckbox", { name: "Separate cursor" })).toBeNull();
	});

	it("borrows the keyboard of the app in front only while it is open", async () => {
		await open();
		expect(api().holdKeyboard).not.toHaveBeenCalled();
		const more = screen.getByTestId("launch-menu-button");
		fireEvent.click(more);
		expect(api().holdKeyboard).toHaveBeenLastCalledWith(true);
		fireEvent.click(more);
		expect(api().holdKeyboard).toHaveBeenLastCalledWith(false);
	});

	it("moves with the arrow keys", async () => {
		await open();
		openMenu();
		const items = [...screen.getByRole("menu").querySelectorAll<HTMLElement>("button")];
		// Where a real key press goes: the menu took the focus from the button that opened it.
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "ArrowDown" });
		expect(items[0]).toHaveFocus();
		fireEvent.keyDown(items[0], { key: "ArrowUp" });
		expect(items[items.length - 1]).toHaveFocus();
	});

	it.each([
		["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
		["a press outside", () => fireEvent.pointerDown(document.body)],
		// A click elsewhere on the screen reaches this page as nothing but a blur (#435).
		["losing focus", () => fireEvent.blur(window)],
	])("closes on %s", async (_how, leave) => {
		await open();
		openMenu();
		fireEvent.pointerDown(screen.getByRole("menu"));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		leave();
		expect(screen.queryByRole("menu")).toBeNull();
	});
});

describe("the window around the bar", () => {
	const lastSize = () => api().setHudOverlaySize.mock.lastCall as [number, number, object];

	it("has room for the menu before it is opened, so opening it resizes nothing", async () => {
		await open();
		layOut(400, 44);
		expect(lastSize()[1]).toBeGreaterThanOrEqual(
			HUD_BAR_BOTTOM + 44 + HUD_POPOVER_GAP + HUD_MENU_MAX_HEIGHT,
		);
		api().setHudOverlaySize.mockClear();
		openMenu();
		layOut(400, 44, 380);
		expect(api().setHudOverlaySize).not.toHaveBeenCalled();
		expect(api().setHudOverlayContent.mock.lastCall?.[0]).toMatchObject({ height: 380 });
	});

	it("hugs the bar on Linux, where the empty part would catch clicks", async () => {
		state.platform = "linux";
		await open();
		layOut(400, 44);
		expect(lastSize().slice(0, 2)).toEqual([
			400 + HUD_EDGE_SLACK * 2,
			HUD_BAR_BOTTOM + 44 + HUD_EDGE_SLACK,
		]);
	});

	it("takes the mouse back when the pushed cursor is over the bar, not beside it", async () => {
		await open();
		const setIgnore = api().setHudOverlayIgnoreMouseEvents;
		expect(setIgnore).toHaveBeenLastCalledWith(true);
		let under: Element = document.body;
		Object.defineProperty(document, "elementFromPoint", {
			value: () => under,
			configurable: true,
		});
		try {
			setIgnore.mockClear();
			for (const listener of cursorListeners) listener(10, 10);
			expect(setIgnore).not.toHaveBeenCalled();
			under = button("Camera");
			for (const listener of cursorListeners) listener(410, 540);
			expect(setIgnore).toHaveBeenCalledExactlyOnceWith(false);
		} finally {
			Reflect.deleteProperty(document, "elementFromPoint");
		}
	});

	it("stays in step with the main process across a remount", async () => {
		const { unmount } = render(
			<StrictMode>
				<LaunchWindow />
			</StrictMode>,
		);
		await act(async () => undefined);
		expect(api().setHudOverlayIgnoreMouseEvents.mock.calls).toEqual([[true], [false], [true]]);
		unmount();
		expect(cursorListeners).toHaveLength(0);
	});

	it("never goes click-through on Linux", async () => {
		state.platform = "linux";
		await open();
		expect(api().setHudOverlayIgnoreMouseEvents).not.toHaveBeenCalledWith(true);
	});

	it("drags by the pointer's total travel, and measures only once it is let go", async () => {
		Object.assign(HTMLElement.prototype, {
			setPointerCapture: vi.fn(),
			hasPointerCapture: () => true,
			releasePointerCapture: vi.fn(),
		});
		await open();
		layOut(400, 44);
		const handle = screen.getByTestId("hud-drag-handle");
		api().setHudOverlaySize.mockClear();
		fireEvent.pointerDown(handle, { button: 0, screenX: 100, screenY: 100 });
		fireEvent.pointerMove(handle, { screenX: 140, screenY: 130 });
		fireEvent.pointerMove(handle, { screenX: 150, screenY: 140 });
		layOut(900, 44);
		expect(api().dragHudOverlayTo.mock.calls).toEqual([
			[40, 30],
			[50, 40],
		]);
		expect(api().setHudOverlaySize).not.toHaveBeenCalled();
		fireEvent.pointerUp(handle);
		expect(api().endHudOverlayDrag).toHaveBeenCalledOnce();
		expect(api().setHudOverlaySize).toHaveBeenCalledOnce();
	});
});

describe("messages", () => {
	it("puts a toast above the bar, clickable, and in the rect kept on screen (#1149)", async () => {
		await open();
		layOut(300, 44);
		act(() => void toast.error("Disk full"));
		const text = await screen.findByText("Disk full");
		const list = text.closest("[data-sonner-toaster]") as HTMLElement;
		expect(list.style.getPropertyValue("--offset-bottom")).toBe(
			`${HUD_BAR_BOTTOM + 44 + HUD_STACK_GAP}px`,
		);
		expect(text.closest("[data-hud-interactive='true']")).not.toBeNull();
		list.style.setProperty("--front-toast-height", "64px");
		await waitFor(() =>
			expect(api().setHudOverlayContent.mock.lastCall?.[0]).toMatchObject({
				width: HUD_TOAST_WIDTH,
				height: 44 + HUD_STACK_GAP + 64,
			}),
		);
		act(() => void toast.dismiss());
		await waitFor(() => expect(text).not.toBeInTheDocument());
	});

	it("says when recording falls back to the processor", async () => {
		state.recorder.softwareEncoderFallbackNoticeVisible = true;
		await open();
		fireEvent.click(button("OK"));
		expect(state.recorder.dismissSoftwareEncoderFallbackNotice).toHaveBeenLastCalledWith();
		fireEvent.click(button("Don't show again"));
		expect(state.recorder.dismissSoftwareEncoderFallbackNotice).toHaveBeenLastCalledWith(true);
	});

	it("warns about the presenter overlay only while recording and only when it took the camera", async () => {
		state.recorder.presenterOverlay = { active: true, cameraInterrupted: true };
		const { rerender } = await open();
		expect(screen.queryByRole("alert")).toBeNull();
		state.recorder.recording = true;
		rerender(<LaunchWindow />);
		expect(screen.getByRole("alert")).toBeInTheDocument();
	});
});

describe("on Wayland", () => {
	const frames: HTMLIFrameElement[] = [];
	const popup = () => {
		const frame = document.body.appendChild(document.createElement("iframe"));
		frames.push(frame);
		return frame;
	};
	afterEach(() => {
		cleanup();
		for (const frame of frames.splice(0)) frame.remove();
	});

	it("opens the menu in a window of its own", async () => {
		state.platform = "linux";
		const frame = popup();
		const opened = vi.spyOn(window, "open").mockReturnValue(frame.contentWindow);
		await open(true);
		openMenu();
		await within(frame.contentDocument?.body as HTMLElement).findByRole("menu");
		expect(screen.queryByRole("menu")).toBeNull();
		opened.mockRestore();
	});

	it("shows the next message after its window was closed", async () => {
		state.platform = "linux";
		const [first, second] = [popup(), popup()];
		let closed = () => undefined as void;
		Object.assign(window.electronAPI, {
			setHudNotificationHeight: vi.fn(),
			onHudNotificationsClosed: (callback: () => void) => {
				closed = callback;
				return () => undefined;
			},
		});
		const opened = vi
			.spyOn(window, "open")
			.mockReturnValueOnce(first.contentWindow)
			.mockReturnValueOnce(second.contentWindow);
		await open(true);
		act(() => void toast.error("First", { id: "t" }));
		await within(first.contentDocument?.body as HTMLElement).findByText("First");
		act(() => closed());
		act(() => void toast.error("Next", { id: "t" }));
		await within(second.contentDocument?.body as HTMLElement).findByText("Next");
		act(() => void toast.dismiss("t"));
		opened.mockRestore();
	});
});
