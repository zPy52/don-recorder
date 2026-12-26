import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs/promises";

type Held<Take> = { key: string; wanted: boolean; opened: Promise<Take> };

/**
 * The capture that is opened while the countdown runs, so the take can begin the moment it
 * ends. At most one exists. `claim` hands it to the take it was opened for; everything else that
 * can happen to it ends in `discard`, and nothing new opens before that is over.
 */
export class HeldTake<Take> {
	private held: Held<Take> | null = null;
	private discarding: Promise<void> = Promise.resolve();

	constructor(private readonly discard: (take: Take) => Promise<void>) {}

	/** `open` asks `wanted` before it starts anything that would have to be undone. */
	hold(key: string, open: (wanted: () => boolean) => Promise<Take>) {
		const free = this.cancel();
		const held: Held<Take> = {
			key,
			wanted: true,
			opened: free.then(() => open(() => held.wanted)),
		};
		// Whoever claims it sees the failure. A take that is cancelled instead has no one to tell.
		held.opened.catch(() => undefined);
		this.held = held;
	}

	/** The capture opened for `key`, or null when there is none and one has to be opened now. */
	async claim(key: string): Promise<Take | null> {
		if (this.held?.key !== key) {
			await this.cancel();
			return null;
		}
		const { opened } = this.held;
		this.held = null;
		return opened;
	}

	/** Resolves once nothing of a held take is left. */
	cancel(): Promise<void> {
		const { held } = this;
		if (held) {
			this.held = null;
			held.wanted = false;
			this.discarding = this.discarding
				.then(() => held.opened)
				.then(this.discard)
				.catch((error) => console.info("[native-sck] no held take to discard:", error));
		}
		return this.discarding;
	}
}

const STOP_TIMEOUT_MS = 2000;

/** Ends a helper that was told to hold and never to go, and leaves none of its files. */
export async function endHeldMacHelper(
	proc: ChildProcessWithoutNullStreams,
	files: readonly (string | null)[],
	timeoutMs = STOP_TIMEOUT_MS,
) {
	if (proc.exitCode === null && proc.signalCode === null) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
			proc.once("close", () => {
				clearTimeout(timer);
				resolve();
			});
			if (proc.stdin.writable) proc.stdin.write("stop\n");
			else proc.kill("SIGKILL");
		});
	}
	// The helper removes its own. One that had to be killed did not.
	for (const file of files) if (file) await fs.rm(file, { force: true });
}
