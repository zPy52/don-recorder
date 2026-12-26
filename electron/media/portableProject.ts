import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	type AxcutDocument,
	isAxcutDocumentFile,
	parseDocumentFile,
} from "../../src/lib/ai-edition/schema";
import { readWallpaper } from "../../src/lib/wallpaper";

type MediaKind = "video" | "audio" | "image";
const formats = {
	video: /\.(?:mp4|mov|webm|mkv|avi|m4v|wmv|flv|ts)$/i,
	audio: /\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus)$/i,
	image: /\.(?:png|jpe?g|webp)$/i,
};
const prefix = "./media/";

// Only known file fields are rewritten. An overlay string or transcript that happens
// to contain a filename must survive the round trip verbatim.
function mapMedia(document: AxcutDocument, visit: (source: string, kind: MediaKind) => string) {
	const doc = structuredClone(document);
	for (const asset of doc.assets) {
		asset.originalPath = visit(asset.originalPath, asset.kind);
		const camera = asset.cameraTrack;
		if (camera) camera.sourcePath = visit(camera.sourcePath, "video");
	}
	for (const { image } of doc.shaderEffects ?? []) {
		if (image) image.path = visit(image.path, "image");
	}
	const wallpaper = doc.legacyEditor?.wallpaper;
	if (doc.legacyEditor && typeof wallpaper === "string") {
		const source = wallpaper.startsWith(prefix) ? wallpaper : readWallpaper(wallpaper);
		if (source.startsWith(prefix) || path.isAbsolute(source)) {
			const target = visit(source, "image");
			doc.legacyEditor.wallpaper = path.isAbsolute(target) ? pathToFileURL(target).href : target;
		}
	}
	return doc;
}

function resolveRelative(source: string, kind: MediaKind, projectPath: string) {
	if (!source.startsWith(prefix)) return source;
	const name = source.slice(prefix.length);
	if (!/^[\w.-]+$/.test(name) || !formats[kind].test(name)) {
		throw new Error("Invalid portable media path: " + source);
	}
	return path.join(path.dirname(path.resolve(projectPath)), "media", name);
}

/** Portable projects are read relative to edit.json, never the application's working directory. */
export function resolveDocumentMedia(doc: AxcutDocument, projectPath: string) {
	return mapMedia(doc, (source, kind) => resolveRelative(source, kind, projectPath));
}

export function prepareProjectFile(raw: unknown, projectPath: string) {
	return isAxcutDocumentFile(raw) ? resolveDocumentMedia(parseDocumentFile(raw), projectPath) : raw;
}

// Captioning writes to the original project, unlike importing it into the library.
// Retain relative references so the folder is still portable after that write.
export function preservePortablePaths(
	original: string | null,
	updated: unknown,
	projectPath: string,
) {
	if (!original || !original.includes(prefix) || !isAxcutDocumentFile(updated)) return updated;
	const sources = new Map<string, string>();
	mapMedia(parseDocumentFile(JSON.parse(original)), (source, kind) => {
		if (source.startsWith(prefix)) sources.set(resolveRelative(source, kind, projectPath), source);
		return source;
	});
	return mapMedia(parseDocumentFile(updated), (source) => sources.get(source) ?? source);
}

export async function packDocument(document: AxcutDocument, destination: string) {
	const root = path.resolve(destination);
	const mediaDir = path.join(root, "media");
	const projectPath = path.join(root, "edit.json");
	const sources = new Map<string, string>();
	const doc = mapMedia(document, (source, kind) => {
		if (!path.isAbsolute(source) || !formats[kind].test(source)) {
			throw new Error("Unsupported " + kind + " path: " + source);
		}
		const existing = sources.get(source);
		if (existing) return existing;
		const name =
			prefix +
			"source-" +
			String(sources.size + 1).padStart(3, "0") +
			path.extname(source).toLowerCase();
		sources.set(source, name);
		return name;
	});
	// Caches are machine-specific and can be recreated. The portable copy has its own edit file.
	for (const transcript of doc.transcripts) {
		delete transcript.sourceJsonPath;
		delete transcript.sourceDslPath;
	}
	for (const asset of doc.assets) {
		delete asset.proxyPath;
		delete asset.waveformPath;
	}
	await fs.mkdir(root, { recursive: true });
	if ((await fs.readdir(root)).length)
		throw new Error("Choose a new or empty folder for the copy.");
	await fs.mkdir(mediaDir);
	const copied: string[] = [];
	let cursorData = false;
	const copy = async (source: string, target: string, optional = false) => {
		const info = await fs.lstat(source).catch((error) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});
		if (!info && optional) return false;
		if (!info?.isFile())
			throw new Error("Referenced media missing or not a regular file: " + source);
		await fs.copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
		copied.push(target);
		return true;
	};
	try {
		for (const [source, relative] of sources) {
			const target = path.join(root, relative);
			await copy(source, target);
			if (
				formats.video.test(source) &&
				(await copy(source + ".cursor.json", target + ".cursor.json", true))
			) {
				cursorData = true;
			}
		}
		const file = await fs.open(projectPath, "wx");
		copied.unshift(projectPath);
		try {
			await file.writeFile(JSON.stringify(doc, null, 2) + "\n");
		} finally {
			await file.close();
		}
		return { projectPath, files: copied, cursorData };
	} catch (error) {
		await Promise.allSettled(copied.map((file) => fs.unlink(file)));
		await fs.rmdir(mediaDir).catch(() => undefined);
		throw error;
	}
}
