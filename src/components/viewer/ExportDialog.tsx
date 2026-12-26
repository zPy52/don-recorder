import * as Dialog from "@radix-ui/react-dialog";
import { useMemo, useState } from "react";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { totalVirtualDuration } from "@/lib/ai-edition/timeline/virtual-preview";
import type { ExportQuality, Mp4FrameRate } from "@/lib/exporter";
import { type ExportSize, exportSizes } from "./useExport";
import styles from "./Viewer.module.css";

const FRAME_RATES: Mp4FrameRate[] = [30, 60];

export function ExportDialog({
	document,
	onClose,
	onStart,
}: {
	document: AxcutDocument;
	onClose: () => void;
	onStart: (document: AxcutDocument, size: ExportSize, fps: Mp4FrameRate) => Promise<boolean>;
}) {
	const [quality, setQuality] = useState<ExportQuality>("source");
	const [fps, setFps] = useState<Mp4FrameRate>(60);
	const [choosing, setChoosing] = useState(false);
	const sizes = useMemo(() => exportSizes(document, fps), [document, fps]);
	const size = sizes.find((option) => option.quality === quality) ?? sizes[sizes.length - 1];
	const megabytes = (size.bitrate * totalVirtualDuration(document.timeline.clips)) / 8 / 1_000_000;

	const start = async () => {
		setChoosing(true);
		const started = await onStart(document, size, fps);
		setChoosing(false);
		if (started) onClose();
	};

	return (
		<Dialog.Root open onOpenChange={(open) => !open && !choosing && onClose()}>
			<Dialog.Portal>
				<Dialog.Overlay className={styles.scrim} />
				<Dialog.Content className={styles.dialog} aria-modal="true" aria-describedby={undefined}>
					<Dialog.Title>Export video</Dialog.Title>
					<Choice
						label="Size"
						options={sizes.map((option) => ({ value: option.quality, label: option.label }))}
						value={size.quality}
						onChange={setQuality}
					/>
					<Choice
						label="Frames per second"
						options={FRAME_RATES.map((rate) => ({ value: rate, label: String(rate) }))}
						value={fps}
						onChange={setFps}
					/>
					<p>
						MP4, {size.width} × {size.height}, up to {Math.max(1, Math.round(megabytes))} MB
					</p>
					<footer>
						<Dialog.Close className="pill" disabled={choosing}>
							Cancel
						</Dialog.Close>
						<button
							type="button"
							className="pill pill-solid"
							disabled={choosing}
							onClick={() => void start()}
						>
							Export
						</button>
					</footer>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function Choice<T extends string | number>({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: { value: T; label: string }[];
	value: T;
	onChange: (value: T) => void;
}) {
	return (
		<fieldset className={styles.choice}>
			<legend>{label}</legend>
			{options.map((option) => (
				<label key={option.value}>
					<input
						type="radio"
						name={label}
						checked={option.value === value}
						onChange={() => onChange(option.value)}
					/>
					{option.label}
				</label>
			))}
		</fieldset>
	);
}
