import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pkg from "../package.json" with { type: "json" };

// macOS authorizes the app and Electron's capture helper together. An unsigned
// local build can list a camera but macOS silently refuses to start its stream.
const output = process.arch === "x64" ? "mac" : `mac-${process.arch}`;
const app = path.join("release", pkg.version, output, `${pkg.productName}.app`);
const helper = path.join(app, "Contents", "Frameworks", `${pkg.productName} Helper.app`);

execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
for (const bundle of [app, helper]) {
	const plist = execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", bundle]);
	const entitlements = JSON.parse(
		execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], {
			input: plist,
			encoding: "utf8",
		}),
	);
	if (entitlements["com.apple.security.device.camera"] !== true) {
		throw new Error(`Missing camera entitlement in ${bundle}`);
	}
}

// Inside this folder a module missing from the package is found in node_modules, and the app
// works until it is installed. So start it from somewhere else.
const elsewhere = mkdtempSync(path.join(tmpdir(), "don-verify-"));
try {
	const copy = path.join(elsewhere, `${pkg.productName}.app`);
	execFileSync("cp", ["-cR", app, copy]);
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const library = execFileSync(
		path.join(copy, "Contents", "MacOS", pkg.productName),
		[`--user-data-dir=${path.join(elsewhere, "profile")}`, "projects", "--json"],
		{ env, encoding: "utf8", timeout: 60_000 },
	);
	if (!Array.isArray(JSON.parse(library).projects)) throw new Error("The app did not answer.");
} catch (error) {
	throw new Error("The packaged app does not start outside this folder.", { cause: error });
} finally {
	rmSync(elsewhere, { recursive: true, force: true });
}
console.log("Verified Don Recorder's signature, camera entitlements and start.");
