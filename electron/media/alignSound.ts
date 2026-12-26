/**
 * Lines a file up with a recording by what both heard.
 *
 * Two passes over 8 kHz mono sound, plain TypeScript on ffmpeg's output:
 *  1. Coarse. Where does the sound change? The rise of the level in four bands, 50 times a
 *     second, is much the same for two microphones in one room, whatever their gain, colour or
 *     noise. The shorter file is cut in chunks and each is slid along the whole of the longer.
 *  2. Fine. At points spread over the common stretch, the phase of the two signals
 *     (GCC-PHAT) gives the lag to a fraction of a millisecond.
 *
 * The fine pass is also the honest check: two files that did not hear the same thing share no
 * phase anywhere, however well their rhythm happens to match. `confidence` is the share of
 * points that agree on one lag, or on one that slides steadily, as two clocks do.
 */
import { spawn } from "node:child_process";
import { resolveFfmpeg } from "./audioPeaks";

const RATE = 8000;
const HOP = RATE / 50;
const FRAME = 512;
/** Band edges in Hz: speech, without mains hum or the top a phone does not record. */
const BANDS = [150, 400, 900, 1800, 3400];
const CHUNK_FRAMES = 50 * 120;
/** Below this the two files are not known to share sound, and nothing is moved. */
export const MIN_CONFIDENCE = 0.5;
/** Two clocks further apart than this over the common stretch are worth correcting. */
export const DRIFT_WORTH_SEC = 0.02;
/** A recording clock is off by some tens of ppm; past this the match is an accident. */
const MAX_DRIFT_PPM = 1000;

export interface SoundAlignment {
	/** Time in the file − time in the recording, at the start of the common stretch. */
	lagSec: number;
	/** 0 to 1, the share of the points compared that agree. */
	confidence: number;
	/** How much faster the file's clock runs. 0 when the drift is too small to hear or see. */
	driftPpm: number;
	/** One lag per stretch of the recording. More than one only corrects a drift. */
	pieces: { fromSec: number; toSec: number; lagSec: number }[];
}

/** In-place radix-2 FFT of a complex signal, `inverse` unscaled. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
	const n = re.length;
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			[re[i], re[j]] = [re[j], re[i]];
			[im[i], im[j]] = [im[j], im[i]];
		}
	}
	const { cos, sin } = twiddles(n);
	for (let size = 2; size <= n; size <<= 1) {
		const half = size >> 1;
		const step = n / size;
		for (let start = 0; start < n; start += size) {
			for (let k = 0, t = 0; k < half; k++, t += step) {
				const wr = cos[t];
				const wi = inverse ? sin[t] : -sin[t];
				const a = start + k;
				const b = a + half;
				const xr = re[b] * wr - im[b] * wi;
				const xi = re[b] * wi + im[b] * wr;
				re[b] = re[a] - xr;
				im[b] = im[a] - xi;
				re[a] += xr;
				im[a] += xi;
			}
		}
	}
}

const twiddleCache = new Map<number, { cos: Float64Array; sin: Float64Array }>();
function twiddles(n: number) {
	let entry = twiddleCache.get(n);
	if (!entry) {
		entry = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
		for (let i = 0; i < n / 2; i++) {
			entry.cos[i] = Math.cos((2 * Math.PI * i) / n);
			entry.sin[i] = Math.sin((2 * Math.PI * i) / n);
		}
		twiddleCache.set(n, entry);
	}
	return entry;
}

/** Chance alone peaks at about 5 of `coarseLags`' standard deviations. */
const CLEAR_SCORE = 10;
const powerOfTwo = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));
/** Lets the rest of the main process run between two steps of a long computation. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Rise of the level in each band, per frame, with zero mean and unit variance. */
async function onsets(samples: Int16Array): Promise<Float64Array[]> {
	const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
	const bands = BANDS.slice(1).map(() => new Float64Array(frames));
	const edges = BANDS.map((hz) => Math.round((hz * FRAME) / RATE));
	const re = new Float64Array(FRAME);
	const im = new Float64Array(FRAME);
	const previous = bands.map(() => 0);
	for (let f = 0; f < frames; f++) {
		if (f % 5000 === 4999) await breathe();
		for (let i = 0; i < FRAME; i++) {
			re[i] = (samples[f * HOP + i] / 32768) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
			im[i] = 0;
		}
		fft(re, im);
		bands.forEach((band, b) => {
			let energy = 1e-6;
			for (let k = edges[b]; k < edges[b + 1]; k++) energy += re[k] * re[k] + im[k] * im[k];
			const level = Math.log(energy);
			band[f] = f === 0 ? 0 : Math.max(0, level - previous[b]);
			previous[b] = level;
		});
	}
	for (const band of bands) {
		let mean = 0;
		for (const v of band) mean += v / frames;
		let power = 0;
		for (const v of band) power += ((v - mean) * (v - mean)) / frames;
		const scale = power > 0 ? 1 / Math.sqrt(power) : 0;
		for (let i = 0; i < frames; i++) band[i] = (band[i] - mean) * scale;
	}
	return bands;
}

/** Best place of each chunk of `short` in `long`: frames of `long` − frames of `short`. */
async function* coarseLags(short: Float64Array[], long: Float64Array[]) {
	const [shortFrames, longFrames] = [short[0].length, long[0].length];
	const chunkFrames = Math.min(CHUNK_FRAMES, shortFrames);
	const size = powerOfTwo(longFrames + chunkFrames);
	const spectra: { re: Float64Array; im: Float64Array }[] = [];
	for (const band of long) {
		const re = new Float64Array(size);
		re.set(band);
		const im = new Float64Array(size);
		fft(re, im);
		spectra.push({ re, im });
		await breathe();
	}
	const chunks = Math.max(1, Math.round(shortFrames / chunkFrames));
	for (let c = 0; c < chunks; c++) {
		const from = Math.min(c * chunkFrames, shortFrames - chunkFrames);
		const sumRe = new Float64Array(size);
		const sumIm = new Float64Array(size);
		for (let b = 0; b < short.length; b++) {
			const re = new Float64Array(size);
			re.set(short[b].subarray(from, from + chunkFrames));
			const im = new Float64Array(size);
			fft(re, im);
			const { re: lr, im: li } = spectra[b];
			for (let k = 0; k < size; k++) {
				sumRe[k] += lr[k] * re[k] + li[k] * im[k];
				sumIm[k] += li[k] * re[k] - lr[k] * im[k];
			}
			await breathe();
		}
		fft(sumRe, sumIm, true);
		// Shifts that leave less than 2 s of overlap compare next to nothing.
		const shifts = longFrames + chunkFrames;
		let best = { shift: 0, value: -Infinity };
		let power = 0;
		let count = 0;
		for (let i = 0; i < shifts; i++) {
			const shift = i - chunkFrames;
			const overlap = Math.min(longFrames, shift + chunkFrames) - Math.max(0, shift);
			if (overlap < 100) continue;
			const value = sumRe[(shift + size) % size] / Math.sqrt(overlap);
			power += value * value;
			count++;
			if (value > best.value) best = { shift, value };
		}
		if (count === 0) continue;
		await breathe();
		yield {
			atFrame: from,
			lagFrames: best.shift - from,
			// How far it stands out of the chance matches, in their own standard deviations.
			score: best.value / Math.sqrt(power / count),
		};
	}
}

const FINE = 2 ** 16;
const LOW_BIN = Math.round((150 * FINE) / RATE);
const HIGH_BIN = Math.round((3400 * FINE) / RATE);

/** Lag of `b` behind `a` near `lagSec`, `a` read from `atSec` for up to 8 s. `null` when either
 *  is silent there; `sharpness` tells a real match (over ~8) from the best of nothing (~4). */
function fineLag(
	a: Int16Array,
	b: Int16Array,
	atSec: number,
	lagSec: number,
	reachSec: number,
	windowSec: number,
) {
	const length = Math.min(FINE / 2, Math.round(windowSec * RATE));
	const re = new Float64Array(FINE);
	const im = new Float64Array(FINE);
	const startA = Math.round(atSec * RATE);
	const startB = Math.round((atSec + lagSec) * RATE);
	let [powerA, powerB] = [0, 0];
	for (let i = 0; i < length; i++) {
		const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length);
		re[i] = (a[startA + i] ?? 0) * window;
		im[i] = (b[startB + i] ?? 0) * window;
		powerA += re[i] * re[i];
		powerB += im[i] * im[i];
	}
	// Under −66 dBFS there is nothing to compare.
	if (Math.min(powerA, powerB) < length * 16 * 16) return null;
	// One transform for the two real signals, taken apart by symmetry.
	fft(re, im);
	const outRe = new Float64Array(FINE);
	const outIm = new Float64Array(FINE);
	for (let k = LOW_BIN; k < HIGH_BIN; k++) {
		const m = FINE - k;
		const ar = (re[k] + re[m]) / 2;
		const ai = (im[k] - im[m]) / 2;
		const br = (im[k] + im[m]) / 2;
		const bi = (re[m] - re[k]) / 2;
		const cr = br * ar + bi * ai;
		const ci = bi * ar - br * ai;
		const weight = 1 / (Math.hypot(cr, ci) + 1e-9);
		outRe[k] = cr * weight;
		outIm[k] = ci * weight;
	}
	fft(outRe, outIm, true);
	// The analytic signal's envelope: one peak, not the ripple of a band-passed one.
	const at = (shift: number) => {
		const i = (shift + FINE) % FINE;
		return Math.hypot(outRe[i], outIm[i]);
	};
	const reach = Math.round(reachSec * RATE);
	let best = 0;
	let power = 0;
	for (let shift = -reach; shift <= reach; shift++) {
		const value = at(shift);
		power += value * value;
		if (value > at(best)) best = shift;
	}
	return {
		atSec: atSec + length / RATE / 2,
		lagSec: (startB - startA + best) / RATE,
		sharpness: at(best) / Math.sqrt(power / (2 * reach + 1)),
	};
}

const median = (values: number[]) => {
	const sorted = [...values].sort((x, y) => x - y);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

/** Lines `file` up with `take`, both 8 kHz mono. `null` when there is nothing to compare. */
export async function alignSamples(
	take: Int16Array,
	file: Int16Array,
): Promise<SoundAlignment | null> {
	if (Math.min(take.length, file.length) < 2 * RATE) return null;
	const takeShorter = take.length <= file.length;
	const [takeOnsets, fileOnsets] = [await onsets(take), await onsets(file)];
	const takeSec = take.length / RATE;
	const fileSec = file.length / RATE;

	let best: SoundAlignment | null = null;
	type Match = { atFrame: number; lagFrames: number; score: number };
	const follow = async ({ atFrame, lagFrames }: Match) => {
		// Frames of the longer − frames of the shorter; the file's time − the take's here.
		const lagSec = ((takeShorter ? 1 : -1) * lagFrames * HOP) / RATE;
		const nearSec = (atFrame * HOP) / RATE + (takeShorter ? 0 : -lagSec);
		const candidate = await trackLag(take, file, takeSec, fileSec, lagSec, nearSec);
		if (candidate && candidate.confidence > (best?.confidence ?? 0)) best = candidate;
		return (best?.confidence ?? 0) >= 0.9;
	};
	const doubtful: Match[] = [];
	for await (const match of coarseLags(
		takeShorter ? takeOnsets : fileOnsets,
		takeShorter ? fileOnsets : takeOnsets,
	)) {
		if (match.score < CLEAR_SCORE) doubtful.push(match);
		else if (await follow(match)) return best;
	}
	// The best of the rest may be an accident (a jingle, a hum). The next ones then say so.
	for (const match of doubtful.sort((a, b) => b.score - a.score).slice(0, 3)) {
		if (await follow(match)) return best;
	}
	return best;
}

/** Follow the lag from where the coarse pass found it out to both ends of the common stretch. */
async function trackLag(
	take: Int16Array,
	file: Int16Array,
	takeSec: number,
	fileSec: number,
	coarseSec: number,
	nearSec: number,
): Promise<SoundAlignment | null> {
	const from = Math.max(0, -coarseSec);
	const to = Math.min(takeSec, fileSec - coarseSec);
	if (to - from < 1) return null;
	const windowSec = Math.min(4, (to - from) / 2);
	const count = Math.max(3, Math.min(24, Math.floor((to - from) / windowSec)));
	const step = (to - from - windowSec) / (count - 1);
	const start = Math.max(
		0,
		Math.min(count - 1, Math.round((nearSec - from) / Math.max(step, 0.1))),
	);
	type Point = NonNullable<ReturnType<typeof fineLag>>;
	const points: Point[] = [];
	const visit = async (indexes: number[]) => {
		let lag = coarseSec;
		let last = from + step * start;
		for (const index of indexes) {
			const atSec = from + step * index;
			// 60 ms of doubt where the coarse pass looked, and what a bad clock adds on the way.
			const reach = 0.06 + (Math.abs(atSec - last) * MAX_DRIFT_PPM) / 1e6;
			const point = fineLag(take, file, atSec, lag, reach, windowSec);
			await breathe();
			if (!point) continue;
			points.push(point);
			if (point.sharpness > SHARP) {
				lag = point.lagSec;
				last = atSec;
			}
		}
	};
	const all = Array.from({ length: count }, (_, i) => i);
	await visit(all.slice(start));
	await visit(all.slice(0, start).reverse());
	const sharp = points.filter((p) => p.sharpness > SHARP);
	if (sharp.length < 2) return null;
	// Theil–Sen: the median slope ignores the odd wrong point.
	const slopes = sharp.flatMap((p, i) =>
		sharp
			.slice(i + 1)
			.filter((q) => Math.abs(q.atSec - p.atSec) > 1)
			.map((q) => (q.lagSec - p.lagSec) / (q.atSec - p.atSec)),
	);
	const fit = (slope: number) => {
		const base = median(sharp.map((p) => p.lagSec - slope * p.atSec));
		const agree = sharp.filter((p) => Math.abs(p.lagSec - base - slope * p.atSec) < 0.004);
		return { slope, base, agree: agree.length };
	};
	const straight = fit(0);
	const sloped = fit(median(slopes));
	const span = to - from;
	const drifts =
		sloped.agree >= 4 &&
		sloped.agree > straight.agree &&
		Math.abs(sloped.slope) * span > DRIFT_WORTH_SEC &&
		Math.abs(sloped.slope) * 1e6 <= MAX_DRIFT_PPM;
	const line = drifts ? sloped : straight;
	return {
		lagSec: line.base + line.slope * from,
		confidence: line.agree / points.length,
		driftPpm: drifts ? Math.round(line.slope * 1e7) / 10 : 0,
		pieces: driftPieces(take, line, from, to),
	};
}

const SHARP = 8;

/** Stretches of the recording short enough for one lag each to stay within 10 ms of the drift,
 *  cut where the recording is quietest nearby. The outer ones run to the ends of the ruler. */
function driftPieces(
	take: Int16Array,
	{ slope, base }: { slope: number; base: number },
	from: number,
	to: number,
) {
	const parts = Math.max(1, Math.ceil((Math.abs(slope) * (to - from)) / DRIFT_WORTH_SEC));
	const length = (to - from) / parts;
	const cuts = Array.from({ length: parts - 1 }, (_, i) =>
		quietest(take, from + length * (i + 1), Math.min(3, length / 4)),
	);
	const edges = [-Infinity, ...cuts, Infinity];
	return Array.from({ length: parts }, (_, i) => {
		const middle = (Math.max(from, edges[i]) + Math.min(to, edges[i + 1])) / 2;
		return { fromSec: edges[i], toSec: edges[i + 1], lagSec: base + slope * middle };
	});
}

function quietest(samples: Int16Array, aroundSec: number, reachSec: number): number {
	const block = RATE / 20;
	let best = { at: aroundSec, energy: Infinity };
	for (let at = aroundSec - reachSec; at < aroundSec + reachSec; at += 0.05) {
		const start = Math.round(at * RATE);
		let energy = 0;
		for (let i = start; i < start + block; i++) energy += (samples[i] ?? 0) ** 2;
		if (energy < best.energy) best = { at: at + 0.025, energy };
	}
	return best.at;
}

/** Every sound track of `filePath` mixed to 8 kHz mono, or `null` without one. A Mac recording
 *  keeps the system's sound and the microphone apart, and the export plays both. */
export async function decodeForAlignment(
	filePath: string,
	soundTracks: number,
): Promise<Int16Array | null> {
	if (soundTracks === 0) return null;
	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg) throw new Error("ffmpeg is missing from this build.");
	// A lag is in the file's own time, the one the compositor seeks by: `-copyts` keeps ffmpeg from
	// starting it at the first sample (an mp3's is at 23 ms), and what precedes that is silence.
	const graph = `${soundTracks > 1 ? `amix=inputs=${soundTracks}:normalize=0,` : ""}aresample=async=1:first_pts=0`;
	const child = spawn(
		ffmpeg,
		["-v", "error", "-nostdin", "-copyts", "-i", filePath, "-filter_complex", graph, "-vn"].concat([
			"-ac",
			"1",
			"-ar",
			`${RATE}`,
			"-f",
			"s16le",
			"-",
		]),
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	const chunks: Buffer[] = [];
	let errors = "";
	child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
	child.stderr.on("data", (chunk: Buffer) => {
		errors = (errors + chunk).slice(-400);
	});
	const code = await new Promise<number | null>((resolve, reject) => {
		child.on("error", reject);
		child.on("close", resolve);
	});
	if (code !== 0) throw new Error(`Could not read the sound of ${filePath}: ${errors.trim()}`);
	const bytes = Buffer.concat(chunks);
	return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2)).slice();
}
