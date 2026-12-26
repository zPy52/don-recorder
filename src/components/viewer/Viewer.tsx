// The editor window: a viewer for what the agent wrote into edit.json. A title and the
// file's state on top, the picture, and the timeline. Nothing here changes the edit; what
// can be added by hand lives in the timeline.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Preview } from "@/components/ai-edition/Preview";
import type { VideoSource } from "@/components/ai-edition/VirtualPreview";
import { toFileUrl } from "@/components/video-editor/projectPersistence";
import { readSpeedRegions } from "@/lib/ai-edition/document/timeline";
import type { AxcutClip } from "@/lib/ai-edition/schema";
import { describeFileError, useDonFile } from "@/lib/ai-edition/store/donFiles";
import { useMcpDocumentHost } from "@/lib/ai-edition/store/mcpDocumentHost";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	useAutoTranscription,
	useTranscriptionStore,
} from "@/lib/ai-edition/store/transcriptionStore";
import { useUndoRedoShortcuts } from "@/lib/ai-edition/store/undo";
import { useMediaBackfill } from "@/lib/ai-edition/store/useMediaBackfill";
import { enqueueDocumentWrite } from "@/lib/ai-edition/store/writeQueue";
import type { SpeedRegion } from "@/lib/ai-edition/timeline/speed";
import { resolveVisibleClips } from "@/native/sceneDescription";
import { useNativePlaybackSync } from "@/native/useNativePlaybackSync";
import { ExportDialog } from "./ExportDialog";
import { runLoadedMetadataWrite } from "./loadedMetadata";
import { TopBar } from "./TopBar";
import { EditTimeline } from "./timeline/EditTimeline";
import { useCloseGuard } from "./useCloseGuard";
import { useExport } from "./useExport";
import { droppedProjectFile, useProjects } from "./useProjects";
import { useShortcuts } from "./useShortcuts";
import { useTransport } from "./useTransport";
import styles from "./Viewer.module.css";

const NO_CLIPS: AxcutClip[] = [];

/** Keeps the compositor on the playhead. On its own so that only it renders every frame. */
function PlaybackSync({ clips }: { clips: AxcutClip[] }) {
	const playing = useProjectStore((s) => s.playing);
	const currentTimeSec = useProjectStore((s) => s.currentTimeSec);
	const document = useProjectStore((s) => s.document);
	const visible = useMemo(() => (document ? resolveVisibleClips(document) : NO_CLIPS), [document]);
	useNativePlaybackSync(playing, currentTimeSec, visible, clips);
	return null;
}

export default function Viewer() {
	useMcpDocumentHost();
	useAutoTranscription();
	useMediaBackfill();
	useCloseGuard();

	const document = useProjectStore((s) => s.document);
	const projectId = useProjectStore((s) => s.projectId);
	const loadError = useProjectStore((s) => (s.status === "error" ? s.error : null));
	const playing = useProjectStore((s) => s.playing);
	const clips = document?.timeline.clips ?? NO_CLIPS;

	const transport = useTransport(clips);
	const fileError = useDonFile(projectId);
	const projects = useProjects({ seek: transport.seek, fileError });
	const exporter = useExport();
	const [exportOpen, setExportOpen] = useState(false);
	const hasMedia = clips.length > 0;

	const openExport = useCallback(() => {
		if (hasMedia && !exporter.job) setExportOpen(true);
	}, [hasMedia, exporter.job]);
	useShortcuts({ transport, exportVideo: openExport, openFile: projects.browse });

	const { runUndo, runRedo } = useUndoRedoShortcuts(() => {
		const state = useProjectStore.getState();
		if (state.document) void state.saveDocument(state.document, { history: false });
	});
	const { browse, openExample } = projects;
	useEffect(
		() =>
			window.electronAPI?.onEditorMenu?.((action) => {
				const { projectId: id } = useProjectStore.getState();
				const { autoTranscribe, setAutoTranscribe } = useTranscriptionStore.getState();
				if (action === "open") void browse();
				else if (action === "example") void openExample();
				else if (action === "export") openExport();
				else if (action === "toggle-transcription") setAutoTranscribe(!autoTranscribe);
				else if (id && action === "reveal") void window.electronAPI.donEdit?.(id, "reveal");
				else if (id && action === "pack") {
					window.electronAPI.donEdit?.(id, "pack")?.catch((error) => {
						toast.error("Could not save the copy", { description: describeFileError(error) });
					});
				}
			}),
		[browse, openExample, openExport],
	);
	const autoTranscribe = useTranscriptionStore((s) => s.autoTranscribe);
	useEffect(() => window.electronAPI?.setAutoTranscribe?.(autoTranscribe), [autoTranscribe]);

	useEffect(() => {
		const api = window.electronAPI;
		const off = [api?.onMenuUndo?.(runUndo), api?.onMenuRedo?.(runRedo)];
		return () => {
			for (const stop of off) stop?.();
		};
	}, [runUndo, runRedo]);

	const videoSources = useMemo<VideoSource[]>(
		() =>
			(document?.assets ?? []).map((asset) => ({
				id: asset.id,
				filePath: asset.originalPath,
				src: /^(https?|blob):/.test(asset.originalPath)
					? asset.originalPath
					: toFileUrl(asset.originalPath),
				label: asset.label,
			})),
		[document?.assets],
	);
	const speedRegions = useMemo(
		() => (document ? readSpeedRegions<SpeedRegion>(document) : []),
		[document],
	);

	const setCurrentTime = useProjectStore((s) => s.setCurrentTime);
	const onLoadedMetadata = useCallback((durationSec: number, assetId: string) => {
		const state = useProjectStore.getState();
		if (Number.isFinite(durationSec) && durationSec > 0) state.setSourceDuration(durationSec);
		// Read now: when the write runs, another project may be open.
		const originatingProjectId = state.document?.project.id;
		void enqueueDocumentWrite(() =>
			runLoadedMetadataWrite(durationSec, assetId, originatingProjectId),
		).catch((error) => console.warn("[viewer] could not store the media length:", error));
	}, []);

	return (
		<div
			className={styles.viewer}
			data-testid="viewer"
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files")) event.preventDefault();
			}}
			onDrop={(event) => {
				// The timeline takes media. A project file is taken anywhere.
				const dropped = droppedProjectFile(event.dataTransfer.files);
				event.preventDefault();
				if (dropped) void projects.openDropped(dropped);
			}}
		>
			<TopBar
				document={document}
				fileError={fileError}
				projects={projects}
				job={exporter.job}
				onCancelExport={exporter.cancel}
				onExport={openExport}
				canExport={hasMedia}
			/>
			<main className={styles.stage}>
				{document && document.assets.length > 0 ? (
					<Preview
						videoSources={videoSources}
						primaryAssetId={document.project.primaryAssetId}
						audioTracks={document.audioTracks}
						clips={clips}
						speedRegions={speedRegions}
						trimRanges={document.timeline.trimRanges}
						seekTarget={transport.seekTarget}
						onTimeChange={setCurrentTime}
						onLoadedMetadata={onLoadedMetadata}
						onVideoElement={transport.setVideo}
						onClick={transport.toggle}
						playing={playing}
					/>
				) : projects.ready ? (
					<Empty
						message={
							loadError
								? `This project could not be opened. ${loadError}`
								: document
									? "This project is empty."
									: "Nothing recorded yet."
						}
						onOpenFile={projects.browse}
					/>
				) : null}
			</main>
			{hasMedia && <EditTimeline onSeek={transport.seek} onTogglePlay={transport.toggle} />}
			<PlaybackSync clips={clips} />
			{exportOpen && document && (
				<ExportDialog
					document={document}
					onClose={() => setExportOpen(false)}
					onStart={exporter.start}
				/>
			)}
		</div>
	);
}

function Empty({ message, onOpenFile }: { message: string; onOpenFile: () => void }) {
	return (
		<div className={styles.empty}>
			<p>{message}</p>
			<div>
				<button
					type="button"
					className="pill pill-solid"
					onClick={() => void window.electronAPI?.switchToHud()}
				>
					Record
				</button>
				<button type="button" className="pill" onClick={onOpenFile}>
					Open file…
				</button>
			</div>
		</div>
	);
}
