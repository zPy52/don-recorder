import { describe, expect, it } from "vitest";
import { sampleLayoutRegionsAt } from "./document/layout";
import { htmlEffectSchema, htmlEffectsSchema, planHtmlEffects, sampleTimes } from "./htmlEffects";
import type { AxcutClip } from "./schema";

const effect = htmlEffectSchema.parse({
	id: "test",
	html: "<b>Hello</b>",
	startMs: 1000,
	endMs: 4000,
	animateMs: 600,
	fps: 10,
});
describe("Agent HTML overlays", () => {
	it("holds the last animated frame and bounds long or still effects", () => {
		expect(sampleTimes(effect)).toEqual([0, 100, 200, 300, 400, 500, 600]);
		expect(sampleTimes({ ...effect, animateMs: 0 })).toEqual([0]);
		expect(sampleTimes({ ...effect, animateMs: undefined })).toEqual([0]);
		expect(
			sampleTimes({ ...effect, endMs: 1e28, js: "return html", animateMs: undefined }),
		).toHaveLength(101);
		expect(htmlEffectsSchema.safeParse([effect, effect]).success).toBe(false);
		expect(
			htmlEffectsSchema.safeParse([
				{ ...effect, width: 1920, height: 1080, fps: 60, animateMs: 2000 },
			]).success,
		).toBe(false);
		expect(htmlEffectsSchema.safeParse([{ ...effect, endMs: 999 }]).success).toBe(false);
	});
	it("projects sample time onto clip source footage, preserving the hold", () => {
		const clip: AxcutClip = {
			id: "a",
			assetId: "source",
			sourceStartSec: 20,
			sourceEndSec: 25,
			timelineStartSec: 0,
			timelineEndSec: 5,
			origin: "agent",
			wordRefs: [],
			reason: "sample",
		};
		const [plan] = planHtmlEffects([effect], [clip], [clip], { width: 1280, height: 720 });
		expect(plan.h).toBe(1);
		expect(plan.spans[0]).toMatchObject({ frame: 0, startSec: 21, endSec: 21.1 });
		expect(plan.spans.at(-1)).toMatchObject({ frame: 6, startSec: 21.6, endSec: 24 });
	});
	it("samples timestamped corner changes and cut transitions", () => {
		const regions = [
			{ id: "a", startMs: 0, endMs: 1500, preset: "picture-in-picture", anchor: "bottom-right" },
			{
				id: "b",
				startMs: 1500,
				endMs: 3000,
				preset: "picture-in-picture",
				anchor: "top-left",
				transitionMs: 400,
			},
			{ id: "c", startMs: 3000, endMs: 4000, preset: "camera-only", transitionMs: 0 },
		] as const;
		expect(sampleLayoutRegionsAt([...regions], 1.7, "no-webcam")).toMatchObject({
			anchor: "top-left",
			fromAnchor: "bottom-right",
			progress: 0.5,
		});
		expect(sampleLayoutRegionsAt([...regions], 3, "no-webcam")).toMatchObject({
			preset: "camera-only",
			progress: 1,
		});
	});
});
