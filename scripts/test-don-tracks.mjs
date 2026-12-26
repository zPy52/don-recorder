// Add a separately filmed camera to a take in the real app, and check that picture and sound
// still agree in the exported file. Synthetic media, no camera, no desktop recording, no sound.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";

const run = promisify(execFile);
const userData = await mkdtemp(path.join(tmpdir(), "don-tracks-"));
const shots = path.resolve(process.argv[2] ?? "release/don-demo");
const RATE = 48000;
// Both devices heard and saw the same world. The camera was already running when the take began.
const TAKE_START = 5;
const CAMERA_START = 3.3;
const FLASHES = [6, 9, 12, 15, 18, 21, 24, 27];
const FLASH_SEC = 0.1;
const FPS = 30;

/** Uneven bursts of noise, the way speech is loud and quiet, with a tone at every flash. */
function worldSound() {
	let seed = 7;
	const random = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed / 2147483648;
	};
	const samples = new Float32Array(40 * RATE);
	let at = 0;
	while (at < samples.length) {
		const length = Math.floor((0.08 + random() * 0.4) * RATE);
		const loud = 0.05 + random() * 0.3;
		const smooth = 0.05 + random() * 0.6;
		let value = 0;
		for (let i = at; i < Math.min(at + length, samples.length); i++) {
			value += smooth * ((random() * 2 - 1) * loud - value);
			samples[i] = value;
		}
		at += length + Math.floor(random() * 0.25 * RATE);
	}
	for (const flash of FLASHES) {
		samples.fill(0, (flash - 0.3) * RATE, (flash + 0.3) * RATE);
		for (let i = 0; i < FLASH_SEC * RATE; i++) {
			samples[flash * RATE + i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
		}
	}
	return samples;
}

async function writeWav(target, samples) {
	const wav = Buffer.alloc(44 + samples.length * 2);
	wav.write("RIFF", 0);
	wav.writeUInt32LE(36 + samples.length * 2, 4);
	wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(RATE, 24);
	wav.writeUInt32LE(RATE * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36);
	wav.writeUInt32LE(samples.length * 2, 40);
	samples.forEach((value, i) => {
		wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + i * 2);
	});
	await writeFile(target, wav);
}

/** What one device recorded: its colour, white at each flash, and its own copy of the sound. */
async function film(target, { colour, start, seconds, gain, hiss }) {
	const world = worldSound().slice(Math.round(start * RATE), Math.round((start + seconds) * RATE));
	const sound = target + ".wav";
	await writeWav(
		sound,
		world.map((value) => value * gain + (Math.random() * 2 - 1) * hiss),
	);
	const lit = FLASHES.map((flash) => {
		const first = Math.round((flash - start) * FPS);
		return `between(n\\,${first}\\,${first + FLASH_SEC * FPS - 1})`;
	}).join("+");
	await run("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", `color=${colour}:s=1280x720:r=${FPS}:d=${seconds}`],
		...["-i", sound, "-vf", `drawbox=color=white:t=fill:enable='${lit}'`],
		...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", target],
	]);
}

async function until(check, what, timeoutMs = 20000) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const result = await check();
		if (result) return result;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("Timed out waiting for " + what);
}

const take = path.join(userData, "take.mp4");
const camera = path.join(userData, "phone.mp4");
const project = path.join(userData, "projects", "tracks", "edit.json");
const read = async () => JSON.parse(await readFile(project, "utf8"));
let app;

async function snapshot(page, name) {
	const window = await app.browserWindow(page);
	const png = await window.evaluate(async (win) =>
		(await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString("base64"),
	);
	await window.dispose();
	await writeFile(path.join(shots, name + ".png"), Buffer.from(png, "base64"));
}

/** Seconds at which each half of the picture turns white, and at which each tone starts. */
async function onsets(movie) {
	const [w, h] = [64, 36];
	const { stdout: raw } = await run(
		"ffmpeg",
		[
			...["-v", "error", "-i", movie, "-vf", `fps=${FPS},scale=${w}:${h}`],
			...["-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
		],
		{ encoding: "buffer", maxBuffer: 1 << 30 },
	);
	const found = { screen: [], camera: [], sound: [] };
	const was = { screen: false, camera: false };
	const sides = { screen: [], camera: [] };
	const size = w * h * 3;
	// Which pixels show which picture, from the first frame: blue is the take, red the camera.
	for (let i = 0; i < w * h; i++) {
		const [r, g, b] = raw.subarray(i * 3, i * 3 + 3);
		if (b > 150 && r < 90 && g < 90) sides.screen.push(i);
		if (r > 150 && g < 90 && b < 90) sides.camera.push(i);
	}
	assert(sides.screen.length > 100 && sides.camera.length > 100, "Both pictures must be shown");
	for (let frame = 0; (frame + 1) * size <= raw.length; frame++) {
		for (const side of ["screen", "camera"]) {
			let white = 0;
			for (const i of sides[side]) {
				const at = frame * size + i * 3;
				if (raw[at] > 170 && raw[at + 1] > 170 && raw[at + 2] > 170) white++;
			}
			const lit = white > sides[side].length * 0.7;
			if (lit && !was[side]) found[side].push(frame / FPS);
			was[side] = lit;
		}
	}
	const { stdout: pcm } = await run(
		"ffmpeg",
		["-v", "error", "-i", movie, "-ac", "1", "-ar", "48000", "-f", "s16le", "-"],
		{ encoding: "buffer", maxBuffer: 1 << 30 },
	);
	const sound = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
	// A tone is the first loud sample after 0.2 s of near silence that then stays loud.
	let quietSince = 0;
	for (let i = 0; i < sound.length; i++) {
		if (Math.abs(sound[i]) < 1500) continue;
		if (i - quietSince > 0.2 * RATE) {
			let peak = 0;
			for (let j = i; j < i + 0.02 * RATE; j++) peak = Math.max(peak, Math.abs(sound[j] ?? 0));
			if (peak > 9000) found.sound.push(i / RATE);
		}
		quietSince = i;
	}
	return found;
}

try {
	await film(take, { colour: "blue", start: TAKE_START, seconds: 24, gain: 1, hiss: 0 });
	await film(camera, { colour: "red", start: CAMERA_START, seconds: 30, gain: 0.4, hiss: 0.02 });
	await mkdir(path.dirname(project), { recursive: true });
	const now = new Date().toISOString();
	await writeFile(
		project,
		JSON.stringify({
			schemaVersion: 9,
			project: {
				id: "tracks",
				title: "Two cameras",
				createdAt: now,
				updatedAt: now,
				primaryAssetId: "take",
			},
			assets: [
				{
					id: "take",
					label: "take.mp4",
					kind: "video",
					originalPath: take,
					durationSec: 24,
					video: { codec: "h264", width: 1280, height: 720, fps: FPS },
				},
			],
			timeline: {
				clips: [
					{
						...{ id: "clip", assetId: "take", timelineStartSec: 0, timelineEndSec: 24 },
						...{ sourceStartSec: 0, sourceEndSec: 24, origin: "agent" },
					},
				],
				trimRanges: [
					{ id: "cut", assetId: "take", clipId: "clip", startSec: 8, endSec: 9.5, origin: "agent" },
				],
			},
			layoutRegions: [{ id: "both", startMs: 0, endMs: 24000, preset: "dual-frame" }],
		}),
	);
	const env = { ...process.env, OPENSCREEN_DISABLE_CONTENT_PROTECTION: "1" };
	delete env.ELECTRON_RUN_AS_NODE;
	const packagedApp = process.env.DON_TEST_APP;
	app = await electron.launch({
		...(packagedApp ? { executablePath: path.resolve(packagedApp) } : {}),
		args: [
			"--disable-backgrounding-occluded-windows",
			"--disable-renderer-backgrounding",
			"--mute-audio",
			"--user-data-dir=" + userData,
			...(packagedApp ? [] : ["."]),
		],
		env,
		timeout: 60000,
	});
	// The footage flashes white. Nobody has to see that.
	await app.evaluate(({ app, BrowserWindow }) => {
		const hide = (win) => {
			win.setOpacity(0);
			win.setIgnoreMouseEvents(true);
		};
		BrowserWindow.getAllWindows().forEach(hide);
		app.on("browser-window-created", (_, win) => hide(win));
	});
	const window = (type) =>
		until(
			() => app.windows().find((page) => page.url().includes("windowType=" + type)),
			"the " + type + " window",
			30000,
		);
	const hud = await window("hud-overlay");
	await app.context().addInitScript(() => {
		if (location.protocol === "file:")
			localStorage.setItem("openscreen_user_preferences", '{"autoTranscribe":false}');
	});
	await hud.evaluate(() => window.electronAPI.switchToEditor());
	const viewer = await window("editor");
	viewer.setDefaultTimeout(60000);
	viewer.on("pageerror", (error) => console.error(error));
	const timeline = viewer.getByLabel("Timeline", { exact: true });
	await timeline.waitFor();

	await app.evaluate(({ dialog }, target) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
	}, camera);
	await timeline.getByText("Track", { exact: false }).filter({ hasText: "+ Track" }).last().click();
	await viewer.getByText(/lined up by its sound/).waitFor({ timeout: 180000 });
	const added = await until(async () => {
		const doc = await read();
		return doc.videoTracks?.length && doc;
	}, "the camera in edit.json");
	const track = added.videoTracks[0];
	const offset = track.startMs / 1000 - track.sourceStartSec;
	const expected = CAMERA_START - TAKE_START;
	console.log(`lined up at ${offset.toFixed(4)} s, truth ${expected.toFixed(4)} s`);
	assert(Math.abs(offset - expected) < 0.005, "The camera is out of place");
	assert(
		added.audioTracks.every((sound) => sound.muted),
		"Two sounds at once would echo",
	);
	await viewer.waitForTimeout(4000);
	await snapshot(viewer, "tracks");

	const mod = process.platform === "darwin" ? "Meta" : "Control";
	await viewer.keyboard.press(mod + "+z");
	await until(async () => (await read()).videoTracks.length === 0, "undo on disk");
	await viewer.keyboard.press(mod + "+Shift+z");
	await until(async () => (await read()).videoTracks.length > 0, "redo on disk");
	console.log("one undo takes the camera out, one redo brings it back");

	const movie = path.join(userData, "export.mp4");
	await app.evaluate(({ dialog }, target) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
	}, movie);
	await viewer.keyboard.press(mod + "+e");
	const exportDialog = viewer.getByRole("dialog", { name: "Export video" });
	await exportDialog.getByRole("button", { name: "Export", exact: true }).click();
	await viewer.getByText("Video exported").first().waitFor({ timeout: 240000 });
	const found = await onsets(movie);
	const truth = FLASHES.map((flash) => flash - TAKE_START).map((sec) =>
		sec > 8 ? sec - 1.5 : sec,
	);
	console.table(
		truth.map((sec, i) => ({
			expected: sec,
			screen: found.screen[i]?.toFixed(3),
			camera: found.camera[i]?.toFixed(3),
			sound: found.sound[i]?.toFixed(3),
		})),
	);
	for (const what of ["screen", "camera", "sound"]) {
		assert.equal(found[what].length, truth.length, `Expected ${truth.length} in ${what}`);
		found[what].forEach((sec, i) => {
			assert(Math.abs(sec - truth[i]) <= 1.01 / FPS, `${what} is off at ${truth[i]} s: ${sec}`);
		});
	}
	console.log("screen, added camera and sound agree within a frame in the export");
	console.log("Tracks passed.");
} finally {
	await app?.close();
	await rm(userData, { force: true, recursive: true });
}
