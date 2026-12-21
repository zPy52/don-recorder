import { existsSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { PRODUCT_NAME } from "./about";

// Run before IPC modules resolve paths and before the single-instance lock.
// Existing edits can point to absolute paths inside the original profile.
const current = app.getPath("userData");
const base = app.getPath("appData");
const previous = path.join(base, "Dawn Recorder");
if (
	current === path.join(base, PRODUCT_NAME) &&
	!app.commandLine.hasSwitch("user-data-dir") &&
	!existsSync(path.join(current, "projects")) &&
	!existsSync(path.join(current, "recording-settings.json")) &&
	existsSync(previous)
) {
	app.setPath("userData", previous);
	app.setPath("sessionData", previous);
}
