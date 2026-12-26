import { useCallback, useEffect, useMemo, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import styles from "./Preview.module.css";
import { PreviewCanvas, type PreviewCanvasProps } from "./PreviewCanvas";
import { PreviewErrorCard } from "./PreviewErrorCard";
import type { VideoSource } from "./VirtualPreview";

interface PreviewProps
	extends Omit<
		PreviewCanvasProps,
		"audioSources" | "onVideoError" | "onVideoRecovered" | "retryToken"
	> {
	/** `document.project.primaryAssetId`. Read only while the timeline is empty. */
	primaryAssetId?: string;
	playing: boolean;
}

export function Preview({ videoSources, primaryAssetId, playing, ...rest }: PreviewProps) {
	const te = useScopedT("editor");
	const { clips } = rest;
	// Only the assets on the timeline, in the order they play. An asset no clip uses may be
	// a file that is long gone, and mounting it first would stop the clock on it.
	// With an empty timeline the primary asset is mounted: its metadata is what sizes the
	// first clip of a fresh import (`runLoadedMetadataWrite`).
	const previewSources = useMemo(() => {
		const referenced: VideoSource[] = [];
		for (const clip of [...clips].sort((a, b) => a.timelineStartSec - b.timelineStartSec)) {
			if (referenced.some((source) => source.id === clip.assetId)) continue;
			const source = videoSources.find((s) => s.id === clip.assetId);
			if (source) referenced.push(source);
		}
		if (referenced.length > 0) return referenced;
		const primary = primaryAssetId
			? videoSources.find((source) => source.id === primaryAssetId)
			: videoSources[0];
		return primary ? [primary] : videoSources;
	}, [clips, videoSources, primaryAssetId]);

	// VirtualPreview retries on its own. What reaches this is a source that gave up, shown
	// over the canvas, which keeps the last good frame (#395).
	const [failure, setFailure] = useState<{ assetId: string; detail: string } | null>(null);
	const [retryToken, setRetryToken] = useState(0);
	// Cleared when the failed asset leaves the timeline, not whenever the list changes: adding
	// another file does nothing for the one that is stuck.
	const sourceKey = previewSources.map((source) => `${source.id}::${source.src}`).join("|");
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the source list's identity, read through previewSources
	useEffect(() => {
		setFailure((prev) =>
			prev && !previewSources.some((source) => source.id === prev.assetId) ? null : prev,
		);
	}, [sourceKey]);
	const handleVideoError = useCallback((assetId: string, detail: string) => {
		setFailure({ assetId, detail });
	}, []);
	// Whichever asset recovered: only one is ever mounted, the one under the playhead.
	const handleVideoRecovered = useCallback(() => setFailure(null), []);
	const handleRetry = useCallback(() => {
		setFailure(null);
		setRetryToken((token) => token + 1);
	}, []);

	return (
		<section
			className={styles.stage}
			aria-label={te("preview.videoPreview")}
			data-testid="preview"
			data-is-playing={playing}
		>
			{previewSources.length > 0 && (
				<PreviewCanvas
					{...rest}
					videoSources={previewSources}
					audioSources={videoSources}
					onVideoError={handleVideoError}
					onVideoRecovered={handleVideoRecovered}
					retryToken={retryToken}
				/>
			)}
			{failure ? <PreviewErrorCard detail={failure.detail} onRetry={handleRetry} /> : null}
		</section>
	);
}
