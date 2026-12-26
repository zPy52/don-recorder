// Project inspection and portable copy commands live outside cliMain.ts so they
// carry no `electron` import and stay unit-testable — the caller passes the
// writer, so nothing here knows about process.stdout either.

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { programmeDurationSec } from "../../src/lib/ai-edition/document/timeline";
import { isAxcutDocumentFile, parseDocumentFile } from "../../src/lib/ai-edition/schema";
import { videoTrackProblems } from "../../src/lib/ai-edition/tracks/videoTracks";
import { DocumentService } from "../ai-edition/document-service";
import { writeFileReplacing } from "../atomic-rename";
import { packDocument, resolveDocumentMedia } from "../media/portableProject";

/** Writes one already-newline-terminated chunk of CLI output. */
export type CliWriter = (text: string) => void;

/** Refuse an existing edit before starting a new take. A second check at
 * publication protects an edit the user or agent creates while recording. */
export async function assertNewEditPath(destination: string) {
	if (!/\.json$/i.test(destination)) return;
	try {
		await fs.lstat(destination);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	throw new Error("Use a new --project path. An edit already exists at " + destination);
}

export async function writeRecordingProject(destination: string, data: unknown) {
	const bytes = Buffer.from(JSON.stringify(data, null, 2));
	await fs.mkdir(path.dirname(destination), { recursive: true });
	if (!/\.json$/i.test(destination)) return writeFileReplacing(destination, bytes);

	// Publish the completed file without replacing anything at the target.
	// Removable drives such as exFAT may not support links.
	const temp = destination + "." + randomUUID() + ".tmp";
	try {
		await fs.writeFile(temp, bytes, { flag: "wx", flush: true });
		try {
			await fs.link(temp, destination);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOTSUP" && code !== "EPERM" && code !== "ENOSYS") throw error;
			await fs.copyFile(temp, destination, constants.COPYFILE_EXCL);
		}
	} finally {
		await fs.rm(temp, { force: true }).catch(() => undefined);
	}
}

/** --active intentionally does not parse the file. An agent can locate and fix
 * even an unfinished edit. Never fall back to another recent project. */
export async function runProjectsCommand(
	projectsRoot: string,
	activeOnly: boolean,
	json: boolean,
	out: CliWriter,
): Promise<number> {
	const service = new DocumentService(projectsRoot, "", undefined, true);
	const id = await service.projectOpenInEditor();
	const activeProjectPath = id ? service.filePathFor(id) : null;
	if (activeOnly) {
		if (!activeProjectPath) throw new Error("No project is open in the Don Recorder editor.");
		out((json ? JSON.stringify({ id, projectPath: activeProjectPath }) : activeProjectPath) + "\n");
		return 0;
	}
	const { documents, unreadable } = await service.readAllProjectsReport({ readOnly: true });
	const projects = documents
		.map((doc) => ({
			id: doc.project.id,
			title: doc.project.title,
			updatedAt: doc.project.updatedAt,
			assetCount: doc.assets.length,
			durationSec: programmeDurationSec(doc),
			active: doc.project.id === id,
			projectPath: service.filePathFor(doc.project.id),
		}))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	if (json) out(JSON.stringify({ activeProjectPath, projects, unreadable }) + "\n");
	else {
		if (!projects.length) out("No projects in the library.\n");
		for (const project of projects) {
			out((project.active ? "* " : "  ") + project.title + "\t" + project.projectPath + "\n");
		}
		for (const file of unreadable) out("  [Unreadable] " + file + "\n");
	}
	return 0;
}

export interface PackedProjectData {
	version?: number;
	media?: { screenVideoPath?: string; webcamVideoPath?: string; cursorCaptureMode?: string };
	videoPath?: string;
	editor?: Record<string, unknown>;
}

const isFile = (candidate: string): Promise<boolean> =>
	fs
		.stat(candidate)
		.then((stats) => stats.isFile())
		.catch(() => false);

/** Copies a project and everything it references into one portable folder. */
export async function runPackCommand(
	projectPath: string,
	outDir: string,
	json: boolean,
	out: CliWriter,
): Promise<number> {
	const emit = (message: string) => {
		if (!json) out(`${message}\n`);
	};

	const raw = await fs.readFile(projectPath, "utf8");
	const parsed: unknown = JSON.parse(raw);
	if (isAxcutDocumentFile(parsed)) {
		const doc = resolveDocumentMedia(parseDocumentFile(parsed), projectPath);
		const result = await packDocument(doc, outDir);
		if (json) out(JSON.stringify({ event: "done", success: true, ...result }) + "\n");
		else emit("Packed project → " + result.projectPath);
		return 0;
	}
	const data = parsed as PackedProjectData;
	const media = data.media ?? (data.videoPath ? { screenVideoPath: data.videoPath } : undefined);
	const screenVideoPath = media?.screenVideoPath;
	if (!screenVideoPath) {
		throw new Error("Project file does not reference a screen video");
	}

	const projectDir = path.dirname(path.resolve(projectPath));
	const resolveSource = async (mediaPath: string): Promise<string> => {
		if (await isFile(mediaPath)) return mediaPath;
		// Moved project: the stored absolute path is stale but the media travelled
		// with the .openscreen file. Same rule as the loader's sibling fallback.
		const sibling = path.join(projectDir, path.basename(mediaPath));
		if (await isFile(sibling)) return sibling;
		throw new Error(`Referenced media not found: ${mediaPath}`);
	};

	await fs.mkdir(outDir, { recursive: true });

	const copied: string[] = [];
	const copyIn = async (sourcePath: string): Promise<string> => {
		const ext = path.extname(sourcePath);
		const stem = path.basename(sourcePath, ext);
		let destination = path.join(outDir, stem + ext);
		// Screen and webcam can share a basename across directories; don't overwrite.
		for (let n = 1; copied.includes(destination); n++) {
			destination = path.join(outDir, `${stem}-${n}${ext}`);
		}
		if (path.resolve(sourcePath) !== path.resolve(destination)) {
			await fs.copyFile(sourcePath, destination);
		}
		copied.push(destination);
		return destination;
	};

	const screenSource = await resolveSource(screenVideoPath);
	const newScreenPath = await copyIn(screenSource);

	let newWebcamPath: string | undefined;
	if (media.webcamVideoPath) {
		newWebcamPath = await copyIn(await resolveSource(media.webcamVideoPath));
	}

	// Cursor telemetry sidecar sits at "<video path>.cursor.json".
	const cursorSidecar = `${screenSource}.cursor.json`;
	const hasCursorData = await isFile(cursorSidecar);
	if (hasCursorData) {
		await copyIn(cursorSidecar);
	}

	const packedProject: PackedProjectData = {
		...data,
		media: {
			...media,
			screenVideoPath: newScreenPath,
			...(newWebcamPath ? { webcamVideoPath: newWebcamPath } : {}),
		},
	};
	delete packedProject.videoPath;
	const packedProjectPath = path.join(outDir, path.basename(projectPath));
	await fs.writeFile(packedProjectPath, JSON.stringify(packedProject, null, 2), "utf8");

	if (json) {
		out(
			`${JSON.stringify({
				event: "done",
				success: true,
				projectPath: packedProjectPath,
				files: [packedProjectPath, ...copied],
				cursorData: hasCursorData,
			})}\n`,
		);
	} else {
		emit(`Packed project → ${packedProjectPath}`);
		for (const file of copied) {
			emit(`  + ${path.basename(file)}`);
		}
		if (!hasCursorData) {
			emit("  (no cursor telemetry sidecar found)");
		}
		emit(
			"The folder is self-contained: if the stored paths go stale after moving it, the loader falls back to files next to the project.",
		);
	}
	return 0;
}

/** Prints what a project references and whether its media is still reachable. */
export async function runInfoCommand(
	projectPath: string,
	json: boolean,
	out: CliWriter,
): Promise<number> {
	const raw = await fs.readFile(projectPath, "utf8");
	const parsed: unknown = JSON.parse(raw);
	const doc = isAxcutDocumentFile(parsed)
		? resolveDocumentMedia(parseDocumentFile(parsed), projectPath)
		: null;
	const fields = doc ? documentInfoFields(doc) : legacyInfoFields(parsed as PackedProjectData);
	const screenVideoPath = fields.screenVideoPath;
	const mediaExists = screenVideoPath
		? await fs
				.access(screenVideoPath)
				.then(() => true)
				.catch(() => false)
		: false;

	const summary = {
		projectPath,
		version: fields.version,
		screenVideoPath,
		screenVideoExists: mediaExists,
		webcamVideoPath: fields.webcamVideoPath,
		cursorCaptureMode: fields.cursorCaptureMode,
		exportFormat: fields.exportFormat,
		exportQuality: fields.exportQuality,
		aspectRatio: fields.aspectRatio,
		zoomRegions: fields.zoomRegions,
		trimRegions: fields.trimRegions,
		speedRegions: fields.speedRegions,
		annotationRegions: fields.annotationRegions,
		shaderEffectRegions: fields.shaderEffectRegions,
		// A concise edit list for an agent, without full transcripts, source code,
		// style defaults or binary media. All times retain their on-disk units.
		...(doc
			? {
					edits: {
						projectId: doc.project.id,
						title: doc.project.title,
						durationSec: programmeDurationSec(doc),
						clips: doc.timeline.clips.map(
							({
								id,
								assetId,
								sourceStartSec,
								sourceEndSec,
								timelineStartSec,
								timelineEndSec,
							}) => ({
								id,
								assetId,
								sourceStartSec,
								sourceEndSec,
								timelineStartSec,
								timelineEndSec,
							}),
						),
						trimRanges: doc.timeline.trimRanges,
						zoomRanges: doc.zoomRanges,
						layoutRegions: doc.layoutRegions ?? [],
						htmlEffects: (doc.htmlEffects ?? []).map(({ id, startMs, endMs, x, y, w }) => ({
							id,
							startMs,
							endMs,
							x,
							y,
							w,
						})),
						videoTracks: doc.videoTracks,
						audioTracks: doc.audioTracks.map(
							({ id, assetId, label, kind, startMs, endMs, offsetMs, muted }) => ({
								id,
								assetId,
								label,
								kind,
								startMs,
								endMs,
								offsetMs,
								muted,
							}),
						),
						problems: videoTrackProblems(doc),
						transcripts: doc.transcripts.map((t) => t.assetId),
					},
				}
			: {}),
	};

	if (json) {
		out(`${JSON.stringify(summary)}\n`);
	} else {
		out(
			[
				`Project:  ${summary.projectPath} (version ${summary.version ?? "?"})`,
				`Video:    ${summary.screenVideoPath ?? "(none)"}${mediaExists ? "" : "  [MISSING]"}`,
				`Webcam:   ${summary.webcamVideoPath ?? "(none)"}`,
				`Cursor:   ${summary.cursorCaptureMode ?? "(unknown)"}`,
				`Export:   ${summary.exportFormat ?? "?"} / ${summary.exportQuality ?? "?"} / ${summary.aspectRatio ?? "?"}`,
				`Timeline: ${summary.zoomRegions} zooms, ${summary.trimRegions} trims, ${summary.speedRegions} speed regions, ${summary.annotationRegions} annotations, ${summary.shaderEffectRegions} shaders, ${doc?.htmlEffects?.length ?? 0} HTML effects, ${doc?.layoutRegions?.length ?? 0} layouts, ${doc?.videoTracks.length ?? 0} added video, ${doc?.audioTracks.length ?? 0} added sound`,
				...(doc ? videoTrackProblems(doc).map((problem) => `Problem:  ${problem}`) : []),
			].join("\n") + "\n",
		);
	}
	return summary.screenVideoPath && !mediaExists ? 1 : 0;
}

/** What `don info` reports, read off either shape of project file. */
interface ProjectInfoFields {
	/** The v2 `version`, or a document's `schemaVersion`. */
	version: number | null;
	screenVideoPath: string | null;
	webcamVideoPath: string | null;
	cursorCaptureMode: string | null;
	exportFormat: string | null;
	exportQuality: string | null;
	aspectRatio: string | null;
	zoomRegions: number;
	trimRegions: number;
	speedRegions: number;
	annotationRegions: number;
	/** Shader effect regions (stored fragments, like the other counts). A v2 project has none. */
	shaderEffectRegions: number;
}

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

function legacyInfoFields(data: PackedProjectData): ProjectInfoFields {
	const editor = data.editor ?? {};
	const count = (key: string) =>
		Array.isArray(editor[key]) ? (editor[key] as unknown[]).length : 0;
	return {
		version: data.version ?? null,
		screenVideoPath: data.media?.screenVideoPath ?? data.videoPath ?? null,
		webcamVideoPath: data.media?.webcamVideoPath ?? null,
		cursorCaptureMode: data.media?.cursorCaptureMode ?? null,
		exportFormat: stringOrNull(editor.exportFormat),
		exportQuality: stringOrNull(editor.exportQuality),
		aspectRatio: stringOrNull(editor.aspectRatio),
		zoomRegions: count("zoomRegions"),
		trimRegions: count("trimRegions"),
		speedRegions: count("speedRegions"),
		annotationRegions: count("annotationRegions"),
		shaderEffectRegions: 0,
	};
}

/**
 * A project the editor saved. Its media is the primary asset; the export settings are only
 * there when a migrated v2 project left them in `legacyEditor` (the ExportDialog keeps its own).
 * Speed regions live in `legacyEditor.speedRegions`, not `timeline.speedRanges`: that is where
 * the editor writes them and where the scene reads them (`sceneDescription.ts`).
 */
function documentInfoFields(doc: ReturnType<typeof parseDocumentFile>): ProjectInfoFields {
	const primary =
		doc.assets.find((asset) => asset.id === doc.project.primaryAssetId) ?? doc.assets[0];
	const editor = doc.legacyEditor ?? {};
	return {
		version: doc.schemaVersion,
		screenVideoPath: primary?.originalPath ?? null,
		webcamVideoPath: primary?.cameraTrack?.sourcePath ?? null,
		cursorCaptureMode: null,
		exportFormat: stringOrNull(editor.exportFormat),
		exportQuality: stringOrNull(editor.exportQuality),
		aspectRatio: stringOrNull(editor.aspectRatio),
		zoomRegions: doc.zoomRanges.length,
		trimRegions: doc.timeline.trimRanges.length,
		speedRegions: Array.isArray(editor.speedRegions) ? editor.speedRegions.length : 0,
		annotationRegions: doc.annotations.length,
		shaderEffectRegions: doc.shaderEffectRanges?.length ?? 0,
	};
}
