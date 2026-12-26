import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AxcutClip } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	locateVirtualPosition,
	totalVirtualDuration,
} from "@/lib/ai-edition/timeline/virtual-preview";

export interface SeekTarget {
	timeSec: number;
	requestId: number;
	preservePlayback?: boolean;
}

export interface Transport {
	/** Ruler seconds. */
	seek: (timeSec: number, preservePlayback?: boolean) => void;
	/** Seek relative to the playhead, within the ruler. */
	step: (deltaSec: number) => void;
	toEnd: () => void;
	toggle: () => void;
	seekTarget: SeekTarget | null;
	setVideo: (element: HTMLVideoElement | null) => void;
}

/** Whether the playhead sits at the end, with no later clip to play. */
function isAtEnd(clips: AxcutClip[], playhead: number, toleranceSec: number): boolean {
	const duration = totalVirtualDuration(clips);
	return (
		duration > 0 &&
		playhead >= duration - toleranceSec &&
		!clips.some((clip) => clip.timelineStartSec > playhead + 0.1)
	);
}

/** Play, pause and seek. The hidden <video> in the preview is the clock. */
export function useTransport(clips: AxcutClip[]): Transport {
	const [video, setVideo] = useState<HTMLVideoElement | null>(null);
	const [seekTarget, setSeekTarget] = useState<SeekTarget | null>(null);
	const requestId = useRef(0);
	// The document changes under a playing video; its listeners must not be rebuilt for that.
	const clipsRef = useRef(clips);
	clipsRef.current = clips;

	useEffect(() => {
		if (!video) return;
		const { setPlaying } = useProjectStore.getState();
		const sync = () => setPlaying(!video.paused);
		// A source file ending is not the end when another clip follows.
		const onEnded = () => {
			if (
				video.paused &&
				isAtEnd(clipsRef.current, useProjectStore.getState().currentTimeSec, 0.1)
			) {
				setPlaying(false);
			}
		};
		video.addEventListener("play", sync);
		video.addEventListener("pause", sync);
		video.addEventListener("ended", onEnded);
		sync();
		return () => {
			video.removeEventListener("play", sync);
			video.removeEventListener("pause", sync);
			video.removeEventListener("ended", onEnded);
		};
	}, [video]);

	const seek = useCallback((timeSec: number, preservePlayback?: boolean) => {
		useProjectStore.getState().setCurrentTime(timeSec);
		setSeekTarget({ timeSec, requestId: ++requestId.current, preservePlayback });
	}, []);

	const step = useCallback(
		(deltaSec: number) => {
			const target = useProjectStore.getState().currentTimeSec + deltaSec;
			seek(Math.min(totalVirtualDuration(clipsRef.current), Math.max(0, target)));
		},
		[seek],
	);

	const toEnd = useCallback(() => seek(totalVirtualDuration(clipsRef.current)), [seek]);

	const toggle = useCallback(() => {
		if (!video) return;
		if (!video.paused) {
			video.pause();
			return;
		}
		const all = clipsRef.current;
		const playhead = useProjectStore.getState().currentTimeSec;
		const end = locateVirtualPosition(all, totalVirtualDuration(all));
		if (
			isAtEnd(all, playhead, 0.05) &&
			locateVirtualPosition(all, playhead)?.clip.id === end?.clip.id
		) {
			seek(0, true);
			const start = locateVirtualPosition(all, 0);
			if (start && start.clip.assetId === end?.clip.assetId) {
				try {
					video.currentTime = start.sourceTimeSec;
				} catch {
					// Metadata not loaded yet. The seek above still lands.
				}
			}
		}
		// play() rejects when a new load interrupts it. The listeners above already
		// report the real state.
		void video.play().catch(() => undefined);
	}, [video, seek]);

	return useMemo(
		() => ({ seek, step, toEnd, toggle, seekTarget, setVideo }),
		[seek, step, toEnd, toggle, seekTarget],
	);
}
