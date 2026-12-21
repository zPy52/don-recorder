import { useEffect, useRef, useState } from "react";
import { type Area, dragArea, drawArea, isValidArea, MIN_AREA } from "@/lib/captureArea";
import styles from "./AreaPicker.module.css";

const directions = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export function AreaPicker() {
	const w = innerWidth,
		h = innerHeight;
	const dimensions = w + "x" + h;
	const storage = "don:area:" + dimensions;
	const [area, setArea] = useState<Area>(() => {
		const saved = localStorage.getItem(storage) ?? localStorage.getItem("dawn:area:" + dimensions);
		if (saved) {
			try {
				const a = JSON.parse(saved);
				if (isValidArea(a, { width: w, height: h })) return a;
			} catch {
				/* Ignore a corrupt saved selection. */
			}
		}
		return {
			x: Math.round(w * 0.15),
			y: Math.round(h * 0.15),
			width: Math.round(w * 0.7),
			height: Math.round(h * 0.7),
		};
	});
	const [precise, setPrecise] = useState(false);
	const [invalid, setInvalid] = useState(false);
	const full = area.width === w && area.height === h;
	const drag = useRef<{ x: number; y: number; area: Area; handle: string } | null>(null);
	function finish(value?: Area) {
		if (value) localStorage.setItem(storage, JSON.stringify(value));
		window.electronAPI.finishArea?.(value);
	}
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (e.key === "Escape") {
				if (precise) setPrecise(false);
				else finish();
				return;
			}
			if (precise) return;
			if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) finish(area);
			const step = e.shiftKey ? 10 : 1;
			if (e.key.startsWith("Arrow"))
				setArea(
					dragArea(
						area,
						"move",
						e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
						e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0,
						w,
						h,
					),
				);
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	});
	return (
		<div
			className={styles.picker}
			role="application"
			aria-label="Drag to select a recording area"
			onPointerDown={(e) => {
				if (e.button !== 0 || !(e.target instanceof HTMLElement) || e.target.closest("footer"))
					return;
				setPrecise(false);
				e.currentTarget.setPointerCapture(e.pointerId);
				drag.current = {
					x: e.clientX,
					y: e.clientY,
					area,
					handle: e.target.dataset.handle ?? "draw",
				};
			}}
			onPointerMove={(e) => {
				const d = drag.current;
				if (!d) return;
				const dx = e.clientX - d.x,
					dy = e.clientY - d.y;
				if (d.handle === "draw") {
					const rect = drawArea(d.x, d.y, e.clientX, e.clientY, w, h);
					if (rect) setArea(rect);
				} else setArea(dragArea(d.area, d.handle, dx, dy, w, h));
			}}
			onLostPointerCapture={() => {
				drag.current = null;
			}}
		>
			<div
				className={styles.box}
				data-handle={full ? "draw" : "move"}
				data-full={full}
				style={{ left: area.x, top: area.y, width: area.width, height: area.height }}
			>
				{directions.map((dir) => (
					<i
						key={dir}
						data-handle={dir}
						style={{
							left: dir.includes("w") ? "0%" : dir.includes("e") ? "100%" : "50%",
							top: dir.includes("n") ? "0%" : dir.includes("s") ? "100%" : "50%",
							cursor: dir + "-resize",
						}}
					/>
				))}
			</div>
			<footer
				style={{
					top:
						area.y + area.height < h - 72
							? area.y + area.height + 14
							: area.y > 72
								? area.y - 62
								: h - 66,
				}}
			>
				{precise ? (
					<form
						onSubmit={(event) => {
							event.preventDefault();
							const fields = new FormData(event.currentTarget);
							const next = {
								x: Number(fields.get("x")),
								y: Number(fields.get("y")),
								width: Number(fields.get("width")),
								height: Number(fields.get("height")),
							};
							if (!isValidArea(next, { width: w, height: h })) {
								setInvalid(true);
								return;
							}
							setArea(next);
							setPrecise(false);
						}}
					>
						{(["x", "y", "width", "height"] as const).map((field) => (
							<label key={field}>
								{field === "x" || field === "y"
									? field.toUpperCase()
									: field === "width"
										? "Width"
										: "Height"}
								<input
									type="number"
									name={field}
									required
									defaultValue={area[field]}
									min={field === "x" || field === "y" ? 0 : MIN_AREA}
									max={field === "x" || field === "width" ? w : h}
								/>
							</label>
						))}
						{invalid && (
							<span role="alert">
								Stay within {w} × {h}
							</span>
						)}
						<button type="button" onClick={() => setPrecise(false)}>
							Back
						</button>
						<button type="submit">Apply</button>
					</form>
				) : (
					<>
						<button
							type="button"
							title="Set exact position and size"
							className={styles.dimensions}
							onClick={() => {
								setInvalid(false);
								setPrecise(true);
							}}
						>
							{area.width} × {area.height}
						</button>
						<button
							type="button"
							onClick={(event) => {
								setArea({ x: 0, y: 0, width: w, height: h });
								event.currentTarget.blur();
							}}
						>
							Entire screen
						</button>
						<button type="button" onClick={() => finish()}>
							Cancel
						</button>
						<button type="button" onClick={() => finish(area)}>
							Use area ↵
						</button>
					</>
				)}
			</footer>
		</div>
	);
}
