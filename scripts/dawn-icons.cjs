// Run from the repository root with Electron. Chromium rasterizes our vector originals.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
app
	.whenReady()
	.then(async () => {
		const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
		await win.loadURL("about:blank");
		async function draw(source, size) {
			const data = fs.readFileSync(source).toString("base64");
			const png = await win.webContents.executeJavaScript(`(async()=>{
			const img=new Image();
			img.src="data:image/svg+xml;base64,${data}";
			await img.decode();
			const canvas=document.createElement("canvas");
			canvas.width=canvas.height=${size};
			canvas.getContext("2d").drawImage(img,0,0,${size},${size});
			return canvas.toDataURL("image/png").split(",")[1];
		})()`);
			return Buffer.from(png, "base64");
		}
		const icons = new Map();
		for (const size of sizes) {
			const png = await draw("public/dawn.svg", size);
			fs.writeFileSync("icons/icons/png/" + size + "x" + size + ".png", png);
			icons.set(size, png);
		}
		fs.writeFileSync("public/openscreen.png", icons.get(512));
		fs.writeFileSync("src/assets/openscreen-mark.png", icons.get(128));
		for (const scale of [1, 2])
			fs.writeFileSync(
				"public/trayTemplate" + (scale === 1 ? "" : "@2x") + ".png",
				await draw("build/trayTemplate.svg", 16 * scale),
			);
		const small = sizes.filter((s) => s <= 256);
		const header = Buffer.alloc(6 + small.length * 16);
		header.writeUInt16LE(1, 2);
		header.writeUInt16LE(small.length, 4);
		let offset = header.length;
		small.forEach((s, i) => {
			const start = 6 + i * 16;
			header[start] = header[start + 1] = s % 256;
			header.writeUInt16LE(1, start + 4);
			header.writeUInt16LE(32, start + 6);
			header.writeUInt32LE(icons.get(s).length, start + 8);
			header.writeUInt32LE(offset, start + 12);
			offset += icons.get(s).length;
		});
		fs.writeFileSync(
			"icons/icons/win/icon.ico",
			Buffer.concat([header, ...small.map((s) => icons.get(s))]),
		);
		if (process.platform === "darwin") {
			const dir = ".vite-cache/Dawn.iconset";
			fs.mkdirSync(dir, { recursive: true });
			for (const s of [16, 32, 128, 256, 512]) {
				const name = dir + "/icon_" + s + "x" + s;
				fs.writeFileSync(name + ".png", icons.get(s));
				fs.writeFileSync(name + "@2x.png", icons.get(s * 2));
			}
			execFileSync("iconutil", ["-c", "icns", dir, "-o", "icons/icons/mac/icon.icns"]);
		}
		app.quit();
	})
	.catch((e) => {
		console.error(e);
		app.exit(1);
	});
