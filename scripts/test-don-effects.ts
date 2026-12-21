import assert from "node:assert/strict";
import { app, nativeImage } from "electron";
import { withHtmlEffects } from "../electron/ai-edition/effect-renderer";

app.on("window-all-closed", () => undefined);
app
	.whenReady()
	.then(async () => {
		const effect = {
			id: "test",
			width: 240,
			height: 160,
			startMs: 0,
			endMs: 200,
			fps: 10,
			html: "<div></div>",
			css: "div {width:120px;height:80px;background:red;animation:enter 100ms linear both} @keyframes enter{from{opacity:0}to{opacity:1}}",
			js: 'return localMs===0?html:html+"<span>Test</span>"',
		};
		const scene = {
			annotations: [],
			htmlEffects: [{ effect, h: 0.5, spans: [{ frame: 0 }, { frame: 1 }] }],
		};
		const json = await withHtmlEffects(JSON.stringify(scene));

		const frames = JSON.parse(json).annotations.map((a: { imagePath: string }) =>
			nativeImage.createFromPath(a.imagePath),
		);
		const { width, height } = frames[1].getSize();
		const pixel = (i: number, x: number, y: number) =>
			frames[i].crop({ x, y, width: 1, height: 1 }).toBitmap().toString("hex");
		console.log(
			"samples",
			frames[0].getSize(),
			pixel(0, 20, 20),
			pixel(1, 20, 20),
			pixel(1, width - 8, height - 8),
		);
		assert.equal(pixel(0, 20, 20), "00000000");
		assert.equal(pixel(1, 20, 20), "0000ffff");
		assert.equal(pixel(1, width - 8, height - 8), "00000000");
		assert.equal(json, await withHtmlEffects(JSON.stringify(scene)));
		// New surfaces can initially return an empty image under load. Alternate
		// opaque and empty frames at 25 ms intervals, including a visible first
		// frame. Check both edges so no offscreen marker leaks into the artwork.
		const colors = ["0000ffff", "ff0000ff", "00000000"];
		for (let pass = 0; pass < 4; pass++) {
			const layer = {
				...effect,
				width: 64 + pass,
				height: 48 + pass,
				fps: 40,
				html: "<div></div>",
				css: "div{width:100vw;height:100vh;background:red} .next{background:blue}",
				js: 'return [html, \'<div class="next"></div>\', ""][localMs/25%3]',
			};
			const spans = Array.from({ length: 8 }, (_, frame) => ({ frame }));
			const rendered = await withHtmlEffects(
				JSON.stringify({
					annotations: [],
					htmlEffects: [{ effect: layer, h: 0.5, spans }],
				}),
			);
			const annotations = JSON.parse(rendered).annotations;
			assert.equal(annotations.length, spans.length);
			for (const { frame } of spans) {
				const image = nativeImage.createFromPath(annotations[frame].imagePath);
				assert.deepEqual(image.getSize(), { width: layer.width, height: layer.height });
				const bytes = image.toBitmap();
				for (const offset of [0, (layer.height - 1) * layer.width * 4, bytes.length - 4]) {
					assert.equal(
						bytes.toString("hex", offset, offset + 4),
						colors[frame % 3],
						"surface " + pass + " frame " + frame + " pixel " + offset / 4,
					);
				}
			}
		}
		console.log("Verified 32 frames across 4 cold graphics surfaces.");
		app.quit();
	})
	.catch((e) => {
		console.error(e);
		app.exit(1);
	});
