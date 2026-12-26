// `don align`: line a camera or sound file up with the take, print the tracks, and with --write
// add them to edit.json. No Electron import, like projectCommands.ts.

import fs from "node:fs/promises";
import { isAxcutDocumentFile, parseDocumentFile } from "../../src/lib/ai-edition/schema";
import { planMediaTrack } from "../../src/lib/ai-edition/tracks/planMediaTrack";
import { writeFileReplacing } from "../atomic-rename";
import { alignAddedFile, readAddedFile } from "../media/addedMedia";
import { resolveDocumentMedia } from "../media/portableProject";
import type { CliAlignCommand } from "./args";
import type { CliWriter } from "./projectCommands";

async function readEdit(projectPath: string) {
	const raw: unknown = JSON.parse(await fs.readFile(projectPath, "utf8"));
	if (!isAxcutDocumentFile(raw)) throw new Error("align needs an edit.json project.");
	const document = resolveDocumentMedia(parseDocumentFile(raw), projectPath);
	return { raw: raw as Record<string, unknown>, document };
}

export async function runAlignCommand(
	command: CliAlignCommand & { json?: boolean },
	copiesDir: string,
	out: CliWriter,
): Promise<number> {
	const { projectPath, filePath, atSec, write, json } = command;
	const before = await readEdit(projectPath);
	const file = await readAddedFile(filePath, copiesDir);
	const { alignment, confidence } = await alignAddedFile(before.document, file);
	// Aligning takes a while and the editor or an agent may have saved meanwhile: the tracks are
	// planned on, and added to, the file as it is now.
	const { raw, document } = await readEdit(projectPath);
	const plan = planMediaTrack(document, file, alignment, atSec, "agent");
	const isNew = !document.assets.some((asset) => asset.id === plan.asset.id);
	const added = {
		assets: isNew ? [plan.asset] : [],
		videoTracks: plan.videoTracks,
		audioTracks: plan.audioTracks,
	};
	if (write) {
		// Only these lists grow. The rest is written back as it was read, not as the app knows it.
		const next = { ...raw };
		for (const [key, entries] of Object.entries(added)) {
			next[key] = [...((raw[key] as unknown[] | undefined) ?? []), ...entries];
		}
		await writeFileReplacing(projectPath, Buffer.from(JSON.stringify(next, null, 2)));
	}

	const summary = {
		aligned: plan.aligned,
		offsetSec: Math.round(plan.offsetSec * 1e4) / 1e4,
		confidence: Math.round(confidence * 100) / 100,
		driftPpm: Math.round((alignment?.driftPpm ?? 0) * 10) / 10,
		written: write,
		// Paste these into the lists of the same name.
		add: added,
	};
	if (json) {
		out(`${JSON.stringify(summary)}\n`);
		return 0;
	}
	const where = `${summary.offsetSec} s on the ruler`;
	out(
		`${[
			plan.aligned
				? `Aligned:    the file starts at ${where}`
				: `Not aligned: the sound does not match a recording. Placed at ${where}`,
			`Confidence: ${summary.confidence}`,
			`Drift:      ${summary.driftPpm} ppm${plan.aligned && alignment && alignment.pieces.length > 1 ? " (corrected)" : ""}`,
			write ? `Added to ${projectPath}` : "Add to edit.json, or run again with --write:",
			...(write ? [] : [JSON.stringify(added, null, 2)]),
		].join("\n")}\n`,
	);
	return 0;
}
