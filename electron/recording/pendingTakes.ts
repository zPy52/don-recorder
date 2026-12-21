import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeRecordingSession, type RecordingSession } from "../../src/lib/recordingSession";
import { renameSyncWithFallback } from "../atomic-rename";

type Take = { session: RecordingSession; warning?: string };

// The editor may have a dialog open, be resolving a file conflict, or close before
// it sees the completed take. Keep only the small handoff, never the media bytes.
export class PendingTakes {
	private readonly file: string;
	private queue: Take[] = [];
	private readonly offline: Take[] = [];

	constructor(userData: string) {
		this.file = path.join(userData, "pending-takes.json");
		try {
			const raw: unknown = JSON.parse(readFileSync(this.file, "utf8"));
			if (!Array.isArray(raw)) return;
			for (const item of raw) {
				if (!Number.isFinite(item?.session?.createdAt)) continue;
				const session = normalizeRecordingSession(item.session);
				if (!session || !path.isAbsolute(session.screenVideoPath) || this.includes(session))
					continue;
				const take = {
					session,
					warning: typeof item.warning === "string" ? item.warning : undefined,
				};
				// A disconnected recordings drive must not block importing newer takes.
				try {
					if (statSync(session.screenVideoPath).isFile()) this.queue.push(take);
				} catch {
					this.offline.push(take);
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT")
				console.warn("[recording] Could not read pending takes", error);
		}
	}

	// A crash can land after the media link was saved but before the renderer
	// acknowledged it. Check only entries from the previous process.
	async reconcile(listMedia: () => Promise<Set<string>>) {
		if (!this.queue.length) return;
		const restored = new Set(this.queue);
		try {
			const linked = await listMedia();
			const keep = this.queue.filter(
				(take) => !restored.has(take) || !linked.has(take.session.screenVideoPath),
			);
			if (keep.length === this.queue.length) return;
			this.queue = keep;
			this.persist();
		} catch (error) {
			console.warn("[recording] Could not check pending takes against the library", error);
		}
	}

	get next(): Take | undefined {
		return this.queue[0];
	}

	private includes(session: RecordingSession) {
		return [...this.queue, ...this.offline].some((t) => t.session.createdAt === session.createdAt);
	}

	add(session: RecordingSession, warning?: string) {
		if (this.includes(session)) return;
		const take = { session, warning };
		this.queue.push(take);
		if (!this.persist()) {
			take.warning = [
				warning,
				"Could not save the import queue. Keep Don Recorder open until this take appears in the Library.",
			]
				.filter(Boolean)
				.join(" ");
		}
	}

	consume() {
		const take = this.queue.shift();
		if (take) this.persist();
		return take;
	}

	private persist(): boolean {
		const temp = this.file + "." + randomUUID() + ".tmp";
		try {
			const entries = [...this.offline, ...this.queue];
			if (entries.length === 0) {
				rmSync(this.file, { force: true });
				return true;
			}
			// Commit before notifying the editor, even if the user immediately quits.
			writeFileSync(temp, JSON.stringify(entries), {
				encoding: "utf8",
				flag: "wx",
				mode: 0o600,
				flush: true,
			});
			renameSyncWithFallback(temp, this.file);
			return true;
		} catch (error) {
			try {
				rmSync(temp, { force: true });
			} catch {
				// A failed cleanup must not prevent the in-memory handoff.
			}
			console.warn("[recording] Could not save pending takes", error);
			return false;
		}
	}
}
