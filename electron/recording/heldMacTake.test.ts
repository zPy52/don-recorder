import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endHeldMacHelper, HeldTake } from "./heldMacTake";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

describe("HeldTake", () => {
	let discarded: string[];
	let held: HeldTake<string>;
	beforeEach(() => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		discarded = [];
		held = new HeldTake(async (take) => void discarded.push(take));
	});
	afterEach(() => vi.restoreAllMocks());

	it("gives the take to the start it was opened for, once", async () => {
		held.hold("a", async () => "take a");
		expect(await held.claim("a")).toBe("take a");
		expect(await held.claim("a")).toBeNull();
		await held.cancel();
		expect(discarded).toEqual([]);
	});

	it("waits for a take that is still opening when the countdown ends", async () => {
		const opening = deferred<string>();
		held.hold("a", () => opening.promise);
		const claimed = held.claim("a");
		opening.resolve("take a");
		expect(await claimed).toBe("take a");
	});

	it("tells the start why opening failed", async () => {
		held.hold("a", async () => {
			throw new Error("no permission");
		});
		await expect(held.claim("a")).rejects.toThrow("no permission");
	});

	it("discards a take opened with other settings", async () => {
		held.hold("a", async () => "take a");
		expect(await held.claim("b")).toBeNull();
		expect(discarded).toEqual(["take a"]);
	});

	it("tells an opening that was cancelled not to go on", async () => {
		const permission = deferred<void>();
		let spawned = false;
		held.hold("a", async (wanted) => {
			await permission.promise;
			if (!wanted()) throw new Error("cancelled");
			spawned = true;
			return "take a";
		});
		const cancelled = held.cancel();
		permission.resolve();
		await cancelled;
		expect(spawned).toBe(false);
		expect(discarded).toEqual([]);
	});

	it("opens the next take only once the cancelled one is gone", async () => {
		const gone = deferred<void>();
		const order: string[] = [];
		held = new HeldTake(async (take) => {
			await gone.promise;
			order.push(`${take} gone`);
		});
		held.hold("a", async () => "take a");
		void held.cancel();
		held.hold("b", async () => {
			order.push("take b opens");
			return "take b";
		});
		gone.resolve();
		expect(await held.claim("b")).toBe("take b");
		expect(order).toEqual(["take a gone", "take b opens"]);
	});
});

describe("endHeldMacHelper", () => {
	let folder: string;
	beforeEach(() => {
		folder = mkdtempSync(path.join(tmpdir(), "held-take-"));
	});
	afterEach(() => rmSync(folder, { recursive: true, force: true }));

	function fakeHelper(onStop: "exits" | "hangs") {
		const proc = Object.assign(new EventEmitter(), {
			exitCode: null as number | null,
			signalCode: null as string | null,
			kill: vi.fn((signal: string) => {
				proc.signalCode = signal;
				proc.emit("close", null, signal);
				return true;
			}),
			stdin: {
				writable: true,
				write: vi.fn(() => {
					if (onStop === "exits") queueMicrotask(() => proc.emit("close", 0, null));
					return true;
				}),
			},
		});
		return proc;
	}
	const asProcess = (proc: ReturnType<typeof fakeHelper>) =>
		proc as unknown as ChildProcessWithoutNullStreams;

	it("asks the helper to stop and leaves no file", async () => {
		const files = ["take.mp4", "take-webcam.mp4"].map((name) => path.join(folder, name));
		for (const file of files) writeFileSync(file, "header");
		const proc = fakeHelper("exits");

		await endHeldMacHelper(asProcess(proc), [...files, null]);

		expect(proc.stdin.write).toHaveBeenCalledWith("stop\n");
		expect(proc.kill).not.toHaveBeenCalled();
		expect(files.some((file) => existsSync(file))).toBe(false);
	});

	it("kills a helper that does not answer", async () => {
		const proc = fakeHelper("hangs");
		await endHeldMacHelper(asProcess(proc), [], 10);
		expect(proc.kill).toHaveBeenCalledWith("SIGKILL");
	});

	it("does not wait for a helper that is already gone", async () => {
		const proc = fakeHelper("hangs");
		proc.exitCode = 1;
		await endHeldMacHelper(asProcess(proc), []);
		expect(proc.stdin.write).not.toHaveBeenCalled();
	});
});
