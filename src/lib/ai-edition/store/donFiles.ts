import { useEffect, useState } from "react";
import { useProjectStore, waitForDocumentSaves } from "./projectStore";

export const FILE_CONFLICT = "Your change and edit.json disagree";

export async function flushProject() {
	if ((await waitForDocumentSaves()) !== "idle") return false;
	const state = useProjectStore.getState();
	if (!state.document || !state.dirty) return true;
	return state.saveDocument(state.document, { history: false, protectLiveEdits: true });
}

/**
 * Follows a project's edit.json: loads outside edits and saves interrupted local ones.
 * Returns why the file on disk is not what the window shows, or "".
 */
export function useDonFile(id: string | null): string {
	const [error, setError] = useState("");
	const dirty = useProjectStore((s) => s.dirty);
	const revision = useProjectStore((s) => s.revision);
	useEffect(() => {
		const api = window.electronAPI?.donEdit;
		setError("");
		if (!api || !id) return;
		let disposed = false;
		let timer: number;
		const check = async () => {
			try {
				const edit = await api(id, "check");
				if (disposed) return;
				if (!edit) {
					setError("");
					return;
				}
				const state = useProjectStore.getState();
				if (state.projectId !== id || state.status !== "ready") return;
				if (state.dirty) {
					setError(FILE_CONFLICT);
					return;
				}
				if ((await waitForDocumentSaves()) !== "idle" || disposed) return;
				const current = useProjectStore.getState();
				if (
					current.revision !== state.revision ||
					current.projectId !== id ||
					current.dirty ||
					current.status !== "ready"
				)
					return;
				// Install synchronously before acknowledging. A stale acknowledgement is
				// refused if another edit landed during the round trip. Poll again then.
				state.setDocument(edit.document, { history: true });
				state.markClean();
				if ((await api(id, "accept", edit.version)) && !disposed) setError("");
			} catch (e) {
				if (!disposed) setError(describeFileError(e));
			} finally {
				if (!disposed) timer = window.setTimeout(check, 450);
			}
		};
		void check();
		return () => {
			disposed = true;
			window.clearTimeout(timer);
		};
	}, [id]);

	// Normal gestures commit immediately. Catch interrupted gestures after idle.
	useEffect(() => {
		if (!dirty || error || !id || !window.electronAPI?.donEdit) return;
		const timer = window.setTimeout(() => {
			const state = useProjectStore.getState();
			if (state.revision === revision && state.projectId === id) void flushProject();
		}, 1500);
		return () => window.clearTimeout(timer);
	}, [id, dirty, error, revision]);
	return error;
}

/** One readable line out of a JSON, schema or IPC error. */
export function describeFileError(error: unknown): string {
	const message = (error instanceof Error ? error.message : String(error))
		.replace(/^Error invoking remote method '[^']*': /, "")
		.replace(/^\w*Error: /, "");
	try {
		const issues = JSON.parse(message) as Array<{ path?: unknown[]; message?: string }>;
		const [first] = issues;
		if (first?.message) return [first.path?.join("."), first.message].filter(Boolean).join(": ");
	} catch {
		// Not a schema error.
	}
	return message;
}
