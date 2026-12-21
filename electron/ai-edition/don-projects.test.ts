import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentService } from "./document-service";

describe("Don Recorder project folders", () => {
	let root: string;
	let service: DocumentService;
	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "don-projects-"));
		service = new DocumentService(root, path.join(root, "links"), undefined, undefined, true);
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await fs.rm(root, { recursive: true, force: true });
	});

	it("detects replacements, leaves external writes alone until acknowledged, and rejects stale acknowledgements", async () => {
		const a = await service.createProject("First");
		const b = await service.createProject("Second");
		const id = a.project.id;
		const file = service.filePathFor(id);
		expect(file).toBe(path.join(root, id, "edit.json"));
		expect(service.storedProjectId(file)).toBe(id);
		expect(service.storedProjectId(path.join(root, "bad", "nested", "edit.json"))).toBeUndefined();
		expect(() => service.filePathFor("../escape")).toThrow();
		await service.openForEditor(id);
		expect(await service.checkEdit(id)).toBeNull();
		const replace = async (title: string) => {
			await fs.writeFile(file + ".tmp", JSON.stringify({ ...a, project: { ...a.project, title } }));
			await fs.rename(file + ".tmp", file);
		};
		await replace("One");
		expect((await service.readAllProjects()).map((p) => p.project.title).sort()).toEqual([
			"One",
			"Second",
		]);
		const first = await service.checkEdit(id);
		expect(first?.document.project.title).toBe("One");
		await replace("Two");
		expect(await service.acceptEdit(id, first!.version)).toBe(false);
		await expect(service.saveProject(a)).rejects.toThrow(/changed outside/);
		expect(JSON.parse(await fs.readFile(file, "utf8")).project.title).toBe("Two");
		expect(await fs.readdir(path.dirname(file))).toEqual(["edit.json"]);
		const change = await service.checkEdit(id);
		expect(await service.acceptEdit(id, change!.version)).toBe(true);
		expect(await service.checkEdit(id)).toBeNull();
		await service.saveProject(a);
		expect(await service.checkEdit(id)).toBeNull();
		expect((await service.getProject(b.project.id)).project.title).toBe("Second");
	});

	it("recovers from incomplete file writes and refuses a mismatched project", async () => {
		const doc = await service.createProject("Good");
		const id = doc.project.id;
		const file = service.filePathFor(id);
		const raw = await fs.readFile(file);
		await fs.writeFile(file, "{");
		await expect(service.checkEdit(id)).rejects.toThrow();
		await expect(service.saveProject(doc)).rejects.toThrow();
		expect(await fs.readFile(file, "utf8")).toBe("{");
		await fs.writeFile(file, JSON.stringify({ ...doc, project: { ...doc.project, id: "wrong" } }));
		await expect(service.checkEdit(id)).rejects.toThrow(/project.id/);
		await expect(service.openForEditor(id)).rejects.toThrow(/folder/);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		expect((await service.readAllProjectsReport()).unreadable).toEqual([file]);
		await fs.writeFile(file, raw);
		expect(await service.checkEdit(id)).toBeNull();
	});

	it("keeps a legacy backdrop local to the imported project", async () => {
		const original = await service.createProject("Old");
		const appearance = {
			padding: 18,
			wallpaper: "linear-gradient(red, blue)",
			borderRadius: 12,
			cursorSize: 1.5,
			webcamReactiveZoom: true,
		};
		await service.saveProject({ ...original, legacyEditor: appearance });
		const next = await service.createProject("New");
		expect(next.legacyEditor).toMatchObject({
			padding: 0,
			wallpaper: "#000000",
			borderRadius: 0,
			cursorSize: 1.5,
			webcamReactiveZoom: false,
		});
		expect((await service.getProject(original.project.id)).legacyEditor).toEqual(appearance);
	});

	it("still edits flat projects and preserves adjacent media through deletion", async () => {
		const legacy = new DocumentService(root, path.join(root, "links"));
		const original = await legacy.createProject("Old");
		const id = original.project.id;
		expect(service.filePathFor(id)).toBe(legacy.filePathFor(id));
		await service.openForEditor(id);
		await service.saveProject(original);
		const next = await service.createProject("New");
		const file = service.filePathFor(next.project.id);
		const media = path.join(path.dirname(file), "kept.txt");
		await fs.writeFile(media, "keep");
		await expect(
			service.deleteProjectAfter(next.project.id, async () => {
				throw new Error("cancel");
			}),
		).rejects.toThrow("cancel");
		await service.openForEditor(next.project.id);
		await service.deleteProjectAfter(next.project.id, async () => undefined);
		expect(await fs.readFile(media, "utf8")).toBe("keep");
		expect((await service.listProjects()).map((p) => p.id)).toEqual([id]);
	});
});
