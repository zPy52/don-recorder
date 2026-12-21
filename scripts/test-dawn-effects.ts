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
		app.quit();
	})
	.catch((e) => {
		console.error(e);
		app.exit(1);
	});
