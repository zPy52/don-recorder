import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, session } from "electron";
import {
	type HtmlEffect,
	htmlEffectsSchema,
	type planHtmlEffects,
	sampleTimes,
} from "../../src/lib/ai-edition/htmlEffects";
import { renderMarkup } from "./effect-script";

type Plan = ReturnType<typeof planHtmlEffects>[number];
let directory: Promise<string> | undefined;
function cacheDirectory() {
	if (!directory)
		directory = mkdtemp(path.join(app.getPath("temp"), "dawn-frames-")).then((dir) => {
			// The headless export command exits without delivering will-quit.
			process.once("exit", () => {
				try {
					rmSync(dir, { recursive: true, force: true });
				} catch {
					/* OS temp cleanup */
				}
			});
			return dir;
		});
	return directory;
}

// Sent as a function to a separate, transparent Chromium surface without a
// preload. Copy only presentation elements. No script, links or event handlers.
async function paint(html: string, css: string, time: number, sequence: number) {
	// Keep the effect's viewport exactly the authored size. Its selectors and
	// viewport units cannot address the extra row used to check presentation.
	const surface = document.querySelector("iframe")?.contentDocument;
	if (!surface?.body) throw new Error("Missing graphics surface");
	const markup = new DOMParser().parseFromString(html, "text/html");
	const allowed = new Set(
		"div span p ul ol li h1 h2 h3 h4 h5 h6 strong em b i small code pre section article aside header footer main br hr blockquote mark sup sub s u table tr td th tbody thead".split(
			" ",
		),
	);
	const copy = (node: Node, depth: number): Node => {
		if (node.nodeType === Node.TEXT_NODE) return surface.createTextNode(node.textContent ?? "");
		if (depth > 32 || !(node instanceof HTMLElement) || !allowed.has(node.localName))
			return surface.createTextNode("");
		const el = surface.createElement(node.localName);
		for (const attr of node.attributes) {
			if (["class", "style", "id", "dir"].includes(attr.name) || attr.name.startsWith("data-"))
				el.setAttribute(attr.name, attr.value);
		}
		for (const child of node.childNodes) el.appendChild(copy(child, depth + 1));
		return el;
	};
	const style = surface.createElement("style");
	style.textContent =
		"html,body{margin:0;overflow:hidden;background:transparent}body{font-family:system-ui;color:white}*{box-sizing:border-box}" +
		css;
	surface.head.querySelector("style")?.remove();
	surface.head.append(style);
	surface.body.replaceChildren(...Array.from(markup.body.childNodes, (n) => copy(n, 0)));
	await surface.fonts.ready;
	for (const animation of surface.getAnimations()) {
		animation.pause();
		animation.currentTime = time;
	}
	// requestAnimationFrame runs before pixels are presented. Stamp each update
	// outside the artwork, so a delayed first paint or repeated old frame can
	// never become an overlay. Ten bits cover 10 seconds at 60 fps plus a hold.
	const stamp = document.querySelector("canvas")?.getContext("2d");
	if (!stamp) throw new Error("Missing graphics frame counter");
	for (let bit = 0; bit < 10; bit++) {
		stamp.fillStyle = sequence & (1 << bit) ? "white" : "black";
		stamp.fillRect(bit * 3, 0, 3, 4);
	}
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
	);
	return window.devicePixelRatio;
}

async function capturePresentedFrame(
	win: BrowserWindow,
	effect: HtmlEffect,
	sequence: number,
	scale: number,
) {
	const deadline = Date.now() + 5000;
	const { width, height } = effect;
	while (Date.now() < deadline) {
		const image = await win.webContents.capturePage(undefined, { stayHidden: true });
		if (!image.isEmpty()) {
			// Read the counter in device pixels. Cropping before downsampling
			// keeps the counter out of the picture, even on a Retina display.
			const marker = image
				.crop({
					x: 0,
					y: Math.floor((height + 4) * scale),
					width: Math.ceil(30 * scale),
					height: 1,
				})
				.toBitmap();
			let frame = 0;
			for (let bit = 0; bit < 10; bit++) {
				const i = Math.floor((3 * bit + 1.5) * scale) * 4;
				if (marker[i + 3] !== 255) {
					frame = -1;
					break;
				}
				if (marker[i] > 127) frame |= 1 << bit;
			}
			if (frame === sequence) {
				// Only include full pixels. Chromium rounds its outer surface up
				// at fractional display scales, adding a partially covered edge.
				const artwork = image.crop({
					x: 0,
					y: 0,
					width: Math.floor(width * scale),
					height: Math.floor(height * scale),
				});
				return scale === 1 ? artwork : artwork.resize({ width, height });
			}
		}
		await new Promise((resolve) => setTimeout(resolve, 16));
	}
	throw new Error(effect.id + ": timed out presenting HTML frame " + sequence);
}

async function renderFrames(effect: HtmlEffect, key: string) {
	const dir = await cacheDirectory();
	const partition = session.fromPartition("dawn-effects");
	partition.setPermissionCheckHandler(() => false);
	partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	partition.webRequest.onBeforeRequest((details, callback) =>
		callback({ cancel: !details.url.startsWith("data:") }),
	);
	const win = new BrowserWindow({
		width: effect.width,
		height: effect.height + 8,
		useContentSize: true,
		show: false,
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		enableLargerThanScreen: true,
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			session: partition,
			offscreen: true,
			backgroundThrottling: false,
			webSecurity: true,
		},
	});
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	win.webContents.on("will-navigate", (e) => e.preventDefault());
	const files: string[] = [];
	const timeout = setTimeout(() => {
		if (!win.isDestroyed()) win.destroy();
	}, 90000);
	try {
		const shell = [
			"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; frame-src about:; base-uri 'none'; form-action 'none'\">",
			'<body style="margin:0;overflow:hidden;background:transparent">',
			'<iframe sandbox="allow-same-origin" style="border:0;display:block" width="' +
				effect.width +
				'" height="' +
				effect.height +
				'"></iframe>',
			'<canvas width="30" height="4" style="display:block;margin-top:2px"></canvas></body>',
		].join("");
		await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(shell));
		for (const ms of sampleTimes(effect)) {
			const markup = await renderMarkup(effect, ms);
			const sequence = files.length + 1;
			const args = [markup, effect.css ?? "", ms, sequence];
			const scale: number = await win.webContents.executeJavaScript(
				"(" + paint.toString() + ")(..." + JSON.stringify(args) + ")",
			);
			const pixels = await capturePresentedFrame(win, effect, sequence, scale);
			const file = path.join(dir, key + "-" + files.length + ".png");
			await writeFile(file, pixels.toPNG());
			files.push(file);
		}
		return files;
	} finally {
		clearTimeout(timeout);
		if (!win.isDestroyed()) win.destroy();
	}
}

const cache = new Map<string, Promise<string[]>>();
let queue = Promise.resolve();
async function frames(effect: HtmlEffect) {
	// Position, ID and absolute start time never enter the frame VM. Moving a
	// graphic or shifting it along the ruler can reuse the same pixels.
	const { width, height, fps, animateMs, html, css, js } = effect;
	const key = createHash("sha256")
		.update(
			JSON.stringify({
				width,
				height,
				fps,
				animateMs,
				html,
				css,
				js,
				duration: effect.endMs - effect.startMs,
			}),
		)
		.digest("hex");
	let result = cache.get(key);
	if (!result) {
		result = queue.then(() => renderFrames(effect, key));
		cache.set(key, result);
		queue = result.then(
			() => undefined,
			() => {
				cache.delete(key);
			},
		);
	}
	return { key, files: await result };
}

/** Expand to frame-space image annotations before either preview or export. */
export async function withHtmlEffects(json: string) {
	if (!json.includes('"htmlEffects"')) return json;
	const scene = JSON.parse(json);
	const plans: Plan[] = scene.htmlEffects;
	if (!plans?.length) return json;
	const effects = htmlEffectsSchema.parse(plans.map((p) => p.effect));
	for (const [index, effect] of effects.entries()) {
		const { spans, h } = plans[index];
		if (!spans.length) continue;
		const { key, files } = await frames(effect);
		for (const { frame, ...span } of spans) {
			scene.annotations.push({
				...span,
				id: "dawn-html-" + key + "-" + frame,
				kind: "image",
				space: "frame",
				imagePath: files[frame],
				x: effect.x,
				y: effect.y,
				w: effect.w,
				h,
				zIndex: effect.zIndex,
			});
		}
	}
	delete scene.htmlEffects;
	return JSON.stringify(scene);
}
