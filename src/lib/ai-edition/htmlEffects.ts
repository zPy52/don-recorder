import { z } from "zod";
import type { AxcutClip } from "./schema";
import { projectRegionsToSource } from "./timeline/timelineMap";

const fraction = z.number().min(0).max(1);
export const htmlEffectSchema = z
	.object({
		id: z.string().min(1).max(120),
		startMs: z.number().nonnegative(),
		endMs: z.number().positive(),
		html: z.string().max(64000),
		css: z.string().max(64000).optional(),
		// A pure JS function body returning HTML, evaluated in QuickJS.
		js: z.string().max(32000).optional(),
		x: fraction.default(0),
		y: fraction.default(0),
		w: fraction.positive().default(1),
		width: z.number().int().min(32).max(1920).default(960),
		height: z.number().int().min(32).max(1920).default(540),
		fps: z.number().int().min(1).max(60).default(30),
		animateMs: z.number().min(0).max(10000).optional(),
		zIndex: z.number().int().min(0).max(100000).default(100),
	})
	.strict()
	.refine((e) => e.endMs > e.startMs, "endMs must follow startMs");
export type HtmlEffect = z.infer<typeof htmlEffectSchema>;

export function sampleTimes(effect: HtmlEffect) {
	const duration = effect.endMs - effect.startMs;
	// A long effect holds its last frame. Bound the allocation before checking the pixel budget.
	const animated = effect.js || /@(?:-webkit-)?keyframes/i.test(effect.css ?? "");
	const animation = Math.min(effect.animateMs ?? (animated ? 10000 : 0), duration, 10000);
	const count = Math.max(1, Math.ceil((animation * effect.fps) / 1000));
	const times = Array.from({ length: count }, (_, i) => (i * 1000) / effect.fps);
	if (animation < duration && animation > 0) times.push(animation);
	return times;
}
export const htmlEffectsSchema = z
	.array(htmlEffectSchema)
	.max(32)
	.superRefine((effects, ctx) => {
		let pixels = 0;
		let frames = 0;
		const ids = new Set<string>();
		for (const e of effects) {
			if (ids.has(e.id))
				ctx.addIssue({ code: "custom", message: "Duplicate HTML effect ID " + e.id });
			ids.add(e.id);
			const length = sampleTimes(e).length;
			frames += length;
			pixels += e.width * e.height * length;
		}
		if (pixels > 200_000_000 || frames > 1200)
			ctx.addIssue({
				code: "custom",
				message: "HTML frame budget exceeded. Reduce animateMs, fps or dimensions.",
			});
	});

// These intervals use the same raw ruler as cuts. A trim removes samples without
// restarting the effect, even when the remaining footage is split across clips.
export function planHtmlEffects(
	effects: HtmlEffect[],
	visible: AxcutClip[],
	clips: AxcutClip[],
	output: { width: number; height: number },
	/** Moves the projected samples onto the clips the compositor plays (`resolveNativeClips`). */
	place: <T extends { startMs: number; endMs: number; clipIndex?: number }>(spans: T[]) => T[] = (
		spans,
	) => spans,
) {
	return effects.map((effect) => {
		const times = sampleTimes(effect);
		const samples = times.map((ms, frame) => ({
			id: effect.id,
			frame,
			startMs: effect.startMs + ms,
			endMs: times[frame + 1] === undefined ? effect.endMs : effect.startMs + times[frame + 1],
		}));
		const spans = place(projectRegionsToSource(samples, visible, clips, () => effect.id)).map(
			(s) => ({
				frame: s.frame,
				startSec: s.startMs / 1000,
				endSec: s.endMs / 1000,
				clipIndex: s.clipIndex,
				...(s.underTrim ? { underTrim: true } : {}),
			}),
		);
		return {
			effect,
			spans,
			h: (effect.w * output.width * effect.height) / (output.height * effect.width),
		};
	});
}
