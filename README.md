<p align="center"><img src="public/don.svg" width="100" alt="Don Recorder"></p>

# Don Recorder

Record a screen and a camera, then edit the same timeline in a desktop editor or a JSON file. The editor watches the file while you work. An agent can cut a pause, frame a detail, switch the camera, and animate an overlay without driving the UI.

Don Recorder is a personal fork of [OpenScreen](https://github.com/getopenscreen/openscreen). Its approach to timed, programmable scenes comes from [Video as Code for Agents](https://github.com/zPy52/video-as-code-for-agents). The capture bar and timeline retain the familiar OpenScreen controls.

![Four frames from the included First Light example](examples/first-light.png)

## Record and edit

1. **Pick the shot.** Open the pinned recorder. On macOS, click the dashed rectangle beside the source selector. Drag a box, resize its handles, or move it with the arrow keys. Click its dimensions to enter X, Y, width and height in display points. Shift moves ten points. Enter confirms and Escape cancels. Use **Entire screen** to include the editor in a display recording. macOS may request Screen Recording permission.
2. **Record while editing.** The bar stays in its own window. Open the editor from the bar, enable the camera if needed, and start a take. The macOS area capture excludes the controls and camera preview while leaving the editor visible. Finish a take to create a project. A busy editor queues incoming takes. If you quit before an import finishes, reopen the editor to pick up completed recordings. For an offline drive, reconnect it and relaunch Don Recorder.
3. **Switch projects.** The left library includes search, project management, save status, and controls to reveal or copy the active edit file path. Don Recorder saves before switching. Each row shows the edited duration. Use the double arrow to return to the previous project, even with the library collapsed. Each recent project keeps its own playhead and in-memory undo steps while the editor is open. If another tool edits a project while it is inactive, Don Recorder opens the new file without reusing stale undo steps.
4. **Edit.** Use the timeline for cuts, captions, speed, and zoom. Frames start edge to edge. Use **Remove framing** to strip a backdrop from an imported project. Zooms use an authored focal point. Set the start and target, ramp durations and blur in the zoom inspector. Drag a paused picture-in-picture camera to place it from that frame, or use the layout picker to switch between camera-only, corner, split, and screen-only shots. Set transition time to zero for a cut.
5. **Add motion graphics.** In Composition, open **HTML effects** and click **List at playhead** for an editable example. Apply it, then drag or resize the orange graphic on the timeline. Select it for precise timing, position and width. **Edit code** opens separate HTML, CSS and JavaScript tabs. The same renderer supplies preview and export.
6. **Undo.** Use the toolbar arrows or Cmd/Ctrl+Z. Undo also saves the restored edit. Closing the editor clears the session history.
7. **Export while you work.** Start an MP4 or GIF export, choose a destination and click **Continue editing**. Switch to another take or keep editing the current one. The export uses the edit you opened it with. Click the percentage in the toolbar to check progress or cancel. One export runs at a time in the editor.

![Editing a screen recording with a presenter, cuts, zoom, and timed HTML in Don Recorder](examples/workspace.png)

## Back up a project

Click **Save a portable copy with media** in the Library footer, then choose a destination. Don Recorder creates a new subfolder with an `edit.json` file and a `media` folder. Keep them together when you move the copy. Open the copied `edit.json` to import the project on another computer. A portable copy is a snapshot. Later changes to the original stay in its own folder.

## Edit with an agent

Use `./don projects --active` from the repository root or the library copy button to give an agent the active `edit.json` path and the [editing guide](docs/don-editing.md). Each new project has a folder under `projects/<project-id>/` in Don Recorder's application data. Recordings and imported media remain in their original locations. The file references those assets, so keep them alongside your backups.

> Read the current edit file. Keep the first 750 ms camera-only, then move the camera to the bottom right over 250 ms. Show a three-item agenda with 25 ms between entries. Preserve the existing cuts and captions. Save atomically and check the result with the CLI.

Headless recordings can also write a Don Recorder project with `./don record --display 0 --duration 10 --project take/edit.json`. Use a fresh path for each take. The built-in agent and MCP tools also support `addZoom`, `setZoom`, `addLayoutChange`, `setLayoutPreset`, and `setHtmlEffects`. The file workflow works independently of any AI provider.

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

In the Library, click the folder icon, then **Open example**. Don Recorder creates an editable copy of **First light** with screen and camera footage, one cut, a manual zoom and a timed list. You can also open [the included project](examples/first-light/edit.json) directly. Keep its `media` folder next to it.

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

The example uses illustrated screen and camera footage. Five seconds of source with a half-second cut yield 135 frames at 30 fps. To regenerate without overwriting an example, choose a fresh directory with `npm run demo:don -- release/another-demo`. To edit a local copy, use **Open project** and browse to its `edit.json`, then copy the managed path from the library.

## Verification

- `npm run test` runs the unit and integration suite. A few tests need loopback sockets and platform video encoders.
- `npm run test:effects` checks CSS timing, transparency and JavaScript in Electron.
- `npm run test:workspace` uses the built app and default generated demo in an isolated profile. It exercises zooms, camera shots, graphic code, switching, background export, portable copies, external edits, recovery, Undo, area selection on macOS and queued recordings across an app restart. It uses synthetic media with automatic transcription disabled. Set `DON_TEST_APP` to the packaged executable path to run the same checks against a local build.
- `npm run lint`, `npm run i18n:check`, `npx tsc --noEmit` and `npx tsc -p tsconfig.test.json --noEmit` check project consistency.

The original [engineering documentation](technical-documentation) describes the inherited codebase. For Don Recorder behavior and new file fields, start with the [editing guide](docs/don-editing.md).

## License

[MIT](LICENSE). Original work by Siddharth Vaddem and the OpenScreen contributors. See [third-party notices](THIRD-PARTY-NOTICES.md) for bundled components.
