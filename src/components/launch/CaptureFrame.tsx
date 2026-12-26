import { type PointerEvent, useEffect, useRef, useState } from "react";
import {
	type Area,
	type CaptureFrameState,
	dragArea,
	drawArea,
	isValidArea,
	MIN_AREA,
} from "@/lib/captureArea";
import styles from "./CaptureFrame.module.css";

const CORNERS = ["nw", "ne", "se", "sw"] as const;
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

/**
 * What will be recorded, drawn over the display: a hairline around it and the rest slightly
 * darker. The same window lets the region be drawn, moved and resized, so choosing one starts
 * exactly where the frame was.
 */
export function CaptureFrame() {
	const [state, setState] = useState<CaptureFrameState | null>(null);
	useEffect(() => {
		let pushed = false;
		const stop = window.electronAPI.onCaptureFrame?.((next) => {
			pushed = true;
			setState(next);
		});
		void window.electronAPI.getCaptureFrame?.().then((first) => {
			if (!pushed) setState(first);
		});
		return stop;
	}, []);

	if (!state) return null;
	if (state.editing) return <AreaEditor state={state} />;
	return state.area && <Frame area={state.area} state={state} />;
}

function Frame({ area, state }: { area: Area; state: CaptureFrameState }) {
	return (
		<div className={styles.frame} data-kind={state.kind} data-tone={state.tone}>
			{state.kind === "area" && <Outside area={area} />}
			<div className={styles.line} style={edges(area)}>
				{state.kind === "area" && CORNERS.map((corner) => <i key={corner} data-corner={corner} />)}
			</div>
			{state.kind === "area" && (
				<span className={styles.size} style={labelPlace(area)}>
					{area.width} × {area.height}
				</span>
			)}
		</div>
	);
}

const edges = ({ x, y, width, height }: Area) => ({ left: x, top: y, width, height });

/** Outside the region, over its bottom left corner; inside when it reaches the display's edge. */
function labelPlace({ x, y, height }: Area) {
	const below = y + height + 22 < innerHeight;
	return { left: x + (below ? 0 : 8), top: y + height + (below ? 7 : -22) };
}

function Outside({ area }: { area: Area | null }) {
	const { x, y, width, height } = area ?? { x: 0, y: 0, width: 0, height: 0 };
	return (
		<div className={styles.outside}>
			<b style={{ inset: `0 0 auto 0`, height: y }} />
			<b style={{ left: 0, top: y, width: x, height }} />
			<b style={{ left: x + width, right: 0, top: y, height }} />
			<b style={{ inset: `${y + height}px 0 0 0` }} />
		</div>
	);
}

function AreaEditor({ state }: { state: CaptureFrameState }) {
	const w = innerWidth;
	const h = innerHeight;
	const [area, setArea] = useState(state.area);
	const [exact, setExact] = useState(false);
	const drag = useRef<{ x: number; y: number; area: Area | null; handle: string } | null>(null);
	const finish = (choice?: Area | "screen") => window.electronAPI.finishArea?.(choice);

	// Sent again without a region once it is drawn on another display.
	useEffect(() => {
		if (!state.area) setArea(null);
	}, [state]);

	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") {
				if (exact) setExact(false);
				else finish();
				return;
			}
			if (exact || !area) return;
			if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) finish(area);
			const step = event.shiftKey ? 10 : 1;
			const dx = { ArrowLeft: -step, ArrowRight: step }[event.key] ?? 0;
			const dy = { ArrowUp: -step, ArrowDown: step }[event.key] ?? 0;
			if (dx || dy) setArea(dragArea(area, "move", dx, dy, w, h));
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	});

	function onPointerDown(event: PointerEvent<HTMLDivElement>) {
		if (event.button !== 0 || !(event.target instanceof HTMLElement)) return;
		if (event.target.closest("footer")) return;
		setExact(false);
		event.currentTarget.setPointerCapture(event.pointerId);
		if (!area) window.electronAPI.claimArea?.();
		const handle = event.target.dataset.handle ?? "draw";
		drag.current = { x: event.clientX, y: event.clientY, area, handle };
	}
	function onPointerMove(event: PointerEvent<HTMLDivElement>) {
		const from = drag.current;
		if (!from) return;
		if (from.handle === "draw" || !from.area) {
			const drawn = drawArea(from.x, from.y, event.clientX, event.clientY, w, h);
			if (drawn) setArea(drawn);
			return;
		}
		const dx = event.clientX - from.x;
		const dy = event.clientY - from.y;
		setArea(dragArea(from.area, from.handle, dx, dy, w, h));
	}

	const whole = area?.width === w && area.height === h;
	return (
		<div
			className={styles.editor}
			role="application"
			aria-label="Drag to choose the recorded region"
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onLostPointerCapture={() => {
				drag.current = null;
			}}
		>
			<Outside area={area} />
			{area && (
				<>
					<div className={styles.line} data-handle={whole ? "draw" : "move"} style={edges(area)}>
						{HANDLES.map((handle) => (
							<i key={handle} data-handle={handle} />
						))}
					</div>
					<footer style={{ top: toolbarTop(area, h), left: toolbarLeft(area, w) }}>
						{exact ? (
							<ExactSize
								area={area}
								width={w}
								height={h}
								onApply={(next) => {
									setArea(next);
									setExact(false);
								}}
							/>
						) : (
							<>
								<button
									type="button"
									className={styles.dimensions}
									title="Type an exact size"
									onClick={() => setExact(true)}
								>
									{area.width} × {area.height}
								</button>
								<button type="button" onClick={() => finish("screen")}>
									Entire screen
								</button>
								<button type="button" className={styles.use} onClick={() => finish(area)}>
									Use area
								</button>
							</>
						)}
					</footer>
				</>
			)}
		</div>
	);
}

const TOOLBAR = { width: 316, height: 42, gap: 12 };

/** Under the region, or over it, or inside when it fills the display's height. */
function toolbarTop(area: Area, h: number) {
	const below = area.y + area.height + TOOLBAR.gap;
	if (below + TOOLBAR.height + TOOLBAR.gap <= h) return below;
	const above = area.y - TOOLBAR.gap - TOOLBAR.height;
	return above >= 34 ? above : area.y + area.height - TOOLBAR.height - 90;
}
function toolbarLeft(area: Area, w: number) {
	const half = TOOLBAR.width / 2 + TOOLBAR.gap;
	return Math.min(w - half, Math.max(half, area.x + area.width / 2));
}

function ExactSize({
	area,
	width,
	height,
	onApply,
}: {
	area: Area;
	width: number;
	height: number;
	onApply: (area: Area) => void;
}) {
	const [invalid, setInvalid] = useState(false);
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				const fields = new FormData(event.currentTarget);
				const w = Number(fields.get("width"));
				const h = Number(fields.get("height"));
				// Kept where it is, moved only as far as the display's edge asks for.
				const next = {
					x: Math.max(0, Math.min(area.x, width - w)),
					y: Math.max(0, Math.min(area.y, height - h)),
					width: w,
					height: h,
				};
				if (isValidArea(next, { width, height })) onApply(next);
				else setInvalid(true);
			}}
		>
			<input
				// The user asked for this field by clicking the size.
				autoFocus
				type="number"
				name="width"
				aria-label="Width"
				defaultValue={area.width}
				min={MIN_AREA}
				max={width}
				aria-invalid={invalid}
			/>
			×
			<input
				type="number"
				name="height"
				aria-label="Height"
				defaultValue={area.height}
				min={MIN_AREA}
				max={height}
				aria-invalid={invalid}
			/>
			<button type="submit" className={styles.use}>
				Apply
			</button>
		</form>
	);
}
