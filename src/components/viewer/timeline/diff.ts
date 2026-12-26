// What changed between two versions of the same edit, by id.
import { trackGroupId } from "@/lib/ai-edition/document/audioTracks";
import { readSpeedRegions } from "@/lib/ai-edition/document/timeline";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { videoTracksOf } from "./model";

type Entry = { id: string };

/** Singular name and entries of everything the timeline draws, in reading order. */
function parts(document: AxcutDocument): [name: string, entries: Entry[]][] {
	return [
		[
			"clip",
			document.timeline.clips.map(
				({ id, assetId, sourceStartSec, sourceEndSec, timelineStartSec }) => ({
					id,
					assetId,
					sourceStartSec,
					sourceEndSec,
					timelineStartSec,
				}),
			),
		],
		["cut", document.timeline.trimRanges],
		["zoom", document.zoomRanges],
		["layout", document.layoutRegions ?? []],
		["component", document.htmlEffects ?? []],
		["text", document.annotations],
		[
			"speed change",
			readSpeedRegions<Entry & { startMs: number; endMs: number; speed: number }>(document),
		],
		["effect", document.shaderEffectRanges ?? []],
		[
			"track",
			[
				...videoTracksOf(document),
				...document.audioTracks.map((t) => ({ ...t, id: trackGroupId(t) })),
			],
		],
	];
}

function same(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
		same(left[key], right[key]),
	);
}

export interface EditDiff {
	/** Ids to highlight: added or changed. */
	ids: string[];
	/** `2 cuts, 1 zoom added`. Empty when nothing on the timeline changed. */
	summary: string;
}

export function diffEdits(before: AxcutDocument, after: AxcutDocument): EditDiff {
	const ids: string[] = [];
	const counts = { added: [] as string[], changed: [] as string[], removed: [] as string[] };
	const old = parts(before);
	parts(after).forEach(([name, entries], index) => {
		// A track split over several clips is several entries with one id.
		const group = (list: Entry[]) => {
			const map = new Map<string, Entry[]>();
			for (const entry of list) map.set(entry.id, [...(map.get(entry.id) ?? []), entry]);
			return map;
		};
		const previous = group(old[index][1]);
		const next = group(entries);
		const added = [...next.keys()].filter((id) => !previous.has(id));
		const changed = [...next].filter(([id, e]) => previous.has(id) && !same(previous.get(id), e));
		const removed = [...previous.keys()].filter((id) => !next.has(id));
		const say = (n: number) => n + " " + name + (n === 1 ? "" : "s");
		if (added.length) counts.added.push(say(added.length));
		if (changed.length) counts.changed.push(say(changed.length));
		if (removed.length) counts.removed.push(say(removed.length));
		ids.push(...added, ...changed.map(([id]) => id));
	});
	const summary = Object.entries(counts)
		.filter(([, list]) => list.length)
		.map(([verb, list]) => list.join(", ") + " " + verb)
		.join(". ");
	return { ids, summary };
}
