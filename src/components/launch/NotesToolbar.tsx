import { FlipHorizontal2, Minus, Pause, Play, Plus } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import {
	MAX_NOTES_FONT_SIZE,
	MAX_TELEPROMPTER_SPEED,
	MIN_NOTES_FONT_SIZE,
	MIN_TELEPROMPTER_SPEED,
} from "./notesTeleprompter";

export type NotesToolbarProps = {
	/** False until the note can be scrolled. */
	ready: boolean;
	isPlaying: boolean;
	speed: number;
	fontSize: number;
	mirrored: boolean;
	onTogglePlaying: () => void;
	onDecreaseSpeed: () => void;
	onIncreaseSpeed: () => void;
	onDecreaseFontSize: () => void;
	onIncreaseFontSize: () => void;
	onToggleMirror: () => void;
};

type ToolbarButtonProps = {
	label: string;
	/** Says more than the name, where the name is not enough. */
	tip?: string;
	/** Toggle state: drives both `aria-pressed` and the pressed styling. */
	active?: boolean;
	primary?: boolean;
	disabled?: boolean;
	onClick: () => void;
	children: ReactNode;
};

function ToolbarButton({
	label,
	tip = label,
	active,
	primary,
	disabled,
	onClick,
	children,
}: ToolbarButtonProps) {
	return (
		<Tooltip content={tip}>
			<button
				type="button"
				aria-label={label}
				aria-pressed={active}
				disabled={disabled}
				onClick={onClick}
				className={cn(
					"inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--fg-2)] transition-colors duration-150 hover:bg-[var(--recorder-active)] hover:text-[var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--fg)] disabled:cursor-not-allowed disabled:opacity-40",
					active && "bg-[var(--recorder-active)] text-[var(--fg)]",
					primary &&
						"bg-[var(--fg)] text-[var(--bg)] hover:bg-[var(--fg-2)] hover:text-[var(--bg)]",
				)}
			>
				{children}
			</button>
		</Tooltip>
	);
}

function Stepper({
	label,
	value,
	decrease,
	increase,
}: {
	label: string;
	value: string;
	decrease: { label: string; disabled: boolean; onClick: () => void };
	increase: { label: string; disabled: boolean; onClick: () => void };
}) {
	return (
		<div role="group" aria-label={label} className="flex shrink-0 items-center">
			<ToolbarButton {...decrease}>
				<Minus size={16} strokeWidth={1.5} />
			</ToolbarButton>
			<output className="min-w-12 text-center font-mono text-xs tabular-nums text-[var(--muted)]">
				{value}
			</output>
			<ToolbarButton {...increase}>
				<Plus size={16} strokeWidth={1.5} />
			</ToolbarButton>
		</div>
	);
}

/** Plays the note as a teleprompter. The text is formatted by typing: Markdown and the usual keys. */
export function NotesToolbar({
	ready,
	isPlaying,
	speed,
	fontSize,
	mirrored,
	onTogglePlaying,
	onDecreaseSpeed,
	onIncreaseSpeed,
	onDecreaseFontSize,
	onIncreaseFontSize,
	onToggleMirror,
}: NotesToolbarProps) {
	const { locale } = useI18n();
	const t = useScopedT("launch");
	const tCommon = useScopedT("common");
	const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale]);

	return (
		<div
			data-testid="notes-teleprompter-controls"
			className="no-scrollbar flex w-full shrink-0 items-center justify-between overflow-x-auto border-b border-[var(--border)] px-4 py-2.5"
		>
			{/* The icon and the name change together, so this is an action and not a toggle: no
			    `aria-pressed`. Two literal keys, so `npm run i18n:check` resolves both. */}
			<ToolbarButton
				label={isPlaying ? t("tooltips.notesToolbar.pause") : t("tooltips.notesToolbar.play")}
				primary
				disabled={!ready}
				onClick={onTogglePlaying}
			>
				{isPlaying ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
			</ToolbarButton>
			<Stepper
				label={t("tooltips.notesToolbar.speed")}
				value={tCommon("units.pixelsPerSecond", { value: numberFormatter.format(speed) })}
				decrease={{
					label: t("tooltips.notesToolbar.decreaseSpeed"),
					disabled: speed <= MIN_TELEPROMPTER_SPEED,
					onClick: onDecreaseSpeed,
				}}
				increase={{
					label: t("tooltips.notesToolbar.increaseSpeed"),
					disabled: speed >= MAX_TELEPROMPTER_SPEED,
					onClick: onIncreaseSpeed,
				}}
			/>
			<Stepper
				label={t("tooltips.notesToolbar.fontSize")}
				value={tCommon("units.pixels", { value: numberFormatter.format(fontSize) })}
				decrease={{
					label: t("tooltips.notesToolbar.decreaseFontSize"),
					disabled: fontSize <= MIN_NOTES_FONT_SIZE,
					onClick: onDecreaseFontSize,
				}}
				increase={{
					label: t("tooltips.notesToolbar.increaseFontSize"),
					disabled: fontSize >= MAX_NOTES_FONT_SIZE,
					onClick: onIncreaseFontSize,
				}}
			/>
			<ToolbarButton
				label={t("tooltips.notesToolbar.mirror")}
				tip={t("tooltips.notesToolbar.mirrorTip")}
				active={mirrored}
				onClick={onToggleMirror}
			>
				<FlipHorizontal2 size={16} strokeWidth={1.5} />
			</ToolbarButton>
		</div>
	);
}
