// @vitest-environment node
import { describe, expect, it } from "vitest";
import { htmlEffectSchema } from "../../src/lib/ai-edition/htmlEffects";
import { renderMarkup } from "./effect-script";

const effect = htmlEffectSchema.parse({ id: "test", html: "Hello", startMs: 2000, endMs: 3000 });

describe("Effect script isolation", () => {
	it("provides local frame timing with a fresh heap and no host globals", async () => {
		const js =
			"globalThis.i=(globalThis.i||0)+1; return [html, localMs,localSeconds, progress, width,height,i,typeof process,typeof require,typeof fetch,typeof document,typeof Date].join(' ')";
		for (let i = 0; i < 2; i++)
			expect(await renderMarkup({ ...effect, js }, 250)).toBe(
				"Hello 250 0.25 0.25 960 540 1 undefined undefined undefined undefined undefined",
			);
	});
	it("bounds busy scripts, rejects non-string returns and renders the next frame", async () => {
		await expect(renderMarkup({ ...effect, js: "while(true){}" }, 0)).rejects.toThrow(/limit/);
		await expect(renderMarkup({ ...effect, js: "return 9" }, 0)).rejects.toThrow(/string/);
		expect(await renderMarkup({ ...effect, js: "return html" }, 0)).toBe("Hello");
	});
});
