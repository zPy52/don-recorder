// Drive the built viewer against isolated projects. No camera or desktop recording, no sound.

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

// The real path: Windows and macOS both hand out a temporary folder under another name.
const userData = await realpath(await mkdtemp(path.join(tmpdir(), "don-workspace-")));
const dir = path.resolve(process.argv[2] ?? "release/don-demo");
const demo = JSON.parse(await readFile(path.join(dir, "edit.json"), "utf8"));
const file = (id) => path.join(userData, "projects", id, "edit.json");
const read = async (id) => JSON.parse(await readFile(file(id), "utf8"));
/** Replaces an edit.json the way an agent does: in one step. */
async function writeEdit(id, text) {
	await writeFile(file(id) + ".tmp", text);
	await rename(file(id) + ".tmp", file(id));
}

const env = { ...process.env, OPENSCREEN_DISABLE_CONTENT_PROTECTION: "1", DO_NOT_TRACK: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const packagedApp = process.env.DON_TEST_APP;
const entry = packagedApp ? [] : ["."];
let app;

async function launch() {
	app = await electron.launch({
		...(packagedApp ? { executablePath: path.resolve(packagedApp) } : {}),
		args: [
			"--disable-backgrounding-occluded-windows",
			"--disable-renderer-backgrounding",
			"--disable-background-timer-throttling",
			"--mute-audio",
			"--user-data-dir=" + userData,
			...entry,
		],
		env,
		timeout: 60000,
	});
	assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), userData);
	const hud = await waitForWindow("hud-overlay");
	// Synthetic takes contain no speech. Avoid downloading a whole speech model into a
	// disposable profile for every test run.
	await app.context().addInitScript(() => {
		if (location.protocol === "file:") {
			localStorage.setItem(
				"openscreen_user_preferences",
				JSON.stringify({ autoTranscribe: false }),
			);
		}
	});
	await hud.evaluate(() => window.electronAPI.switchToEditor());
	const viewer = await waitForWindow("editor");
	viewer.setDefaultTimeout(30000);
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) win.webContents.setBackgroundThrottling(false);
	});
	viewer.on("console", (msg) => {
		if (msg.type() === "error") console.error("viewer", msg.text().slice(0, 240));
	});
	viewer.on("pageerror", (error) => console.error(error));
	await viewer.getByTestId("viewer").waitFor();
	return { hud, viewer };
}

async function waitForWindow(type) {
	const window = () => app.windows().find((p) => p.url().includes("windowType=" + type));
	await until(window, "the " + type + " window", 25000);
	return window();
}

async function until(check, what, timeoutMs = 10000) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const result = await check();
		if (result) return result;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("Timed out waiting for " + what);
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

/** Clicks an item of the app's own menu. */
const menu = (label) =>
	app.evaluate(({ Menu }, name) => {
		const find = (items) => {
			for (const item of items) {
				if (item.label === name) return item;
				const inside = item.submenu && find(item.submenu.items);
				if (inside) return inside;
			}
		};
		const item = find(Menu.getApplicationMenu().items);
		if (!item) throw new Error("No menu item " + name);
		item.click();
	}, label);

const title = (viewer) => viewer.getByTitle("Projects", { exact: true });
const shows = (viewer, name) =>
	until(async () => (await title(viewer).innerText()).includes(name), name, 30000);

async function openProject(viewer, name) {
	await title(viewer).click();
	const list = viewer.getByRole("dialog", { name: "Projects" });
	await list.getByRole("listitem").filter({ hasText: name }).getByRole("button").first().click();
	await list.waitFor({ state: "hidden" });
	await shows(viewer, name);
}

const mod = process.platform === "darwin" ? "Meta" : "Control";

try {
	{
		const { viewer } = await launch();
		await viewer.getByText("Nothing recorded yet.").waitFor();
		await viewer.getByRole("button", { name: "Record", exact: true }).waitFor();
		await viewer.getByRole("button", { name: "Open file…" }).waitFor();
		assert.equal(await viewer.getByRole("button", { name: "Export" }).count(), 0);
		await snapshot(viewer, "empty");
		await app.close();
		console.log("empty state");
	}

	for (const id of ["second", "first"]) {
		const doc = structuredClone(demo);
		doc.project.id = id;
		doc.project.title = id + " take";
		doc.project.updatedAt = id === "first" ? new Date().toISOString() : "2020-01-01T00:00:00.000Z";
		if (id === "second") doc.htmlEffects = [];
		await mkdir(path.dirname(file(id)), { recursive: true });
		await writeFile(file(id), JSON.stringify(doc));
	}

	const { hud, viewer } = await launch();
	await shows(viewer, "first take");
	const picture = viewer.getByTestId("preview").locator("video").first();
	const sourceTime = () => picture.evaluate((video) => video.currentTime);
	const isAt = (sec) =>
		until(async () => Math.abs((await sourceTime()) - sec) < 0.05, "the picture at " + sec);
	await isAt(0);
	const fileButton = viewer.getByRole("button", { name: "edit.json" });
	await fileButton.waitFor();
	await viewer.waitForTimeout(2500);
	await snapshot(viewer, "workspace");

	// Nothing in the window edits the video.
	for (const name of [/wallpaper/i, /background/i, /preset/i, /save/i, /inspector/i, /chat/i]) {
		assert.equal(await viewer.getByRole("button", { name }).count(), 0, "Unexpected " + name);
	}

	await viewer.keyboard.press("Shift+ArrowRight");
	await isAt(1);
	await viewer.keyboard.press("ArrowRight");
	await isAt(1 + 1 / 60);
	await viewer.keyboard.press("ArrowLeft");
	await isAt(1);
	await viewer.keyboard.press(" ");
	await until(() => picture.evaluate((video) => !video.paused), "playback");
	await until(async () => (await sourceTime()) > 1.3, "the picture to move");
	await viewer.getByTestId("preview").click();
	await until(() => picture.evaluate((video) => video.paused), "a click on the picture to pause");
	await viewer.keyboard.press("Home");
	await isAt(0);
	await viewer.keyboard.press("Shift+ArrowRight");
	await isAt(1);
	console.log("keyboard and picture drive the playhead");

	await openProject(viewer, "second take");
	await isAt(0);
	await openProject(viewer, "first take");
	await isAt(1);
	console.log("each project keeps its playhead");

	// Not the clipboard of whoever runs this.
	await app.evaluate(({ clipboard }) => {
		clipboard.writeText = (text) => {
			globalThis.copied = text;
		};
	});
	await fileButton.click();
	await viewer.getByText("Path copied").waitFor();
	assert.equal(
		await realpath(await app.evaluate(() => globalThis.copied)),
		await realpath(file("first")),
	);
	await fileButton.waitFor();
	const { stdout: activePath } = await promisify(execFile)(
		await app.evaluate(() => process.execPath),
		[...entry, "--user-data-dir=" + userData, "projects", "--active"],
		{ env, timeout: 30000 },
	);
	assert.equal(await realpath(activePath.trim()), await realpath(file("first")));
	console.log("copied path and CLI name the open project");

	// An agent writes the file while the window shows it.
	const revised = await read("first");
	revised.project.title = "Agent revision";
	revised.layoutRegions[1].anchor = "bottom-left";
	await writeEdit("first", JSON.stringify(revised));
	await shows(viewer, "Agent revision");
	await writeEdit("first", "{");
	const status = viewer.getByRole("status").filter({ hasText: "edit.json is not valid" });
	await status.waitFor();
	await snapshot(viewer, "invalid");
	await shows(viewer, "Agent revision");
	await writeEdit("first", JSON.stringify({ ...revised, timeline: { clips: "none" } }));
	await status.filter({ hasText: "timeline.clips" }).waitFor();
	await writeEdit("first", JSON.stringify(revised));
	await status.waitFor({ state: "hidden" });
	console.log("live edit, and a broken file is named and recovered from");

	await viewer.keyboard.press(mod + "+z");
	await until(async () => (await read("first")).project.title === "first take", "undo on disk");
	await viewer.keyboard.press(mod + "+Shift+z");
	await until(
		async () => (await read("first")).layoutRegions[1].anchor === "bottom-left",
		"redo on disk",
	);
	// Whatever the app saves by itself must not turn an agent's edit into an error.
	assert.equal(await viewer.getByText("Failed to save project").count(), 0);
	console.log("undo and redo reach the file");

	const backups = path.join(userData, "backups");
	await mkdir(backups);
	await app.evaluate(({ dialog, shell }, destination) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [destination] });
		shell.showItemInFolder = (target) => {
			globalThis.revealed = target;
		};
	}, backups);
	await menu("Save a portable copy…");
	const archive = await until(() => app.evaluate(() => globalThis.revealed), "a portable copy");
	assert.equal(path.dirname(path.dirname(archive)), backups);
	const packed = JSON.parse(await readFile(archive, "utf8"));
	for (const name of [packed.assets[0].originalPath, packed.assets[0].cameraTrack.sourcePath]) {
		assert(name.startsWith("./media/"));
		assert((await readFile(path.join(path.dirname(archive), name))).length > 0);
	}
	console.log("portable copy from the menu");

	const movie = path.join(userData, "background.mp4");
	await app.evaluate(({ dialog }, target) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
	}, movie);
	await viewer.keyboard.press(mod + "+e");
	const exportDialog = viewer.getByRole("dialog", { name: "Export video" });
	await exportDialog.getByText("720p").click();
	await snapshot(viewer, "export");
	await exportDialog.getByRole("button", { name: "Export", exact: true }).click();
	const progress = viewer.getByRole("progressbar", { name: "Exporting Agent revision" });
	await progress.waitFor();
	await openProject(viewer, "second take");
	assert(await progress.isVisible(), "The export must outlive a project switch");
	await snapshot(viewer, "exporting");
	await progress.waitFor({ state: "detached", timeout: 120000 });
	await viewer.getByText("Video exported").first().waitFor();
	const { stdout: pixels } = await promisify(execFile)(
		"ffmpeg",
		[
			...["-v", "error", "-ss", "1.5", "-i", movie, "-frames:v", "1"],
			...["-vf", "scale=160:90", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
		],
		{ encoding: "buffer" },
	);
	assert.equal(pixels.length, 160 * 90 * 3);
	// The exported take has the warm camera tile on the left, the other one on the right.
	const warm = (from) => {
		let count = 0;
		for (let y = 65; y < 90; y++)
			for (let x = from; x < from + 25; x++) {
				const [r, g, b] = pixels.subarray((y * 160 + x) * 3);
				if (r > 200 && g > 105 && b < 165) count++;
			}
		return count;
	};
	assert(warm(0) > warm(135) + 40, `Wrong project exported: ${warm(0)} left, ${warm(135)} right`);
	console.log("background export kept its own project");

	// Two finished takes come through the recorder's own IPC while a dialog is open.
	const queueTake = (source, createdAt) =>
		hud.evaluate(
			async ({ source, createdAt }) => {
				await window.electronAPI.setCurrentRecordingSession({
					screenVideoPath: source,
					screenDurationMs: 5000,
					createdAt,
					cursorCaptureMode: "editable-overlay",
				});
				await window.electronAPI.switchToEditor(true);
			},
			{ source, createdAt },
		);
	const newProjects = async (known) =>
		(await readdir(path.join(userData, "projects"))).filter(
			(id) => id.startsWith("proj_") && !known.includes(id),
		);
	await viewer.getByRole("button", { name: "Export", exact: true }).click();
	await exportDialog.waitFor();
	for (const i of [1, 2]) await queueTake(demo.assets[0].originalPath, Date.now() + i);
	await viewer.waitForTimeout(1500);
	await shows(viewer, "second take");
	await viewer.keyboard.press("Escape");
	await shows(viewer, "Recording");
	const takes = await until(async () => {
		const ids = await newProjects([]);
		return ids.length === 2 && ids;
	}, "two new projects");
	await until(
		async () =>
			!(await viewer.evaluate(() => window.electronAPI.getCurrentRecordingSession())).success,
		"an empty queue",
	);
	for (const id of takes) {
		const take = await until(async () => {
			const doc = await read(id);
			return doc.timeline.clips.length === 1 && doc;
		}, "a clip in " + id);
		assert.equal(take.zoomRanges.length, 0);
		// Plain: nothing of the last project's look, only the pointer at its real size.
		assert.deepEqual(take.legacyEditor, { cursorSize: 0.85 });
	}
	await viewer.waitForTimeout(1000);
	await snapshot(viewer, "take");
	console.log("two queued takes opened after the dialog closed");

	if (process.platform === "darwin") {
		await hud.evaluate(() => window.electronAPI.openArea());
		const picker = await until(
			() => app.windows().find((page) => page.url().includes("windowType=capture-frame")),
			"the area picker",
		);
		await picker.getByRole("button", { name: /Use area/ }).waitFor();
		// Outside the region offered, which would otherwise be moved.
		await picker.mouse.move(90, 110);
		await picker.mouse.down();
		await picker.mouse.move(690, 460, { steps: 10 });
		await picker.mouse.up();
		await picker.getByText("600 × 350").click();
		await picker.getByRole("spinbutton", { name: "Width" }).fill("602");
		await picker.getByRole("button", { name: "Apply" }).click();
		await picker.getByText("602 × 350").waitFor();
		await picker.getByRole("button", { name: /Use area/ }).click();
		const selection = await hud.evaluate(() => window.electronAPI.getSelectedSource());
		assert.equal(selection.name, "Area 602 × 350");
		console.log("drew a recording area to the exact size");
	}

	await menu("Open example");
	await shows(viewer, "First light");
	const [example] = await until(async () => {
		const ids = await newProjects(takes);
		return ids.length === 1 && ids;
	}, "the example");
	assert.equal((await read(example)).htmlEffects[0].id, "agenda");

	// Quitting with one new and one already imported take still waiting must lose neither.
	const recoverPath = path.join(userData, "recover-me.mp4");
	await copyFile(demo.assets[0].originalPath, recoverPath);
	await viewer.keyboard.press(mod + "+e");
	await exportDialog.waitFor();
	const stamp = Date.now();
	await queueTake(demo.assets[0].originalPath, stamp);
	await queueTake(recoverPath, stamp + 1);
	const checkpoint = path.join(userData, "pending-takes.json");
	assert.equal(JSON.parse(await readFile(checkpoint, "utf8")).length, 2);
	await viewer.close();
	assert(!hud.isClosed(), "The recorder must stay when the viewer closes");
	await app.close();
	const again = await launch();
	await shows(again.viewer, "Recording");
	const [restored] = await until(async () => {
		const ids = await newProjects([...takes, example]);
		return ids.length === 1 && ids;
	}, "the recovered take");
	await until(async () => {
		const doc = await read(restored);
		return doc.assets[0]?.originalPath === recoverPath && doc.timeline.clips[0]?.sourceEndSec === 5;
	}, "the recovered take on disk");
	assert.equal((await readdir(userData)).includes("pending-takes.json"), false);
	console.log("a take queued before quitting is opened on the next launch, once");
	console.log("Viewer passed.");
} catch (error) {
	for (const page of app?.windows() ?? [])
		if (page.url().includes("windowType=editor"))
			await snapshot(page, "failed").catch(() => undefined);
	throw error;
} finally {
	await app?.close();
	await rm(userData, { force: true, recursive: true });
}
