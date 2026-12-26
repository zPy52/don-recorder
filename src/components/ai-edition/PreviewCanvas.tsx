// The picture. Every pixel comes from the native compositor; the <video> and <audio>
// elements below it are the clock and the sound, and are never seen.

import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import type { AxcutAudioTrack, AxcutClip, AxcutTrimRange } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import type { SpeedRegion } from "@/lib/ai-edition/timeline/speed";
import { NativeCompositorOverlay } from "./NativeCompositorOverlay";
import styles from "./Preview.module.css";
import { type VideoSource, VirtualPreview } from "./VirtualPreview";
import { WebcamOverlay } from "./WebcamOverlay";

export interface PreviewCanvasProps {
	videoSources: VideoSource[];
	audioTracks: AxcutAudioTrack[];
	/** Every asset, audio included: a track finds its file here by asset id. */
	audioSources: VideoSource[];
	clips: AxcutClip[];
	speedRegions: SpeedRegion[];
	trimRanges: AxcutTrimRange[];
	seekTarget: { timeSec: number; requestId: number; preservePlayback?: boolean } | null;
	onTimeChange: (sec: number) => void;
	onLoadedMetadata: (sec: number, assetId: string) => void;
	onVideoElement: (el: HTMLVideoElement | null) => void;
	onClick?: () => void;
	/** The asset whose <video> gave up after its retries, and why. */
	onVideoError?: (assetId: string, detail: string) => void;
	onVideoRecovered?: (assetId: string) => void;
	/** Goes up to reload the mounted source. */
	retryToken?: number;
}

export function PreviewCanvas({ onClick, ...clock }: PreviewCanvasProps) {
	const ratio = useProjectStore((s) =>
		resolveAspectRatioValue(s.document, getEditorSettings(s.document).aspectRatio),
	);
	return (
		// Space does the same from anywhere in the window.
		// biome-ignore lint/a11y/noStaticElementInteractions: see above
		// biome-ignore lint/a11y/useKeyWithClickEvents: see above
		<div
			className={styles.frame}
			style={{ "--ratio": ratio } as React.CSSProperties}
			onClick={onClick}
		>
			<NativeCompositorOverlay />
			<div className={styles.clock} aria-hidden="true">
				<VirtualPreview {...clock} />
				<WebcamOverlay clips={clock.clips} />
			</div>
		</div>
	);
}
