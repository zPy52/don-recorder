import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseDocumentFile } from "../../src/lib/ai-edition/schema";
import { projectFrameIndices } from "../media/projectFrames";
import { type CliFrameCommand, parseCliArgs } from "./args";
import { renderProjectFrame } from "./frameCommand";

const projectPath = path.resolve("examples/first-light/edit.json");
const parse = (...args: string[]) => parseCliArgs(["dawn", "frame", ...args], 1);

describe("dawn frame", () => {
	let command: CliFrameCommand;
	let dir: string;
	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "dawn-frame-"));
		command = {
			kind: "frame",
			projectPath,
			atSec: 3,
			fps: 30,
			width: 800,
			outPath: path.join(dir, "check.jpg"),
		};
	});
	afterEach(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	it("parses a ruler time, a new JPEG path, the export grid and maximum width", () => {
		expect(parse("edit.json", "--at", "0", "-o", "check.jpg")).toEqual({
			kind: "frame",
			projectPath: path.resolve("edit.json"),
			outPath: path.resolve("check.jpg"),
			atSec: 0,
			fps: 60,
			width: 1280,
			json: false,
		});
		expect(
			parse(
				projectPath,
				"--at",
				"3",
				"--width",
				"800",
				"--out",
				command.outPath,
				"--fps",
				"30",
				"--json",
			),
		).toEqual({ ...command, json: true });
	});

	it.each([
		["--at", "-1"],
		["--at", "NaN"],
		["--width", "0"],
		["--fps", "75"],
		["--out", "edit.json"],
		["--unknown", "30"],
	])("refuses invalid %s %s", (option, value) => {
		expect(parse(projectPath, "--at", "1", "-o", "test.jpg", option, value)).toMatchObject({
			kind: "error",
		});
	});
	it("requires an input, an explicit time and a destination", () => {
		expect(parse("--at", "0", "-o", "test.jpg")).toMatchObject({ kind: "error" });
		expect(parse(projectPath, "-o", "test.jpg")).toMatchObject({ kind: "error" });
		expect(parse(projectPath, "--at", "0")).toMatchObject({ kind: "error" });
	});
	it("projects a cut, speed and the final boundary on the export grid", async () => {
		const document = parseDocumentFile(JSON.parse(await fs.readFile(projectPath, "utf8")));
		expect(projectFrameIndices(document, [0, 1.5, 2, 2.25, 2.5, 3, 5], 30)).toEqual([
			0, 45, 60, 60, 60, 75, 134,
		]);
		document.legacyEditor = { speedRegions: [{ id: "fast", startMs: 0, endMs: 1000, speed: 2 }] };
		expect(projectFrameIndices(document, [0, 1, 1.5, 2, 2.25, 2.5, 3, 5], 30)).toEqual([
			0, 15, 30, 45, 45, 45, 60, 119,
		]);
	});
	it("shows the last visible frame when the ruler ends in a cut", async () => {
		const doc = parseDocumentFile(JSON.parse(await fs.readFile(projectPath, "utf8")));
		doc.timeline.trimRanges[0].endSec = 5;
		expect(projectFrameIndices(doc, [1.5, 2, 4, 5], 30)).toEqual([45, 59, 59, 59]);
	});
	it("uses the portable media, moves the camera and keeps the full scene", async () => {
		const original = await fs.readFile(projectPath, "utf8");
		const renderFrames = vi.fn(async () => [
			{ index: 75, width: 800, height: 450, jpeg: Buffer.from("JPEG") },
		]);
		const result = await renderProjectFrame(command, { renderFrames });
		expect(result).toMatchObject({ frame: 75, atSec: 3, outputSec: 2.5, projectId: "dawn_demo" });
		expect(renderFrames).toHaveBeenCalledWith(
			expect.arrayContaining([
				expect.objectContaining({
					screenPath: path.join(path.dirname(projectPath), "media", "source-001.mp4"),
					webcamPath: path.join(path.dirname(projectPath), "media", "source-002.mp4"),
				}),
			]),
			expect.stringContaining("agenda"),
			30,
			[75],
			800,
		);
		expect(await fs.readFile(command.outPath, "utf8")).toBe("JPEG");
		expect(await fs.readFile(projectPath, "utf8")).toBe(original);
		await expect(renderProjectFrame(command, { renderFrames })).rejects.toMatchObject({
			code: "EEXIST",
		});
	});
	it("fails on an out-of-range time or absent frame without writing a placeholder", async () => {
		const renderer = { renderFrames: vi.fn(async () => null) };
		await expect(renderProjectFrame({ ...command, atSec: 6 }, renderer)).rejects.toThrow(
			"past the end",
		);
		expect(renderer.renderFrames).not.toHaveBeenCalled();
		await expect(renderProjectFrame(command, renderer)).rejects.toThrow("compositor");
		await expect(fs.stat(command.outPath)).rejects.toMatchObject({ code: "ENOENT" });
	});
});
