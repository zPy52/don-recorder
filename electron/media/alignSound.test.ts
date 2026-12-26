import { describe, expect, it } from "vitest";
import { alignSamples } from "./alignSound";

const RATE = 8000;

/** Repeatable noise in bursts of uneven length and level, which is what speech is to a level meter. */
function speech(seconds: number, seed: number): Int16Array {
	let state = seed;
	const random = () => {
		state = (state * 1664525 + 1013904223) % 4294967296;
		return state / 4294967296;
	};
	const out = new Int16Array(seconds * RATE);
	for (let at = 0; at < out.length; ) {
		const length = Math.round((0.08 + random() * 0.4) * RATE);
		const level = random() < 0.35 ? 60 : 1500 + random() * 9000;
		let previous = 0;
		for (let i = at; i < Math.min(out.length, at + length); i++) {
			previous = 0.5 * previous + (random() - 0.5) * level;
			out[i] = previous;
		}
		at += length;
	}
	return out;
}

/** The same sound from `fromSec` on, as another microphone hears it: quieter, muffled, noisy. */
function heardFrom(room: Int16Array, fromSec: number, seconds: number, ppm = 0): Int16Array {
	const out = new Int16Array(seconds * RATE);
	const other = speech(seconds, 99);
	let muffled = 0;
	for (let i = 0; i < out.length; i++) {
		const at = fromSec * RATE + i * (1 - ppm / 1e6);
		const left = Math.floor(at);
		const sample = (room[left] ?? 0) * (1 - (at - left)) + (room[left + 1] ?? 0) * (at - left);
		muffled = 0.4 * muffled + 0.6 * sample;
		out[i] = 0.3 * muffled + 0.03 * other[i];
	}
	return out;
}

describe("alignSamples", () => {
	const room = speech(150, 7);
	const take = room.slice(20 * RATE, 110 * RATE);

	it.each([
		["started before the take", 12.345, 100, 7.655],
		["started after it", 45.67, 80, -25.67],
	])("finds a file that %s to within 5 ms", async (_, fromSec, seconds, lagSec) => {
		const found = await alignSamples(take, heardFrom(room, fromSec, seconds));
		expect(found?.confidence).toBeGreaterThan(0.8);
		expect(Math.abs((found?.lagSec ?? 0) - lagSec)).toBeLessThan(0.005);
		expect(found?.pieces).toHaveLength(1);
	});

	it("reports a clock that drifts, and corrects it in pieces", async () => {
		const found = await alignSamples(take, heardFrom(room, 20, 90, 600));
		expect(found?.driftPpm).toBeGreaterThan(550);
		expect(found?.driftPpm).toBeLessThan(650);
		expect(found?.pieces.length).toBeGreaterThan(1);
		for (const { fromSec, toSec, lagSec } of found?.pieces ?? []) {
			const middle = (Math.max(0, fromSec) + Math.min(90, toSec)) / 2;
			expect(Math.abs(lagSec - middle * 600e-6)).toBeLessThan(0.02);
		}
	});

	it("does not claim to know where another recording goes", async () => {
		const found = await alignSamples(take, speech(80, 1234));
		expect(found?.confidence ?? 0).toBeLessThan(0.5);
	});
});
