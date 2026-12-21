import { getQuickJS } from "quickjs-emscripten";
import type { HtmlEffect } from "../../src/lib/ai-edition/htmlEffects";

/** One fresh heap per frame. Never evaluate project code in Node or the editor. */
export async function renderMarkup(effect: HtmlEffect, localMs: number) {
	if (!effect.js) return effect.html;
	const engine = await getQuickJS();
	const vm = engine.newContext();
	try {
		vm.runtime.setMemoryLimit(12 * 1024 * 1024);
		vm.runtime.setMaxStackSize(256 * 1024);
		const deadline = Date.now() + 75;
		vm.runtime.setInterruptHandler(() => Date.now() > deadline);
		const params = {
			localMs,
			localSeconds: localMs / 1000,
			progress: localMs / (effect.endMs - effect.startMs),
			html: effect.html,
			width: effect.width,
			height: effect.height,
		};
		const result = vm.evalCode(
			'"use strict"; globalThis.Date=undefined; Math.random=undefined; (({localMs,localSeconds,progress,html,width,height})=>{\n' +
				effect.js +
				"\n})(" +
				JSON.stringify(params) +
				")",
		);
		if (result.error) {
			// Do not serialize arbitrary thrown objects or invoke their user-defined getters.
			result.error.dispose();
			throw new Error(effect.id + ": script failed or exceeded its time or memory limit");
		}
		try {
			if (vm.typeof(result.value) !== "string")
				throw new Error(effect.id + " must return an HTML string");
			const markup = vm.getString(result.value);
			if (markup.length > 128000) throw new Error("Effect HTML is too large");
			return markup;
		} finally {
			result.value.dispose();
		}
	} finally {
		vm.dispose();
	}
}
