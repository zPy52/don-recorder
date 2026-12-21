// Render two original, synthetic sources. The actual camera moves, cuts,
// animated list and zoom are all applied by Don Recorder from edit.json.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2];
const icon =
	"data:image/svg+xml;base64," +
	fs.readFileSync(path.join(__dirname, "../public/don.svg")).toString("base64");
app.on("window-all-closed", () => undefined);
app
	.whenReady()
	.then(async () => {
		const win = new BrowserWindow({
			show: false,
			frame: false,
			width: 1280,
			height: 720,
			useContentSize: true,
			webPreferences: { sandbox: true, backgroundThrottling: false, offscreen: true },
		});
		async function capture(file, body) {
			const page =
				'<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;color:#fffbf6;background:#13121c;font-family:system-ui;overflow:hidden}strong{color:#ffaf73}em{color:#9e93ff;font-style:normal}</style>' +
				body;
			await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
			await win.webContents.executeJavaScript(
				"document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))",
			);
			const img = await win.webContents.capturePage(undefined, { stayHidden: true });
			fs.writeFileSync(
				path.join(dir, file),
				img.resize({ width: 1920, height: 1080 }).toPNG({ scaleFactor: 1 }),
				{ flag: "wx" },
			);
		}
		await capture(
			"desktop.png",
			`
		<style>
		body{background:#121119;display:grid;grid-template-columns:52% 48%;grid-template-rows:80px 1fr 76px;height:720px}
		header,footer{grid-column:span 2;display:flex;align-items:center;gap:15px;padding:0 48px;font-weight:600}
		header{font-size:23px;border-bottom:1px solid #ffffff20}header img{width:48px}small{margin-left:auto;margin-right:165px;color:#b8b2c7;font-size:17px}
		main{display:flex;flex-direction:column;justify-content:center;padding-left:68px;font-size:76px;font-weight:680;letter-spacing:-.048em;line-height:1.04}
		main span{font-size:18px;font-weight:650;letter-spacing:.13em;color:#ffaf73;margin-bottom:26px}
		aside{margin:auto 55px auto 30px;background:#1e1c2a;border:1px solid #ffffff24;border-radius:20px;overflow:hidden}
		aside div{border-bottom:1px solid #ffffff20;font-size:17px;color:#cecadb;padding:19px 30px}
		i{display:inline-block;width:10px;height:10px;background:#ff8364;box-shadow:17px 0 #ffc66e,34px 0 #82d8c0;margin-right:55px;border-radius:50%}
		pre{font:24px/1.53 Menlo,monospace;margin:26px 34px 32px;color:#dad6e6}b{color:#83dbc2;font-weight:500}
		footer{color:#b8b2c7;font:17px Menlo,monospace;border-top:1px solid #ffffff20}
		</style>
		<header><img src="${icon}">Don Recorder<small>First light &nbsp; / &nbsp; 01</small></header>
		<main><span>THE WORKFLOW</span>Cut with code.<br><strong>See it live.</strong></main>
		<aside><div><i></i>edit.json</div><pre>{
  <em>"id"</em>: <b>"intro"</b>,
  <em>"startMs"</em>: <strong>0</strong>,
  <em>"endMs"</em>: <strong>750</strong>,
  <em>"preset"</em>: <b>"camera-only"</b>
}</pre></aside>
		<footer>01 &nbsp; Screen &nbsp;&nbsp; / &nbsp;&nbsp; 02 &nbsp; Camera &nbsp;&nbsp; / &nbsp;&nbsp; 03 &nbsp; Effects</footer>`,
		);
		await capture(
			"presenter.png",
			`
		<style>
		body{display:grid;place-items:center;height:720px;background:#ffc07c}
		img{width:345px;position:relative;filter:drop-shadow(0 25px 22px #52163238)}
		.ring{position:absolute;inset:auto;width:620px;height:620px;border:2px solid #6b291127;border-radius:50%;
		box-shadow:0 0 0 48px #ffc07c,0 0 0 50px #6b291120,0 0 0 140px #ffc07c,0 0 0 142px #6b291120,0 0 0 255px #ffc07c,0 0 0 257px #6b291120}
		</style><div class="ring"></div><img src="${icon}">`,
		);
		win.destroy();
		app.quit();
	})
	.catch((error) => {
		console.error(error);
		app.exit(1);
	});
