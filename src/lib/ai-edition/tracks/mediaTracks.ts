/** Adding a camera file or a sound file to the open project, and taking it out again. */
import { useProjectStore, waitForDocumentSaves } from "../store/projectStore";
import { planMediaTrack, removeMediaTrackFrom } from "./planMediaTrack";

export interface AddedTrack {
	/** In `videoTracks` and `audioTracks`: a drifting or cut-up file takes several. */
	trackIds: string[];
	label: string;
	/** False when no recording is known to have heard the same thing: it is at `atSec` then. */
	aligned: boolean;
	/** Ruler second at which the file starts: negative when it was already running. */
	offsetSec: number;
	confidence: number;
}

/** One change at a time: each is planned on the document the one before it left. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
	const turn = queue.then(work);
	queue = turn.catch(() => undefined);
	return turn;
}

function openProject() {
	const { projectId, document } = useProjectStore.getState();
	if (!projectId || !document) throw new Error("Open a recording first.");
	return { projectId, document };
}

/** `filePath` read, lined up by sound with the take and saved as tracks. Throws with a message
 *  for the user when the file cannot be used. Reading and aligning an hour takes a minute or
 *  so, and nothing changes until both are done. */
export function addMediaTrack(filePath: string, opts?: { atSec?: number }): Promise<AddedTrack> {
	// Where the playhead is now, not where it is once the file has been read.
	const atSec = opts?.atSec ?? useProjectStore.getState().currentTimeSec;
	return inTurn(async () => {
		const { projectId, document } = openProject();
		const { file, alignment, confidence } = await window.electronAPI.readMedia(filePath, {
			assets: document.assets,
			timeline: document.timeline,
		});
		await waitForDocumentSaves();
		const now = openProject();
		if (now.projectId !== projectId) throw new Error("Another recording was opened meanwhile.");
		const plan = planMediaTrack(now.document, file, alignment, atSec, "user");
		if (!(await useProjectStore.getState().saveDocument(plan.document, { history: true }))) {
			throw new Error(`"${file.label}" could not be added: the project was not saved.`);
		}
		return {
			trackIds: [...plan.videoTracks, ...plan.audioTracks].map((track) => track.id),
			label: file.label,
			aligned: plan.aligned,
			offsetSec: plan.offsetSec,
			confidence,
		};
	});
}

/** Take out the track with this id, from `videoTracks` or `audioTracks`: every piece of its file,
 *  and with a picture the sound that came with it. The file on disk stays. */
export function removeMediaTrack(id: string): Promise<void> {
	return inTurn(async () => {
		await waitForDocumentSaves();
		const { document } = openProject();
		const next = removeMediaTrackFrom(document, id);
		if (next === document) return;
		if (!(await useProjectStore.getState().saveDocument(next, { history: true }))) {
			throw new Error("The track could not be removed: the project was not saved.");
		}
	});
}

/** Ask for files to add. Empty when cancelled. */
export function pickMediaFiles(): Promise<string[]> {
	return window.electronAPI.pickMedia();
}
