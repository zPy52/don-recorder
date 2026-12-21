import { execFileSync } from "node:child_process";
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
console.log("Verified Don Recorder's signature and camera entitlements.");
