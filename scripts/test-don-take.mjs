// Record a few seconds of the entire screen with a packaged app, and check the take and its
// project. This records the real desktop: it is meant for a disposable machine, such as CI.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const executablePath = path.resolve(process.env.DON_TEST_APP ?? "");
const userData = await mkdtemp(path.join(tmpdir(), "don-take-"));
await writeFile(
	path.join(userData, "recording-settings.json"),
	JSON.stringify({ micEnabled: false, systemAudioEnabled: false, capture: { mode: "screen" } }),
);
const env = { ...process.env, DO_NOT_TRACK: "1" };
delete env.ELECTRON_RUN_AS_NODE;
let app;
let log = "";

async function until(check, what, timeoutMs = 30000) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const result = await check();
		if (result) return result;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("Timed out waiting for " + what);
}

try {
	app = await electron.launch({
		executablePath,
		args: ["--mute-audio", "--user-data-dir=" + userData],
		env,
		timeout: 60000,
	});
	for (const stream of [app.process().stdout, app.process().stderr])
		stream.on("data", (text) => {
			log += text;
		});
	await app.context().addInitScript(() => {
		if (location.protocol === "file:")
			localStorage.setItem(
				"openscreen_user_preferences",
				JSON.stringify({ autoTranscribe: false }),
			);
	});
	const hud = await until(
		() => app.windows().find((page) => page.url().includes("windowType=hud-overlay")),
		"the recorder",
	);
	await hud.getByTestId("launch-screen-button").click();
	await until(() => hud.evaluate(() => window.electronAPI.getSelectedSource()), "a screen");
	await hud.getByTestId("launch-record-button").click();
	const stop = hud.getByRole("button", { name: "Stop", exact: true });
	await stop.waitFor({ timeout: 60000 });
	await hud.waitForTimeout(4000);
	await stop.click();
	const projects = path.join(userData, "projects");
	const doc = await until(
		async () => {
			// The folder also holds files of the app's own.
			const entries = await readdir(projects, { withFileTypes: true }).catch(() => []);
			const id = entries.find((entry) => entry.isDirectory())?.name;
			const text =
				id && (await readFile(path.join(projects, id, "edit.json"), "utf8").catch(() => ""));
			const project = text && JSON.parse(text);
			return project?.timeline.clips.length === 1 && project;
		},
		"the project of the take",
		60000,
	);
	assert.equal(doc.zoomRanges.length, 0);
	const probe = execFileSync("ffprobe", [
		...["-v", "error", "-select_streams", "v", "-count_packets"],
		...["-show_entries", "stream=width,height,duration,nb_read_packets", "-of", "json"],
		doc.assets[0].originalPath,
	]);
	const [video] = JSON.parse(probe).streams;
	console.log("take", JSON.stringify(video));
	assert(Number(video.duration) > 2.5 && Number(video.nb_read_packets) > 0, "The take is empty");
	console.log("Take passed.");
} catch (error) {
	console.error(log.slice(-6000));
	throw error;
} finally {
	await app?.close().catch(() => undefined);
	await rm(userData, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 });
}
