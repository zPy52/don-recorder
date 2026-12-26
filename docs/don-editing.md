# Editing a Don Recorder recording

The editor and agents share one version 9 JSON document. The document describes the edit. The original video and camera files stay untouched. See the [complete schema](../src/lib/ai-edition/schema/index.ts), [five-second project generator](../scripts/don-demo.mjs), and [animated list](../examples/agenda.json).

## Find the live file

Open a project. Click `edit.json` at the top of the window to copy its absolute path, or choose **File > Show edit.json in Finder**. A new project's path ends in `projects/<project.id>/edit.json`. An older project can retain its `.openscreen` filename. Each import of an outside file creates an independent copy with a fresh project ID. The copies reference the same source media. Use the path of the copy for subsequent live changes.

The examples below use `don` for the packaged executable. In this repository, run `./don` on macOS or Linux. The launcher passes commands to the local build and needs no shell configuration.

From a shell, `don projects --active` prints the path of the project currently open in Don Recorder. It fails if no editor project is open. `don projects --json` lists project IDs, names, file paths and the active project. Confirm the ID before writing, especially when the user is switching between takes. Use the same app build and profile as the editor.

Read the current file before every change. Preserve `schemaVersion`, `project.id`, media paths, transcript data, unknown settings and unrelated edits. Use unique IDs for new entries. Save valid UTF-8 JSON, ideally by renaming a sibling temporary file over the original. Check that the input has not changed before replacing it. The editor checks the active project about every 450 ms. Rendering new HTML frames takes additional time.

If a write is incomplete, Don Recorder keeps its last valid preview and shows the file error. Correct the file to resume. When an unsaved local change conflicts with a file edit, reconcile the changes before continuing. **Load file** in the window discards the local change and shows the file. A successful external edit becomes one undoable change. Undo and redo save to disk. Each recent recording retains its own undo steps in memory when switching projects. Don Recorder discards those steps when the inactive file changes. Closing the editor clears all undo stacks. An export in progress continues using the snapshot it started with. Start a new export to include later edits.

## Record from a script

For a headless recording, `./don record --display 0 --duration 10 --project /path/to/new-take/edit.json --json` records ten seconds and writes a new editable project referencing the saved footage. Run `./don sources --json` to find your display or window. Add `--camera`, `--mic` or `--system-audio` as needed. The output JSON path must be unused. If you open the result in Don Recorder, switch to the path of the imported copy for subsequent edits.

## Save a portable snapshot

Run `don pack /path/to/edit.json --out /path/to/new-folder --json` or choose **File > Save a portable copy…**. Don Recorder copies the saved edit and its referenced screen, camera, audio, and local effect files. It includes available cursor sidecars and embedded transcripts. The destination must be new or empty. The snapshot uses relative `./media/` paths, which the editor and CLI resolve from the location of `edit.json`. Keep this directory intact. The original file remains the live edit. When opening a snapshot on a new machine, import it first, keep the source folder available and copy the new live path from the window.

## Understand the clocks

| Field | Meaning |
| --- | --- |
| `assets[].originalPath` | Original footage, with any linked presenter video in `cameraTrack.sourcePath` |
| `timeline.clips[]` | Source in/out seconds and placement on the editor ruler in seconds |
| `timeline.trimRanges[]` | Omitted source seconds, scoped to a particular clip with `clipId` |
| `zoomRanges[]`, `layoutRegions[]`, `htmlEffects[]` | Milliseconds on the editor ruler, before cuts and speed changes |
| `videoTracks[]` | `startMs` and `endMs` in milliseconds on the editor ruler, `sourceStartSec` in seconds inside the added file at `startMs` |
| `audioTracks[]` | `startMs` and `endMs` in milliseconds on the editor ruler, `offsetMs` in milliseconds inside the file at `startMs` |
| `transcripts[]` | Timed words and segments associated with an asset |

The export clock skips cuts. If a clip starts at source second 20 and ruler second 5, a trim from source second 22 to 23 removes ruler seconds 7 through 8. The next frame is still at 8 on the ruler. Later effects keep their original timestamps.

Editor-authored zooms and layouts can carry `clipId`, `sourceStartSec` and `sourceEndSec` together. These source anchors take precedence over derived milliseconds and let an edit travel with a clip. Update the anchors when moving such an edit, or remove all three fields to author a ruler-based interval using only `startMs` and `endMs`. Keep adjacent camera ranges non-overlapping. HTML overlays always use the ruler.

## Example edits

Each example below is one array item, to merge into the existing document.

### Cut a pause

Append to `timeline.trimRanges`. Substitute the actual asset and clip IDs. Omitting `clipId` makes the trim apply across uses of that source.

```json
{
  "id": "pause-1",
  "assetId": "screen",
  "clipId": "clip",
  "startSec": 2,
  "endSec": 2.5,
  "origin": "agent",
  "reason": "Remove a pause"
}
```

### Hold a detail

Append to `zoomRanges`. The hold lasts from 2.8 to 3.8 seconds. The move starts 300 ms before the hold and releases over the next 350 ms. Ramp durations use playback time. A cut or clip edge may interrupt a ramp.

```json
{
  "id": "focus",
  "startMs": 2800,
  "endMs": 3800,
  "depth": 3,
  "customScale": 2,
  "focus": { "cx": 0.76, "cy": 0.5 },
  "motion": {
    "from": { "cx": 0.35, "cy": 0.6 },
    "inMs": 300,
    "outMs": 350,
    "blur": 0.45
  }
}
```

Coordinates range from 0 to 1 from the top left. The starting frame is unzoomed. `motion.from` sets the initial optical target as the crop closes. It defaults to `focus`. `blur` ranges from 0 to 1. Zero ramp time gives an immediate cut. A `motion` object keeps adjacent zooms independent. Without it, nearby holds can pan into each other. The 3D orbit has its own camera path.

Depths 1 through 6 correspond to 1.25×, 1.5×, 1.8×, 2.2×, 3.5× and 5×. `customScale` takes priority. The compositor caps magnification for low-resolution or cropped footage. Zooms never follow cursor movement, even in an older project with automatic focus metadata. Importing a pointer track preserves existing zooms. Set explicit ranges before export. The old `--auto-zoom` option is disabled.

### Move the presenter

Use `layoutRegions` with linked camera footage. An introduction and two corner shots can be expressed as a single array.

```json
[
  { "id": "intro", "startMs": 0, "endMs": 750, "preset": "camera-only" },
  { "id": "demo", "startMs": 750, "endMs": 4000, "preset": "picture-in-picture", "anchor": "bottom-right", "transitionMs": 250 },
  { "id": "end", "startMs": 4000, "endMs": 5000, "preset": "picture-in-picture", "anchor": "top-right", "transitionMs": 180 }
]
```

Other presets are `no-webcam`, `dual-frame` and `vertical-stack`. Anchors are `top-left`, `top`, `top-right`, `left`, `right`, `bottom-left`, `bottom` and `bottom-right`. Transitions begin at the new region, default to 200 ms, and are limited to half its length. Use zero for a cut.

### Add another camera or sound

Film with a separate camera or microphone while recording, then line the file up with the take:

```sh
don align /path/to/edit.json --file /path/to/camera.mov          # prints what it would add
don align /path/to/edit.json --file /path/to/camera.mov --write  # adds it
```

`align` matches what both recordings heard, so the camera needs its own sound. It prints `offsetSec`, the ruler second where the file starts (negative if the camera was already running), a `confidence` from 0 to 1 and the clock drift. A drift that would show is corrected by splitting the track. Below a confidence of 0.5 it reports `aligned: false` and places the file at `--at`, 0 by default. Set the position by hand then. Add `--json` for a result to parse.

The file becomes an `assets` entry with one `videoTracks` entry for each continuous stretch:

```json
{
  "id": "camera-1",
  "assetId": "camera",
  "label": "camera.mov",
  "startMs": 0,
  "endMs": 10000,
  "sourceStartSec": 2.5,
  "role": "camera",
  "visible": true,
  "origin": "agent"
}
```

- `role: "camera"` fills the presenter's place in every layout, also in a take recorded without a camera. `role: "screen"` shows the file instead of the main picture, while the recording's sound goes on.
- Where two entries with the same role overlap, the later one wins. `visible: false` keeps an entry without showing it.
- An entry stays where it is on the ruler. After moving or re-cutting `timeline.clips`, remove the entries and align again. Trims need no change.
- The file's own sound is an `audioTracks` entry, muted when it came with a picture. To hear the camera instead of the recording, set its `muted` to `false` and `legacyEditor.recordingMuted` to `true`. Leaving both on gives an echo.
- Added sound always plays at normal speed. An entry that runs through a speed region is out of time from there on, so end it at the region and start another after it.

Don Recorder reads MOV, MP4, M4V, MKV and WebM video, and WAV, MP3, M4A, AAC and FLAC sound. For a video turned on its side, in HDR or in a codec the preview cannot show, such as ProRes, it makes an H.264 copy in the recordings folder and uses that. The original is not changed.

### Add subtitles

Use `./don captions /path/to/edit.json` to transcribe speech locally. New recordings are transcribed automatically unless you turn that off in the File menu. Correct the text of existing words to keep their timings. For a silent clip without a transcript, add a segment like this to the `transcripts` array and set `legacyEditor.captions.enabled` to `true` while preserving the other settings. The times below are source seconds for the asset named `screen`. Don Recorder derives caption words from the segment when `words` is empty.

```json
{
  "assetId": "screen",
  "language": "en",
  "segments": [
    {
      "id": "s1",
      "kind": "speech",
      "startSec": 0.91,
      "endSec": 1.98,
      "text": "An agent edited this take.",
      "wordIds": []
    }
  ],
  "words": []
}
```

Keep one transcript per asset. If the asset already has timed words, preserve their IDs and the matching `wordIds` in its segments.

### Animate a layer

Components are the `htmlEffects` of the document. In the window, **+ Component** adds one at the playhead and a double-click opens its HTML, CSS and JavaScript.

Append [agenda.json](../examples/agenda.json) to `htmlEffects` for a three-line list. Each item starts 25 ms after the preceding one. The example samples at 40 fps, so each authored frame is exactly 25 ms apart. A 30 fps movie shows the nearest sampled state at each output frame.

```json
{
  "id": "lower-third",
  "startMs": 500,
  "endMs": 3500,
  "x": 0.05,
  "y": 0.78,
  "w": 0.38,
  "width": 640,
  "height": 120,
  "animateMs": 360,
  "html": "<strong>First light</strong>",
  "css": "strong{display:inline-block;background:#16141f;color:#ffaf73;padding:22px 40px;border-radius:20px;font:700 52px system-ui}",
  "js": "const t=Math.min(1, localMs/360); return '<div style=\"opacity:'+t+';transform:translateX('+(t-1)*32+'px)\">'+html+'</div>'"
}
```

- `x`, `y` and `w` are fractions of the output frame. The authored CSS pixel dimensions `width` and `height` set the layer's aspect ratio. Larger `zIndex` values draw later. Layers are in frame space, independent of screen zoom.
- `js` is an optional function body that returns an HTML string. Available inputs are `localMs`, `localSeconds`, `progress`, `html`, `width` and `height`. Each frame has a fresh QuickJS context. Derive every state from the local clock. There is no DOM, file access, network, timer API, or Node bridge. Use trusted project files.
- Chromium renders allowed presentation tags such as headings, lists, spans, tables and divs, with classes, IDs, inline styles and `data-*` attributes. Use CSS keyframes or the return value of `js`. Script tags, external resources and event handlers are excluded. The renderer samples paused CSS animations at each local time.
- `animateMs` controls how long to sample before holding the last frame. Use 0 for stills. Sampling is limited to 10 seconds per effect, 1–60 fps, 32 effects, 1,200 total samples and 200 million total pixels. CSS dimensions range from 32 to 1,920 pixels per axis. Use smaller canvases for small overlays. A rejected script or invalid effect is surfaced to the editor. Export fails on a render error.

## Verify the edit

Run `don info /path/to/edit.json --json` for a compact edit list. The `edits` object includes clip, cut, camera, zoom and HTML overlay timings without the full transcript.

Use `./don frame /path/to/edit.json --at 3 -o /path/to/zoom.jpg --fps 30 --width 1920 --json` to check a single frame. Give a new JPEG path and a time in ruler seconds. In the bundled example a half-second cut has already happened, so ruler second 3 shows output second 2.5. Inside a cut the command shows the next visible frame. The end of the ruler shows the last exported frame. The default sampling rate is 60 fps with a maximum width of 1,280 pixels.

Use `don export /path/to/edit.json -o /path/to/check.mp4 --fps 30 --quality source --json` for a rendered check. Use `don captions /path/to/edit.json` for local speech recognition on footage with speech.

Over MCP, read `getCurrentDocument` first. `addZoom` and `setZoom` accept `motion`. `addLayoutChange` and `setLayoutPreset` accept `anchor` and `transitionMs`. `setHtmlEffects` accepts `{ "effects": [...] }` and replaces the complete array. Preserve unrelated layers. To delete one graphic by ID, use `removeModifier`. The window and these tools share the same validation and compositor.
