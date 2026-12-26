import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { useAudioLevelMeter } from "@/hooks/useAudioLevelMeter";
import { WEBCAM_QUALITY_IDS, type WebcamQualityId } from "@/hooks/webcamCaptureTarget";
import { moveMenuFocus } from "@/lib/menuKeyboard";
import styles from "./LaunchWindow.module.css";

const QUALITY_NAMES: Record<WebcamQualityId, string> = {
	"1080p": "1080p",
	"1440p": "1440p",
	"2160p": "4K",
};
const LEVEL_STEPS = Array.from({ length: 16 }, (_, step) => step);

type Device = { deviceId: string; label: string };

/** Chromium ends a USB device's name with its ids: "FaceTime HD Camera (05ac:8514)". */
const readable = (label: string) => label.replace(/ \([\da-f]{4}:[\da-f]{4}\)$/i, "");

export type MenuPage = "main" | "microphone" | "camera";

interface Devices {
	devices: Device[];
	activeId: string | undefined;
	/** Shown beside the row: the device a take would use. */
	name: string | undefined;
	onSelect: (device: Device) => void;
}

/**
 * Everything the bar does not show. Choosing a device never switches it on: the bar's own two
 * buttons do that.
 */
export function RecorderMenu({
	page,
	onPage,
	microphone,
	camera,
	quality,
	onQuality,
	selfView,
	systemAudio,
	editableCursor,
	onNotes,
	onHide,
	onQuit,
	panelRef,
}: {
	page: MenuPage;
	onPage: (page: MenuPage) => void;
	/** Absent where a take cannot record it (macOS 13 and 14). */
	microphone: Devices | null;
	camera: Devices & { problem: string | null };
	quality: WebcamQualityId;
	onQuality: (quality: WebcamQualityId) => void;
	/** The floating picture of yourself; absent where it could not be kept out of a take. */
	selfView: Switchable | null;
	systemAudio: Switchable;
	/** Absent where the choice would change nothing. */
	editableCursor: Switchable | null;
	onNotes: () => void;
	onHide: () => void;
	onQuit: () => void;
	panelRef: Ref<HTMLDivElement>;
}) {
	return (
		<div
			ref={panelRef}
			data-hud-interactive="true"
			data-testid="recorder-menu"
			role="menu"
			aria-label="Recorder options"
			tabIndex={-1}
			className={styles.menu}
			onKeyDown={moveMenuFocus}
		>
			{page === "main" && (
				<>
					{microphone && (
						<Row
							label="Microphone"
							value={readable(microphone.name ?? "Default")}
							onClick={() => onPage("microphone")}
						/>
					)}
					<Row
						label="Camera"
						value={camera.problem ?? readable(camera.name ?? "Default")}
						onClick={() => onPage("camera")}
					/>
					<Switch label="System audio" {...systemAudio} />
					{editableCursor && (
						<Switch
							label="Separate cursor"
							title="Records the cursor on its own, so it can be smoothed and stays sharp in a zoom"
							{...editableCursor}
						/>
					)}
					<hr />
					<Item onClick={onNotes}>Notes</Item>
					<Item onClick={onHide}>Hide bar</Item>
					<Item onClick={onQuit}>Quit Don Recorder</Item>
				</>
			)}
			{page === "microphone" && microphone && (
				<>
					<Back onClick={() => onPage("main")}>Microphone</Back>
					<DeviceList {...microphone} empty="No microphone found" />
					<LevelMeter deviceId={microphone.activeId} enabled={microphone.devices.length > 0} />
				</>
			)}
			{page === "camera" && (
				<>
					<Back onClick={() => onPage("main")}>Camera</Back>
					<DeviceList {...camera} empty={camera.problem ?? "No camera found"} />
					{camera.devices.length > 0 && (
						<>
							<hr />
							<div className={styles.menuChoices} role="group" aria-label="Camera quality">
								{WEBCAM_QUALITY_IDS.map((id) => (
									<button
										key={id}
										type="button"
										role="menuitemradio"
										aria-checked={id === quality}
										data-testid={`camera-quality-${id}`}
										onClick={() => onQuality(id)}
									>
										{QUALITY_NAMES[id]}
									</button>
								))}
							</div>
							{selfView && <Switch label="Show me on screen" {...selfView} />}
						</>
					)}
				</>
			)}
		</div>
	);
}

type Switchable = { on: boolean; onToggle: () => void };

function Item({ onClick, children }: { onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" role="menuitem" className={styles.menuItem} onClick={onClick}>
			{children}
		</button>
	);
}

function Row({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
	return (
		<Item onClick={onClick}>
			{label}
			<span className={styles.menuValue}>{value}</span>
			<ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
		</Item>
	);
}

/** Takes the focus: the row that led here is gone. */
function Back({ onClick, children }: { onClick: () => void; children: string }) {
	const ref = useRef<HTMLButtonElement>(null);
	useEffect(() => ref.current?.focus({ preventScroll: true }), []);
	return (
		<button
			ref={ref}
			type="button"
			role="menuitem"
			aria-label={`Back from ${children.toLowerCase()}`}
			className={`${styles.menuItem} ${styles.menuBack}`}
			onClick={onClick}
		>
			<ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
			{children}
		</button>
	);
}

function Switch({ label, title, on, onToggle }: Switchable & { label: string; title?: string }) {
	return (
		<button
			type="button"
			role="menuitemcheckbox"
			aria-checked={on}
			title={title}
			className={styles.menuItem}
			onClick={onToggle}
		>
			{label}
			<i className={styles.switch} aria-hidden="true" />
		</button>
	);
}

function DeviceList({ devices, activeId, onSelect, empty }: Devices & { empty: string }) {
	if (devices.length === 0) return <p className={styles.menuEmpty}>{empty}</p>;
	return devices.map((device) => {
		const active = device.deviceId === activeId;
		return (
			<button
				key={device.deviceId}
				type="button"
				role="menuitemradio"
				aria-checked={active}
				className={styles.menuItem}
				onClick={() => onSelect(device)}
			>
				<span className={styles.menuName}>{readable(device.label)}</span>
				{active && <Check size={14} strokeWidth={1.5} aria-hidden="true" />}
			</button>
		);
	});
}

/** Listens for as long as the page is open, apart from the recorder's own capture. */
function LevelMeter({ deviceId, enabled }: { deviceId: string | undefined; enabled: boolean }) {
	const [quiet, setQuiet] = useState(true);
	const { level } = useAudioLevelMeter({
		enabled,
		deviceId: deviceId && deviceId !== "default" ? deviceId : undefined,
	});
	useEffect(() => {
		if (level > 6) setQuiet(false);
	}, [level]);
	if (!enabled) return null;
	const lit = Math.round((Math.min(100, Math.max(0, level)) / 100) * LEVEL_STEPS.length);
	return (
		<div className={styles.level}>
			<div role="meter" aria-label="Microphone level" aria-valuenow={Math.round(level)}>
				{LEVEL_STEPS.map((step) => (
					<i key={step} data-on={step < lit || undefined} />
				))}
			</div>
			{quiet && <span>Say something</span>}
		</div>
	);
}
