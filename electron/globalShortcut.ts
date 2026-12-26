import { globalShortcut } from "electron";

const SHOW_RECORDER = "CommandOrControl+Shift+O";

/** Brings the recorder back from anywhere. Refused where another app holds the keys. */
export function registerShowRecorderShortcut(onTrigger: () => void): void {
	if (globalShortcut.register(SHOW_RECORDER, onTrigger)) {
		console.log(`Global shortcut registered: ${SHOW_RECORDER}`);
	} else {
		console.warn(`Failed to register global shortcut: ${SHOW_RECORDER}`);
	}
}

export function unregisterAllGlobalShortcuts(): void {
	globalShortcut.unregisterAll();
}
