// One export at a time, always in the background: it owns the document it started
// with, so the window can show another project while it runs.

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { prepareClickSound } from "@/lib/ai-edition/clickSound";
import {
	collectEffectiveClipDims,
	pickExtremeDims,
	referenceClipDims,
	resolveAspectRatioValue,
} from "@/lib/ai-edition/document/outputFormat";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import type { ExportQuality, Mp4FrameRate } from "@/lib/exporter";
import { exportIsSilent, removeAudioStream } from "@/lib/exporter/audioExport";
import {
	calculateMp4ExportSettings,
	type Mp4ExportSettings,
	wouldUpscale,
} from "@/lib/exporter/mp4ExportSettings";
import { outputFrameCount } from "@/lib/exporter/outputFrameCount";
import { cancelExportNative, exportMultiNative } from "@/native";
import { NativeBridgeRequestError } from "@/native/client";
import { buildNativeClipList, buildSceneDescription } from "@/native/sceneDescription";
import { exportErrorMessage } from "./exportError";

export interface ExportSize extends Mp4ExportSettings {
	quality: ExportQuality;
	label: string;
}

/** The sizes worth offering: the source's own, and each smaller standard one. */
export function exportSizes(document: AxcutDocument, frameRate: Mp4FrameRate): ExportSize[] {
	// The smallest clip decides, so that no clip is ever enlarged.
	const source =
		pickExtremeDims(collectEffectiveClipDims(document), "smallest") ?? referenceClipDims(document);
	const size = (quality: ExportQuality, label: string): ExportSize => ({
		quality,
		label,
		...calculateMp4ExportSettings({
			quality,
			sourceWidth: source.width,
			sourceHeight: source.height,
			aspectRatioValue: resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio),
			frameRate,
		}),
	});
	const original = size("source", "Source");
	return [size("medium", "720p"), size("good", "1080p")]
		.filter(
			(option) =>
				option.width * option.height < original.width * original.height &&
				!wouldUpscale(option, source),
		)
		.concat(original);
}

export interface ExportJob {
	title: string;
	percent: number;
}

interface RunningExport {
	id: string;
	cancelled: boolean;
}

function fileNameFor(title: string): string {
	const safe = title
		.replace(/[^a-z0-9-_]+/gi, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 60);
	return `${safe || "export"}.mp4`;
}

export function useExport() {
	const t = useScopedT("editor");
	const [job, setJob] = useState<ExportJob | null>(null);
	const running = useRef<RunningExport | null>(null);

	/** Resolves false when nothing was started: a cancelled save dialog, or one is running. */
	const start = useCallback(
		async (document: AxcutDocument, size: ExportSize, fps: Mp4FrameRate): Promise<boolean> => {
			if (running.current) return false;
			const own: RunningExport = { id: crypto.randomUUID(), cancelled: false };
			running.current = own;
			let unsubscribe: (() => void) | undefined;
			const finish = () => {
				unsubscribe?.();
				if (running.current === own) running.current = null;
				setJob(null);
			};
			const render = async (path: string) => {
				try {
					// The scene reads the click sound from a cache it cannot wait for. Clicks that
					// will not load must not cost the export.
					await prepareClickSound(document).catch(() => undefined);
					const clips = buildNativeClipList(document);
					if (clips.length === 0) throw new Error("This project has nothing to export yet.");
					const scene = buildSceneDescription(document);
					const total = outputFrameCount(clips, scene.speedRegions, fps);
					unsubscribe = window.electronAPI?.onNativeExportProgress?.((frames, id) => {
						if (id !== own.id) return;
						const percent = Math.min(100, Math.floor((frames / total) * 100));
						setJob((current) => current && { ...current, percent });
					});
					await exportMultiNative(
						clips,
						path,
						JSON.stringify(scene),
						{ width: size.width, height: size.height, bitrate: size.bitrate, fps, codec: "h264" },
						own.id,
					);
					if (exportIsSilent(document, scene)) await removeAudioStream(path);
					toast.success("Video exported", {
						description: path,
						duration: 8000,
						action: {
							label: "Show in Finder",
							onClick: () => void window.electronAPI?.revealInFolder?.(path),
						},
					});
				} catch (error) {
					if (error instanceof NativeBridgeRequestError && error.code === "CANCELLED") return;
					const message = error instanceof Error ? error.message : String(error);
					toast.error("Export failed", {
						description: exportErrorMessage(message, t),
						duration: 12000,
					});
				} finally {
					finish();
				}
			};

			try {
				const picked = await window.electronAPI?.pickExportSavePath?.(
					fileNameFor(document.project.title),
				);
				if (!picked || !("path" in picked) || !picked.path) {
					finish();
					return false;
				}
				setJob({ title: document.project.title, percent: 0 });
				void render(picked.path);
				return true;
			} catch (error) {
				finish();
				toast.error("Could not choose a file", { description: String(error) });
				return false;
			}
		},
		[t],
	);

	const cancel = useCallback(async () => {
		const own = running.current;
		if (!own || own.cancelled) return;
		own.cancelled = true;
		try {
			// Refused while the file is being finished: it completes on its own.
			const { accepted } = await cancelExportNative(own.id);
			if (!accepted) own.cancelled = false;
		} catch (error) {
			own.cancelled = false;
			toast.error("Could not cancel the export", { description: String(error) });
		}
	}, []);

	// The renderer going away leaves nobody to report the file.
	useEffect(
		() => () => {
			if (running.current) void cancelExportNative(running.current.id).catch(() => undefined);
		},
		[],
	);

	const exporting = job !== null;
	useEffect(() => {
		if (!exporting) return;
		const keepOpen = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
			toast.info("An export is running. Cancel it or wait before closing.", {
				id: "export-close",
			});
		};
		window.addEventListener("beforeunload", keepOpen);
		return () => window.removeEventListener("beforeunload", keepOpen);
	}, [exporting]);

	return { job, start, cancel };
}
