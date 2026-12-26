<p align="center"><img src="public/don.svg" width="100" alt="Don Recorder"></p>

# Don Recorder

Record your screen and camera from a small floating bar, then let an agent edit the take. The edit is one JSON file. The window shows what the agent did with it: where it cut, where it zoomed, which camera it chose and which components it added.

Don Recorder is a personal fork of [OpenScreen](https://github.com/getopenscreen/openscreen). Its approach to timed, programmable scenes comes from [Video as Code for Agents](https://github.com/zPy52/video-as-code-for-agents).

![Four frames from the included First Light example](examples/first-light.png)

## Record

The recorder is a bar that floats over your screen. Choose **Area**, **Window** or **Entire screen**, switch the microphone and camera on or off, and press **Record**. The bar then shows the time, pause, stop and discard. Everything else is in its menu.

On macOS the region that will be recorded stays outlined for as long as the bar is visible, with the rest of the screen slightly darker. It gets softer during a take. Drag the region or its handles to change it, or click its dimensions to type an exact size. Don Recorder remembers the region, the bar's position and your choices for the next launch. The outline, the darkening, the bar and the camera preview are never part of the recording.

macOS asks for Screen Recording permission the first time, and for the microphone and camera when you enable them. The Mac's camera, screen and sound are timed by one clock, so they stay together.

A finished take opens in the editor as a new project. If you quit before it is imported, it opens on the next launch.

## See the edit

The editor window plays the take and shows the edit under it. It follows `edit.json` while an agent writes to it, and names the problem if the file is not valid. Click `edit.json` at the top to copy its path. The project name opens the list of projects.

- **Timeline.** Zooms are drawn as the curve they follow, with the size and the place they frame. Cuts are folded into thin red seams, so the ruler shows the length of the finished video. **Show cuts** opens them to the length that was removed. Point at anything to read what it is. Pinch or hold Cmd and scroll to zoom.
- **Tracks.** Double-click the take at the bottom to split it into screen, camera and sound.
- **Another camera or microphone.** Choose **+ Track** or drop a file. Don Recorder lines it up with the take by what both recorded, so film with sound. The camera's own sound is added muted.
- **Components.** **+ Component** adds a layer of HTML, CSS and JavaScript at the playhead. Double-click one to change it.
- **Undo.** Cmd+Z and Shift+Cmd+Z also step through the agent's edits, and save the result to the file.
- **Export.** Cmd+E writes an MP4. You can open another project while it runs.

There are no other editing controls. Ask an agent, or edit the file.

![The editor window with a take, its zoom, camera layouts, a component and a cut](examples/workspace.png)

## Back up a project

Choose **File > Save a portable copy…** and a destination. Don Recorder creates a new subfolder with an `edit.json` file and a `media` folder. Keep them together when you move the copy. Open the copied `edit.json` to import the project on another computer. A portable copy is a snapshot. Later changes to the original stay in its own folder.

## Edit with an agent

Click `edit.json` in the editor, or run `./don projects --active` from the repository root, to give an agent the path of the open project and the [editing guide](docs/don-editing.md). Each new project has a folder under `projects/<project-id>/` in Don Recorder's application data. Recordings and imported media remain in their original locations. The file references those assets, so keep them alongside your backups.

> Read the current edit file. Keep the first 750 ms camera-only, then move the camera to the bottom right over 250 ms. Show a three-item agenda with 25 ms between entries. Preserve the existing cuts and captions. Save atomically and check the result with the CLI.

Headless recordings can also write a Don Recorder project with `./don record --display 0 --duration 10 --project take/edit.json`. Use a fresh path for each take.

An agent can also use Don Recorder's MCP tools. Turn the server on under **MCP server** in the app menu, choose **Allow edits**, then **Copy command for Claude Code**. The app has no AI of its own and asks for no provider key.

## Build locally on macOS

Use Node 22.22.1, npm 10.9.4, Xcode with the macOS SDK, CMake, Git, and Rust with Cargo. The build downloads pinned native dependencies and builds the local Whisper helper. The first transcription may need a model download.

```sh
git clone https://github.com/zPy52/don-recorder.git
cd don-recorder
npm ci
npm run build:don:mac
```

The local app is under `release/<version>/mac*/Don Recorder.app`. This command builds for the host architecture, signs the app locally and verifies the camera entitlement on both Don Recorder and its capture helper. Publishing stays disabled. Allow camera access if macOS asks when you first enable the camera.

Existing installations keep their original data folder so saved media paths still work. Fresh installs use the Don Recorder profile.

The app icon comes from [don.svg](public/don.svg) and the monochrome menu bar icon from [trayTemplate.svg](build/trayTemplate.svg). Run `npm run assets:icons` on macOS to regenerate the desktop icons and Windows tiles.

For development, run `npm run dev` once the helpers are built. Rebuild the relevant helper after editing Rust or Swift code. The macOS region selector uses ScreenCaptureKit. On Intel Macs, Don Recorder records a camera track and supports camera layouts, but the optional background segmentation model is unavailable. Other platforms retain the upstream screen and window capture paths.

## Try it without recording

Choose **File > Open example**. Don Recorder creates an editable copy of **First light** with screen and camera footage, one cut, a manual zoom and a timed list. You can also open [the included project](examples/first-light/edit.json) directly. Keep its `media` folder next to it.

To generate your own copy from source, install FFmpeg with libx264 on your PATH for sample generation. The app includes its own FFmpeg for normal editing. After building, run these commands from the repository root.

```sh
npm run demo:don
./don projects --json
./don info examples/first-light/edit.json --json
./don frame examples/first-light/edit.json --at 1.5 -o release/list.jpg --json
./don pack release/don-demo/edit.json --out release/my-first-backup --json
./don export release/don-demo/edit.json -o release/don-demo/movie.mp4 --fps 30 --quality source --json
```

The `./don` launcher uses the local Mac build first, then a built development checkout. Set `DON_EXECUTABLE` to the executable inside a different app if needed. Run `./don help` to see all commands.

The example uses illustrated screen and camera footage. Five seconds of source with a half-second cut yield 135 frames at 30 fps. To regenerate without overwriting an example, choose a fresh directory with `npm run demo:don -- release/another-demo`. To edit a local copy, use **File > Open…** and browse to its `edit.json`, then click `edit.json` in the window to copy the path of your copy.

## Verification

- `npm run test` runs the unit and integration suite. A few tests need loopback sockets and platform video encoders.
- `npm run test:effects` checks CSS timing, transparency and JavaScript in Electron.
- `npm run test:workspace` drives the built app with the generated demo in an isolated profile: keys and playback, switching projects, outside edits and broken files, undo, portable copies, background export, choosing an area on macOS, and takes queued across a restart.
- `npm run test:tracks` adds a separately filmed camera to a take in the built app, then measures picture and sound in the exported file.
- Both use synthetic media and need `npm run demo:don` once. Set `DON_TEST_APP` to the packaged executable to check a local build.
- `npm run lint`, `npm run i18n:check`, `npx tsc --noEmit` and `npx tsc -p tsconfig.test.json --noEmit` check project consistency.

The original [engineering documentation](technical-documentation) describes the inherited codebase. For Don Recorder behavior and new file fields, start with the [editing guide](docs/don-editing.md).

## License

[MIT](LICENSE). Original work by Siddharth Vaddem and the OpenScreen contributors. See [third-party notices](THIRD-PARTY-NOTICES.md) for bundled components.
