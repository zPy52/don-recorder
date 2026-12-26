import { readNativeMacHelperEvents } from "./nativeMacCaptureStop";

/** The camera file a take's helper wrote, and where it starts against the screen file. */
export type NativeMacCameraTrack = {
	path: string;
	/**
	 * Milliseconds from the screen file's first frame to the camera file's first frame, from
	 * the two frames' capture times on one host clock. The document's `cameraTrack.offsetMs`.
	 */
	offsetMs: number;
	/** Why the camera stopped before the take did, when it did. */
	interruption?: string;
};

function warningMessage(output: string, codes: readonly string[]): string | null {
	const event = readNativeMacHelperEvents(output).find(
		(candidate) =>
			candidate.event === "warning" &&
			typeof candidate.code === "string" &&
			codes.includes(candidate.code),
	);
	if (!event) return null;
	return typeof event.message === "string" ? event.message : String(event.code);
}

/** Why the helper could not open the camera, or null while it has not said so. */
export function readNativeMacCameraUnavailable(output: string): string | null {
	return warningMessage(output, ["camera-unavailable"]);
}

/** Why a camera that opened left no file, or null when it did not say so. */
export function readNativeMacCameraEmpty(output: string): string | null {
	return warningMessage(output, ["camera-empty"]);
}

/**
 * The camera track of a take, from its helper's output. `recording-stopped` has the last word;
 * `camera-started` carries the same offset for a helper that died before it.
 */
export function readNativeMacCameraTrack(output: string): NativeMacCameraTrack | null {
	const events = readNativeMacHelperEvents(output);
	const isTrack = (event: Record<string, unknown>) =>
		typeof event.cameraPath === "string" &&
		event.cameraPath !== "" &&
		typeof event.cameraOffsetMs === "number" &&
		Number.isFinite(event.cameraOffsetMs);
	const stopped = events.find((event) => event.event === "recording-stopped");
	const track = stopped
		? isTrack(stopped)
			? stopped
			: undefined
		: events.find((event) => event.event === "camera-started" && isTrack(event));
	if (!track) return null;
	return {
		path: track.cameraPath as string,
		offsetMs: track.cameraOffsetMs as number,
		...(typeof track.cameraInterruption === "string"
			? { interruption: track.cameraInterruption }
			: {}),
	};
}
