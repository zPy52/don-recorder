import { CodeXml, Type } from "lucide-react";
import { memo, type ReactNode } from "react";
import styles from "./EditTimeline.module.css";
import {
	type CameraItem,
	type ItemKind,
	KIND_NAMES,
	type OutputClock,
	type ProfilePoint,
	rulerTicks,
	type TimelineItem,
	type ZoomItem,
} from "./model";
import { box, inView, seams, type Viewport } from "./view";

export interface Fresh {
	ids: Set<string>;
	run: number;
}

interface Marks {
	view: Viewport;
	selected: string | null;
	fresh: Fresh | null;
}

const ROW_PX = 23;
/** Below this only an ellipsis fits, and an empty outline reads as a checkbox. */
const LABEL_PX = 42;
const GLYPH_PX = 18;
const GLYPHS: Partial<Record<ItemKind, typeof Type>> = { text: Type, component: CodeXml };
export const ZOOM_LANE_PX = 36;

export function Lane({
	label,
	height,
	children,
}: {
	label: ReactNode;
	height: number;
	children: ReactNode;
}) {
	return (
		<div className={styles.lane} style={{ height }}>
			<div className={styles.gutter}>{label}</div>
			<div className={styles.area}>{children}</div>
		</div>
	);
}

/** Attributes every item shares. A new `run` remounts the element, which restarts its fade. */
export function marks(item: TimelineItem, { selected, fresh }: Omit<Marks, "view">) {
	const isFresh = fresh !== null && item.ids.some((id) => fresh.ids.has(id));
	return {
		key: isFresh ? item.key + "#" + fresh.run : item.key,
		props: {
			role: "button",
			tabIndex: -1,
			"aria-label": KIND_NAMES[item.kind] + " " + item.label,
			"aria-pressed": item.key === selected,
			"data-item": item.key,
			"data-kind": item.kind,
			"data-fresh": isFresh || undefined,
		},
	};
}

export const Ruler = memo(function Ruler({ clock, view }: { clock: OutputClock; view: Viewport }) {
	return (
		<>
			{rulerTicks(clock, view).map(({ x, label }) => {
				if (x < -1 || x > view.width - 24) return null;
				return (
					<span key={label} className={styles.tick} style={{ left: x }}>
						{label}
					</span>
				);
			})}
		</>
	);
});

export const BlockLane = memo(function BlockLane({
	name,
	items,
	...state
}: Marks & { name: string; items: TimelineItem[] }) {
	const rows = items.reduce((n, item) => Math.max(n, item.row + 1), 1);
	return (
		<Lane label={name} height={rows * ROW_PX}>
			{inView(items, state.view).map((item) => {
				const { key, props } = marks(item, state);
				const { left, width } = box(item, state.view);
				const labelled = width >= LABEL_PX;
				const Glyph = !labelled && width >= GLYPH_PX ? GLYPHS[item.kind] : undefined;
				return (
					<div
						{...props}
						key={key}
						className={styles.block}
						data-glyph={Glyph ? true : undefined}
						data-bare={!(labelled || Glyph) || undefined}
						title={item.label}
						style={{ left, width, top: item.row * ROW_PX }}
					>
						{labelled && <span className={styles.label}>{item.label}</span>}
						{Glyph && <Glyph size={11} strokeWidth={1.5} aria-hidden />}
					</div>
				);
			})}
		</Lane>
	);
});

/** Where the zoom looks: the visible part of the frame at its peak. */
function CropGlyph({ scale, focus }: Pick<ZoomItem, "scale" | "focus">) {
	const size = 1 / scale;
	const at = (v: number) => Math.min(1 - size, Math.max(0, v - size / 2));
	return (
		<svg width="19" height="12" viewBox="0 0 19 12" aria-hidden>
			<rect x=".5" y=".5" width="18" height="11" rx="1" className={styles.glyphFrame} />
			<rect
				x={1 + at(focus.cx) * 17}
				y={1 + at(focus.cy) * 10}
				width={size * 17}
				height={size * 10}
				className={styles.glyphFill}
			/>
		</svg>
	);
}

/** The scale of the picture over time, one line for the whole take. */
export const ZoomLane = memo(function ZoomLane({
	items,
	profile,
	...state
}: Marks & { items: ZoomItem[]; profile: ProfilePoint[] }) {
	const { view } = state;
	const top = Math.log(items.reduce((max, item) => Math.max(max, item.scale), 2.5));
	const y = (scale: number) => ZOOM_LANE_PX - 1.5 - (Math.log(scale) / top) * (ZOOM_LANE_PX - 6);
	// Keep one point past each edge so the line runs off the sides.
	const first = Math.max(0, profile.findIndex((p) => p.sec >= view.from) - 1);
	const past = profile.findIndex((p) => p.sec > view.until);
	const visible = profile.slice(first, past < 0 ? undefined : past + 1);
	const base = y(1);
	const line =
		"M-4 " +
		(visible[0] ? y(visible[0].scale) : base).toFixed(1) +
		visible.map((p) => "L" + view.x(p.sec).toFixed(1) + " " + y(p.scale).toFixed(1)).join("") +
		"H" +
		(view.width + 4);
	return (
		<Lane label="Zoom" height={ZOOM_LANE_PX}>
			<svg className={styles.profile} width={view.width} height={ZOOM_LANE_PX} aria-hidden>
				<path d={line + "V" + base + "H-4Z"} className={styles.profileArea} />
				<path d={line} className={styles.profileLine} />
			</svg>
			{inView(
				items.map((item) => ({ item, start: item.from, end: item.until })),
				view,
			).map(({ item, start, end }) => {
				const { key, props } = marks(item, state);
				const { left, width } = box({ start, end }, view, 4);
				const hold = box(item, view);
				const peak = y(item.scale);
				return (
					<div {...props} key={key} className={styles.zoom} style={{ left, width }}>
						{hold.width > 32 && (
							<span
								className={styles.zoomLabel}
								style={{ left: hold.left - left + 5, top: peak > 20 ? peak - 14 : peak + 4 }}
							>
								{item.label}
								{hold.width > 62 && <CropGlyph scale={item.scale} focus={item.focus} />}
							</span>
						)}
					</div>
				);
			})}
		</Lane>
	);
});

function LayoutGlyph({ preset, anchor }: Pick<CameraItem, "preset" | "anchor">) {
	const camera = {
		"camera-only": [1, 1, 14, 8],
		"dual-frame": [8, 1, 7, 8],
		"vertical-stack": [1, 5, 14, 4],
		"picture-in-picture": [
			anchor.endsWith("left") ? 2 : anchor.endsWith("right") ? 9 : 5.5,
			anchor.startsWith("top") ? 2 : anchor.startsWith("bottom") ? 5 : 3.5,
			5,
			3,
		],
		"no-webcam": null,
	}[preset];
	return (
		<svg width="16" height="10" viewBox="0 0 16 10" aria-hidden>
			<rect x=".5" y=".5" width="15" height="9" rx="1" className={styles.glyphFrame} />
			{camera && (
				<rect
					x={camera[0]}
					y={camera[1]}
					width={camera[2]}
					height={camera[3]}
					className={styles.glyphFill}
				/>
			)}
		</svg>
	);
}

export const CameraLane = memo(function CameraLane({
	items,
	...state
}: Marks & { items: CameraItem[] }) {
	return (
		<Lane label="Layout" height={ROW_PX}>
			{inView(items, state.view).map((item) => {
				const { key, props } = marks(item, state);
				const { left, width } = box(item, state.view);
				return (
					<div
						{...props}
						key={key}
						className={styles.block}
						data-preset={item.preset}
						data-bare={width <= 26 || undefined}
						title={item.label}
						style={{ left, width: Math.max(1, width - 1) }}
					>
						{width > 26 && <LayoutGlyph preset={item.preset} anchor={item.anchor} />}
						{width > 64 && <span className={styles.label}>{item.label}</span>}
					</div>
				);
			})}
		</Lane>
	);
});

/** Laid over the take: what the finished video leaves out, in place or folded to a seam. */
export const Cuts = memo(function Cuts({
	items,
	folded,
	...state
}: Marks & { items: TimelineItem[]; folded: boolean }) {
	const { view } = state;
	return (
		<div className={styles.cuts}>
			{folded
				? seams(items, view).map(({ cut, left, hit, gap }) => {
						const { key, props } = marks(cut, state);
						return (
							<div {...props} key={key} className={styles.seam} style={{ left, width: hit }}>
								<i data-dense={gap < 2.5 || undefined} style={{ width: gap }} />
							</div>
						);
					})
				: inView(items, view).map((item) => {
						const { key, props } = marks(item, state);
						const { left, width } = box(item, view, 1);
						return (
							<div
								{...props}
								key={key}
								className={styles.cut}
								data-narrow={width < 5 || undefined}
								style={{ left, width }}
							>
								{width > 44 && <span>{item.label}</span>}
							</div>
						);
					})}
		</div>
	);
});
