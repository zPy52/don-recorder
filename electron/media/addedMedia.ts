/**
 * Reading a file the user or an agent adds to a take: what is in it, a copy the compositor can
 * show when it cannot show the file itself, and where it falls against the recording.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { AxcutDocument } from "../../src/lib/ai-edition/schema";
import type { AddedFile, FileAlignment } from "../../src/lib/ai-edition/tracks/planMediaTrack";
import { alignSamples, decodeForAlignment, MIN_CONFIDENCE } from "./alignSound";
import { resolveFfmpeg } from "./audioPeaks";
import { stillEncoderArgs } from "./stillClip";

export const ADDED_VIDEO_EXTENSIONS = ["mov", "mp4", "m4v", "mkv", "webm"];
export const ADDED_AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac"];

/** What the compositor's decoders show as it is, on every platform's build. */
const SHOWN_CODECS = new Set(["h264", "hevc", "vp8", "vp9", "mjpeg"]);
const SHOWN_PIXELS = new Set(["yuv420p", "yuvj420p", "nv12", "yuv420p10le"]);

export interface ReadMedia {
	file: AddedFile;
	/** `null` when no recording is known to have heard the same thing. */
	alignment: FileAlignment | null;
	/** Of the best match tried, also when it was not good enough. */
	confidence: number;
}

interface Probe {
	durationSec: number;
	soundTracks: number;
	video?: {
		codec: string;
		pixels: string;
		/** `arib-std-b67` (HLG) or `smpte2084` (PQ) for HDR. */
		transfer: string;
		width: number;
		height: number;
		fps: number;
		/** Degrees to turn the stored picture clockwise. */
		turn: 0 | 90 | 180 | 270;
	};
}

/** Read ffmpeg's listing of a file (`ffmpeg -i`): the app ships ffmpeg, not ffprobe. */
export function parseListing(listing: string): Probe | null {
	const duration = listing.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
	if (!duration) return null;
	const soundTracks = (listing.match(/Stream #\S+ Audio: /g) ?? []).length;
	const durationSec = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
	// A cover image is a video stream too, and not one to show.
	const line = listing
		.split("\n")
		.find((l) => /Stream #\S+ Video: /.test(l) && !l.includes("(attached pic)"));
	const size = line?.match(/, (\d{2,5})x(\d{2,5})/);
	if (!line || !size) return { durationSec, soundTracks };
	const pixels = line.match(/Video: \w+[^,]*(?:\([^)]*\))?, (\w+)(?:\(([^)]*)\))?/);
	const colour = pixels?.[2] ?? "";
	const matrix = listing.match(/rotation of (-?\d+(?:\.\d+)?) degrees/);
	const turn = (((Math.round(-Number(matrix?.[1] ?? 0) / 90) * 90) % 360) + 360) % 360;
	const fps = line.match(/([\d.]+) fps/);
	return {
		durationSec,
		soundTracks,
		video: {
			codec: line.match(/Video: (\w+)/)?.[1] ?? "",
			pixels: pixels?.[1] ?? "",
			transfer: colour.match(/arib-std-b67|smpte2084/)?.[0] ?? "",
			width: Number(size[1]),
			height: Number(size[2]),
			fps: Number(fps?.[1] ?? 30) || 30,
			turn: turn as 0 | 90 | 180 | 270,
		},
	};
}

function run(ffmpeg: string, args: string[]): Promise<{ code: number | null; log: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
		let log = "";
		child.stderr.on("data", (chunk: Buffer) => {
			log = (log + chunk).slice(-20000);
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, log }));
	});
}

function needsCopy({ codec, pixels, transfer, turn }: NonNullable<Probe["video"]>): boolean {
	return turn !== 0 || transfer !== "" || !SHOWN_CODECS.has(codec) || !SHOWN_PIXELS.has(pixels);
}

/** Longest side of a copy. A 4K phone hour would take hours to convert, for a picture that is
 *  drawn at 1080p. */
const COPY_MAX_SIDE = 1920;

/** The copy's picture size: upright, no side over `COPY_MAX_SIDE`, both even. */
export function copySize({ width, height, turn }: { width: number; height: number; turn: number }) {
	const k = Math.min(1, COPY_MAX_SIDE / Math.max(width, height));
	const even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2);
	const stored = { width: even(width), height: even(height) };
	const upright = turn % 180 ? { width: stored.height, height: stored.width } : stored;
	return { stored, upright };
}

/** HDR to SDR as a curve on the luma and a gain on the chroma, which leaves greys and skin close
 *  to right and costs next to nothing. Diffuse white lands just under full scale; what is
 *  brighter rolls off to it. */
function toneFilter(transfer: string): string[] {
	if (!transfer) return [];
	const level = "(val-minval)/(maxval-minval)";
	const hlg = `st(0,1.2*${level})`;
	// The PQ curve to light, over 203 nits of paper white (BT.2408), to a 2.4 display.
	const pq = `st(1,pow(clip(${level},0,1),1/78.84375));st(0,pow(pow(max(0,ld(1)-0.8359375)/(18.8515625-18.6875*ld(1)),6.27739)*10000/203,1/2.4))`;
	const isPq = transfer === "smpte2084";
	const y = `${isPq ? pq : hlg};minval+(maxval-minval)*if(lte(ld(0),0.8),ld(0),0.8+0.2*(1-exp(-(ld(0)-0.8)/0.2)))`;
	const c = `128+(val-128)*${isPq ? 2.5 : 1.6}`;
	return [`lutyuv=y='${y}':u='${c}':v='${c}'`];
}

/** `onGpu` decodes and shrinks with VideoToolbox, several times faster for a 4K phone video. */
export function copyArgs(
	source: string,
	out: string,
	video: NonNullable<Probe["video"]>,
	onGpu: boolean,
	platform: NodeJS.Platform,
	arch: string,
): string[] {
	const { stored } = copySize(video);
	const turns: Record<number, string[]> = {
		0: [],
		90: ["transpose=clock"],
		180: ["hflip", "vflip"],
		270: ["transpose=cclock"],
	};
	const filters = [
		...(onGpu
			? [
					`scale_vt=w=${stored.width}:h=${stored.height}:color_matrix=bt709`,
					"hwdownload",
					`format=${video.pixels.endsWith("10le") ? "p010le" : "nv12"}`,
				]
			: [
					`scale=${stored.width}:${stored.height}:flags=bicubic:out_color_matrix=bt709:out_range=tv`,
				]),
		"format=yuv420p",
		...toneFilter(video.transfer),
		...turns[video.turn],
		"setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv",
	];
	return [
		"-y",
		"-v",
		"error",
		"-nostdin",
		"-noautorotate",
		...(onGpu ? ["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"] : []),
		"-i",
		source,
		// The picture is replaced; the sound is read from the same file, so it comes along whole.
		"-map",
		"0:v:0",
		"-map",
		"0:a?",
		"-vf",
		filters.join(","),
		// The file's own frame times: a phone does not keep an even rate.
		"-fps_mode",
		"passthrough",
		...stillEncoderArgs(platform, arch),
		"-g",
		"60",
		"-c:a",
		"aac",
		"-b:a",
		"192k",
		"-metadata",
		`comment=${source}`,
		"-f",
		"mp4",
		out,
	];
}

/**
 * Read `filePath`, converting it to an upright SDR H.264 copy under `copiesDir` when the
 * compositor would not show it right: a phone held upright, HDR, ProRes. The file itself is
 * never changed. Throws with a message for the user when it cannot be used.
 */
export async function readAddedFile(filePath: string, copiesDir: string): Promise<AddedFile> {
	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg) throw new Error("ffmpeg is missing from this build.");
	const source = path.resolve(filePath);
	const label = path.basename(source);
	const extension = path.extname(source).slice(1).toLowerCase();
	if (![...ADDED_VIDEO_EXTENSIONS, ...ADDED_AUDIO_EXTENSIONS].includes(extension)) {
		throw new Error(
			`"${label}" is not a file Don Recorder can add. Use ${ADDED_VIDEO_EXTENSIONS.join(", ")} for video or ${ADDED_AUDIO_EXTENSIONS.join(", ")} for sound.`,
		);
	}
	const file = await stat(source).catch(() => null);
	if (!file?.isFile()) throw new Error(`"${source}" does not exist.`);
	let probe = parseListing((await run(ffmpeg, ["-hide_banner", "-i", source])).log);
	if (!probe || (!probe.video && probe.soundTracks === 0)) {
		throw new Error(`"${label}" has no picture or sound Don Recorder can read.`);
	}
	const { video } = probe;
	if (!video && ADDED_VIDEO_EXTENSIONS.includes(extension)) {
		throw new Error(`"${label}" has no picture. Save its sound as m4a or wav and add that.`);
	}
	if (!video || ADDED_AUDIO_EXTENSIONS.includes(extension)) {
		if (probe.soundTracks === 0) throw new Error(`"${label}" has no sound.`);
		return {
			path: source,
			label,
			durationSec: probe.durationSec,
			sizeBytes: file.size,
			soundTracks: probe.soundTracks,
		};
	}
	let shown = { path: source, size: file.size, width: video.width, height: video.height };
	if (needsCopy(video)) {
		const hash = createHash("sha256")
			.update(`${source}\0${file.mtimeMs}\0${file.size}`)
			.digest("hex")
			.slice(0, 8);
		const out = path.join(copiesDir, `${path.parse(source).name}_${hash}.mp4`);
		if (!(await stat(out).catch(() => null))) {
			await mkdir(copiesDir, { recursive: true });
			// Written aside and renamed, so an interrupted run never leaves half a copy to reuse.
			const part = `${out}.${randomUUID()}.part`;
			try {
				const convert = (onGpu: boolean) =>
					run(ffmpeg, copyArgs(source, part, video, onGpu, process.platform, process.arch));
				let done =
					process.platform === "darwin" && video.codec === "hevc" ? await convert(true) : null;
				// An old GPU without 10-bit HEVC, say.
				if (done?.code !== 0) done = await convert(false);
				if (done.code !== 0) {
					throw new Error(
						`"${label}" (${video.codec}, ${video.pixels}) could not be read. Export it as H.264 and add that. ${done.log.trim().split("\n")[0]}`,
					);
				}
				await rename(part, out);
			} finally {
				await rm(part, { force: true });
			}
		}
		const listing = await run(ffmpeg, ["-hide_banner", "-i", out]);
		probe = parseListing(listing.log) ?? probe;
		shown = { path: out, size: (await stat(out)).size, ...copySize(video).upright };
	}
	return {
		path: shown.path,
		label,
		durationSec: probe.durationSec,
		sizeBytes: shown.size,
		soundTracks: probe.soundTracks,
		video: {
			width: shown.width,
			height: shown.height,
			codec: probe.video?.codec ?? video.codec,
			fps: video.fps,
		},
	};
}

/** Line `file` up with the recordings on the timeline, the longest first. `null` when none of them
 *  is known to have heard the same thing. */
export async function alignAddedFile(
	document: Pick<AxcutDocument, "assets" | "timeline">,
	file: AddedFile,
): Promise<Omit<ReadMedia, "file">> {
	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg || file.soundTracks === 0) return { alignment: null, confidence: 0 };
	const played = new Map<string, number>();
	for (const clip of document.timeline.clips) {
		const length = clip.timelineEndSec - clip.timelineStartSec;
		played.set(clip.assetId, (played.get(clip.assetId) ?? 0) + length);
	}
	const recordings = [...played]
		.sort((a, b) => b[1] - a[1])
		.flatMap(([id]) => document.assets.filter((asset) => asset.id === id))
		.filter((asset) => asset.originalPath !== file.path)
		.slice(0, 3);
	const samples = recordings.length ? await decodeForAlignment(file.path, file.soundTracks) : null;
	let confidence = 0;
	for (const recording of samples ? recordings : []) {
		const { log } = await run(ffmpeg, ["-hide_banner", "-i", recording.originalPath]);
		const take = await decodeForAlignment(
			recording.originalPath,
			parseListing(log)?.soundTracks ?? 0,
		);
		const found = take && samples && (await alignSamples(take, samples));
		if (!found) continue;
		confidence = Math.max(confidence, found.confidence);
		if (found.confidence >= MIN_CONFIDENCE) {
			return { alignment: { assetId: recording.id, ...found }, confidence };
		}
	}
	return { alignment: null, confidence };
}
