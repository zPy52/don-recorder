import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingTakes } from "./pendingTakes";

describe("pending takes", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "don-queue-"));
	});
	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(dir, { recursive: true, force: true });
	});

	function record(id: number) {
		const screenVideoPath = path.join(dir, id + ".mp4");
		writeFileSync(screenVideoPath, "media");
		return {
			createdAt: id,
			screenVideoPath,
			screenDurationMs: 2345,
			webcamOffsetMs: -45,
			webcamVideoPath: path.join(dir, "camera.mp4"),
			cursorCaptureMode: "editable-overlay" as const,
		};
	}

	it("replays each complete handoff once, in order, even after successive restarts", () => {
		const a = record(1);
		const b = record(2);
		const first = new PendingTakes(dir);
		first.add(a, "Recording stopped early");
		first.add(b);
		first.add(a);
		const second = new PendingTakes(dir);
		expect(second.next).toEqual({ session: a, warning: "Recording stopped early" });
		expect(second.consume()).toEqual({ session: a, warning: "Recording stopped early" });
		const third = new PendingTakes(dir);
		expect(third.consume()?.session).toEqual(b);
		expect(new PendingTakes(dir).next).toBeUndefined();
		expect(existsSync(path.join(dir, "pending-takes.json"))).toBe(false);
		expect(existsSync(a.screenVideoPath)).toBe(true);
		expect(existsSync(b.screenVideoPath)).toBe(true);
	});

	it("leaves already linked media in its project and keeps new arrivals during recovery", async () => {
		const linked = record(1);
		const unlinked = record(2);
		const original = new PendingTakes(dir);
		original.add(linked);
		original.add(unlinked);
		const next = new PendingTakes(dir);
		const incoming = record(3);
		await next.reconcile(async () => {
			next.add(incoming);
			return new Set([linked.screenVideoPath, incoming.screenVideoPath]);
		});
		const recovered = new PendingTakes(dir);
		expect(recovered.consume()?.session).toEqual(unlinked);
		expect(recovered.consume()?.session).toEqual(incoming);
		expect(recovered.next).toBeUndefined();
	});

	it("does not scan the library on a normal launch", async () => {
		const list = vi.fn(async () => new Set<string>());
		await new PendingTakes(dir).reconcile(list);
		expect(list).not.toHaveBeenCalled();
	});

	it("retries an offline recording on a later launch without blocking new takes", () => {
		const offline = record(1);
		new PendingTakes(dir).add(offline);
		const elsewhere = offline.screenVideoPath + ".offline";
		renameSync(offline.screenVideoPath, elsewhere);
		const next = new PendingTakes(dir);
		expect(next.next).toBeUndefined();
		const recent = record(2);
		next.add(recent);
		expect(next.consume()?.session).toEqual(recent);
		expect(next.next).toBeUndefined();
		renameSync(elsewhere, offline.screenVideoPath);
		expect(new PendingTakes(dir).consume()?.session).toEqual(offline);
	});

	it("keeps the editor handoff available and warns if the queue cannot be persisted", () => {
		const take = record(1);
		const queue = new PendingTakes(path.join(dir, "no-such-parent"));
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		queue.add(take, "Early stop");
		expect(queue.next?.warning).toContain("Early stop");
		expect(queue.next?.warning).toContain("Keep Don Recorder open");
		expect(queue.consume()?.session).toEqual(take);
	});

	it("ignores malformed entries without losing the next good session", () => {
		const session = record(1);
		writeFileSync(
			path.join(dir, "pending-takes.json"),
			JSON.stringify([
				null,
				[],
				{ session: { createdAt: 2, screenVideoPath: "../relative.mp4" } },
				{ session },
				{ session },
			]),
		);
		const queue = new PendingTakes(dir);
		expect(queue.consume()?.session).toEqual(session);
		expect(queue.next).toBeUndefined();
	});
});
