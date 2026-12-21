// Drive the built Electron UI against isolated projects. No camera or desktop recording.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";

const userData = await mkdtemp(path.join(tmpdir(), "don-workspace-"));
const dir = path.resolve(process.argv[2] ?? "release/don-demo");
const demo = JSON.parse(await readFile(path.join(dir, "edit.json"), "utf8"));
const file = (id) => path.join(userData, "projects", id, "edit.json");
for (const id of ["second", "first"]) {
	const doc = structuredClone(demo);
	doc.project.id = id;
	doc.project.title = id + " take";
	doc.project.updatedAt = new Date().toISOString();
	if (id === "second") {
		doc.htmlEffects = [];
		doc.project.updatedAt = "2020-01-01T00:00:00.000Z";
	}
	await mkdir(path.dirname(file(id)), { recursive: true });
	await writeFile(file(id), JSON.stringify(doc));
}
const env = { ...process.env, OPENSCREEN_DISABLE_CONTENT_PROTECTION: "1", DO_NOT_TRACK: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const packagedApp = process.env.DON_TEST_APP;
const entry = packagedApp ? [] : ["."];
const launch = () =>
	electron.launch({
		...(packagedApp ? { executablePath: path.resolve(packagedApp) } : {}),
		args: [
			"--disable-backgrounding-occluded-windows",
			"--disable-renderer-backgrounding",
			"--disable-background-timer-throttling",
			"--user-data-dir=" + userData,
			...entry,
		],
		env,
		timeout: 60000,
	});
let app = await launch();

async function waitForWindow(type) {
	const window = () => app.windows().find((p) => p.url().includes("windowType=" + type));
	const end = Date.now() + 25000;
	while (!window() && Date.now() < end) await new Promise((r) => setTimeout(r, 150));
	assert.ok(window(), "Missing " + type + " in " + app.windows().map((w) => w.url()));
	return window();
}
// Use Electron's own surface capture. CDP screenshots can stall while the
// native video layer is presenting or the desktop is on another Space.
async function snapshot(page, name) {
	const window = await app.browserWindow(page);
	try {
		const png = await window.evaluate(async (win) =>
			(await win.webContents.capturePage(undefined, { stayHidden: true }))
				.toPNG()
				.toString("base64"),
		);
		assert(png.length, "Empty screenshot for " + name);
		await writeFile(path.join(dir, name + ".png"), Buffer.from(png, "base64"));
	} finally {
		await window.dispose();
	}
}

async function waitForSavedEdit(id, check) {
	const end = Date.now() + 10000;
	while (Date.now() < end) {
		const doc = JSON.parse(await readFile(file(id), "utf8"));
		if (check(doc)) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("Missing saved edit for " + id + " " + check.toString());
}

try {
	assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), await realpath(userData));
	const hud = await waitForWindow("hud-overlay");
	await hud.getByTestId("launch-open-studio-button").waitFor();
	const language = hud.getByText("Keep current language");
	if (await language.isVisible()) await language.click();
	await snapshot(hud, "hud");
	// Synthetic takes contain no speech. Avoid downloading an entire speech model
	// into a disposable profile for every test run.
	await app.context().addInitScript(() => {
		if (location.protocol === "file:") {
			localStorage.setItem(
				"openscreen_user_preferences",
				JSON.stringify({ autoTranscribe: false }),
			);
		}
	});
	await hud.evaluate(() => window.electronAPI.switchToEditor());
	const editor = await waitForWindow("editor");
	editor.setDefaultTimeout(30000);
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) win.webContents.setBackgroundThrottling(false);
	});
	editor.on("console", (msg) => {
		if (msg.type() === "error") console.error("editor", msg.text().slice(0, 240));
	});
	editor.on("pageerror", (error) => console.error(error));
	const library = editor.getByRole("complementary", { name: "Recording library" });
	await library.waitFor({ timeout: 30000 });
	const brand = editor.getByRole("button", { name: "Don Recorder", exact: true });
	await brand.waitFor();
	assert.equal(await brand.textContent(), "Don Recorder");
	await brand.locator("img").evaluate((image) => image.decode());
	await library.getByRole("button", { name: /second take/ }).waitFor();
	assert(!hud.isClosed());
	await library.locator("[aria-current=true]").filter({ hasText: "0:04.5" }).waitFor();
	console.log("library ready");
	await editor.waitForTimeout(3500);
	await snapshot(editor, "workspace");
	const switchTo = async (name) => {
		await library.locator("nav").getByRole("button", { name }).click();
		await library.locator("[aria-current=true]").filter({ hasText: name }).waitFor();
	};
	const editNumber = async (name, value) => {
		const input = editor.getByRole("spinbutton", { name, exact: true });
		await input.fill(String(value), { timeout: 10000 });
		await input.press("Enter");
	};
	const firstInput = Date.now();
	await editor.locator('[data-region-id="focus"]').click({ timeout: 60000 });
	console.log("zoom inspector opened in", Date.now() - firstInput, "ms");
	await editNumber("Ease in (ms)", 420);
	await waitForSavedEdit("first", (doc) => doc.zoomRanges[0].motion.inMs === 420);
	await editNumber("Motion blur (%)", 29);
	await waitForSavedEdit("first", (doc) => doc.zoomRanges[0].motion.blur === 0.29);
	await snapshot(editor, "zoom");
	await editor
		.getByTestId("layout-lane")
		.getByRole("button", { name: /Picture in picture/ })
		.first()
		.click({ timeout: 10000 });
	await editNumber("Transition (ms)", 320);
	await waitForSavedEdit("first", (doc) => doc.layoutRegions[1].transitionMs === 320);
	await editor.getByRole("button", { name: "Camera bottom-left" }).click({ timeout: 10000 });
	await waitForSavedEdit(
		"first",
		(doc) =>
			doc.layoutRegions[1].anchor === "bottom-left" && doc.layoutRegions[1].transitionMs === 320,
	);
	console.log("zoom and camera controls saved");
	const ruler = editor.locator('[class*="tlRulerRow_"] > div');
	const bounds = await ruler.boundingBox();
	assert(bounds);
	await editor.mouse.click(bounds.x + bounds.width * 0.3, bounds.y + 7);
	const atPosition = async (percent) => {
		await editor.waitForFunction(
			(pct) => {
				const head = document.querySelector('[class*="tlPlayhead_"]');
				return head && Math.abs(Number.parseFloat(head.style.left) - pct) < 1;
			},
			percent,
			{ timeout: 10000, polling: 120 },
		);
	};
	await atPosition(30);
	await editor.waitForTimeout(1000);
	await snapshot(editor, "shot");
	const graphic = editor.locator('[data-track-kind="html"] [data-region-id="agenda"]');
	await graphic.click();
	await editNumber("X (%)", 6);
	await waitForSavedEdit("first", (doc) => doc.htmlEffects[0].x === 0.06);
	await editor.getByRole("button", { name: "Edit code" }).click();
	const markup = editor.getByRole("textbox", { name: "HTML source" });
	assert((await markup.inputValue()).includes("Record a take"));
	await editor.getByRole("button", { name: "CSS", exact: true }).click();
	const css = editor.getByRole("textbox", { name: "CSS source" });
	await css.fill((await css.inputValue()) + "\nli{font-weight:650}");
	await editor.getByRole("button", { name: "JavaScript", exact: true }).click();
	const script = editor.getByRole("textbox", { name: "JavaScript source" });
	assert((await script.inputValue()).includes("localMs"));
	await snapshot(editor, "code");
	await editor.getByRole("button", { name: "Apply code" }).click();
	await waitForSavedEdit(
		"first",
		(doc) => doc.htmlEffects[0].css.endsWith("650}") && doc.htmlEffects[0].js.includes("localMs"),
	);
	await editor.getByRole("button", { name: "Remove graphic" }).click();
	await waitForSavedEdit("first", (doc) => doc.htmlEffects.length === 0);
	await editor.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
	await waitForSavedEdit("first", (doc) => doc.htmlEffects[0]?.x === 0.06);
	await graphic.waitFor();
	console.log("graphic position, code tabs, removal and undo");
	// Exercise the button, save barrier and main-process copy without opening a native
	// dialog or a Finder window on the developer's desktop.
	const backupRoot = path.join(userData, "backups");
	await mkdir(backupRoot);
	await app.evaluate(({ dialog, shell }, destination) => {
		const open = dialog.showOpenDialog;
		const reveal = shell.showItemInFolder;
		dialog.showOpenDialog = async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [destination] };
		};
		shell.showItemInFolder = (target) => {
			shell.showItemInFolder = reveal;
			globalThis.lastPortableCopy = target;
		};
	}, backupRoot);
	await library.getByRole("button", { name: "Save a portable copy with media" }).click();
	await editor
		.getByText("Saved a copy with media", { exact: true })
		.first()
		.waitFor({ timeout: 15000 });
	const archive = await app.evaluate(() => globalThis.lastPortableCopy);
	assert.equal(path.dirname(path.dirname(archive)), backupRoot);
	const packed = JSON.parse(await readFile(archive, "utf8"));
	assert.equal(packed.zoomRanges[0].motion.blur, 0.29);
	assert.equal(packed.htmlEffects[0].x, 0.06);
	for (const name of [packed.assets[0].originalPath, packed.assets[0].cameraTrack.sourcePath]) {
		assert(name.startsWith("./media/"));
		assert((await readFile(path.join(path.dirname(archive), name))).length > 0);
	}
	console.log("portable copy saved the latest edits and both video files");
	const movie = path.join(userData, "background.mp4");
	await app.evaluate(({ dialog }, target) => {
		const save = dialog.showSaveDialog;
		dialog.showSaveDialog = async () => {
			dialog.showSaveDialog = save;
			return { canceled: false, filePath: target };
		};
	}, movie);
	await editor.getByRole("button", { name: "Export", exact: true }).click();
	await editor.getByRole("button", { name: "Export MP4", exact: true }).click();
	await editor.getByRole("button", { name: "Continue editing" }).click();
	const running = editor.getByRole("button", { name: "Show export for first take" });
	await running.waitFor();
	await switchTo(/second take/);
	await atPosition(0);
	await running.waitFor({ state: "detached", timeout: 120000 });
	await editor.getByText("Video exported", { exact: true }).first().waitFor({ timeout: 5000 });
	// The edited take has the warm camera tile on the left. The other take
	// has it on the right, so a redirected export would fail this pixel check.
	const { stdout: pixels } = await promisify(execFile)(
		"ffmpeg",
		[
			"-v",
			"error",
			"-ss",
			"1.5",
			"-i",
			movie,
			"-frames:v",
			"1",
			"-vf",
			"scale=160:90",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		],
		{ encoding: "buffer" },
	);
	assert.equal(pixels.length, 160 * 90 * 3);
	const orange = (start) => {
		let count = 0;
		for (let y = 65; y < 90; y++)
			for (let x = start; x < start + 25; x++) {
				const index = (y * 160 + x) * 3;
				if (pixels[index] > 200 && pixels[index + 1] > 105 && pixels[index + 2] < 165) count++;
			}
		return count;
	};
	assert(orange(0) > orange(135) + 40, "Export switched to a different project");
	console.log("background export kept the first camera layout after switching takes");
	await library.getByRole("button", { name: "Return to first take" }).click();
	await library.locator("[aria-current=true]").filter({ hasText: "first take" }).waitFor();
	await atPosition(30);
	// Undoing removal before the switch left one Redo item on the first take.
	await editor.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
	await waitForSavedEdit("first", (doc) => doc.htmlEffects.length === 0);
	await editor.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
	await waitForSavedEdit("first", (doc) => doc.htmlEffects[0]?.x === 0.06);
	console.log("undo and redo restored on return to the first project");
	await switchTo(/second take/);
	await atPosition(0);
	console.log("switched and restored separate playheads");
	const { stdout: activePath } = await promisify(execFile)(
		app.process().spawnfile,
		[...entry, "--user-data-dir=" + userData, "projects", "--active"],
		{ env, timeout: 30000 },
	);
	assert.equal(await realpath(activePath.trim()), await realpath(file("second")));
	console.log("CLI found the active editor project");
	const current = JSON.parse(await readFile(file("second"), "utf8"));
	current.project.title = "Agent revision";
	current.htmlEffects = [{ id: "agent-card", startMs: 200, endMs: 1200, html: "<b>Revised</b>" }];
	await writeFile(file("second") + ".tmp", JSON.stringify(current));
	await rename(file("second") + ".tmp", file("second"));
	await library.getByText("Agent revision").waitFor({ timeout: 10000 });
	const agentGraphic = editor.locator('[data-track-kind="html"] [data-region-id="agent-card"]');
	await agentGraphic.waitFor({ timeout: 10000 });
	console.log("agent update");
	await writeFile(file("second"), "{");
	await library.getByRole("alert").waitFor({ timeout: 10000 });
	await writeFile(file("second"), JSON.stringify(current));
	await library.getByRole("alert").waitFor({ state: "hidden", timeout: 10000 });
	console.log("parse recovery");
	await editor.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
	await editor.waitForTimeout(1800);
	await agentGraphic.waitFor({ state: "detached" });
	assert.equal(JSON.parse(await readFile(file("second"), "utf8")).project.title, "second take");
	assert.equal(JSON.parse(await readFile(file("first"), "utf8")).project.title, "first take");
	if (process.platform === "darwin") {
		console.log("opening area");
		await hud.evaluate(() => window.electronAPI.openArea());
		const picker = await waitForWindow("area-picker");
		await picker.getByRole("button", { name: /Use area/ }).waitFor();
		await picker.getByRole("button", { name: "Entire screen" }).click();
		await picker.mouse.move(90, 110);
		await picker.mouse.down();
		await picker.mouse.move(690, 460, { steps: 10 });
		await picker.mouse.up();
		await picker.getByText("600 × 350").waitFor({ timeout: 5000 });
		await picker.getByText("600 × 350").click();
		await picker.getByRole("spinbutton", { name: "X", exact: true }).fill("94");
		await picker.getByRole("spinbutton", { name: "Width" }).fill("602");
		await picker.getByRole("button", { name: "Apply" }).click();
		await picker.getByText("602 × 350").waitFor();
		await picker.getByRole("button", { name: /Use area/ }).click();
		const selection = await hud.evaluate(() => window.electronAPI.getSelectedSource());
		assert.equal(selection.name, "Area 602 × 350");
	}
	console.log("Testing effect dialog and recording handoff.");
	const effects = editor.getByRole("button", { name: /HTML effects/ });
	await effects.click();
	await editor.getByRole("button", { name: "List at playhead" }).click();
	const draft = editor.getByRole("textbox", { name: "HTML effect definitions" });
	assert.equal(JSON.parse(await draft.inputValue()).length, 1);
	await snapshot(editor, "effects");
	// Feed two synthetic finished takes through the real HUD IPC while a draft is open.
	const queueTake = (source, id) =>
		hud.evaluate(
			async ({ source, id }) => {
				await window.electronAPI.setCurrentRecordingSession({
					screenVideoPath: source,
					screenDurationMs: 5000,
					createdAt: id,
					cursorCaptureMode: "editable-overlay",
				});
				await window.electronAPI.switchToEditor(true);
			},
			{ source, id },
		);
	for (const i of [1, 2]) await queueTake(demo.assets[0].originalPath, Date.now() + i);
	await editor.waitForTimeout(600);
	assert(await draft.isVisible());
	await editor.getByRole("button", { name: "Apply effects" }).click();
	await draft.waitFor({ state: "hidden" });
	await library.locator("nav button").nth(3).waitFor({ timeout: 30000 });
	await editor.waitForTimeout(1800);
	const summaries = await editor.evaluate(() => window.electronAPI.getCurrentRecordingSession());
	assert.equal(summaries.success, false);
	const active = await library.locator("[aria-current=true]").innerText();
	assert.match(active, /Recording/);
	assert.equal(JSON.parse(await readFile(file("second"), "utf8")).htmlEffects.length, 1);
	const ids = await readdir(path.join(userData, "projects"));
	const takes = ids.filter((id) => id.startsWith("proj_"));
	assert.equal(takes.length, 2);
	for (const id of takes) {
		const take = JSON.parse(await readFile(file(id), "utf8"));
		assert.equal(take.assets.length, 1);
		assert.equal(take.timeline.clips.length, 1);
		assert.equal(take.zoomRanges.length, 0);
	}
	await library.getByRole("button", { name: "Open or manage projects" }).click();
	await editor.getByRole("button", { name: "Open example" }).click();
	await library
		.locator("[aria-current=true]")
		.filter({ hasText: "First light" })
		.waitFor({ timeout: 15000 });
	const imported = (await readdir(path.join(userData, "projects"))).filter(
		(id) => id.startsWith("proj_") && !takes.includes(id),
	);
	assert.equal(imported.length, 1);
	const samplePath = await editor.evaluate(
		(id) => window.electronAPI.donEdit(id, "path"),
		imported[0],
	);
	assert.equal(await realpath(samplePath), await realpath(file(imported[0])));
	const example = JSON.parse(await readFile(samplePath, "utf8"));
	assert.equal(example.htmlEffects[0].id, "agenda");
	assert.equal(example.project.id, imported[0]);
	for (const name of [example.assets[0].originalPath, example.assets[0].cameraTrack.sourcePath]) {
		const pathInLibrary = await realpath(name);
		assert(pathInLibrary.startsWith(path.join(await realpath(userData), "examples") + path.sep));
	}
	console.log("bundled example imported into a fresh editable project");
	// Leave one genuinely new recording and one already-linked recording pending.
	// Quitting with an editor dialog open used to lose both of these handoffs.
	const recoverPath = path.join(userData, "recover-me.mp4");
	await copyFile(demo.assets[0].originalPath, recoverPath);
	await effects.click();
	await draft.waitFor();
	const stamp = Date.now();
	await queueTake(demo.assets[0].originalPath, stamp);
	await queueTake(recoverPath, stamp + 1);
	const checkpoint = path.join(userData, "pending-takes.json");
	assert.equal(JSON.parse(await readFile(checkpoint, "utf8")).length, 2);
	await editor.close();
	assert(!hud.isClosed());
	await app.close();
	app = await launch();
	const recoveredHud = await waitForWindow("hud-overlay");
	await recoveredHud.getByTestId("launch-open-studio-button").waitFor();
	await recoveredHud.evaluate(() => window.electronAPI.switchToEditor());
	const recoveredEditor = await waitForWindow("editor");
	const after = recoveredEditor.getByRole("complementary", { name: "Recording library" });
	await after
		.locator("[aria-current=true]")
		.filter({ hasText: "Recording" })
		.waitFor({ timeout: 30000 });
	const restoredId = (await readdir(path.join(userData, "projects"))).filter(
		(id) => id.startsWith("proj_") && !takes.includes(id) && !imported.includes(id),
	);
	assert.equal(restoredId.length, 1);
	await waitForSavedEdit(
		restoredId[0],
		(doc) =>
			doc.assets[0]?.originalPath === recoverPath && doc.timeline.clips[0]?.sourceEndSec === 5,
	);
	assert.equal((await readdir(userData)).includes("pending-takes.json"), false);
	assert.equal(await after.locator("nav button").count(), 6);
	await recoveredEditor.close();
	assert(!recoveredHud.isClosed());
	console.log("recovered a queued take after relaunch without duplicating linked recordings");
	console.log(
		"Workspace, external edits, autosaved undo, area selection, HTML dialog and two queued takes passed.",
	);
} catch (error) {
	for (const page of app.windows())
		if (page.url().includes("windowType=editor"))
			await snapshot(page, "failed").catch(() => undefined);
	throw error;
} finally {
	await app.close();
	await rm(userData, { force: true, recursive: true });
}
