import {
	AppWindow,
	Ellipsis,
	GripVertical,
	type LucideIcon,
	Mic,
	MicOff,
	Monitor,
	PanelBottom,
	Pause,
	Play,
	Scan,
	Trash2,
	Video,
	VideoOff,
} from "lucide-react";
import {
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { useCameraHudSync } from "@/hooks/useCameraHudSync";
import { useEditableCursorAvailable } from "@/hooks/useEditableCursorAvailable";
import { useFloatingCameraPreview } from "@/hooks/useFloatingCameraPreview";
import { isPlaceholderMicrophoneLabel, useMicrophoneDevices } from "@/hooks/useMicrophoneDevices";
import { usePortalOwnsSource } from "@/hooks/usePortalOwnsSource";
import { useScreenRecorder } from "@/hooks/useScreenRecorder";
import { canTurnMicrophoneOn } from "@/lib/microphoneAvailability";
import { canRecordMicrophone, getPlatform } from "@/utils/platformUtils";
import { formatTimePadded } from "@/utils/timeUtils";
import { Toaster } from "../ui/sonner";
import styles from "./LaunchWindow.module.css";
import { type MenuPage, RecorderMenu } from "./RecorderMenu";
import { useHudWindow } from "./useHudWindow";

type RecordingPrefsPatch = Parameters<typeof window.electronAPI.setRecordingPrefs>[0];

/** A preference that could not be saved must not stop a recording. */
function savePrefs(patch: RecordingPrefsPatch) {
	void window.electronAPI?.setRecordingPrefs?.(patch).catch((error) => {
		console.warn("Failed to persist the recording preference:", error);
	});
}

/** The floating recorder: what will be recorded, with what, and Record. */
export function LaunchWindow({ isCompactHud = false }: { isCompactHud?: boolean }) {
	const tCommon = useScopedT("common");
	const tEditor = useScopedT("editor");
	const recorder = useScreenRecorder();
	const {
		recording,
		paused,
		saving,
		toggleRecording,
		microphoneEnabled,
		setMicrophoneEnabled,
		microphoneDeviceId,
		setMicrophoneDeviceId,
		microphoneDeviceName,
		setMicrophoneDeviceName,
		webcamEnabled,
		setWebcamEnabled,
		webcamDeviceId,
		setWebcamDeviceId,
		webcamDeviceName,
		setWebcamDeviceName,
		recordingPrefsLoaded,
	} = recorder;
	const {
		record,
		starting,
		cancel: cancelStart,
	} = useRecordButton({
		recording,
		saving,
		startPhase: recorder.startPhase,
		toggleRecording,
		cancelStart: recorder.cancelStart,
		devicesReady: () => devicesReady.current,
	});
	const locked = recording || saving || starting !== null;

	const [menuPage, setMenuPage] = useState<MenuPage | null>(null);
	const [menuPopup, setMenuPopup] = useState<Window | null>(null);
	const [notificationWindow, setNotificationWindow] = useState<Window | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const menuButtonRef = useRef<HTMLButtonElement | null>(null);
	const hud = useHudWindow({ isCompactHud, menuOpen: menuPage !== null });

	const portalOwnsSource = usePortalOwnsSource();
	const editableCursorAvailable = useEditableCursorAvailable();
	const source = useRecordedSource();

	// The frame around what is recorded goes quiet with the recorder.
	useEffect(() => {
		window.electronAPI?.setRecorderState?.(recording, paused);
	}, [recording, paused]);

	const selfView = useFloatingCameraPreview(
		recorder.webcamPreviewStream,
		webcamEnabled && !saving,
		recording && getPlatform() === "win32",
	);

	// Listed from mount, so turning the camera on acquires the right one at once.
	const cameras = useCameraHudSync({
		webcamDeviceId,
		webcamDeviceName,
		recordingPrefsLoaded,
		setWebcamDeviceId,
		setWebcamDeviceName,
	});
	// macOS 13 and 14 cannot record the microphone (#700). Its list stays lazy: enumerating it
	// lights the system's "in use" indicator.
	const microphoneOffered = canRecordMicrophone();
	const microphones = useMicrophoneDevices(
		microphoneOffered && (microphoneEnabled || menuPage === "microphone"),
		microphoneDeviceId,
		microphoneDeviceName,
	);
	const {
		devices: micDevices,
		selectedDeviceId: selectedMicId,
		isReady: micDevicesReady,
	} = microphones;
	useEffect(() => {
		if (selectedMicId && selectedMicId !== "default") {
			setMicrophoneDeviceId(selectedMicId);
			const label = micDevices.find((device) => device.deviceId === selectedMicId)?.label;
			if (label && !isPlaceholderMicrophoneLabel(label, selectedMicId)) {
				setMicrophoneDeviceName(label);
			}
		} else if (micDevicesReady) {
			setMicrophoneDeviceId(undefined);
			setMicrophoneDeviceName(undefined);
		}
	}, [selectedMicId, micDevices, micDevicesReady, setMicrophoneDeviceId, setMicrophoneDeviceName]);

	const closeMenu = useCallback(() => {
		setMenuPage(null);
		menuPopup?.close();
		setMenuPopup(null);
	}, [menuPopup]);
	const toggleMenu = () => {
		if (menuPage) {
			closeMenu();
			return;
		}
		if (isCompactHud) {
			const popup = window.open("about:blank", "openscreen-hud-settings", "popup");
			if (!popup) return;
			setMenuPopup(popup);
		}
		setMenuPage("main");
	};
	useEffect(() => {
		if (!menuPage || isCompactHud) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node;
			if (!menuRef.current?.contains(target) && !menuButtonRef.current?.contains(target)) {
				closeMenu();
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			menuButtonRef.current?.focus();
			closeMenu();
		};
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		// A click elsewhere on the screen never reaches this page, only its loss of focus does.
		window.addEventListener("blur", closeMenu);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("blur", closeMenu);
		};
	}, [menuPage, isCompactHud, closeMenu]);
	const menuOpen = menuPage !== null;
	useEffect(() => {
		if (!menuOpen) return;
		window.electronAPI?.holdKeyboard?.(true);
		// The arrow keys are the menu's, and it opened from a button outside it.
		menuRef.current?.focus({ preventScroll: true });
		return () => window.electronAPI?.holdKeyboard?.(false);
	}, [menuOpen]);

	const devicesReady = useRef(false);
	useLayoutEffect(() => {
		devicesReady.current =
			recordingPrefsLoaded &&
			(!webcamEnabled || cameras.isReady) &&
			(!microphoneEnabled || micDevicesReady);
	});

	// Refuses a microphone the OS does not list (#995). A second click while that is checked, or
	// a take that starts meanwhile, takes the first one back.
	const micTurningOn = useRef(false);
	useEffect(() => {
		if (locked) micTurningOn.current = false;
	}, [locked]);
	const toggleMicrophone = async () => {
		if (microphoneEnabled) {
			setMicrophoneEnabled(false);
			savePrefs({ micEnabled: false });
			return;
		}
		micTurningOn.current = !micTurningOn.current;
		if (!micTurningOn.current) return;
		const available = await canTurnMicrophoneOn(tEditor);
		const wanted = micTurningOn.current;
		micTurningOn.current = false;
		if (!available || !wanted) return;
		setMicrophoneEnabled(true);
		savePrefs({ micEnabled: true });
	};
	const toggleCamera = async () => {
		const next = !webcamEnabled;
		if (await setWebcamEnabled(next)) savePrefs({ camEnabled: next });
	};

	const cameraProblem = cameras.error
		? "Unavailable"
		: cameras.isReady && cameras.devices.length === 0
			? "None found"
			: null;
	const menu = menuPage && !locked && (
		<RecorderMenu
			panelRef={menuRef}
			page={menuPage}
			onPage={setMenuPage}
			microphone={
				microphoneOffered
					? {
							devices: micDevices,
							activeId: microphoneDeviceId || selectedMicId,
							name: microphoneDeviceName,
							onSelect: ({ deviceId, label }) => {
								microphones.setSelectedDeviceId(deviceId);
								setMicrophoneDeviceId(deviceId);
								setMicrophoneDeviceName(label);
								savePrefs({ micDeviceId: deviceId, micDeviceName: label });
							},
						}
					: null
			}
			camera={{
				devices: cameras.devices,
				activeId: webcamDeviceId || cameras.selectedDeviceId,
				name: webcamDeviceName,
				problem: cameraProblem,
				onSelect: ({ deviceId, label }) => {
					cameras.setSelectedDeviceId(deviceId);
					setWebcamDeviceId(deviceId);
					setWebcamDeviceName(label);
					savePrefs({ camDeviceId: deviceId, camDeviceName: label });
				},
			}}
			quality={recorder.webcamQuality}
			onQuality={(quality) => {
				recorder.setWebcamQuality(quality);
				savePrefs({ camQuality: quality });
			}}
			selfView={
				selfView.supported && selfView.available
					? { on: selfView.visible, onToggle: selfView.toggle }
					: null
			}
			systemAudio={{
				on: recorder.systemAudioEnabled,
				onToggle: () => {
					recorder.setSystemAudioEnabled(!recorder.systemAudioEnabled);
					savePrefs({ systemAudioEnabled: !recorder.systemAudioEnabled });
				},
			}}
			editableCursor={
				editableCursorAvailable
					? {
							on: recorder.cursorCaptureMode === "editable-overlay",
							onToggle: () => {
								const mode =
									recorder.cursorCaptureMode === "editable-overlay" ? "system" : "editable-overlay";
								recorder.setCursorCaptureMode(mode);
								savePrefs({ cursorCaptureMode: mode });
							},
						}
					: null
			}
			onNotes={() => {
				closeMenu();
				void window.electronAPI.openNotes();
			}}
			onHide={() => {
				closeMenu();
				window.electronAPI.hudOverlayHide();
			}}
			onQuit={() => window.electronAPI.hudOverlayClose()}
		/>
	);

	const notices = (
		<>
			{recording && recorder.presenterOverlay?.cameraInterrupted && (
				<Notice
					alert
					title={tCommon("presenterOverlay.interruptedTitle")}
					text={tCommon("presenterOverlay.interruptedDescription")}
				/>
			)}
			{recorder.softwareEncoderFallbackNoticeVisible && (
				<Notice
					title="Recording with the processor"
					text="This computer has no video encoder Don Recorder can use, so long takes may drop frames."
				>
					<button type="button" onClick={() => recorder.dismissSoftwareEncoderFallbackNotice(true)}>
						Don't show again
					</button>
					<button type="button" onClick={() => recorder.dismissSoftwareEncoderFallbackNotice()}>
						OK
					</button>
				</Notice>
			)}
		</>
	);
	const noticeColumn = (
		<div ref={isCompactHud ? undefined : hud.setNotices} className={styles.notices}>
			{notices}
		</div>
	);

	const isLinux = getPlatform() === "linux";
	const dragProps = {
		...(isLinux ? {} : hud.drag),
		"data-native-drag": isLinux || undefined,
		"data-testid": "hud-drag-handle",
	};

	return (
		// No drag region on this root: it is the whole window, nearly all of it invisible, and
		// Linux honours one even there.
		<div className={styles.root} {...hud.mouse}>
			<div ref={hud.anchorRef} className={styles.anchor}>
				<div ref={hud.setBar} data-hud-interactive="true" className={styles.bar}>
					{recording ? (
						<>
							<div className={styles.time} data-paused={paused || undefined} {...dragProps}>
								<i className={styles.dot} aria-hidden="true" />
								<time>{formatTimePadded(recorder.elapsedSeconds)}</time>
							</div>
							<BarButton
								icon={paused ? Play : Pause}
								label={paused ? "Resume" : "Pause"}
								testId="launch-pause-button"
								inTake
								disabled={!recorder.canPauseRecording}
								onClick={recorder.togglePaused}
							/>
							<button
								type="button"
								aria-label="Stop"
								data-testid="launch-record-button"
								className={styles.stop}
								onClick={record}
							>
								<i aria-hidden="true" />
							</button>
							<DiscardButton onDiscard={recorder.cancelRecording} />
						</>
					) : starting ? (
						<>
							<div className={styles.time} data-starting role="status" {...dragProps}>
								<i className={styles.dot} aria-hidden="true" />
								{starting === "starting" ? "Starting" : "Cancelling"}
							</div>
							<button
								type="button"
								data-testid="launch-cancel-start-button"
								className={styles.discard}
								disabled={starting === "cancelling"}
								onClick={cancelStart}
							>
								Cancel
							</button>
						</>
					) : (
						<>
							<div className={styles.grip} {...dragProps}>
								<GripVertical size={14} strokeWidth={1.5} aria-hidden="true" />
							</div>
							{/* On Linux the desktop's own dialog asks when recording starts. */}
							{!portalOwnsSource && (
								<>
									<div className={styles.group} role="group" aria-label="What to record">
										{getPlatform() === "darwin" && (
											<BarButton
												icon={Scan}
												label={source.kind === "area" ? `${source.name}. Change it` : "Area"}
												testId="launch-area-button"
												on={source.kind === "area"}
												disabled={saving}
												onClick={() => void window.electronAPI.openArea?.()}
											/>
										)}
										<BarButton
											icon={AppWindow}
											label={source.kind === "window" ? `${source.name}. Change it` : "Window"}
											testId="launch-source-selector-button"
											on={source.kind === "window"}
											disabled={saving}
											onClick={() => void window.electronAPI.openSourceSelector()}
										/>
										<BarButton
											icon={Monitor}
											label="Entire screen"
											testId="launch-screen-button"
											on={source.kind === "screen"}
											disabled={saving}
											onClick={() => void window.electronAPI.selectScreen?.()}
										/>
									</div>
									{source.kind === "window" && (
										<span className={styles.source} title={source.name}>
											{source.name}
										</span>
									)}
									<hr />
								</>
							)}
							{microphoneOffered && (
								<BarButton
									icon={microphoneEnabled ? Mic : MicOff}
									label="Microphone"
									testId="launch-microphone-button"
									on={microphoneEnabled}
									disabled={saving}
									onClick={() => void toggleMicrophone()}
								/>
							)}
							<BarButton
								icon={webcamEnabled ? Video : VideoOff}
								label="Camera"
								testId="launch-webcam-button"
								on={webcamEnabled}
								disabled={saving}
								onClick={() => void toggleCamera()}
							/>
							<button
								type="button"
								data-testid="launch-record-button"
								className={styles.record}
								disabled={saving}
								onClick={record}
							>
								{!saving && <i className={styles.dot} aria-hidden="true" />}
								{saving ? "Saving" : "Record"}
							</button>
							<BarButton
								icon={PanelBottom}
								label="Open editor"
								testId="launch-open-studio-button"
								disabled={saving}
								onClick={() => void window.electronAPI.switchToEditor()}
							/>
							<BarButton
								buttonRef={menuButtonRef}
								icon={Ellipsis}
								label="More"
								testId="launch-menu-button"
								expanded={menuPage !== null}
								disabled={saving}
								onClick={toggleMenu}
							/>
						</>
					)}
				</div>
				{!isCompactHud && (
					<div className={styles.above}>
						{menu}
						{noticeColumn}
					</div>
				)}
			</div>
			{isCompactHud ? (
				<>
					{menuPopup && menu && (
						<DetachedWindow popup={menuPopup} title="Recorder options" onClose={closeMenu}>
							{menu}
						</DetachedWindow>
					)}
					<DetachedNotifications popup={notificationWindow} onPopup={setNotificationWindow}>
						{noticeColumn}
					</DetachedNotifications>
				</>
			) : (
				// Above the stack instead of sonner's corner, which is where the bar is (#1149), and
				// interactive, or a toast's close button would click the app behind it.
				<div ref={hud.toasterRef} data-hud-interactive="true" data-testid="hud-toaster">
					<Toaster
						position="bottom-center"
						offset={{ bottom: hud.toastBottom }}
						mobileOffset={{ bottom: hud.toastBottom }}
					/>
				</div>
			)}
		</div>
	);
}

/** What the main process will record, pushed on every change. */
function useRecordedSource(): { kind: "area" | "window" | "screen" | null; name: string } {
	const [source, setSource] = useState<ProcessedDesktopSource | null>(null);
	useEffect(() => {
		let cancelled = false;
		const refresh = async () => {
			try {
				const current = await window.electronAPI?.getSelectedSource?.();
				if (!cancelled) setSource(current ?? null);
			} catch (error) {
				console.warn("Failed to read the recorded source:", error);
			}
		};
		void migrateSavedAreas().finally(refresh);
		const unsubscribe = window.electronAPI?.onSelectedSourceChanged?.(setSource);
		window.addEventListener("focus", refresh);
		return () => {
			cancelled = true;
			unsubscribe?.();
			window.removeEventListener("focus", refresh);
		};
	}, []);
	const kind = source?.id.split(":")[0];
	return {
		kind: kind === "area" || kind === "window" || kind === "screen" ? kind : null,
		name: source?.name ?? "",
	};
}

/** Regions earlier versions kept here, per display size. The main process keeps them now. */
async function migrateSavedAreas() {
	const saved: Record<string, unknown> = {};
	const keys = Object.keys(localStorage).filter((key) => /^(dawn|don):area:/.test(key));
	// "dawn" is the older name, so a "don" region of the same size wins.
	for (const key of keys.sort()) {
		try {
			saved[key.replace(/^\w+:area:/, "")] = JSON.parse(localStorage.getItem(key) ?? "null");
		} catch {
			// Unreadable is as good as absent.
		}
	}
	if (keys.length === 0 || !window.electronAPI?.importAreas) return;
	try {
		await window.electronAPI.importAreas(saved);
		for (const key of keys) localStorage.removeItem(key);
	} catch (error) {
		console.warn("Could not carry the saved regions over:", error);
	}
}

/**
 * Stops a running take, or starts one as soon as there is a source and the devices are known.
 * `starting` is set from the press itself, so the bar answers it at once.
 */
function useRecordButton(state: {
	recording: boolean;
	saving: boolean;
	startPhase: "starting" | "cancelling" | null;
	devicesReady: () => boolean;
	toggleRecording: () => void;
	cancelStart: () => void;
}) {
	const latest = useRef(state);
	useLayoutEffect(() => {
		latest.current = state;
	});
	const [press, setPress] = useState<{ at: number } | null>(null);
	const pressed = useRef<{ at: number } | null>(null);
	const pressedAt = useRef(0);
	const record = useCallback(async () => {
		if (latest.current.saving || latest.current.startPhase || pressed.current) return;
		if (latest.current.recording) {
			latest.current.toggleRecording();
			return;
		}
		const mine = { at: Date.now() };
		pressed.current = mine;
		pressedAt.current = mine.at;
		setPress(mine);
		window.electronAPI?.holdKeyboard?.(false);
		try {
			const answer = await window.electronAPI?.ensureSource?.();
			if (pressed.current !== mine) return;
			if (answer === "window-gone") {
				toast.warning("That window is closed. The bar shows what will be recorded now.");
			}
			if (answer && answer !== "ready") return;
			for (let attempt = 0; attempt < 100; attempt++) {
				if (latest.current.devicesReady()) {
					latest.current.toggleRecording();
					return;
				}
				await new Promise((resolve) => setTimeout(resolve, 25));
				if (pressed.current !== mine) return;
			}
			toast.error("The camera or the microphone did not answer. Try again.");
		} finally {
			if (pressed.current === mine) {
				pressed.current = null;
				setPress(null);
			}
		}
	}, []);
	const cancel = () => {
		// Cancel can come up right under a double click on Record.
		if (Date.now() - pressedAt.current < 500) return;
		pressed.current = null;
		setPress(null);
		if (state.startPhase) state.cancelStart();
	};
	// Sent by the editor and by an agent's `record`, once the source and preferences are saved.
	useEffect(() => window.electronAPI?.onAutoStartRecording?.(() => void record()), [record]);
	return { record, cancel, starting: state.startPhase ?? (press ? ("starting" as const) : null) };
}

function BarButton({
	buttonRef,
	icon: Icon,
	label,
	testId,
	on,
	expanded,
	inTake,
	disabled,
	onClick,
}: {
	buttonRef?: Ref<HTMLButtonElement>;
	icon: LucideIcon;
	label: string;
	testId: string;
	/** Whether it is the choice, or switched on. Left out for a plain action. */
	on?: boolean;
	expanded?: boolean;
	/** On screen during a take. macOS draws a tooltip in a window of its own, which would be recorded. */
	inTake?: boolean;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			ref={buttonRef}
			type="button"
			aria-label={label}
			title={inTake || expanded ? undefined : label}
			aria-pressed={on}
			aria-haspopup={expanded === undefined ? undefined : "menu"}
			aria-expanded={expanded}
			data-testid={testId}
			className={styles.icon}
			disabled={disabled}
			onClick={onClick}
		>
			<Icon size={16} strokeWidth={1.5} aria-hidden="true" />
		</button>
	);
}

/** Throws the take away, so it asks once, in place. */
function DiscardButton({ onDiscard }: { onDiscard: () => void }) {
	const [asking, setAsking] = useState(false);
	useEffect(() => {
		if (!asking) return;
		const timer = setTimeout(() => setAsking(false), 4000);
		return () => clearTimeout(timer);
	}, [asking]);
	if (!asking) {
		return (
			<BarButton
				icon={Trash2}
				label="Discard"
				testId="launch-cancel-button"
				inTake
				onClick={() => setAsking(true)}
			/>
		);
	}
	return (
		<button
			type="button"
			data-testid="launch-cancel-button"
			className={styles.discard}
			onClick={onDiscard}
		>
			Discard?
		</button>
	);
}

function Notice({
	title,
	text,
	alert = false,
	children,
}: {
	title: string;
	text: string;
	alert?: boolean;
	children?: ReactNode;
}) {
	return (
		<div role={alert ? "alert" : "status"} data-hud-interactive="true" className={styles.notice}>
			<strong>{title}</strong>
			<p>{text}</p>
			{children && <footer>{children}</footer>}
		</div>
	);
}

/** Wayland: the bar's window cannot grow without moving, so its messages get their own. */
function DetachedNotifications({
	popup,
	onPopup,
	children,
}: {
	popup: Window | null;
	onPopup: (popup: Window | null) => void;
	children: ReactNode;
}) {
	const contentRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!window.electronAPI?.setHudNotificationHeight) return;
		let opened: Window | null = null;
		const open = () => {
			opened = window.open("about:blank", "openscreen-hud-notifications", "popup");
			onPopup(opened);
		};
		const unsubscribe = window.electronAPI.onHudNotificationsClosed?.(open);
		open();
		return () => {
			unsubscribe?.();
			opened?.close();
		};
	}, [onPopup]);
	useEffect(() => {
		const content = contentRef.current;
		if (!popup || !content) return;
		const resize = () =>
			window.electronAPI?.setHudNotificationHeight?.(content.getBoundingClientRect().height);
		const view = popup as Window & typeof globalThis;
		const observer = new (view.ResizeObserver ?? ResizeObserver)(resize);
		observer.observe(content);
		resize();
		return () => observer.disconnect();
	}, [popup]);

	if (!popup) return null;
	return (
		<DetachedWindow popup={popup}>
			<div className={styles.detachedScroll}>
				<div ref={contentRef} className={styles.detachedNotifications}>
					{children}
					<Toaster position="bottom-center" expand />
				</div>
			</div>
		</DetachedWindow>
	);
}

function DetachedWindow({
	popup,
	title,
	onClose,
	children,
}: {
	popup: Window;
	title?: string;
	onClose?: () => void;
	children: ReactNode;
}) {
	const doc = popup.document;
	const { locale } = useI18n();

	useLayoutEffect(() => {
		if (title) doc.title = title;
		doc.documentElement.dir = document.documentElement.dir;
		doc.documentElement.className = document.documentElement.className;
		const copied = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'), (node) =>
			doc.importNode(node, true),
		);
		doc.head.append(...copied);
		const handleKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose?.();
		};
		popup.addEventListener("keydown", handleKey);
		if (onClose) popup.addEventListener("pagehide", onClose);
		return () => {
			popup.removeEventListener("keydown", handleKey);
			if (onClose) popup.removeEventListener("pagehide", onClose);
			for (const style of copied) style.remove();
		};
	}, [doc, popup, title, onClose]);

	return createPortal(
		<div lang={locale} className={`dark ${onClose ? styles.detachedMenu : ""}`}>
			{children}
		</div>,
		doc.body,
	);
}
