import { describe, expect, it } from "vitest";
import { AUDIO_FADE_MAX_MS } from "../../src/lib/ai-edition/document/audioTracks";
import {
	type AxcutDocument,
	createEmptyDocument,
	documentSchema,
} from "../../src/lib/ai-edition/schema";
import { ZOOM_DEPTH_LEGEND, ZOOM_DEPTH_SCALES } from "../../src/lib/ai-edition/timeline/zoom-scale";
import {
	EDITS_SETTING,
	executeAgentTool,
	isMutatingTool,
	OPENSCREEN_TOOL_NAMES,
} from "./agent-tools";
import {
	buildSystemPrompt,
	runDocumentTool,
	TOOL_ARG_SCHEMAS,
	TOOL_DESCRIPTIONS,
	type ToolRuntime,
} from "./document-tools";

const TOOLS: readonly string[] = OPENSCREEN_TOOL_NAMES;
const SYSTEM_PROMPT = buildSystemPrompt({ editsAllowed: true });

it("describes the visible transcript marks left by a non-destructive word cut", () => {
	expect(TOOL_DESCRIPTIONS.removeWords).toMatch(/red.*strikethrough/i);
	expect(TOOL_DESCRIPTIONS.removeWords).toContain("Restore");
	expect(TOOL_DESCRIPTIONS.removeWords).not.toContain("The transcript is untouched.");
});

/** Valid arguments for every tool, chosen so the executor's verdict is split
 * across the table: some succeed, some are refused for an unknown id, and
 * `replaceTimeline` is refused for the user-placed clips. A table where every
 * call succeeds would not notice a verdict that is always `ok: true`. */
const ARGS: Record<string, unknown> = {
	getCurrentDocument: {},
	getTranscript: {},
	getTranscriptWords: {},
	getCursorTrack: {},
	setWordText: { wordId: "word_1", text: "Hullo" },
	removeWords: { wordIds: ["word_1"] },
	addTrim: { startSec: 1, endSec: 2 },
	addTrims: { ranges: [{ startSec: 1, endSec: 2 }] },
	setTrim: { trimRangeId: "trim_1", startSec: 1, endSec: 2 },
	setClipRange: { clipId: "clip_1", sourceStartSec: 0, sourceEndSec: 10 },
	moveClip: { clipId: "clip_1", beforeClipId: null },
	insertClip: { assetId: "asset_1", sourceStartSec: 2, sourceEndSec: 4 },
	duplicateClip: { clipId: "clip_1" },
	replaceTimeline: { intervals: [{ startSec: 0, endSec: 10 }] },
	addZoom: { startSec: 1, endSec: 2 },
	addZooms: { regions: [{ startSec: 1, endSec: 2 }] },
	setHtmlEffects: { effects: [{ id: "list", startMs: 0, endMs: 1000, html: "<ol></ol>" }] },
	setZoom: { zoomId: "zoom_nope" },
	addSpeed: { startSec: 1, endSec: 2 },
	setSpeed: { speedId: "speed_nope" },
	addAnnotation: { startSec: 1, endSec: 2, text: "hi" },
	setAnnotation: { annotationId: "ann_nope" },
	addCameraFullscreen: { startSec: 1, endSec: 2 },
	setCameraFullscreen: { cameraFullscreenId: "cam_nope" },
	// No checker in these tests: the effect is stored unchecked, and the result says so.
	addEffect: {
		startSec: 1,
		endSec: 2,
		effect: {
			name: "Pass-through",
			description: "Shows the frame unchanged.",
			code: "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }",
		},
	},
	setEffect: { effectRegionId: "fxr_nope" },
	setEffectDefinition: { effectId: "fx_nope" },
	getEffect: { effectId: "fx_nope" },
	// The fixture has no `kind: "audio"` asset, so these exercise the refusal branch —
	// the honest one to pin: the agent can place imported audio, never import it.
	addAudio: { assetId: "audio_nope", startSec: 1, endSec: 2 },
	setAudio: { audioId: "audio_nope" },
	addLayoutChange: { timeSec: 1, preset: "no-webcam" },
	setLayoutPreset: { layoutId: "layout_nope", preset: "no-webcam" },
	moveLayoutBoundary: { layoutId: "layout_nope", timeSec: 2 },
	removeTrim: { trimRangeId: "trim_1" },
	removeModifier: { id: "nope" },
	removeClip: { clipId: "clip_1" },
	setAspectRatio: { aspectRatio: "16:9" },
	setEditorSettings: { padding: 30 },
	getCaptions: {},
	setCaptionSettings: { enabled: true, style: "bold" },
	getCaptionTranslationUnits: { language: "fr" },
	putCaptionTranslation: {
		language: "fr",
		assetId: "asset_1",
		units: [{ id: "u:seg_1", text: "Bonjour" }],
	},
	// The fixture has no translation layer, so this one is refused.
	removeCaptionTranslation: { language: "fr" },
	setVocabulary: { vocabulary: "OpenScreen, Whisper" },
};

/** ponytail: the fixture starts from a FIXED instant. `createEmptyDocument` reads
 *  the wall clock when a caller hands it no `createdAt`, so two documents built by
 *  two calls carry different `createdAt`/`updatedAt` whenever the calls straddle a
 *  millisecond — which is what made an assertion over in `agent-tools.test.ts` fail
 *  a PR that touched none of it. Nothing here compares two documents yet; pinning is
 *  what keeps the one that does from being a coin flip on a loaded runner. */
const FIXTURE_CREATED_AT = "2026-01-01T00:00:00.000Z";

function fixtureDocument(): AxcutDocument {
	const base = createEmptyDocument({
		title: "Test",
		projectId: "proj_1",
		createdAt: FIXTURE_CREATED_AT,
	});
	return documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: "asset_1" },
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "Recording",
				originalPath: "/tmp/rec.mp4",
				durationSec: 30,
			},
		],
		transcripts: [
			{
				assetId: "asset_1",
				language: "en",
				segments: [
					{
						id: "seg_1",
						kind: "speech",
						startSec: 0,
						endSec: 5,
						text: "Hello",
						// A real word, so `setWordText` lands on its WRITE branch in the table
						// below — a tool refused for an unknown id would look non-mutating.
						wordIds: ["word_1"],
					},
				],
				words: [{ id: "word_1", segmentId: "seg_1", startSec: 0, endSec: 5, text: "Hello" }],
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_1",
					assetId: "asset_1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
			trimRanges: [
				{ id: "trim_1", assetId: "asset_1", startSec: 10, endSec: 12, reason: "", origin: "user" },
			],
		},
	});
}

/** One call the way the MCP server makes it. */
const run = (
	name: string,
	args: unknown = {},
	{ editsAllowed = true, ...runtime }: ToolRuntime & { editsAllowed?: boolean } = {},
) => runDocumentTool(fixtureDocument(), name, args, editsAllowed, runtime);

describe("the tools a client is given", () => {
	it("have a schema, a description and an executor each, in one order", () => {
		expect(TOOL_ARG_SCHEMAS.map(([name]) => name)).toEqual(TOOLS);
		expect(Object.keys(TOOL_DESCRIPTIONS).sort()).toEqual([...TOOLS].sort());
		const document = fixtureDocument();
		for (const name of TOOLS) {
			const result = executeAgentTool(document, name, JSON.stringify(ARGS[name]));
			expect(result.resultJson, name).not.toContain("Unknown tool");
		}
	});

	it("are marked as writes exactly when they return a document", () => {
		const document = fixtureDocument();
		for (const name of TOOLS) {
			const result = executeAgentTool(document, name, JSON.stringify(ARGS[name]));
			if (!isMutatingTool(name)) expect(result.document, `${name} wrote`).toBeUndefined();
			else if (result.ok) expect(result.document, `${name} returned nothing`).toBeDefined();
		}
		expect(TOOLS.filter((n) => !isMutatingTool(n))).toEqual([
			"getCurrentDocument",
			"getTranscript",
			"getTranscriptWords",
			"getCursorTrack",
			"getEffect",
			"getCaptions",
			"getCaptionTranslationUnits",
		]);
	});

	it("take a malformed batch entry past the schema, so only that entry is refused", async () => {
		const args = { ranges: [{ startSec: 1, endSec: 2 }, { startSec: "oops" }] };
		const schema = TOOL_ARG_SCHEMAS.find(([name]) => name === "addTrims")?.[1];
		expect(schema?.safeParse(args).success).toBe(true);
		const result = await run("addTrims", args);
		expect(JSON.parse(result.resultJson)).toMatchObject({
			appliedCount: 1,
			refused: [{ index: 1 }],
		});
		expect(result.document?.timeline.trimRanges).toHaveLength(2);
	});
});

describe("what the descriptions say about zoom strength", () => {
	it("carries the real depth table and not the formula that never matched it", () => {
		// "depth 1–6 maps to 1.0×–3.5×" was `depth/2 + 0.5`, wrong at both ends of a
		// table running 1.25×–5.0×, and it told the model depth 3 was ~2.0× while
		// the pill on screen read 1.80×.
		for (const text of [TOOL_DESCRIPTIONS.addZoom, TOOL_DESCRIPTIONS.setZoom, SYSTEM_PROMPT]) {
			expect(text).not.toMatch(/1\.0×–3\.5×|1\.0x-3\.5x/);
		}
		expect(TOOL_DESCRIPTIONS.addZoom).toContain(ZOOM_DEPTH_LEGEND);
		expect(SYSTEM_PROMPT).toContain(ZOOM_DEPTH_LEGEND);
		// Derived, not retyped: editing the table must move the prompt with it.
		expect(ZOOM_DEPTH_LEGEND).toContain(`3=${ZOOM_DEPTH_SCALES[3].toFixed(2)}×`);
	});

	it("offers the blur as the way to hide a private detail, and says images are not here (#1180)", () => {
		expect(TOOL_DESCRIPTIONS.addAnnotation).toMatch(/'blur'.*email/);
		expect(TOOL_DESCRIPTIONS.addAnnotation).toMatch(/Image annotations are not available/);
		expect(SYSTEM_PROMPT).toMatch(/privacy blur/);
		for (const name of ["addZoom", "setZoom"]) {
			expect(TOOL_DESCRIPTIONS[name]).toMatch(/hideCursor/);
			expect(TOOL_DESCRIPTIONS[name]).toMatch(/customScale/);
		}
		expect(TOOL_DESCRIPTIONS.setAudio).toContain(`${AUDIO_FADE_MAX_MS} ms`);
	});

	it("tells the model a full-camera region needs a linked webcam", () => {
		expect(TOOL_DESCRIPTIONS.addLayoutChange).toMatch(/hasCameraTrack/);
		expect(SYSTEM_PROMPT).toMatch(/hasCameraTrack/);
	});

	it("tells every zoom and trim write where a zoom's moves are (#1028)", () => {
		for (const name of ["addZoom", "addZooms", "setZoom", "addTrim", "addTrims", "setTrim"]) {
			expect(TOOL_DESCRIPTIONS[name]).toContain("zoomOutUntilSec");
			expect(TOOL_DESCRIPTIONS[name]).toContain("cutTransitions");
		}
		expect(SYSTEM_PROMPT).toMatch(/zoomInFromSec.*untrimmed/);
	});
});

describe("the prompt when the user has turned project edits off", () => {
	it("tells the model to ask, and not to pretend", () => {
		const prompt = buildSystemPrompt({ editsAllowed: false });
		expect(prompt).toMatch(/PROJECT EDITS ARE CURRENTLY DISABLED/);
		expect(prompt).toMatch(/ask the user to confirm/i);
		expect(prompt).toMatch(/getCurrentDocument and getTranscript work as usual/);
		expect(prompt).toMatch(/Never state or imply that an edit was applied/i);
	});

	it("says nothing of the sort on a normal turn", () => {
		expect(buildSystemPrompt({ editsAllowed: true })).toBe(SYSTEM_PROMPT);
		expect(SYSTEM_PROMPT).not.toMatch(/PROJECT EDITS ARE CURRENTLY DISABLED/);
	});

	it("keeps the normal prompt as a prefix, so the editing rules still apply", () => {
		// The consent block CONSTRAINS the turn; it does not replace the tool
		// selection rules the model needs to describe the edit it is proposing.
		expect(buildSystemPrompt({ editsAllowed: false }).startsWith(SYSTEM_PROMPT)).toBe(true);
	});

	it("names the switch in the menu", () => {
		expect(buildSystemPrompt({ editsAllowed: false })).toContain(EDITS_SETTING);
	});
});

describe("the prompt for a caller that can export", () => {
	it("no longer gives exporting as the example of a missing tool", () => {
		expect(SYSTEM_PROMPT).toMatch(/deleting an asset\/recording, exporting\)/);
		const prompt = buildSystemPrompt({ editsAllowed: true, canExport: true });
		expect(prompt).not.toMatch(/exporting/);
		expect(prompt).toMatch(/deleting an asset\/recording\)/);
	});
});

describe("the tools when the user has turned project edits off", () => {
	it("refuse every write and keep reading", async () => {
		for (const name of TOOLS.filter((n) => isMutatingTool(n))) {
			const result = await run(name, ARGS[name], { editsAllowed: false });
			expect(result.ok, name).toBe(false);
			expect(result.document, name).toBeUndefined();
			expect(JSON.parse(result.resultJson).code, name).toBe("consent_required");
		}
		const read = await run("getCurrentDocument", {}, { editsAllowed: false });
		expect(JSON.parse(read.resultJson).primaryAssetId).toBe("asset_1");
	});
});

// A reader that is missing or throws must say "I could not look", never "there is none".

const SAMPLES = (() => {
	const out: Array<{ timeMs: number; cx: number; cy: number; interactionType: "move" | "click" }> =
		[];
	let drift = 0;
	let clicked = false;
	for (let timeMs = 0; timeMs <= 12_000; timeMs += 33) {
		const parked = timeMs >= 4000 && timeMs <= 5600;
		if (parked) {
			// The click lands on the FIRST parked sample, so it is inside the dwell
			// window the detector reports rather than a step before it.
			const isClick = !clicked;
			clicked = true;
			out.push({ timeMs, cx: 0.8, cy: 0.25, interactionType: isClick ? "click" : "move" });
		} else {
			drift = (drift + 0.05) % 1;
			out.push({ timeMs, cx: drift, cy: drift, interactionType: "move" });
		}
	}
	return out;
})();

const cursorTrack = async (runtime: ToolRuntime, args: unknown = {}) =>
	JSON.parse((await run("getCursorTrack", args, runtime)).resultJson);

describe("cursor telemetry reaches the model", () => {
	it("passes through what the injected reader returns", async () => {
		const payload = await cursorTrack({
			cursor: {
				read: async ({ assetId }) => ({ status: "ok", assetId, samples: SAMPLES }),
			},
		});

		expect(payload.available).toBe(true);
		expect(payload.sampleCount).toBe(SAMPLES.length);
		expect(payload.points.length).toBeGreaterThan(0);
		// The positions reaching the model are the recorded ones, not a centroid of
		// them: the click sample survives at its own coordinates.
		const click = payload.points.find((p: { kind?: string }) => p.kind === "click");
		expect(click).toBeTruthy();
		expect(click.cx).toBeCloseTo(0.8, 2);
		expect(click.cy).toBeCloseTo(0.25, 2);
	});

	it("says 'unavailable' when no reader is injected", async () => {
		const payload = await cursorTrack({});
		expect(payload.available).toBe(false);
		expect(payload.reason).toBe("unavailable");
	});

	it("says 'unavailable', not 'no-sidecar', when the reader throws", async () => {
		// The failure mode that would put the defect back with green tests: a
		// broken reader turning into an absence of data.
		const payload = await cursorTrack({
			cursor: {
				read: async () => {
					throw new Error("EACCES: permission denied");
				},
			},
		});
		expect(payload.reason).toBe("unavailable");
		expect(payload.note).toContain("EACCES");
	});

	it("passes 'no-sidecar' through as the asset's own fact", async () => {
		const payload = await cursorTrack({
			cursor: { read: async ({ assetId }) => ({ status: "no-sidecar", assetId }) },
		});
		expect(payload.reason).toBe("no-sidecar");
	});

	it("asks the reader for the asset the call names, resolving the default itself", async () => {
		const asked: string[] = [];
		const runtime = {
			cursor: {
				read: async ({ assetId }: { assetId: string }) => {
					asked.push(assetId);
					return { status: "no-sidecar" as const, assetId };
				},
			},
		};
		await cursorTrack(runtime);
		await cursorTrack(runtime, { assetId: "asset_1" });

		// Both resolve to the primary asset — the wrapper and the executor must
		// agree on which asset is being reported, or the answer describes one and
		// the payload names the other.
		expect(asked).toEqual(["asset_1", "asset_1"]);
	});

	it("never hands the reader a path the model chose", async () => {
		// The tool takes an assetId; the path comes from the document. A tool that
		// accepted a path would be an arbitrary JSON reader on the user's disk.
		const seen: Array<{ originalPath: string | null }> = [];
		const runtime = {
			cursor: {
				read: async (input: { assetId: string; originalPath: string | null }) => {
					seen.push({ originalPath: input.originalPath });
					return { status: "no-sidecar" as const, assetId: input.assetId };
				},
			},
		};
		// The extra `path` is the point of the test: the model is allowed to ask
		// for anything, and the tool must ignore what it did not declare.
		await cursorTrack(runtime, { assetId: "asset_1", path: "/etc/passwd" });

		expect(seen).toEqual([{ originalPath: fixtureDocument().assets[0].originalPath }]);
	});

	it("tells the model that blindness is not evidence", () => {
		// The executor's refusal is the mechanism; this sentence is what stops the
		// model converting it into a claim about the project, which is the half of
		// the defect no guard can reach.
		expect(SYSTEM_PROMPT).toMatch(/Blindness is not evidence/);
		expect(SYSTEM_PROMPT).toMatch(/hasCursorTelemetry/);
		expect(TOOL_DESCRIPTIONS.getCursorTrack).toMatch(/no-sidecar/);
		expect(TOOL_DESCRIPTIONS.getCursorTrack).toMatch(/unavailable/);
	});
});

describe("a zoom write is measured against the recorded track", () => {
	it("reads the track for a zoom, and not for a tool with no focus to answer for", async () => {
		const asked: string[] = [];
		const runtime = {
			cursor: {
				read: async ({ assetId }: { assetId: string }) => {
					asked.push(assetId);
					return { status: "ok" as const, assetId, samples: SAMPLES };
				},
			},
		};
		// The pointer sits at (0.8, 0.25) across this span while the call aims at
		// the opposite corner: the write still lands, and the difference is on the
		// page instead of nowhere.
		const payload = JSON.parse(
			(await run("addZoom", { startSec: 4, endSec: 5.6, focus: { cx: 0.1, cy: 0.9 } }, runtime))
				.resultJson,
		);
		expect(payload.cursorAnchor).toMatchObject({
			available: true,
			focus: { cx: 0.1, cy: 0.9 },
			cursor: { cx: 0.8, cy: 0.25 },
		});
		// No assetId is passed by a zoom write, so the wrapper resolves the primary
		// asset — the same resolution the executor then reports against.
		expect(asked).toEqual(["asset_1"]);

		// A trim has no focus and nothing to check: it must not pay for the read.
		await run("addTrim", { startSec: 1, endSec: 2 }, runtime);
		expect(asked).toEqual(["asset_1"]);
	});
});

describe("what the descriptions say about a zoom's focus", () => {
	it("offers the measurement without turning it into an instruction", () => {
		expect(TOOL_DESCRIPTIONS.addZoom).toMatch(/cursorAnchor/);
		expect(TOOL_DESCRIPTIONS.addZoom).toMatch(/measurement, not a correction/);
		// The absence rule, spelled out in the tool that will most often omit the
		// field: a runtime that could not read a track has said nothing about the
		// recording, and the prose is the only thing standing between that silence
		// and a model reporting it as a finding.
		expect(TOOL_DESCRIPTIONS.addZoom).toMatch(/never that the recording has none/);

		// …and NOT a rule about where to zoom. A description telling the model to
		// put its focus on the pointer would swap its reading of the recording for
		// a heuristic and cap it there — the same trade the tool layer refuses when
		// it hands over a track instead of a list of moments.
		expect(TOOL_DESCRIPTIONS.addZoom).not.toMatch(/focus (?:should|must|has to|needs to)/i);
		expect(SYSTEM_PROMPT).not.toMatch(/cursorAnchor/);
	});
});

describe("Don Recorder HTML effects", () => {
	it("stores an authored overlay through the agent write path", async () => {
		const effect = { id: "intro", startMs: 0, endMs: 2000, html: "<p>Intro</p>", animateMs: 0 };
		const result = await runDocumentTool(
			fixtureDocument(),
			"setHtmlEffects",
			{ effects: [effect] },
			true,
			{},
		);
		expect(result.document?.htmlEffects).toMatchObject([effect]);
	});
});

describe("an effect's code is checked off the main thread, before the executor reads it", () => {
	const LEVEL = { type: "number", name: "level", label: "Level", default: 1, min: 0, max: 2 };
	const effect = (code: string) => ({
		name: "Dim",
		description: "Dims the picture.",
		code,
		params: [LEVEL],
	});
	// The compositor's check takes a while (a Metal compile is 120 ms and more): a promise that
	// settles later, refusing `nope` and pricing the rest at 20 reads.
	const slowChecker = (asked: Array<{ code: string; params: unknown }>) => ({
		checkShaderEffect: async (
			code: string,
			params: ReadonlyArray<{ name: string; type: string }>,
		) => {
			asked.push({ code, params });
			await new Promise((resolve) => setTimeout(resolve, 5));
			return code.includes("nope")
				? { error: "error: no definition in scope for identifier: `nope`" }
				: { tier: "medium" as const, frameReads: 20, iterations: 20 };
		},
	});

	it("waits for the compositor's answer, accepting or refusing on it", async () => {
		const asked: Array<{ code: string; params: unknown }> = [];
		const runtime = slowChecker(asked);
		const accepted = await runDocumentTool(
			fixtureDocument(),
			"addEffect",
			{
				startSec: 1,
				endSec: 2,
				effect: effect("fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }"),
			},
			true,
			runtime,
		);
		expect(accepted.ok).toBe(true);
		const result = JSON.parse(accepted.resultJson);
		expect(result.validated).toBe(true);
		expect(result.cost).toMatchObject({ tier: "medium", frameReads: 20 });
		expect(asked[0].params).toEqual([{ name: "level", type: "number" }]);

		const refused = await runDocumentTool(
			fixtureDocument(),
			"addEffect",
			{ startSec: 1, endSec: 2, effect: effect("fn effect(uv: vec2<f32>) -> vec4<f32> { nope }") },
			true,
			runtime,
		);
		expect(refused.ok).toBe(false);
		expect(refused.resultJson).toContain("does not compile");
	});

	it("checks a new code against the definition's parameters when only the code changes", async () => {
		const asked: Array<{ code: string; params: unknown }> = [];
		const runtime = slowChecker(asked);
		const added = await runDocumentTool(
			fixtureDocument(),
			"addEffect",
			{
				startSec: 1,
				endSec: 2,
				effect: effect("fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }"),
			},
			true,
			runtime,
		);
		const { effectId } = JSON.parse(added.resultJson);
		const document = added.document as AxcutDocument;
		const code = "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv) * params.level; }";
		const changed = await runDocumentTool(
			document,
			"setEffectDefinition",
			{ effectId, code },
			true,
			runtime,
		);
		expect(changed.ok).toBe(true);
		expect(asked.at(-1)).toEqual({ code, params: [{ name: "level", type: "number" }] });
	});

	it("asks nothing when edits are off, or for a tool that compiles nothing", async () => {
		const asked: Array<{ code: string; params: unknown }> = [];
		const runtime = slowChecker(asked);
		await runDocumentTool(
			fixtureDocument(),
			"addEffect",
			{
				startSec: 1,
				endSec: 2,
				effect: effect("fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }"),
			},
			false,
			runtime,
		);
		await runDocumentTool(fixtureDocument(), "addTrim", { startSec: 1, endSec: 2 }, true, runtime);
		expect(asked).toEqual([]);
	});
});
