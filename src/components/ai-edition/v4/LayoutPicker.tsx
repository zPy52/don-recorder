import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { LAYOUT_PRESETS, type LayoutPreset } from "@/lib/layoutTypes";
import styles from "./Layouts.module.css";

export function LayoutPicker({
	value,
	hasCamera,
	onSelect,
	anchor,
	disabled = false,
	iconOnly = false,
	label,
}: {
	value: LayoutPreset;
	hasCamera: boolean;
	anchor?: import("@/lib/projectDefaults").WebcamAnchor;
	onSelect: (preset: LayoutPreset, anchor?: import("@/lib/projectDefaults").WebcamAnchor) => void;
	disabled?: boolean;
	iconOnly?: boolean;
	label?: string;
}) {
	const t = useScopedT("timeline");
	return (
		<div
			className={`${styles.presets} ${iconOnly ? styles.iconPresets : ""}`}
			role="group"
			aria-label={label ?? t("layouts.title")}
		>
			{LAYOUT_PRESETS.map((preset) => {
				const name = t(`layouts.${preset}`);
				const unavailable = !hasCamera && preset !== "no-webcam";
				const button = (
					<button
						type="button"
						key={preset}
						className={styles.preset}
						aria-pressed={value === preset && !anchor}
						aria-label={name}
						disabled={disabled || unavailable}
						title={!iconOnly && unavailable ? t("layouts.noCamera") : undefined}
						onClick={() => onSelect(preset)}
					>
						<span className={styles.mini} data-layout={preset} aria-hidden="true" />
						{!iconOnly && name}
					</button>
				);
				return iconOnly ? (
					<Tooltip key={preset} content={unavailable ? t("layouts.noCamera") : name}>
						{button}
					</Tooltip>
				) : (
					button
				);
			})}
			{hasCamera && !iconOnly && (
				<div
					style={{
						gridColumn: "1 / -1",
						display: "grid",
						gridTemplateColumns: "repeat(4,1fr)",
						gap: 4,
					}}
				>
					{(["top-left", "top-right", "bottom-left", "bottom-right"] as const).map(
						(position, i) => (
							<button
								type="button"
								className={styles.preset}
								key={position}
								title={"Camera · " + position}
								aria-label={"Camera " + position}
								aria-pressed={value === "picture-in-picture" && anchor === position}
								disabled={disabled}
								onClick={() => onSelect("picture-in-picture", position)}
							>
								<span style={{ fontSize: 18 }}>{["↖", "↗", "↙", "↘"][i]}</span>
							</button>
						),
					)}
				</div>
			)}
		</div>
	);
}
