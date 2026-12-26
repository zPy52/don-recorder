// The recorder's floating windows on macOS: usable without taking over from the app being
// filmed, which keeps its coloured buttons, its caret and its focused field.
//
// Electron's `type: "panel"` is meant to do that, but it adds the non-activating style to a
// window that already exists, and AppKit only tells the window server about it at creation. A
// click then still brings the whole app to the front (measured on Electron 41, macOS 26). The
// addon in electron/native/mac-panel sets the missing flag, and gives such a window the keyboard
// without activating the app, which `focus()` cannot do.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { BrowserWindow } from "electron";

type PanelAddon = {
	preventActivation(handle: Buffer): void;
	makeKey(handle: Buffer): void;
};

const isMac = process.platform === "darwin";
let addon: PanelAddon | null | undefined;

function panelAddon(): PanelAddon | null {
	if (addon !== undefined) return addon;
	addon = null;
	const tail = ["electron", "native", "bin", `darwin-${process.arch}`, "mac_panel.node"];
	const file = [process.env.APP_ROOT ?? process.cwd(), process.resourcesPath ?? ""]
		.map((root) => path.join(root, ...tail))
		.find((candidate) => existsSync(candidate));
	try {
		if (file) addon = createRequire(import.meta.url)(file) as PanelAddon;
		else console.warn("[mac-panel] not built: clicking the recorder will activate Don Recorder");
	} catch (error) {
		console.warn("[mac-panel] could not be loaded:", error);
	}
	return addon;
}

/** Clicks reach the window; the app in front and its keyboard focus stay where they are. */
export function neverActivate(win: BrowserWindow): void {
	if (!isMac) return;
	win.setFocusable(false);
	panelAddon()?.preventActivation(win.getNativeWindowHandle());
	// Only lent, by takeKeyboard: once it goes elsewhere, the next click must not take it again.
	win.on("blur", () => win.setFocusable(false));
}

/** Gives a visible `neverActivate` window the keyboard, with the app in front still in front. */
export function takeKeyboard(win: BrowserWindow): void {
	win.setFocusable(true);
	const native = panelAddon();
	if (native) native.makeKey(win.getNativeWindowHandle());
	else win.focus();
}

/** Returns the keyboard to the app in front. */
export function returnKeyboard(win: BrowserWindow): void {
	const held = win.isFocused();
	win.setFocusable(false);
	if (!held) return;
	// Taking the window off the screen for an instant is what makes macOS pick the next one.
	win.blur();
	win.showInactive();
}
