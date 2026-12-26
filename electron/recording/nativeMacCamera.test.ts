import { describe, expect, it } from "vitest";
import {
	readNativeMacCameraEmpty,
	readNativeMacCameraTrack,
	readNativeMacCameraUnavailable,
} from "./nativeMacCamera";

const lines = (...events: object[]) => events.map((event) => JSON.stringify(event)).join("\n");
const STARTED = {
	event: "camera-started",
	cameraPath: "/rec/recording-7-webcam.mp4",
	cameraOffsetMs: -21.4,
	width: 1280,
	height: 720,
};

describe("readNativeMacCameraTrack", () => {
	it("takes the file and its offset from the finished take", () => {
		const output = lines(STARTED, {
			event: "recording-stopped",
			screenPath: "/rec/recording-7.mp4",
			cameraPath: "/rec/recording-7-webcam.mp4",
			cameraOffsetMs: -21.4,
			cameraInterruption: "FaceTime HD was disconnected",
		});
		expect(readNativeMacCameraTrack(output)).toEqual({
			path: "/rec/recording-7-webcam.mp4",
			offsetMs: -21.4,
			interruption: "FaceTime HD was disconnected",
		});
	});

	it("still knows the offset of a take whose helper died", () => {
		expect(readNativeMacCameraTrack(lines(STARTED, { event: "recording-started" }))).toEqual({
			path: "/rec/recording-7-webcam.mp4",
			offsetMs: -21.4,
		});
	});

	it("does not bring back a camera the finished take says it has not", () => {
		const output = lines(
			STARTED,
			{ event: "warning", code: "camera-empty", message: "The camera never delivered a picture." },
			{ event: "recording-stopped", screenPath: "/rec/recording-7.mp4" },
		);
		expect(readNativeMacCameraTrack(output)).toBeNull();
		expect(readNativeMacCameraEmpty(output)).toBe("The camera never delivered a picture.");
	});
});

describe("readNativeMacCameraUnavailable", () => {
	it("gives the helper's reason, and only for a camera", () => {
		expect(
			readNativeMacCameraUnavailable(
				lines({ event: "warning", code: "camera-unavailable", message: "Permission is required." }),
			),
		).toBe("Permission is required.");
		expect(
			readNativeMacCameraUnavailable(
				lines({ event: "warning", code: "microphone-unavailable", message: "x" }),
			),
		).toBeNull();
	});
});
