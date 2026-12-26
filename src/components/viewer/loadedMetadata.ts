import {
	documentAfterProbedDuration,
	PLACEHOLDER_DURATION_SEC,
} from "@/lib/ai-edition/document/timeline";
import { saveWithDeadline, useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { isSeedingNativeRecording, reportReadyRecording } from "./recordingImport";

/**
 * Folds the length a <video> reported into the document. Runs from the write queue, so
 * every store read is made here: by now the user may have another project open, and
 * `originatingProjectId` is what tells.
 */
export async function runLoadedMetadataWrite(
	durationSec: number,
	assetId: string,
	originatingProjectId: string | undefined,
	deps: {
		reportReady?: (projectId: string) => Promise<void>;
		saveTimeoutMs?: number;
	} = {},
): Promise<void> {
	// MediaRecorder WebMs report NaN or Infinity. They get a placeholder length, but only
	// to seed an empty timeline: it never replaces a length that was measured.
	const finite = Number.isFinite(durationSec) && durationSec > 0;
	const state = useProjectStore.getState();
	// The recording handoff publishes the asset before it saves the native duration.
	if (!finite && isSeedingNativeRecording(state.document, assetId)) return;
	const next =
		finite || state.document?.timeline.clips.length === 0
			? documentAfterProbedDuration(
					state.document,
					assetId,
					finite ? durationSec : PLACEHOLDER_DURATION_SEC,
					originatingProjectId,
				)
			: null;
	if (next) {
		// Not an undo step: nobody made this edit. Bounded, because a main process that
		// stops answering would otherwise hold the queue and every write behind it.
		const saved = await saveWithDeadline(
			state.saveDocument(next, { history: false, protectLiveEdits: true }),
			deps.saveTimeoutMs,
		);
		if (saved !== true) return;
	}
	// Another project may own the window now. Only the original take can be ready.
	const settled = useProjectStore.getState().document;
	if (!settled || settled.project.id !== originatingProjectId || !settled.assets.length) return;
	await (deps.reportReady ?? reportReadyRecording)(settled.project.id);
}
