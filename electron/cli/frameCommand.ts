import fs from "node:fs/promises";
import path from "node:path";
import { isAxcutDocumentFile, parseDocumentFile } from "../../src/lib/ai-edition/schema";
import { buildNativeClipList, buildSceneDescription } from "../../src/native/sceneDescription";
import { resolveDocumentMedia } from "../media/portableProject";
import { projectFrameIndices } from "../media/projectFrames";
import type { CompositorViewService } from "../native-bridge/services/compositorViewService";
import type { CliFrameCommand } from "./args";

export async function renderProjectFrame(
	command: CliFrameCommand,
	renderer: Pick<CompositorViewService, "renderFrames">,
) {
	const { projectPath, outPath, atSec, fps } = command;
	const raw: unknown = JSON.parse(await fs.readFile(projectPath, "utf8"));
	if (!isAxcutDocumentFile(raw))
		throw new Error(
			"Open this legacy project in Don Recorder first and use its live edit.json path.",
		);
	const doc = resolveDocumentMedia(parseDocumentFile(raw), projectPath);
	const end = Math.max(0, ...doc.timeline.clips.map((clip) => clip.timelineEndSec));
	const clips = buildNativeClipList(doc);
	if (!clips.length) throw new Error("There are no visible clips in this edit.");
	if (atSec > end)
		throw new Error("The requested time is past the end of the ruler (" + end + " seconds).");
	const [index] = projectFrameIndices(doc, [atSec], fps);
	const scene = JSON.stringify(buildSceneDescription(doc));
	const frames = await renderer.renderFrames(clips, scene, fps, [index], command.width);
	const frame = frames?.find((item) => item.index === index);
	if (!frame?.jpeg.length) throw new Error("The native compositor could not render this frame.");
	await fs.mkdir(path.dirname(outPath), { recursive: true });
	// A check should never overwrite a project asset, including a JPEG used in an overlay.
	await fs.writeFile(outPath, frame.jpeg, { flag: "wx" });
	return {
		projectId: doc.project.id,
		atSec,
		fps,
		frame: index,
		outputSec: index / fps,
		outputPath: outPath,
	};
}
