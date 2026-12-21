import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	normalizeProjectEditor,
	PROJECT_VERSION,
} from "../../src/components/video-editor/projectPersistence";
import { migrateProjectDataToAxcutDocument } from "../../src/lib/ai-edition/document/migrate";
import { DocumentService } from "../ai-edition/document-service";
import { prepareProjectFile, preservePortablePaths } from "../media/portableProject";
import {
	assertNewEditPath,
	type PackedProjectData,
	runInfoCommand,
	runPackCommand,
	runProjectsCommand,
	writeRecordingProject,
} from "./projectCommands";

let root = "";

/** Absolute path inside the throwaway root, parents created. */
async function make(relative: string, contents = "video-bytes"): Promise<string> {
	const target = path.join(root, relative);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, contents, "utf8");
	return target;
}

async function writeProject(relative: string, data: PackedProjectData): Promise<string> {
	return make(relative, JSON.stringify(data));
}

/**
 * A project file as the editor saves it: the AxcutDocument itself, one zoom on the timeline, an
 * export format a migrated v2 project left in `legacyEditor`, a speed region where the editor
 * keeps them (`legacyEditor.speedRegions`), and one shader effect.
 */
async function writeDocument(relative: string, screenVideoPath: string): Promise<string> {
	const doc = migrateProjectDataToAxcutDocument({
		version: PROJECT_VERSION,
		media: { screenVideoPath },
		editor: normalizeProjectEditor({
			exportFormat: "gif",
			zoomRegions: [{ id: "z1", startMs: 0, endMs: 1000, depth: 3, focus: { cx: 0.5, cy: 0.5 } }],
		}),
	});
	const speedRegions = [{ id: "s1", startMs: 0, endMs: 500, speed: 2 }];
	return make(
		relative,
		JSON.stringify({
			...doc,
			legacyEditor: { ...doc.legacyEditor, speedRegions },
			shaderEffects: [
				{
					id: "fx1",
					name: "Pass-through",
					contract: 1,
					code: "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }",
				},
			],
			shaderEffectRanges: [{ id: "fxr1", startMs: 0, endMs: 500, effectId: "fx1" }],
		}),
	);
}

const readProject = async (file: string): Promise<PackedProjectData> =>
	JSON.parse(await fs.readFile(file, "utf8"));

/** Collects CLI output instead of writing to stdout. */
function recorder() {
	const chunks: string[] = [];
	const write = (text: string) => {
		chunks.push(text);
	};
	return { write, text: () => chunks.join("") };
}

beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "os-cli-pack-"));
});

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

describe("runProjectsCommand", () => {
	it("finds the open file even during a partial write and never guesses from recency", async () => {
		const projects = path.join(root, "projects");
		const service = new DocumentService(projects, root, undefined, undefined, true);
		const first = await service.createProject("First");
		const second = await service.createProject("Newer");
		const id = first.project.id;
		const projectPath = service.filePathFor(id);
		await expect(runProjectsCommand(projects, true, false, recorder().write)).rejects.toThrow(
			"No project is open",
		);
		service.markOpenInEditor(id);
		const list = recorder();
		expect(await runProjectsCommand(projects, false, true, list.write)).toBe(0);
		expect(JSON.parse(list.text())).toMatchObject({
			activeProjectPath: projectPath,
			projects: expect.arrayContaining([
				expect.objectContaining({ id, active: true, projectPath }),
				expect.objectContaining({ id: second.project.id, active: false }),
			]),
			unreadable: [],
		});
		await fs.writeFile(projectPath, "{");
		const active = recorder();
		await runProjectsCommand(projects, true, false, active.write);
		expect(active.text()).toBe(projectPath + "\n");
		const detail = recorder();
		await runProjectsCommand(projects, true, true, detail.write);
		expect(JSON.parse(detail.text())).toEqual({ id, projectPath });
		service.markOpenInEditor(null);
		await expect(runProjectsCommand(projects, true, true, recorder().write)).rejects.toThrow(
			"No project is open",
		);
	});
	it("does not create a library on disk just to list it", async () => {
		const absent = path.join(root, "missing");
		const out = recorder();
		await runProjectsCommand(absent, false, true, out.write);
		expect(JSON.parse(out.text())).toEqual({
			activeProjectPath: null,
			projects: [],
			unreadable: [],
		});
		expect(await fs.readdir(root)).toEqual([]);
	});
});

describe("runPackCommand", () => {
	it("keeps screen and webcam apart when they share a basename", async () => {
		const screen = await make("rec/a/clip.mp4", "screen");
		const webcam = await make("rec/b/clip.mp4", "webcam");
		const project = await writeProject("demo.openscreen", {
			version: 1,
			media: { screenVideoPath: screen, webcamVideoPath: webcam },
		});
		const outDir = path.join(root, "packed");

		const out = recorder();
		expect(await runPackCommand(project, outDir, false, out.write)).toBe(0);

		const packed = await readProject(path.join(outDir, "demo.openscreen"));
		expect(packed.media?.screenVideoPath).not.toBe(packed.media?.webcamVideoPath);
		await expect(fs.readFile(packed.media?.screenVideoPath ?? "", "utf8")).resolves.toBe("screen");
		await expect(fs.readFile(packed.media?.webcamVideoPath ?? "", "utf8")).resolves.toBe("webcam");
	});

	it("copies the cursor sidecar and drops the legacy videoPath", async () => {
		const screen = await make("rec/clip.mp4", "screen");
		await make("rec/clip.mp4.cursor.json", "[]");
		const project = await writeProject("demo.openscreen", { version: 1, videoPath: screen });
		const outDir = path.join(root, "packed");

		const out = recorder();
		expect(await runPackCommand(project, outDir, true, out.write)).toBe(0);

		const packed = await readProject(path.join(outDir, "demo.openscreen"));
		expect(packed.videoPath).toBeUndefined();
		expect(packed.media?.screenVideoPath).toBe(path.join(outDir, "clip.mp4"));
		await expect(fs.readFile(path.join(outDir, "clip.mp4.cursor.json"), "utf8")).resolves.toBe(
			"[]",
		);
		expect(JSON.parse(out.text())).toMatchObject({ event: "done", cursorData: true });
	});

	it("falls back to media sitting next to the project when the stored path is stale", async () => {
		await make("moved/clip.mp4", "screen");
		const project = await writeProject("moved/demo.openscreen", {
			version: 1,
			media: { screenVideoPath: path.join(root, "gone", "clip.mp4") },
		});
		const outDir = path.join(root, "packed");

		const out = recorder();
		expect(await runPackCommand(project, outDir, false, out.write)).toBe(0);
		await expect(fs.readFile(path.join(outDir, "clip.mp4"), "utf8")).resolves.toBe("screen");
	});

	it("fails when the referenced media is nowhere to be found", async () => {
		const project = await writeProject("demo.openscreen", {
			version: 1,
			media: { screenVideoPath: path.join(root, "gone", "clip.mp4") },
		});

		const out = recorder();
		await expect(
			runPackCommand(project, path.join(root, "packed"), false, out.write),
		).rejects.toThrow(/Referenced media not found/);
	});
});

describe("runInfoCommand", () => {
	it("exits 1 when the project's video is missing, 0 when it is there", async () => {
		const missing = await writeProject("missing.openscreen", {
			version: 1,
			media: { screenVideoPath: path.join(root, "gone", "clip.mp4") },
		});
		const present = await writeProject("present.openscreen", {
			version: 1,
			media: { screenVideoPath: await make("rec/clip.mp4") },
		});

		const out = recorder();
		expect(await runInfoCommand(missing, false, out.write)).toBe(1);
		expect(out.text()).toContain("[MISSING]");
		expect(await runInfoCommand(present, false, out.write)).toBe(0);
	});

	it("counts timeline regions in --json mode", async () => {
		const project = await writeProject("demo.openscreen", {
			version: 1,
			media: { screenVideoPath: await make("rec/clip.mp4") },
			editor: { zoomRegions: [{}, {}], trimRegions: [{}], exportFormat: "mp4" },
		});

		const out = recorder();
		expect(await runInfoCommand(project, true, out.write)).toBe(0);
		expect(JSON.parse(out.text())).toMatchObject({
			zoomRegions: 2,
			trimRegions: 1,
			speedRegions: 0,
			annotationRegions: 0,
			shaderEffectRegions: 0,
			exportFormat: "mp4",
			screenVideoExists: true,
		});
	});
});

describe("a project the editor saved", () => {
	it("is described by info from its primary asset", async () => {
		const screen = await make("rec/clip.mp4");
		const project = await writeDocument("saved.openscreen", screen);

		const out = recorder();
		expect(await runInfoCommand(project, true, out.write)).toBe(0);
		expect(JSON.parse(out.text())).toMatchObject({
			version: 9,
			screenVideoPath: screen,
			screenVideoExists: true,
			exportFormat: "gif",
			zoomRegions: 1,
			trimRegions: 0,
			speedRegions: 1,
			shaderEffectRegions: 1,
		});
	});

	it("is reported MISSING by info when its media is gone", async () => {
		const project = await writeDocument("saved.openscreen", path.join(root, "gone", "clip.mp4"));

		const out = recorder();
		expect(await runInfoCommand(project, false, out.write)).toBe(1);
		expect(out.text()).toContain("[MISSING]");
	});

	it("packs a portable editor project with distinct camera, audio, image and cursor files", async () => {
		const screen = await make("rec/clip.mp4", "screen");
		await make("rec/clip.mp4.cursor.json", "cursor");
		const file = await writeDocument("edit.json", screen);
		const original = JSON.parse(await fs.readFile(file, "utf8"));
		original.assets[0].cameraTrack = { sourcePath: await make("other/clip.mp4", "camera") };
		original.assets[0].proxyPath = "/stale/path";
		original.transcripts = [
			{
				assetId: original.assets[0].id,
				language: "en",
				sourceDslPath: "/stale/dsl",
				sourceJsonPath: "/stale/json",
				words: [],
				segments: [],
			},
		];
		original.assets.push({
			id: "music",
			label: "Music",
			kind: "audio",
			originalPath: await make("music.wav", "music"),
		});
		original.assets.push({ ...original.assets[0], id: "reuse" });
		original.shaderEffects[0].image = {
			path: await make("poster.png", "poster"),
			width: 8,
			height: 8,
		};
		await fs.writeFile(file, JSON.stringify(original));
		const pack = path.join(root, "packed");
		const out = recorder();
		expect(await runPackCommand(file, pack, true, out.write)).toBe(0);
		const result = JSON.parse(out.text());
		expect(result).toMatchObject({
			event: "done",
			success: true,
			cursorData: true,
			projectPath: path.join(pack, "edit.json"),
		});
		expect(result.files).toHaveLength(6);
		const copy = path.join(root, "new home");
		await fs.rename(pack, copy);
		const target = path.join(copy, "edit.json");
		const raw = await fs.readFile(target, "utf8");
		expect(raw).not.toContain(root);
		expect(raw).not.toContain("proxyPath");
		expect(raw).not.toContain("/stale");
		const doc = JSON.parse(raw);
		expect(doc.assets[0].originalPath).toBe(doc.assets[2].originalPath);
		const info = recorder();
		expect(await runInfoCommand(target, true, info.write)).toBe(0);
		const fields = JSON.parse(info.text());
		const from = (ref: string) => fs.readFile(path.join(copy, ref), "utf8");
		expect(fields.screenVideoPath).toBe(path.join(copy, doc.assets[0].originalPath));
		await expect(from(doc.assets[0].originalPath)).resolves.toBe("screen");
		await expect(from(doc.assets[0].originalPath + ".cursor.json")).resolves.toBe("cursor");
		await expect(from(doc.assets[0].cameraTrack.sourcePath)).resolves.toBe("camera");
		await expect(from(doc.assets[1].originalPath)).resolves.toBe("music");
		await expect(from(doc.shaderEffects[0].image.path)).resolves.toBe("poster");
		const opened = prepareProjectFile(doc, target);
		expect(opened).toMatchObject({
			assets: [
				expect.objectContaining({ originalPath: fields.screenVideoPath }),
				expect.anything(),
				expect.anything(),
			],
		});
		expect(preservePortablePaths(raw, opened, target)).toEqual(doc);
		expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(original);
		await expect(runPackCommand(target, pack, false, recorder().write)).resolves.toBe(0);
	});

	it("refuses relative paths that escape the media folder", async () => {
		const file = await writeDocument("edit.json", "./media/../clip.mp4");
		await expect(runInfoCommand(file, true, recorder().write)).rejects.toThrow(
			"Invalid portable media path",
		);
	});

	it("leaves existing files alone and rolls back a partial backup on missing media", async () => {
		const file = await writeDocument("edit.json", await make("rec/clip.mp4"));
		const destination = path.join(root, "packed");
		const keep = await make("packed/edit.json", "existing");
		await expect(runPackCommand(file, destination, true, recorder().write)).rejects.toThrow(
			"empty folder",
		);
		expect(await fs.readFile(keep, "utf8")).toBe("existing");
		const raw = JSON.parse(await fs.readFile(file, "utf8"));
		raw.assets[0].cameraTrack = { sourcePath: path.join(root, "absent.mp4") };
		await fs.writeFile(file, JSON.stringify(raw));
		const empty = path.join(root, "empty");
		await expect(runPackCommand(file, empty, false, recorder().write)).rejects.toThrow(
			"absent.mp4",
		);
		expect(await fs.readdir(empty)).toEqual([]);
	});
});

describe("writing a CLI take", () => {
	it("publishes a new edit and refuses to replace it, including a race during capture", async () => {
		const target = path.join(root, "take", "edit.json");
		await assertNewEditPath(target);
		await writeRecordingProject(target, { title: "First" });
		await expect(assertNewEditPath(target)).rejects.toThrow("already exists");
		await expect(writeRecordingProject(target, { title: "Second" })).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ title: "First" });
		expect(await fs.readdir(path.dirname(target))).toEqual(["edit.json"]);
	});
	it("keeps the existing legacy output contract", async () => {
		const target = await make("demo.openscreen", "old");
		await assertNewEditPath(target);
		await writeRecordingProject(target, { version: 2 });
		expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ version: 2 });
	});
});
