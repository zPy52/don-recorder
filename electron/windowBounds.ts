import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Rectangle } from "electron";

/**
 * Prints a window's bounds whenever they change, and `null` while it is not on screen. The
 * window server answers this for any window without a permission, and the system's own script
 * runner can ask it, so following a window needs no helper of ours. About 1% of a core.
 */
const SCRIPT = `
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
ObjC.bindFunction("CFMakeCollectable", ["id", ["void *"]]);
ObjC.bindFunction("getppid", ["int", []]);
function run([id]) {
	const out = $.NSFileHandle.fileHandleWithStandardOutput;
	let last = "";
	while ($.getppid() !== 1) { // 1: the app that started this is gone
		const list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, Number(id));
		const [found] = ObjC.deepUnwrap($.CFMakeCollectable(list)) ?? [];
		const b = found?.kCGWindowIsOnscreen ? found.kCGWindowBounds : null;
		const line = JSON.stringify(b && { x: b.X, y: b.Y, width: b.Width, height: b.Height });
		if (line !== last) {
			last = line;
			out.writeData($(line + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
		}
		$.NSThread.sleepForTimeInterval(0.1);
	}
}`;

/** Follows one window at a time and reports where it is. */
export class WindowBoundsFollower {
	private child: ChildProcess | null = null;
	private windowId: number | null = null;

	constructor(private readonly onBounds: (bounds: Rectangle | null) => void) {}

	follow(windowId: number | null): void {
		if (windowId === this.windowId) return;
		this.windowId = windowId;
		this.child?.kill();
		this.child = null;
		this.onBounds(null);
		if (windowId === null) return;
		const child = spawn(
			"/usr/bin/osascript",
			["-l", "JavaScript", "-e", SCRIPT, String(windowId)],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		this.child = child;
		child.on("error", (error) => console.warn("[capture-frame] cannot follow the window:", error));
		createInterface({ input: child.stdout }).on("line", (line) => {
			if (this.child === child) this.onBounds(JSON.parse(line) as Rectangle | null);
		});
	}
}
