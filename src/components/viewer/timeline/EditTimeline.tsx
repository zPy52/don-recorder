import { ChevronRight, LoaderCircle, Pause, Play, X } from "lucide-react";
import {
	type DragEvent,
	type KeyboardEvent,
	type MouseEvent,
	memo,
	type PointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { rafCoalesce } from "@/lib/ai-edition/store/rafCoalesce";
import { formatSeconds } from "@/lib/ai-edition/timeline/format";
import {
	addMediaTrack,
	pickMediaFiles,
	removeMediaTrack,
} from "@/lib/ai-edition/tracks/mediaTracks";
import { ComponentDialog } from "./ComponentDialog";
import { diffEdits } from "./diff";
import styles from "./EditTimeline.module.css";
import { Filmstrip } from "./Filmstrip";
import { BlockLane, CameraLane, Cuts, type Fresh, Lane, marks, Ruler, ZoomLane } from "./Lanes";
import {
	buildModel,
	type MediaSegment,
	type OutputClock,
	readoutFor,
	type TrackItem,
} from "./model";
import {
	box,
	clampRange,
	foldedAxis,
	inView,
	type Range,
	rawAxis,
	type Viewport,
	viewport,
	zoomRange,
} from "./view";
import { Waveform } from "./Waveform";

export interface EditTimelineProps {
	/** Ruler seconds. */
	onSeek(timeSec: number): void;
	onTogglePlay(): void;
}

const OPEN_KEY = "don-tracks-open";
const CUTS_KEY = "don-show-cuts";
const FRESH_MS = 1600;
const TAKE_PX = 48;
const TRACK_PX = 34;
const MEDIA_FILE = /\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|opus|aiff?)$/i;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const signed = (sec: number) => (sec < 0 ? "−" : "+") + Math.abs(sec).toFixed(2) + " s";
const playhead = () => useProjectStore.getState().currentTimeSec;

/** Moves without rendering: `currentTimeSec` changes on every frame of playback. */
const Playhead = memo(function Playhead({
	view,
	onLeave,
}: {
	view: Viewport;
	onLeave(sec: number): void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const place = (sec: number) => {
			const x = view.x(sec);
			const el = ref.current;
			if (!el) return;
			el.style.transform = "translateX(" + x.toFixed(2) + "px)";
			el.style.visibility = x < -1 || x > view.width + 1 ? "hidden" : "visible";
		};
		place(playhead());
		return useProjectStore.subscribe((state, before) => {
			if (state.currentTimeSec === before.currentTimeSec) return;
			place(state.currentTimeSec);
			const x = view.x(state.currentTimeSec);
			if (state.playing && (x < 0 || x > view.width)) onLeave(state.currentTimeSec);
		});
	}, [view, onLeave]);
	return <div ref={ref} className={styles.playhead} data-testid="playhead" />;
});

const Time = memo(function Time({ clock }: { clock: OutputClock }) {
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const write = (sec: number) => {
			const text = formatSeconds(Math.min(clock.durationSec, clock.toOutput(sec)));
			if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
		};
		write(playhead());
		return useProjectStore.subscribe((state) => write(state.currentTimeSec));
	}, [clock]);
	return (
		<span className={styles.time}>
			<span ref={ref} data-testid="output-time" />
			<span> / {formatSeconds(clock.durationSec)}</span>
		</span>
	);
});

interface Notice {
	text: string;
	busy?: boolean;
	alert?: boolean;
}

/** Everything the agent did to the take, under the picture. */
export function EditTimeline(props: EditTimelineProps) {
	const document = useProjectStore((s) => s.document);
	if (!document) return null;
	// A different project starts from a clean view.
	return <Timeline key={document.project.id} document={document} {...props} />;
}

function Timeline({
	document,
	onSeek,
	onTogglePlay,
}: EditTimelineProps & { document: AxcutDocument }) {
	const model = useMemo(() => buildModel(document), [document]);
	const { clock, durationSec } = model;
	const playing = useProjectStore((s) => s.playing);
	const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
	const [range, setRange] = useState<Range | null>(null);
	const [showCuts, setShowCuts] = useState(() => localStorage.getItem(CUTS_KEY) === "1");
	const [width, setWidth] = useState(1000);
	const [selected, setSelected] = useState<string | null>(null);
	const [hovered, setHovered] = useState<string | null>(null);
	const [fresh, setFresh] = useState<Fresh | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [dropping, setDropping] = useState(false);
	const [editing, setEditing] = useState<{ id: string | null } | null>(null);
	const body = useRef<HTMLDivElement>(null);
	const area = useRef<HTMLDivElement>(null);
	// With nothing left in the video there is nothing to fold to.
	const folded = clock.durationSec > 0 && !(showCuts && model.cuts.length > 0);
	const axis = useMemo(
		() => (folded ? foldedAxis(clock) : rawAxis(durationSec)),
		[folded, clock, durationSec],
	);
	const view = useMemo(() => viewport(range, axis, width), [range, axis, width]);
	const live = useRef(view);
	live.current = view;

	const items = useMemo(
		() =>
			[
				model.components,
				model.text,
				model.captions,
				model.zooms,
				model.cameras,
				model.speeds,
				model.effects,
				model.cuts,
				model.tracks,
			].flat(),
		[model],
	);
	const selection = items.find((item) => item.key === selected);
	const shown = model.cuts.find((cut) => cut.key === hovered) ?? selection;

	useEffect(() => {
		localStorage.setItem(OPEN_KEY, open ? "1" : "0");
	}, [open]);
	useEffect(() => {
		localStorage.setItem(CUTS_KEY, showCuts ? "1" : "0");
	}, [showCuts]);
	const toggleCuts = () => {
		const next = folded ? rawAxis(durationSec) : foldedAxis(clock);
		// Keep looking at the same stretch of the take.
		setRange(range && { start: next.at(view.from), end: next.at(view.until) });
		setHovered(null);
		setShowCuts(folded);
	};

	useLayoutEffect(() => {
		const el = area.current;
		if (!el) return;
		const measure = () => el.clientWidth && setWidth(el.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// Say once what an outside write to edit.json changed. Our own writes stay quiet.
	const ownWrites = useRef(0);
	const own = useCallback(async <T,>(write: () => Promise<T>) => {
		ownWrites.current++;
		try {
			return await write();
		} finally {
			ownWrites.current--;
		}
	}, []);
	useEffect(
		() =>
			useProjectStore.subscribe((state, before) => {
				if (state.document === before.document || ownWrites.current) return;
				if (!state.document || state.document.project.id !== before.document?.project.id) return;
				// A new recording gets its length from the preview. That is not an edit.
				if (!before.document.timeline.clips.some((clip) => clip.timelineEndSec > 0)) return;
				const { ids, summary } = diffEdits(before.document, state.document);
				if (!summary) return;
				setNotice((now) => (now?.busy ? now : { text: summary }));
				setFresh((now) => ({ ids: new Set(ids), run: (now?.run ?? 0) + 1 }));
			}),
		[],
	);
	useEffect(() => {
		if (!fresh) return;
		const timer = window.setTimeout(() => setFresh(null), FRESH_MS);
		return () => window.clearTimeout(timer);
	}, [fresh]);
	useEffect(() => {
		if (!notice || notice.busy) return;
		const timer = window.setTimeout(() => setNotice(null), 7000);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const page = useCallback((sec: number) => {
		const { start, end, axis } = live.current;
		const from = axis.at(sec) - (end - start) * 0.05;
		setRange(
			(now) => now && clampRange({ start: from, end: from + end - start }, axis.durationSec),
		);
	}, []);

	// React's own wheel listener is passive, and the pinch must not zoom the whole window.
	useEffect(() => {
		const el = body.current;
		if (!el) return;
		const onWheel = (event: WheelEvent) => {
			const view = live.current;
			const { durationSec } = view.axis;
			if (!durationSec) return;
			if (event.ctrlKey || event.metaKey) {
				event.preventDefault();
				const left = area.current?.getBoundingClientRect().left ?? 0;
				const at = Math.min(durationSec, view.start + (event.clientX - left) / view.pxPerSec);
				const factor = Math.exp(Math.max(-60, Math.min(60, event.deltaY)) * 0.01);
				setRange(zoomRange(view, durationSec, Math.max(0, at), factor));
				return;
			}
			const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
			const scroller = (event.target as Element).closest?.("[data-scroll]");
			if (!sideways && !event.shiftKey && scroller && scroller.scrollHeight > scroller.clientHeight)
				return;
			event.preventDefault();
			const delta = (sideways ? event.deltaX : event.deltaY) / view.pxPerSec;
			setRange(
				(now) =>
					now && clampRange({ start: view.start + delta, end: view.end + delta }, durationSec),
			);
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, []);

	const seek = useRef(onSeek);
	seek.current = onSeek;
	const scrubTo = useMemo(() => rafCoalesce((sec: number) => seek.current(sec)), []);
	useEffect(() => () => scrubTo.cancel(), [scrubTo]);
	const secAt = (clientX: number) => {
		const left = area.current?.getBoundingClientRect().left ?? 0;
		return view.sec(clientX - left);
	};

	const press = useRef<{ x: number; dragging: boolean } | null>(null);
	const isControl = (target: EventTarget) =>
		(target as Element).closest("button, [data-gutter]") !== null;
	const itemAt = (target: EventTarget) =>
		(target as Element).closest("[data-item]")?.getAttribute("data-item") ?? null;

	const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || isControl(event.target) || !durationSec) return;
		press.current = { x: event.clientX, dragging: false };
		if (itemAt(event.target)) return;
		setSelected(null);
		scrubTo(secAt(event.clientX));
	};
	const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const now = press.current;
		if (!now) return;
		if (!now.dragging && Math.abs(event.clientX - now.x) < 3) return;
		if (!now.dragging) event.currentTarget.setPointerCapture?.(event.pointerId);
		now.dragging = true;
		scrubTo(secAt(event.clientX));
	};
	const onPointerEnd = () => {
		if (press.current?.dragging) scrubTo.flush();
		// The click that follows a drag still needs to know about it.
		window.setTimeout(() => {
			press.current = null;
		}, 0);
	};
	const onClick = (event: MouseEvent) => {
		if (press.current?.dragging || isControl(event.target)) return;
		const item = items.find(({ key }) => key === itemAt(event.target));
		if (!item) return;
		setSelected(item.key);
		setNotice((now) => (now?.busy ? now : null));
		// Folded, an item that starts inside a cut is first seen after it.
		onSeek(axis.ruler(axis.at(item.start)));
	};
	const onDoubleClick = (event: MouseEvent) => {
		if (isControl(event.target)) return;
		const target = event.target as Element;
		const item = items.find(({ key }) => key === itemAt(target));
		if (item?.kind === "component") setEditing({ id: item.ids[0] });
		else if (target.closest("[data-take]")) setOpen((now) => !now);
		else if (target.closest("[data-ruler]")) setRange(null);
	};

	const remove = async (track: TrackItem) => {
		setSelected(null);
		try {
			await own(() => removeMediaTrack(track.ids[0]));
			setNotice({ text: track.label + " removed" });
		} catch (error) {
			setNotice({ text: "Could not remove " + track.label + ". " + reason(error), alert: true });
		}
	};
	const add = async (paths: string[], dropSec?: number) => {
		if (!paths.length || notice?.busy) return;
		const atSec = dropSec ?? playhead();
		const said: string[] = [];
		let failed = false;
		for (const path of paths) {
			const name = fileName(path);
			if (!MEDIA_FILE.test(name)) {
				failed = true;
				said.push(name + " is not a video or audio file.");
				continue;
			}
			setNotice({ text: "Lining up " + name, busy: true });
			try {
				const added = await own(() => addMediaTrack(path, { atSec }));
				setOpen(true);
				setSelected("track:" + added.trackIds[0]);
				said.push(
					added.aligned
						? added.label + " lined up by its sound, " + signed(added.offsetSec)
						: "No matching sound found. Placed " +
								(dropSec === undefined ? "at the playhead." : "where you dropped it."),
				);
			} catch (error) {
				failed = true;
				said.push("Could not add " + name + ". " + reason(error));
			}
		}
		setNotice({ text: said.join("  "), alert: failed });
	};
	const pick = async () => add(await pickMediaFiles());

	const onKeyDown = (event: KeyboardEvent) => {
		const target = event.target as Element;
		if (event.key === "Enter" && !target.closest("button")) {
			if (selection?.kind === "component" && target.closest("[data-item]"))
				setEditing({ id: selection.ids[0] });
			else if (target.closest("[data-take]")) setOpen((now) => !now);
			else return;
		} else if (event.key === "Escape" && (open || selected)) {
			setSelected(null);
			setOpen(false);
		} else if (event.key === "Delete" || event.key === "Backspace") {
			// Nothing else here can be deleted, and the key must not reach another handler.
			const track = model.tracks.find((t) => t.key === selected);
			if (track?.removable) void remove(track);
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};

	const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
	const onDrop = (event: DragEvent) => {
		if (!hasFiles(event)) return;
		event.preventDefault();
		setDropping(false);
		const rect = area.current?.getBoundingClientRect();
		const inside = rect && event.clientX >= rect.left && event.clientX <= rect.right;
		const paths = [...event.dataTransfer.files]
			.map((file) => window.electronAPI?.getPathForFile(file) ?? "")
			.filter(Boolean);
		void add(paths, inside ? secAt(event.clientX) : undefined);
	};

	const state = { view, selected, fresh };
	const readout = shown && !notice ? readoutFor(shown, clock) : null;
	return (
		<section
			className={styles.root}
			aria-label="Timeline"
			data-dropping={dropping || undefined}
			onKeyDown={onKeyDown}
			onDragOver={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
				setDropping(true);
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
			}}
			onDrop={onDrop}
		>
			{/* Keep focus where it was, or Space would press the button again. */}
			<div className={styles.transport} onMouseDown={(event) => event.preventDefault()}>
				<button
					type="button"
					className={styles.play}
					aria-label={playing ? "Pause" : "Play"}
					title={playing ? "Pause" : "Play"}
					onClick={onTogglePlay}
					disabled={!durationSec}
				>
					{playing ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
				</button>
				<Time clock={clock} />
				<output className={styles.readout} data-alert={notice?.alert || undefined}>
					{dropping ? (
						"Drop to add as a track"
					) : notice ? (
						<>
							{notice.busy && <LoaderCircle size={12} strokeWidth={1.5} className={styles.spin} />}
							{notice.text}
						</>
					) : (
						readout && (
							<>
								<b data-kind={shown?.kind}>{readout[0]}</b> {readout[1]}
							</>
						)
					)}
				</output>
				{model.cuts.length > 0 && clock.durationSec > 0 && (
					<button type="button" className={styles.add} onClick={toggleCuts}>
						{folded ? "Show cuts" : "Fold cuts"}
					</button>
				)}
				<button type="button" className={styles.add} onClick={() => setEditing({ id: null })}>
					+ Component
				</button>
				<button
					type="button"
					className={styles.add}
					onClick={() => void pick()}
					disabled={notice?.busy}
				>
					+ Track
				</button>
			</div>

			<div
				ref={body}
				className={styles.body}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerEnd}
				onPointerCancel={onPointerEnd}
				onPointerOver={(event) => {
					const key = itemAt(event.target);
					setHovered(key?.startsWith("cut:") ? key : null);
				}}
				onPointerLeave={() => setHovered(null)}
				onClick={onClick}
				onDoubleClick={onDoubleClick}
			>
				<div className={styles.ruler} data-ruler>
					<div className={styles.gutter} data-gutter />
					<div ref={area} className={styles.area}>
						{durationSec > 0 && <Ruler clock={clock} view={view} />}
					</div>
				</div>
				<div className={styles.lanes} data-open={open || undefined} data-scroll>
					{model.components.length > 0 && (
						<BlockLane name="Component" items={model.components} {...state} />
					)}
					{model.text.length > 0 && <BlockLane name="Text" items={model.text} {...state} />}
					{model.captions.length > 0 && (
						<BlockLane name="Captions" items={model.captions} {...state} />
					)}
					{model.zooms.length > 0 && (
						<ZoomLane
							items={model.zooms}
							profile={folded ? model.foldedProfile : model.zoomProfile}
							{...state}
						/>
					)}
					{model.cameras.length > 0 && <CameraLane items={model.cameras} {...state} />}
					{model.speeds.length > 0 && <BlockLane name="Speed" items={model.speeds} {...state} />}
					{model.effects.length > 0 && <BlockLane name="Effect" items={model.effects} {...state} />}
					{!open && model.tracks.length > 0 && (
						<BlockLane name="Tracks" items={model.tracks} {...state} />
					)}
				</div>
				<Take
					model={model}
					open={open}
					folded={folded}
					playing={playing}
					onToggle={() => setOpen((now) => !now)}
					onRemove={(track) => void remove(track)}
					onAdd={() => void pick()}
					{...state}
				/>
				<div className={styles.playheadArea}>
					{durationSec > 0 && <Playhead view={view} onLeave={page} />}
				</div>
			</div>
			{editing && (
				<ComponentDialog
					id={editing.id}
					clock={clock}
					save={own}
					onClose={() => setEditing(null)}
					onSaved={(id) => setSelected(id && "component:" + id)}
				/>
			)}
		</section>
	);
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Clips of one file share a waveform or a filmstrip. */
function byFile(segments: MediaSegment[], pathOf: (s: MediaSegment) => string | undefined) {
	const groups = new Map<string, MediaSegment[]>();
	for (const segment of segments) {
		const path = pathOf(segment);
		if (path) groups.set(path, [...(groups.get(path) ?? []), segment]);
	}
	return [...groups];
}

/** The take itself. Folded it is its sound; open, its files sit above and below that. */
const Take = memo(function Take({
	model,
	open,
	folded,
	playing,
	onToggle,
	onRemove,
	onAdd,
	view,
	selected,
	fresh,
}: {
	model: ReturnType<typeof buildModel>;
	open: boolean;
	folded: boolean;
	playing: boolean;
	onToggle(): void;
	onRemove(track: TrackItem): void;
	onAdd(): void;
	view: Viewport;
	selected: string | null;
	fresh: Fresh | null;
}) {
	// Rows stay filled while they fold away.
	const [filled, setFilled] = useState(open);
	useEffect(() => {
		if (open) return setFilled(true);
		const timer = window.setTimeout(() => setFilled(false), 200);
		return () => window.clearTimeout(timer);
	}, [open]);
	const { clips, cuts, tracks, hasCamera } = model;
	const screens = useMemo(() => byFile(clips, (s) => s.asset?.originalPath), [clips]);
	const cameras = useMemo(
		() =>
			byFile(clips, (s) =>
				s.asset?.cameraTrack?.visible ? s.asset.cameraTrack.sourcePath : undefined,
			).map(([path, segments]): [string, MediaSegment[]] => [
				path,
				// The camera's own clock runs `offset` behind the screen's.
				segments.map((s) => {
					const camera = s.asset?.cameraTrack;
					const offset = camera ? (camera.startMs + camera.offsetMs) / 1000 : 0;
					return { ...s, sourceStart: s.sourceStart - offset };
				}),
			]),
		[clips],
	);
	const visible = (segments: MediaSegment[]) => inView(segments, view);
	const row = (px: number) => (open ? px : 0);
	const files = (sources: [string, MediaSegment[]][]) =>
		sources.map(([path, segments]) => (
			<div key={path}>
				{visible(segments).map((s, i) => (
					<div key={s.start} className={styles.clip} style={box(s, view)}>
						{i === 0 && <span className={styles.fileName}>{fileName(path)}</span>}
					</div>
				))}
				<Filmstrip
					path={path}
					segments={segments}
					view={view}
					height={TRACK_PX - 2}
					playing={playing}
				/>
			</div>
		));
	return (
		<div
			className={styles.take}
			data-take
			data-open={open || undefined}
			tabIndex={0}
			role="group"
			aria-label="Take"
			data-scroll
		>
			<div className={styles.tracks}>
				<Lane label="Screen" height={row(TRACK_PX)}>
					{filled && files(screens)}
				</Lane>
				{hasCamera && (
					<Lane label="Camera" height={row(TRACK_PX)}>
						{filled && files(cameras)}
					</Lane>
				)}
				<Lane
					height={TAKE_PX}
					label={
						<button
							type="button"
							className={styles.fold}
							onClick={onToggle}
							aria-expanded={open}
							aria-label={open ? "Fold tracks" : "Show tracks"}
							title={open ? "Fold tracks" : "Show tracks"}
						>
							{open ? "Sound" : "Take"}
							<ChevronRight size={12} strokeWidth={1.5} />
						</button>
					}
				>
					{visible(clips).map((s) => (
						<div key={s.start} className={styles.clip} style={box(s, view)}>
							{screens.length > 1 && !open && s.asset && (
								<span className={styles.fileName}>{s.asset.label}</span>
							)}
						</div>
					))}
					{screens.map(([path, segments]) => (
						<Waveform
							key={path}
							path={path}
							fileDurationSec={segments[0].asset?.durationSec ?? 0}
							segments={segments}
							view={view}
							height={TAKE_PX - 2}
						/>
					))}
				</Lane>
				{tracks.map((track) => (
					<TrackRow
						key={track.key}
						track={track}
						height={row(TRACK_PX)}
						filled={filled}
						playing={playing}
						onRemove={onRemove}
						view={view}
						selected={selected}
						fresh={fresh}
					/>
				))}
				<Cuts items={cuts} folded={folded} view={view} selected={selected} fresh={fresh} />
			</div>
			<div className={styles.dropLine} style={{ height: row(32) }}>
				{filled && (
					<button type="button" onClick={onAdd}>
						Add video or audio, or drop files here
					</button>
				)}
			</div>
		</div>
	);
});

const TrackRow = memo(function TrackRow({
	track,
	height,
	filled,
	playing,
	onRemove,
	view,
	...state
}: {
	track: TrackItem;
	height: number;
	filled: boolean;
	playing: boolean;
	onRemove(track: TrackItem): void;
	view: Viewport;
	selected: string | null;
	fresh: Fresh | null;
}) {
	const segments = useMemo(
		() => [{ start: track.start, end: track.end, sourceStart: track.sourceStart }],
		[track],
	);
	const { key, props } = marks(track, state);
	const media = { path: track.path, segments, view, height: TRACK_PX - 2 };
	return (
		<Lane label={track.media === "video" ? "Video" : "Audio"} height={height}>
			{filled && inView(segments, view).length > 0 && (
				<>
					<div
						{...props}
						key={key}
						className={styles.clip}
						data-hidden={track.hidden || undefined}
						style={box(track, view)}
					>
						<span className={styles.fileName}>{track.label}</span>
					</div>
					{track.media === "video" ? (
						<Filmstrip {...media} playing={playing} />
					) : (
						<Waveform
							{...media}
							fileDurationSec={track.fileDurationSec}
							playsThrough={track.playsThrough}
						/>
					)}
					{track.removable && (
						<button
							type="button"
							className={styles.remove}
							aria-label={"Remove " + track.label}
							title="Remove track"
							onClick={() => onRemove(track)}
						>
							<X size={12} strokeWidth={1.5} />
						</button>
					)}
				</>
			)}
		</Lane>
	);
});
