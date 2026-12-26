// Which project the window shows: the last one at launch, a pick from the list, a file,
// or a take that the recorder just finished.

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isModalOpen } from "@/lib/ai-edition/modalGuard";
import { flushProject } from "@/lib/ai-edition/store/donFiles";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { enqueueDocumentWrite } from "@/lib/ai-edition/store/writeQueue";
import { nativeBridgeClient } from "@/native";
import type { AiEditionProjectSummary } from "@/native/contracts";
import { importProjectFile } from "./importProjectFile";
import { importPendingRecording } from "./recordingImport";

type ProjectFile = Awaited<ReturnType<Window["electronAPI"]["loadProjectFile"]>>;

const warn = (message: string) => void toast.warning(message);

function report(title: string, error: unknown) {
	toast.error(title, { description: error instanceof Error ? error.message : String(error) });
}

/** The project file among dropped files, if any. */
export function droppedProjectFile(files: ArrayLike<File>): File | undefined {
	return Array.from(files).find((file) => /\.(json|openscreen|axcut)$/i.test(file.name));
}

export function useProjects({
	seek,
	fileError,
}: {
	seek: (timeSec: number, preservePlayback?: boolean) => void;
	fileError: string;
}) {
	const projectId = useProjectStore((s) => s.projectId);
	const dirty = useProjectStore((s) => s.dirty);
	const [projects, setProjects] = useState<AiEditionProjectSummary[]>([]);
	/** False until the first project, or the lack of one, is known. */
	const [ready, setReady] = useState(false);
	const playheads = useRef(new Map<string, number>());

	const refresh = useCallback(async () => {
		try {
			setProjects(await nativeBridgeClient.aiEdition.listProjects());
		} catch (error) {
			console.warn("[viewer] could not list the projects:", error);
		}
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new project is a new row.
	useEffect(() => {
		void refresh();
	}, [refresh, projectId]);

	/**
	 * Shows a project, or the next waiting take when `id` is left out. Resolves false when
	 * it cannot happen yet: a dialog is open, or the current project has unsaved changes
	 * that do not save.
	 */
	const show = useCallback(
		(id?: string) =>
			enqueueDocumentWrite(async () => {
				if (!id && isModalOpen()) return false;
				if (!id && !(await window.electronAPI.getCurrentRecordingSession()).session) return true;
				if (!(await flushProject())) {
					toast.error("The open project has a change that is not saved", {
						id: "unsaved",
						description: "Load its file first, or fix edit.json.",
					});
					return false;
				}
				const { projectId: previous, currentTimeSec, setPlaying } = useProjectStore.getState();
				if (previous) playheads.current.set(previous, currentTimeSec);
				setPlaying(false);
				if (id) {
					await useProjectStore.getState().loadProject(id);
					const { status, error } = useProjectStore.getState();
					if (status === "error") throw new Error(error ?? "The project could not be read");
				} else if (!(await importPendingRecording(warn))) {
					return true;
				}
				seek(id ? (playheads.current.get(id) ?? 0) : 0, false);
				return true;
			}),
		[seek],
	);

	const open = useCallback(
		async (id: string) => {
			if (id === useProjectStore.getState().projectId) return;
			await show(id).catch((error) => report("Could not open the project", error));
		},
		[show],
	);

	const openFile = useCallback(
		async (read: () => Promise<ProjectFile | undefined>) => {
			try {
				const file = await read();
				if (!file || file.canceled) return;
				if (!file.success || !file.project) throw new Error(file.error ?? file.message);
				const { projectId } = await importProjectFile(file.project, file.storedProjectId);
				await show(projectId);
			} catch (error) {
				report("Could not open the file", error);
			}
		},
		[show],
	);
	const browse = useCallback(
		() => openFile(async () => window.electronAPI?.loadProjectFile()),
		[openFile],
	);
	const openExample = useCallback(
		() => openFile(async () => window.electronAPI?.loadDonExample?.()),
		[openFile],
	);
	const openDropped = useCallback(
		(file: File) =>
			openFile(async () => {
				const path = window.electronAPI?.getPathForFile(file);
				return path ? window.electronAPI.loadProjectFileFromPath(path) : undefined;
			}),
		[openFile],
	);

	/** Drops the local change and shows what is on disk. */
	const reload = useCallback(async () => {
		const id = useProjectStore.getState().projectId;
		if (!id) return;
		await enqueueDocumentWrite(() => useProjectStore.getState().loadProject(id));
	}, []);

	// A waiting take wins over the last project.
	const started = useRef(false);
	useEffect(() => {
		if (started.current) return;
		started.current = true;
		void enqueueDocumentWrite(async () => {
			try {
				if (await importPendingRecording(warn)) return;
			} catch (error) {
				report("Could not open the recording", error);
				return;
			}
			try {
				const [latest] = await nativeBridgeClient.aiEdition.listProjects();
				if (latest) await useProjectStore.getState().loadProject(latest.id);
			} catch (error) {
				report("Could not open the last project", error);
			}
		}).finally(() => setReady(true));
	}, []);

	// Takes that finish while the window is open. A conflict or a dialog holds them back;
	// they stay queued in the main process until this succeeds.
	const [incoming, setIncoming] = useState(0);
	useEffect(() => window.electronAPI?.onRecordingReady?.(() => setIncoming((n) => n + 1)), []);
	const blocked = dirty && fileError !== "";
	useEffect(() => {
		if (!incoming || blocked) return;
		let disposed = false;
		let timer: number;
		const attempt = async () => {
			const done = await show().catch((error) => {
				report("Could not open the recording", error);
				return true;
			});
			if (disposed) return;
			if (done) setIncoming((n) => (n === incoming ? 0 : n));
			else timer = window.setTimeout(attempt, 1000);
		};
		timer = window.setTimeout(attempt, 100);
		return () => {
			disposed = true;
			window.clearTimeout(timer);
		};
	}, [incoming, show, blocked]);

	return { projects, ready, refresh, open, browse, openExample, openDropped, reload };
}
