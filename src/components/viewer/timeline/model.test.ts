import { describe, expect, it } from "vitest";
import {
	programmeDurationSec,
	projectPlaybackSecToRawTimeline,
	projectRawTimelineSecToPlayback,
} from "@/lib/ai-edition/document/timeline";
import { type AxcutDocument, documentSchema } from "@/lib/ai-edition/schema";
import { diffEdits } from "./diff";
import {
	buildClock,
	buildModel,
	buildZoomProfile,
	type ProfilePoint,
	readoutFor,
	rulerTicks,
} from "./model";
import {
	box,
	foldedAxis,
	inView,
	rawAxis,
	seams,
	type Viewport,
	viewport,
	zoomRange,
} from "./view";

function take(parts: Record<string, unknown> = {}): AxcutDocument {
	return documentSchema.parse({
		schemaVersion: 9,
		project: {
			id: "p",
			title: "Take",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		},
		assets: [
			{
				id: "screen",
				label: "Screen",
				originalPath: "/m/screen.mp4",
				durationSec: 10,
				cameraTrack: { sourcePath: "/m/camera.webm" },
			},
		],
		timeline: {
			clips: [
				{
					id: "clip",
					assetId: "screen",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					origin: "agent",
				},
			],
			trimRanges: [],
		},
		...parts,
	});
}

const cut = (id: string, startSec: number, endSec: number, reason = "") => ({
	id,
	assetId: "screen",
	clipId: "clip",
	startSec,
	endSec,
	reason,
	origin: "agent",
});
const withCuts = (...trimRanges: unknown[]) => ({
	timeline: { ...take().timeline, trimRanges },
});
const zoom = (id: string, startMs: number, endMs: number, more = {}) => ({
	id,
	startMs,
	endMs,
	depth: 3,
	focus: { cx: 0.76, cy: 0.5 },
	customScale: 2,
	...more,
});
const scaleAt = (points: ProfilePoint[], sec: number) => {
	const next = points.findIndex((p) => p.sec >= sec);
	if (next <= 0) return points[next]?.scale ?? 1;
	const [a, b] = [points[next - 1], points[next]];
	return b.sec === a.sec
		? b.scale
		: a.scale + ((b.scale - a.scale) * (sec - a.sec)) / (b.sec - a.sec);
};

describe("output clock", () => {
	it("agrees with the shared projections through cuts, a gap and speed changes", () => {
		const clips = [
			{
				id: "a",
				assetId: "s",
				sourceStartSec: 3,
				sourceEndSec: 23,
				timelineStartSec: 0,
				timelineEndSec: 20,
			},
			{
				id: "b",
				assetId: "s",
				sourceStartSec: 40,
				sourceEndSec: 55,
				timelineStartSec: 22,
				timelineEndSec: 37,
			},
		].map((c) => ({ ...c, origin: "agent", wordRefs: [], reason: "" }) as const);
		const trims = [
			[3, 4],
			[8.2, 9.7],
			[9, 11],
			[50, 55],
		].map(([startSec, endSec], i) => ({
			id: "t" + i,
			assetId: "s",
			startSec,
			endSec,
			reason: "",
			origin: "agent" as const,
		}));
		const speedRegions = [
			{ id: "x", startMs: 2000, endMs: 9000, speed: 2 },
			{ id: "y", startMs: 25000, endMs: 27000, speed: 0.5 },
		];
		const document = take({
			timeline: { clips, trimRanges: trims },
			legacyEditor: { speedRegions },
		});
		const { clock } = buildModel(document);
		const { clips: raw, trimRanges } = document.timeline;
		expect(clock.durationSec).toBeCloseTo(programmeDurationSec(document), 6);
		for (let sec = 0; sec < 40; sec += 0.37) {
			const out = projectRawTimelineSecToPlayback(raw, trimRanges, sec, speedRegions);
			expect(clock.toOutput(sec)).toBeCloseTo(out, 6);
			expect(clock.toRuler(out)).toBeCloseTo(
				projectPlaybackSecToRawTimeline(raw, trimRanges, out, speedRegions),
				6,
			);
		}
	});

	it("handles an empty timeline", () => {
		const clock = buildClock([], []);
		expect(clock.durationSec).toBe(0);
		expect(clock.toOutput(0)).toBe(0);
	});

	it("puts ruler ticks on output seconds and none inside a cut", () => {
		const { clock } = buildModel(take(withCuts(cut("c", 2, 5))));
		const ticks = rulerTicks(clock, viewport(null, rawAxis(10), 800));
		expect(ticks.map((t) => t.label)).toEqual([
			"0:00",
			"0:01",
			"0:02",
			"0:03",
			"0:04",
			"0:05",
			"0:06",
			"0:07",
		]);
		expect(ticks[2].x).toBeCloseTo(400);
		expect(ticks[3].x).toBeCloseTo(480);
		// Folded, they are evenly spaced.
		const even = rulerTicks(clock, viewport(null, foldedAxis(clock), 700));
		expect(even.map((t) => Math.round(t.x))).toEqual([0, 100, 200, 300, 400, 500, 600, 700]);
	});
});

describe("zoom profile", () => {
	it("ramps over motion.inMs and outMs around the hold", () => {
		const { points, extents } = buildZoomProfile(
			[zoom("z", 2800, 3800, { motion: { inMs: 300, outMs: 350 } })] as never,
			[],
			[],
			[],
		);
		expect(extents[0]).toEqual({ fromMs: 2500, untilMs: 4150 });
		expect(scaleAt(points, 2.5)).toBe(1);
		expect(scaleAt(points, 2.65)).toBeGreaterThan(1.2);
		expect(scaleAt(points, 2.8)).toBe(2);
		expect(scaleAt(points, 3.8)).toBe(2);
		expect(points[points.length - 1]).toEqual({ sec: 4.15, scale: 1 });
	});

	it("jumps when the ramps are zero", () => {
		const { points } = buildZoomProfile(
			[zoom("z", 1000, 2000, { motion: { inMs: 0, outMs: 0 } })] as never,
			[],
			[],
			[],
		);
		expect(points).toEqual([
			{ sec: 1, scale: 1 },
			{ sec: 1, scale: 2 },
			{ sec: 2, scale: 2 },
			{ sec: 2, scale: 1 },
		]);
	});

	it("uses the default transition without motion, and pans between neighbours", () => {
		const { points } = buildZoomProfile(
			[zoom("a", 2000, 3000), zoom("b", 4000, 5000, { customScale: 3 })] as never,
			[],
			[],
			[],
		);
		expect(points[0].sec).toBeCloseTo(2 - 0.981, 2);
		// Chained: never back to the full frame in between.
		for (let sec = 3; sec < 4; sec += 0.1) expect(scaleAt(points, sec)).toBeGreaterThanOrEqual(2);
		expect(scaleAt(points, 4.5)).toBeCloseTo(3);
	});

	it("drops the part of a ramp that a cut removes", () => {
		const { points, extents } = buildZoomProfile(
			[zoom("z", 2000, 3000, { motion: { inMs: 1000, outMs: 0 } })] as never,
			[],
			[{ startMs: 1200, endMs: 1600 }],
			[],
		);
		expect(extents[0].fromMs).toBe(1600);
		const edge = points.filter((p) => p.sec === 1.6);
		expect(edge[0].scale).toBe(1);
		expect(edge[1].scale).toBeGreaterThan(1.3);
	});
});

describe("lanes", () => {
	it("has only the take when nothing was edited", () => {
		const model = buildModel(take());
		for (const lane of [
			"cuts",
			"components",
			"text",
			"captions",
			"zooms",
			"cameras",
			"speeds",
			"effects",
			"tracks",
		] as const)
			expect(model[lane]).toEqual([]);
		expect(model.clips).toHaveLength(1);
		expect(model.durationSec).toBe(10);
	});

	it("merges touching cuts and keeps their reasons", () => {
		const { cuts } = buildModel(
			take(withCuts(cut("a", 2, 2.5, "Pause"), cut("b", 2.5, 3, "Retake"))),
		);
		expect(cuts).toHaveLength(1);
		expect(cuts[0]).toMatchObject({ start: 2, end: 3, ids: ["a", "b"], label: "1 s" });
		expect(cuts[0].facts[1]).toBe("Pause, Retake");
	});

	it("stacks overlapping components", () => {
		const { components } = buildModel(
			take({
				htmlEffects: [
					{ id: "a", startMs: 0, endMs: 2000, html: "" },
					{ id: "b", startMs: 1000, endMs: 3000, html: "" },
					{ id: "c", startMs: 4000, endMs: 5000, html: "" },
				],
			}),
		);
		expect(new Set([components[0].row, components[1].row]).size).toBe(2);
		expect(components[2].row).toBe(0);
	});

	it("shows camera layouts only when there is a camera", () => {
		const layoutRegions = [
			{ id: "l", startMs: 0, endMs: 4000, preset: "camera-only" },
			{
				id: "m",
				startMs: 4000,
				endMs: 10000,
				preset: "picture-in-picture",
				anchor: "top-right",
				transitionMs: 0,
			},
		];
		const { cameras } = buildModel(take({ layoutRegions }));
		expect(cameras.map((c) => c.label)).toEqual(["Full camera", "Top right"]);
		expect(cameras[1].facts[1]).toBe("hard cut");
		const bare = take({ layoutRegions });
		bare.assets[0].cameraTrack = null;
		expect(buildModel(bare).cameras).toEqual([]);
	});

	it("reads added video tracks when the document has them, and none otherwise", () => {
		const document = Object.assign(take(), {
			videoTracks: [
				{
					id: "v",
					assetId: "screen",
					label: "Camera 2",
					startMs: 1000,
					endMs: 4000,
					sourceStartSec: 7,
					role: "camera",
					visible: true,
					origin: "user",
				},
			],
		});
		expect(buildModel(document).tracks[0]).toMatchObject({
			label: "Camera 2",
			start: 1,
			end: 4,
			sourceStart: 7,
			removable: true,
			media: "video",
		});
	});
});

describe("readout", () => {
	it("gives facts in the time of the finished video", () => {
		const model = buildModel(
			take({
				...withCuts(cut("c", 2, 2.5, "Remove a pause")),
				zoomRanges: [zoom("z", 2800, 3800, { motion: { inMs: 300, outMs: 350 } })],
			}),
		);
		expect(readoutFor(model.zooms[0], model.clock)).toEqual([
			"ZOOM",
			"2.00× → 76% 50%  0:02.3–0:03.3  in 300 ms  out 350 ms",
		]);
		expect(readoutFor(model.cuts[0], model.clock)).toEqual(["CUT", "0.5 s  Remove a pause"]);
	});
});

describe("diff", () => {
	it("counts additions, changes and removals by id", () => {
		const before = take({
			...withCuts(cut("old", 1, 2)),
			zoomRanges: [zoom("z", 3000, 4000)],
			htmlEffects: [{ id: "card", startMs: 0, endMs: 500, html: "a" }],
		});
		const after = take({
			...withCuts(cut("old", 1, 2), cut("n1", 4, 5), cut("n2", 6, 7)),
			zoomRanges: [zoom("z", 3000, 4500), zoom("z2", 8000, 9000)],
		});
		const diff = diffEdits(before, after);
		expect({ ...diff, ids: diff.ids.sort() }).toEqual({
			ids: ["n1", "n2", "z2", "z"].sort(),
			summary: "2 cuts, 1 zoom added. 1 zoom changed. 1 component removed",
		});
	});

	it("says nothing about a transcript or a title", () => {
		const after = take();
		after.project.title = "Renamed";
		expect(diffEdits(take(), after)).toEqual({ ids: [], summary: "" });
	});
});

describe("view", () => {
	it("zooms around the pointer and falls back to the whole take", () => {
		const near = zoomRange({ start: 0, end: 100 }, 100, 25, 0.5);
		expect(near).toEqual({ start: 12.5, end: 62.5 });
		expect(viewport(near, rawAxis(100), 1000).x(25)).toBeCloseTo(250);
		expect(zoomRange({ start: 12.5, end: 62.5 }, 100, 25, 4)).toBeNull();
		expect(zoomRange({ start: 0, end: 50 }, 100, 0, 1.5)).toEqual({ start: 0, end: 75 });
	});
});

describe("folded axis", () => {
	const clip = (id: string, start: number, end: number, source: number) => ({
		id,
		assetId: "screen",
		sourceStartSec: source,
		sourceEndSec: source + end - start,
		timelineStartSec: start,
		timelineEndSec: end,
		origin: "agent",
	});
	// Two clips that meet at 10 with a cut on each side of the seam between them, a cut at
	// either end of the take, and a stretch at double speed that a cut interrupts.
	const model = buildModel(
		take({
			timeline: {
				clips: [clip("a", 0, 10, 0), clip("b", 10, 20, 30)],
				trimRanges: [
					{ ...cut("head", 0, 1), clipId: "a" },
					{ ...cut("mid", 4, 5), clipId: "a" },
					{ ...cut("tailA", 9, 10), clipId: "a" },
					{ ...cut("headB", 30, 31.5), clipId: "b" },
					{ ...cut("tail", 39, 40), clipId: "b" },
				],
			},
			legacyEditor: { speedRegions: [{ id: "fast", startMs: 3000, endMs: 7000, speed: 2 }] },
		}),
	);
	const folded = foldedAxis(model.clock);
	const views: [string, Viewport][] = [
		["whole", viewport(null, folded, 1200)],
		["zoomed", viewport({ start: 3, end: 8 }, folded, 1200)],
		["raw", viewport({ start: 3, end: 15 }, rawAxis(model.durationSec), 1200)],
	];

	it("is as long as the finished video", () => {
		// 20 s, less 5.5 s of cuts, less half of the 3 s left at double speed.
		expect(folded.durationSec).toBeCloseTo(13);
		expect(folded.durationSec).toBeCloseTo(model.clock.durationSec);
	});

	it.each(views)("goes from pixels to the ruler and back (%s)", (_, view) => {
		for (let x = 0; x <= view.width; x += 7.3) expect(view.x(view.sec(x))).toBeCloseTo(x, 5);
	});

	it("goes from the ruler to pixels and back wherever something plays", () => {
		const view = views[0][1];
		const removed = [
			[0, 1],
			[4, 5],
			[9, 11.5],
			[19, 20],
		];
		for (let sec = 0; sec <= 20; sec += 0.13) {
			const gone = removed.find(([start, end]) => sec >= start && sec < end);
			// A removed second is where the video goes on after it.
			const expected = gone ? (gone[1] === 20 ? 19 : gone[1]) : sec;
			expect(view.sec(view.x(sec))).toBeCloseTo(expected, 5);
		}
	});

	it("never runs backwards", () => {
		const view = views[0][1];
		let last = -1;
		for (let sec = 0; sec <= 20; sec += 0.05) {
			expect(view.x(sec)).toBeGreaterThanOrEqual(last);
			last = view.x(sec);
		}
	});

	it("gives a cut no width and halves a stretch at double speed", () => {
		const view = viewport(null, folded, 1300);
		expect(view.x(4)).toBeCloseTo(view.x(5));
		expect(view.x(9)).toBeCloseTo(view.x(11.5));
		expect(view.x(2) - view.x(1)).toBeCloseTo(100);
		expect(view.x(6) - view.x(5)).toBeCloseTo(50);
		expect(view.x(8) - view.x(7)).toBeCloseTo(100);
	});

	it("puts two clips next to each other at the cut between them", () => {
		const view = viewport(null, folded, 1300);
		const [a, b] = model.clips.map((s) => box(s, view));
		expect(a.left + a.width).toBeCloseTo(b.left);
	});

	it("leaves out an item that a cut removed whole", () => {
		const items = [
			{ start: 9.2, end: 9.8 },
			{ start: 8, end: 9.5 },
		];
		expect(inView(items, viewport(null, folded, 1300))).toEqual([items[1]]);
		expect(inView(items, viewport(null, rawAxis(20), 1300))).toHaveLength(2);
	});

	it("draws every cut as a seam inside the picture", () => {
		const view = viewport(null, folded, 1300);
		const drawn = seams(model.cuts, view);
		expect(drawn).toHaveLength(model.cuts.length);
		for (const { left, hit, gap } of drawn) {
			const middle = left + hit / 2;
			expect(gap).toBeGreaterThanOrEqual(1);
			expect(middle - gap / 2).toBeGreaterThanOrEqual(0);
			expect(middle + gap / 2).toBeLessThanOrEqual(1300);
		}
	});

	it("keeps most of the take visible between 200 seams", () => {
		const trims = Array.from({ length: 200 }, (_, i) => ({
			...cut("c" + i, i * 12 + 4, i * 12 + 7),
			clipId: "a",
		}));
		const long = buildModel(
			take({ timeline: { clips: [clip("a", 0, 2400, 0)], trimRanges: trims } }),
		);
		const view = viewport(null, foldedAxis(long.clock), 1332);
		const drawn = seams(long.cuts, view);
		expect(drawn).toHaveLength(200);
		expect(drawn.reduce((sum, s) => sum + s.gap, 0)).toBeLessThan(1332 / 2);
		drawn.slice(1).forEach((s, i) => {
			expect(s.left).toBeGreaterThanOrEqual(drawn[i].left + drawn[i].hit - 1e-6);
		});
	});

	it("steps the zoom at a cut without what played inside it", () => {
		const zoomed = buildModel(
			take({
				...withCuts(cut("c", 4, 6)),
				zoomRanges: [
					zoom("over", 3000, 5000),
					zoom("gone", 5300, 5600, { motion: { inMs: 100, outMs: 100 } }),
				],
			}),
		);
		const points = zoomed.foldedProfile;
		expect(points.some((p) => p.sec > 4 && p.sec < 6)).toBe(false);
		expect(points.filter((p) => p.sec === 4).map((p) => p.scale)).toEqual([2]);
		expect(points.filter((p) => p.sec === 6).map((p) => p.scale)).toEqual([1]);
	});
});
