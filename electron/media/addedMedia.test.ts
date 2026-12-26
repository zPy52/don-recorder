import { describe, expect, it } from "vitest";
import { copyArgs, copySize, parseListing } from "./addedMedia";

const PHONE = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'IMG_1.MOV':
  Duration: 00:01:06.50, start: 0.000000, bitrate: 258 kb/s
  Stream #0:0[0x1]: Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67, progressive), 3840x2160, 174 kb/s, 29.97 fps, 30 tbr, 15360 tbn (default)
      Display Matrix: rotation of -90.00 degrees
  Stream #0:1[0x2]: Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 69 kb/s (default)`;

describe("parseListing", () => {
	it("reads an iPhone video held upright", () => {
		expect(parseListing(PHONE)).toEqual({
			durationSec: 66.5,
			soundTracks: 1,
			video: {
				codec: "hevc",
				pixels: "yuv420p10le",
				transfer: "arib-std-b67",
				width: 3840,
				height: 2160,
				fps: 29.97,
				turn: 90,
			},
		});
	});

	it("does not take a song's cover for a picture", () => {
		const song = `  Duration: 00:03:00.00, start: 0.0
  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 192 kb/s
  Stream #0:1: Video: mjpeg (Baseline), yuvj444p(pc, bt470bg/unknown/unknown), 600x600, 90k tbr (attached pic)`;
		expect(parseListing(song)).toEqual({ durationSec: 180, soundTracks: 1 });
	});

	it("answers null for what is not media", () => {
		expect(parseListing("x.mov: Invalid data found when processing input")).toBeNull();
	});
});

describe("the upright SDR copy", () => {
	it("keeps the shape and turns it", () => {
		expect(copySize({ width: 3840, height: 2160, turn: 90 })).toEqual({
			stored: { width: 1920, height: 1080 },
			upright: { width: 1080, height: 1920 },
		});
	});

	it("turns the picture itself, after shrinking it, and brings HDR down", () => {
		const video = parseListing(PHONE)?.video;
		if (!video) throw new Error("no video");
		for (const onGpu of [true, false]) {
			const args = copyArgs("in.mov", "out.mp4", video, onGpu, "darwin", "arm64");
			const filters = args[args.indexOf("-vf") + 1];
			expect(args).toContain("-noautorotate");
			expect(filters).toMatch(/^scale.*1920.*1080.*lutyuv=.*,transpose=clock,/);
			expect(filters.includes("scale_vt")).toBe(onGpu);
		}
		const sdr = copyArgs("a", "b", { ...video, transfer: "" }, false, "linux", "x64");
		expect(sdr.join(" ")).not.toContain("lutyuv");
	});
});
