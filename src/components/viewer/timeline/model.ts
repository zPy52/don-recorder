// What the timeline draws, derived from the document. Positions are ruler seconds, where a
// cut still takes up its space. The view decides whether it does on screen. Everything a person reads is in output time, the clock of the
// finished video.
import {
	deriveCaptionCues,
	getCaptionSettings,
	getCaptionTranslations,
} from "@/lib/ai-edition/captions";
import { collapseTracksToPills } from "@/lib/ai-edition/document/audioTracks";
import { layoutRuns } from "@/lib/ai-edition/document/layout";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { readSpeedRegions } from "@/lib/ai-edition/document/timeline";
import type { AxcutAsset, AxcutClip, AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { formatSeconds } from "@/lib/ai-edition/timeline/format";
import { keptRawSpans, type RawSpan } from "@/lib/ai-edition/timeline/programme-time";
import { annotationTrackPills, packRegionRows } from "@/lib/ai-edition/timeline/regionTracks";
import { type SpeedRegion, screenTimeMs, timelineTimeMs } from "@/lib/ai-edition/timeline/speed";
import { coalesceRegionsForRuler } from "@/lib/ai-edition/timeline/timelineMap";
import { coalescedTrimGroups } from "@/lib/ai-edition/timeline/trim-mapping";
import { effectiveZoomScale } from "@/lib/ai-edition/timeline/zoom-scale";
import {
	chainedPans,
	type Span,
	transitionCutsMs,
	zoomTransitions,
} from "@/lib/ai-edition/timeline/zoom-transitions";
import { LAYOUT_TRANSITION_SECONDS, type LayoutPreset } from "@/lib/layoutTypes";
import type { WebcamAnchor } from "@/lib/projectDefaults";
import { cubicBezier, easeSpring, scaleLerp } from "@/lib/zoomMath/mathUtils";
import type { Viewport } from "./view";

export type ItemKind =
	| "component"
	| "text"
	| "caption"
	| "zoom"
	| "camera"
	| "speed"
	| "effect"
	| "cut"
	| "track";

/** The file's camera footage has a row of its own, so its place on screen is a layout. */
export const KIND_NAMES: Record<ItemKind, string> = {
	component: "component",
	text: "text",
	caption: "caption",
	zoom: "zoom",
	camera: "layout",
	speed: "speed",
	effect: "effect",
	cut: "cut",
	track: "track",
};

export interface TimelineItem {
	key: string;
	kind: ItemKind;
	/** Stored ids drawn as this one item. */
	ids: string[];
	start: number;
	end: number;
	label: string;
	/** Facts for the readout, after its kind and before and after its time. */
	facts: [before: string, after: string];
	row: number;
}

export interface ZoomItem extends TimelineItem {
	scale: number;
	focus: { cx: number; cy: number };
	/** Including the ramps that play. */
	from: number;
	until: number;
}

export interface CameraItem extends TimelineItem {
	preset: LayoutPreset;
	anchor: WebcamAnchor;
}

/** A stretch of a media file on the ruler. */
export interface MediaSegment {
	start: number;
	end: number;
	sourceStart: number;
	asset?: AxcutAsset;
}

export interface TrackItem extends TimelineItem {
	media: "video" | "audio";
	path: string;
	fileDurationSec: number;
	sourceStart: number;
	removable: boolean;
	hidden: boolean;
	/** Music plays on over a cut. Sound lined up with the take is cut with it. */
	playsThrough: boolean;
}

/** Mirrors `document.videoTracks`. */
export interface VideoTrack {
	id: string;
	assetId: string;
	label: string;
	startMs: number;
	endMs: number;
	sourceStartSec: number;
	role: "camera" | "screen";
	visible: boolean;
	origin: "system" | "agent" | "user";
}

export interface ProfilePoint {
	sec: number;
	scale: number;
}

export interface OutputClock {
	durationSec: number;
	toOutput(rulerSec: number): number;
	toRuler(outputSec: number): number;
}

export interface TimelineModel {
	/** Ruler length in seconds. */
	durationSec: number;
	clock: OutputClock;
	clips: MediaSegment[];
	cuts: TimelineItem[];
	components: TimelineItem[];
	text: TimelineItem[];
	captions: TimelineItem[];
	zooms: ZoomItem[];
	zoomProfile: ProfilePoint[];
	/** The profile without what plays inside a cut. */
	foldedProfile: ProfilePoint[];
	cameras: CameraItem[];
	speeds: TimelineItem[];
	effects: TimelineItem[];
	tracks: TrackItem[];
	hasCamera: boolean;
}

export function videoTracksOf(document: AxcutDocument): VideoTrack[] {
	return (document as { videoTracks?: VideoTrack[] }).videoTracks ?? [];
}

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const percent = (v: number) => Math.round(v * 100) + "%";
const seconds = (v: number) => (v < 0.1 ? v.toFixed(2) : String(Number(v.toFixed(1)))) + " s";

/**
 * Same answers as `projectRawTimelineSecToPlayback` and its inverse, from a table. Those walk
 * every cut on each call, which is too slow at 60 calls a second on a take with 300 cuts.
 */
export function buildClock(kept: RawSpan[], speeds: SpeedRegion[]): OutputClock {
	let total = 0;
	const spans = kept.map((span) => {
		const screenStart = screenTimeMs(speeds, span.startSec * 1000);
		const entry = { ...span, screenStart, out: total };
		total += (screenTimeMs(speeds, span.endSec * 1000) - screenStart) / 1000;
		return entry;
	});
	const lastEnd = spans[spans.length - 1]?.endSec ?? 0;
	/** First span for which `isAfter` holds. */
	const find = (isAfter: (i: number) => boolean) => {
		let low = 0;
		let high = spans.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (isAfter(mid)) high = mid;
			else low = mid + 1;
		}
		return low;
	};
	return {
		durationSec: total,
		toOutput(sec) {
			const span = spans[find((i) => sec < spans[i].endSec)];
			if (!span) return total + Math.max(0, sec - lastEnd);
			const at = Math.max(sec, span.startSec) * 1000;
			return span.out + (screenTimeMs(speeds, at) - span.screenStart) / 1000;
		},
		toRuler(out) {
			const next = find((i) => out < (spans[i + 1]?.out ?? total));
			const span = spans[next];
			if (!span) return lastEnd + Math.max(0, out - total);
			return timelineTimeMs(speeds, span.screenStart + Math.max(0, out - span.out) * 1000) / 1000;
		},
	};
}

type ZoomInput = Pick<
	AxcutDocument["zoomRanges"][number],
	"startMs" | "endMs" | "depth" | "customScale" | "motion"
>;

/**
 * The picture's scale over time, as the compositor plays it: eased ramps in screen time, pans
 * between chained zooms, and a jump wherever a cut or a clip edge interrupts a move.
 */
export function buildZoomProfile(
	zooms: ZoomInput[],
	speeds: SpeedRegion[],
	trims: Span[],
	junctions: Span[],
) {
	const screen = (ms: number) => screenTimeMs(speeds, ms);
	const pans = chainedPans(zooms, speeds, [...trims, ...junctions]);
	const extents: { fromMs: number; untilMs: number }[] = [];
	const shapes: { from: number; to: number; at(ms: number): number }[] = [];
	const times = new Set<number>();
	const sample = (from: number, to: number) => {
		for (let i = 0; i <= 12; i++) times.add(from + ((to - from) * i) / 12);
	};
	zooms.forEach((zoom, index) => {
		const scale = effectiveZoomScale(zoom);
		const move = zoomTransitions({ ...zoom, scale }, speeds);
		const lost = transitionCutsMs(zoom, move, trims, junctions);
		const incoming = pans.find((pan) => pan.to === index);
		const outgoing = pans.find((pan) => pan.from === index);
		const from = incoming ? incoming.untilMs : move.inFromMs + lost.inMs;
		const until = outgoing ? zoom.endMs : move.outUntilMs - lost.outMs;
		const start = screen(zoom.startMs);
		const end = screen(zoom.endMs);
		const inMs = zoom.motion?.inMs ?? move.durationMs;
		const outMs = zoom.motion?.outMs ?? move.durationMs;
		if (until > from)
			shapes.push({
				from,
				to: until,
				at(ms) {
					const t = screen(ms);
					const strength =
						t < start && inMs > 0 && !incoming
							? easeSpring((t - start + inMs) / inMs)
							: t > end && outMs > 0
								? 1 - easeSpring((t - end) / outMs)
								: 1;
					return scaleLerp(1, scale, strength);
				},
			});
		if (!incoming && from < zoom.startMs) sample(from, zoom.startMs);
		if (!outgoing && until > zoom.endMs) sample(zoom.endMs, until);
		for (const ms of [from, zoom.startMs, zoom.endMs, until]) times.add(ms);
		if (outgoing) {
			const next = zooms[outgoing.to];
			const nextScale = effectiveZoomScale(next);
			const to = Math.max(outgoing.untilMs, next.startMs);
			const screenEnd = screen(outgoing.untilMs);
			shapes.push({
				from: zoom.endMs,
				to,
				at: (ms) =>
					scaleLerp(
						scale,
						nextScale,
						cubicBezier(0.1, 0, 0.2, 1, Math.min(1, (screen(ms) - end) / (screenEnd - end))),
					),
			});
			sample(zoom.endMs, outgoing.untilMs);
			times.add(to);
		}
		extents.push({
			fromMs: incoming ? zoom.startMs : Math.min(from, zoom.startMs),
			untilMs: Math.max(until, zoom.endMs),
		});
	});
	for (const trim of trims) times.add(trim.startMs).add(trim.endMs);
	const points: ProfilePoint[] = [];
	const push = (ms: number, scale: number) => {
		const last = points[points.length - 1];
		if (last && last.scale === scale && last.sec * 1000 === ms) return;
		points.push({ sec: ms / 1000, scale });
	};
	for (const ms of [...times].sort((a, b) => a - b)) {
		let before = 1;
		let after = 1;
		for (const shape of shapes) {
			if (ms < shape.from || ms > shape.to) continue;
			const scale = shape.at(ms);
			if (ms > shape.from) before = Math.max(before, scale);
			if (ms < shape.to) after = Math.max(after, scale);
		}
		push(ms, before);
		push(ms, after);
	}
	return { points, extents };
}

/** Drop what plays inside a cut, keeping the scale on either side of it. */
export function foldProfile(points: ProfilePoint[], cuts: { start: number; end: number }[]) {
	const kept: ProfilePoint[] = [];
	let next = 0;
	points.forEach((point, i) => {
		while (next < cuts.length && cuts[next].end < point.sec - 1e-9) next++;
		const cut = cuts[next];
		if (cut && point.sec > cut.start + 1e-9 && point.sec < cut.end - 1e-9) return;
		const follows = Math.abs((points[i - 1]?.sec ?? -1) - point.sec) < 1e-9;
		const precedes = Math.abs((points[i + 1]?.sec ?? -1) - point.sec) < 1e-9;
		if (cut && Math.abs(point.sec - cut.start) < 1e-9 && follows) return;
		if (cut && Math.abs(point.sec - cut.end) < 1e-9 && precedes) return;
		kept.push(point);
	});
	return kept;
}

const LAYOUT_NAMES: Record<LayoutPreset, string> = {
	"picture-in-picture": "Corner",
	"dual-frame": "Side by side",
	"vertical-stack": "Stacked",
	"camera-only": "Full camera",
	"no-webcam": "No camera",
};

function layoutName(preset: LayoutPreset, anchor: WebcamAnchor) {
	if (preset !== "picture-in-picture") return LAYOUT_NAMES[preset];
	const name = anchor.replace("-", " ");
	return name[0].toUpperCase() + name.slice(1);
}

function itemsOf(
	kind: ItemKind,
	pills: { ids: string[]; start: number; end: number }[],
	describe: (index: number) => Partial<TimelineItem>,
): TimelineItem[] {
	return pills.map((pill, index) => ({
		key: kind + ":" + pill.ids[0],
		kind,
		ids: pill.ids,
		start: pill.start,
		end: pill.end,
		label: "",
		facts: ["", ""],
		row: 0,
		...describe(index),
	}));
}

function clipSegment(clip: AxcutClip, assets: Map<string, AxcutAsset>): MediaSegment {
	const length = (clip.sourceEndSec ?? clip.sourceStartSec) - clip.sourceStartSec;
	return {
		start: clip.timelineStartSec,
		end: length > 0 ? clip.timelineStartSec + length : clip.timelineEndSec,
		sourceStart: clip.sourceStartSec,
		asset: assets.get(clip.assetId),
	};
}

export function buildModel(document: AxcutDocument): TimelineModel {
	const { clips, trimRanges } = document.timeline;
	const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
	const segments = clips
		.map((clip) => clipSegment(clip, assets))
		.filter((s) => s.end > s.start)
		.sort((a, b) => a.start - b.start);
	const speeds = readSpeedRegions<SpeedRegion>(document);

	const reasons = new Map(trimRanges.map((trim) => [trim.id, trim.reason?.trim() ?? ""]));
	const cutPills = coalescedTrimGroups(trimRanges, clips).filter((cut) => cut.end > cut.start);
	const cuts = itemsOf("cut", cutPills, (i) => {
		const { ids, start, end } = cutPills[i];
		const why = [...new Set(ids.map((id) => reasons.get(id)).filter(Boolean))].join(", ");
		return { label: seconds(end - start), facts: [seconds(end - start), why] };
	});

	const htmlEffects = document.htmlEffects ?? [];
	const htmlRows = packRegionRows(
		htmlEffects.map((effect, stackOrder) => ({
			id: effect.id,
			start: effect.startMs,
			end: effect.endMs,
			layer: effect.zIndex,
			stackOrder,
		})),
	);
	const components = itemsOf(
		"component",
		htmlEffects.map((e) => ({ ids: [e.id], start: e.startMs / 1000, end: e.endMs / 1000 })),
		(i) => {
			const { id, x, y, w } = htmlEffects[i];
			return {
				label: id,
				facts: [id, "at " + percent(x) + " " + percent(y) + "  width " + percent(w)],
				row: htmlRows.rowOf.get(id) ?? 0,
			};
		},
	);

	const textPills = annotationTrackPills(
		document.annotations.filter((a) => a.annotationSource !== "auto-caption"),
	);
	const textRows = packRegionRows(textPills);
	const text = itemsOf("text", textPills, (i) => {
		const { member, id } = textPills[i];
		const words = (member.textContent ?? member.content).trim().replace(/\s+/g, " ");
		const label =
			member.type === "text"
				? words || "Text"
				: { image: "Image", figure: "Arrow", blur: "Blur" }[member.type];
		return { label, facts: [label.slice(0, 60), ""], row: textRows.rowOf.get(id) ?? 0 };
	});

	const aspect = resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
	const cues = deriveCaptionCues(
		document,
		getCaptionSettings(document, aspect),
		getCaptionTranslations(document),
	);
	const captions = itemsOf(
		"caption",
		cues.map((cue) => ({ ids: [cue.id], start: cue.startMs / 1000, end: cue.endMs / 1000 })),
		(i) => ({ label: cues[i].text, facts: [cues[i].text.slice(0, 80), ""] }),
	);

	const zoomPills = coalesceRegionsForRuler(document.zoomRanges);
	const zoomRuns = zoomPills.map((pill) => ({
		...pill.member,
		startMs: pill.start * 1000,
		endMs: pill.end * 1000,
	}));
	const { points, extents } = buildZoomProfile(
		zoomRuns,
		speeds,
		cuts.map((cut) => ({ startMs: cut.start * 1000, endMs: cut.end * 1000 })),
		segments.slice(1).map((s) => ({ startMs: s.start * 1000, endMs: s.start * 1000 })),
	);
	const zooms = itemsOf("zoom", zoomPills, (i) => {
		const zoom = zoomRuns[i];
		const scale = effectiveZoomScale(zoom);
		const { durationMs } = zoomTransitions({ ...zoom, scale }, speeds);
		const move = (ms: number | undefined) => Math.round(ms ?? durationMs) + " ms";
		return {
			label: scale.toFixed(2).replace(/0$/, "") + "×",
			facts: [
				scale.toFixed(2) + "× → " + percent(zoom.focus.cx) + " " + percent(zoom.focus.cy),
				"in " + move(zoom.motion?.inMs) + "  out " + move(zoom.motion?.outMs),
			],
			scale,
			focus: zoom.focus,
			from: extents[i].fromMs / 1000,
			until: extents[i].untilMs / 1000,
		} as Partial<ZoomItem>;
	}) as ZoomItem[];

	const hasCamera = segments.some((s) => s.asset?.cameraTrack?.visible);
	const videoTracks = videoTracksOf(document);
	const oldCamera = document.legacyEditor?.cameraFullscreenRegions;
	const authored =
		(document.layoutRegions?.length ?? 0) > 0 || (Array.isArray(oldCamera) && oldCamera.length > 0);
	const showCamera =
		authored && (hasCamera || videoTracks.some((t) => t.role === "camera" && t.visible));
	const runs = showCamera ? layoutRuns(document) : [];
	const defaultAnchor = getEditorSettings(document).webcamAnchor;
	const cameras = itemsOf("camera", runs, (i) => {
		const { member, start, end } = runs[i];
		const anchor = member.anchor ?? defaultAnchor;
		const ms = Math.min(
			member.transitionMs ?? LAYOUT_TRANSITION_SECONDS * 1000,
			(end - start) * 500,
		);
		const label = layoutName(member.preset, anchor);
		const move = i === 0 ? "" : ms > 0 ? "in " + Math.round(ms) + " ms" : "hard cut";
		return { label, facts: [label, move], preset: member.preset, anchor } as Partial<CameraItem>;
	}) as CameraItem[];

	const speedPills = coalesceRegionsForRuler(speeds);
	const effectPills = coalesceRegionsForRuler(document.shaderEffectRanges ?? []);
	const effectNames = new Map((document.shaderEffects ?? []).map((e) => [e.id, e.name]));

	const track = (
		media: "video" | "audio",
		id: string,
		label: string,
		startMs: number,
		endMs: number,
		sourceStart: number,
		assetId: string,
		origin: string,
		hidden: boolean,
		playsThrough: boolean,
	): TrackItem => {
		const asset = assets.get(assetId);
		const path = asset?.originalPath ?? "";
		const name = label || asset?.label || fileName(path);
		return {
			key: "track:" + id,
			kind: "track",
			ids: [id],
			start: startMs / 1000,
			end: endMs / 1000,
			label: name,
			facts: [name, name === fileName(path) ? "" : fileName(path)],
			row: 0,
			media,
			path,
			fileDurationSec: asset?.durationSec ?? 0,
			sourceStart,
			removable: origin === "user",
			hidden,
			playsThrough,
		};
	};
	const tracks = [
		...videoTracks.map((t) =>
			track(
				"video",
				t.id,
				t.label,
				t.startMs,
				t.endMs,
				t.sourceStartSec,
				t.assetId,
				t.origin,
				!t.visible,
				false,
			),
		),
		...collapseTracksToPills(document.audioTracks).map((t) =>
			track(
				"audio",
				t.id,
				t.label,
				t.startMs,
				t.endMs,
				t.offsetMs / 1000,
				t.assetId,
				t.origin,
				t.muted,
				t.kind !== "voiceover" || t.loop,
			),
		),
	];
	tracks.forEach((item, row) => {
		item.row = row;
	});

	return {
		durationSec: segments.reduce((end, s) => Math.max(end, s.end), 0),
		clock: buildClock(keptRawSpans(clips, trimRanges), speeds),
		clips: segments,
		cuts,
		components,
		text,
		captions,
		zooms,
		zoomProfile: points,
		foldedProfile: foldProfile(points, cuts),
		cameras,
		speeds: itemsOf("speed", speedPills, (i) => {
			const label = Number(speedPills[i].member.speed.toFixed(2)) + "×";
			return { label, facts: [label, ""] };
		}),
		effects: itemsOf("effect", effectPills, (i) => {
			const label = effectNames.get(effectPills[i].member.effectId) ?? "Effect";
			return { label, facts: [label, ""] };
		}),
		tracks,
		hasCamera,
	};
}

/** `ZOOM`, then its facts and its place in the finished video. */
export function readoutFor(item: TimelineItem, clock: OutputClock): [kind: string, facts: string] {
	const from = clock.toOutput(item.start);
	const to = clock.toOutput(item.end);
	const time =
		item.kind === "cut"
			? ""
			: to - from < 0.001
				? "cut out"
				: formatSeconds(from) + "–" + formatSeconds(to);
	return [
		KIND_NAMES[item.kind].toUpperCase(),
		[item.facts[0], time, item.facts[1]].filter(Boolean).join("  "),
	];
}

const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** Round output seconds, placed where they play. Cuts hold no ticks. */
export function rulerTicks(clock: OutputClock, view: Viewport, minGapPx = 76) {
	const step = TICK_STEPS.find((s) => s * view.pxPerSec >= minGapPx) ?? 7200;
	const ticks: { x: number; label: string }[] = [];
	const last = Math.min(clock.durationSec, clock.toOutput(view.until));
	for (let n = Math.floor(clock.toOutput(view.from) / step); n * step <= last + 1e-6; n++) {
		const x = view.x(clock.toRuler(n * step));
		const previous = ticks[ticks.length - 1];
		if (previous && x - previous.x < minGapPx * 0.7) continue;
		const text = formatSeconds(n * step);
		ticks.push({ x, label: step < 1 ? text : text.replace(/\.0$/, "") });
	}
	return ticks;
}
