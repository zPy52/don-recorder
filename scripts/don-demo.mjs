// A camera + screen edit that exercises both the CLI and the desktop editor without capturing a user.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

const dir = path.resolve(process.argv[2] ?? "release/don-demo");
mkdirSync(dir, { recursive: true });
const screen = path.join(dir, "screen.mp4");
const camera = path.join(dir, "camera.mp4");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
execFileSync(electron, [fileURLToPath(new URL("./don-demo-art.cjs", import.meta.url)), dir], {
	env,
	stdio: "inherit",
});
for (const [file, input] of [
	[screen, "desktop.png"],
	[camera, "presenter.png"],
]) {
	execFileSync("ffmpeg", [
		"-loglevel",
		"error",
		"-n",
		"-loop",
		"1",
		"-framerate",
		"30",
		"-i",
		path.join(dir, input),
		"-f",
		"lavfi",
		"-i",
		"anullsrc=channel_layout=stereo:sample_rate=48000",
		"-t",
		"5",
		"-c:v",
		"libx264",
		"-preset",
		"ultrafast",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		file,
	]);
}
const now = new Date().toISOString();
const doc = {
	schemaVersion: 9,
	project: {
		id: "don_demo",
		title: "Don Recorder • First light",
		createdAt: now,
		updatedAt: now,
		primaryAssetId: "screen",
	},
	assets: [
		{
			id: "screen",
			label: "First light",
			kind: "video",
			originalPath: screen,
			durationSec: 5,
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			cameraTrack: { sourcePath: camera, width: 1920, height: 1080 },
		},
	],
	timeline: {
		clips: [
			{
				id: "clip",
				assetId: "screen",
				timelineStartSec: 0,
				timelineEndSec: 5,
				sourceStartSec: 0,
				sourceEndSec: 5,
				origin: "agent",
			},
		],
		trimRanges: [
			{ id: "cut", assetId: "screen", clipId: "clip", startSec: 2, endSec: 2.5, origin: "agent" },
		],
	},
	zoomRanges: [
		{
			id: "focus",
			startMs: 2800,
			endMs: 3800,
			focus: { cx: 0.76, cy: 0.5 },
			depth: 3,
			customScale: 2,
			motion: { from: { cx: 0.35, cy: 0.6 }, inMs: 300, outMs: 350, blur: 0.45 },
		},
	],
	layoutRegions: [
		{ id: "intro", startMs: 0, endMs: 750, preset: "camera-only" },
		{
			id: "demo",
			startMs: 750,
			endMs: 4000,
			preset: "picture-in-picture",
			anchor: "bottom-right",
			transitionMs: 250,
		},
		{
			id: "end",
			startMs: 4000,
			endMs: 5000,
			preset: "picture-in-picture",
			anchor: "top-right",
			transitionMs: 180,
		},
	],
	htmlEffects: [
		JSON.parse(readFileSync(new URL("../examples/agenda.json", import.meta.url), "utf8")),
	],
};
writeFileSync(path.join(dir, "edit.json"), JSON.stringify(doc, null, 2), { flag: "wx" });
console.log(dir);
