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
async function paint(html: string, css: string, time: number) {
	const markup = new DOMParser().parseFromString(html, "text/html");
	const allowed = new Set(
		"div span p ul ol li h1 h2 h3 h4 h5 h6 strong em b i small code pre section article aside header footer main br hr blockquote mark sup sub s u table tr td th tbody thead".split(
			" ",
		),
	);
	const copy = (node: Node, depth: number): Node => {
		if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? "");
		if (depth > 32 || !(node instanceof HTMLElement) || !allowed.has(node.localName))
			return document.createTextNode("");
		const el = document.createElement(node.localName);
		for (const attr of node.attributes) {
			if (["class", "style", "id", "dir"].includes(attr.name) || attr.name.startsWith("data-"))
				el.setAttribute(attr.name, attr.value);
		}
		for (const child of node.childNodes) el.appendChild(copy(child, depth + 1));
		return el;
	};
	const style = document.createElement("style");
	style.textContent =
		"html,body{margin:0;overflow:hidden;background:transparent}body{font-family:system-ui;color:white}*{box-sizing:border-box}" +
		css;
	document.head.querySelector("style")?.remove();
	document.head.append(style);
	document.body.replaceChildren(...Array.from(markup.body.childNodes, (n) => copy(n, 0)));
	await document.fonts.ready;
	for (const animation of document.getAnimations()) {
		animation.pause();
		animation.currentTime = time;
	}
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
	);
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
		height: effect.height,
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
		const shell =
			"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><body></body>";
		await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(shell));
		for (const ms of sampleTimes(effect)) {
			const markup = await renderMarkup(effect, ms);
			const args = [markup, effect.css ?? "", ms];
			await win.webContents.executeJavaScript(
				"(" + paint.toString() + ")(..." + JSON.stringify(args) + ")",
			);
			const image = await win.webContents.capturePage(undefined, { stayHidden: true });
			if (image.isEmpty()) throw new Error("Empty effect frame for " + effect.id);
			const file = path.join(dir, key + "-" + files.length + ".png");
			// Normalize Retina captures to the authored CSS resolution.
			const pixels =
				image.getSize().width === effect.width
					? image
					: image.resize({ width: effect.width, height: effect.height });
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
