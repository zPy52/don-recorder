import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useProjectStore, waitForDocumentSaves } from "./projectStore";

export async function flushProject() {
	if ((await waitForDocumentSaves()) !== "idle") return false;
	const state = useProjectStore.getState();
	if (!state.document || !state.dirty) return true;
	return state.saveDocument(state.document, { history: false, protectLiveEdits: true });
}

export function useDawnFile(id: string | null) {
	const [error, setError] = useState("");
	const dirty = useProjectStore((s) => s.dirty);
	const revision = useProjectStore((s) => s.revision);
	useEffect(() => {
		const api = window.electronAPI?.dawnEdit;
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
					setError("Local edits conflict with edit.json. Load the file to resolve.");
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
				if ((await api(id, "accept", edit.version)) && !disposed) {
					setError("");
					toast.success("Updated from edit.json", { id: "live-edit" });
				}
			} catch (e) {
				if (!disposed) setError(e instanceof Error ? e.message : String(e));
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
		if (!dirty || error || !id || !window.electronAPI?.dawnEdit) return;
		const timer = window.setTimeout(() => {
			const state = useProjectStore.getState();
			if (state.revision === revision && state.projectId === id) void flushProject();
		}, 1500);
		return () => window.clearTimeout(timer);
	}, [id, dirty, error, revision]);
	return error;
}
