# Agent tools

The operations an agent has on a project. The app holds no model and no chat: a client the user
runs (Claude Code, Codex, any MCP client) calls these tools through the [MCP server](mcp-server.md),
or writes `edit.json` itself ([editing guide](../../docs/don-editing.md)).

| File | Role |
|---|---|
| [`electron/ai-edition/agent-tools.ts`](../../electron/ai-edition/agent-tools.ts) | The Zod argument schemas and `executeAgentTool`, which applies one call to a document snapshot. Pure: no IPC, no file access. |
| [`electron/ai-edition/document-tools.ts`](../../electron/ai-edition/document-tools.ts) | What a client is told: `TOOL_ARG_SCHEMAS`, `TOOL_DESCRIPTIONS` and `buildSystemPrompt`. `runDocumentTool` is the only way in; it reads the cursor telemetry or checks the shader a tool needs first. |
| [`caption-tools.ts`](../../electron/ai-edition/caption-tools.ts), [`editor-settings-tool.ts`](../../electron/ai-edition/editor-settings-tool.ts) | The caption and look tools, called by the executor. |

A client never free-writes the document through a tool. The executor parses the arguments,
validates them, and returns a new schema-valid snapshot or an error. `document-tools.test.ts` pins
the names, schemas, descriptions and the list of writing tools to one another.

## The tools

| Tool | What it does | What it mutates |
|---|---|---|
| `getCurrentDocument` | Reads a compact project, asset, clip, trim, and modifier snapshot with explicit time bases. Each asset reports `hasCameraTrack` / `cameraVisible` / `hasCursorTelemetry` beside `hasTranscript` (`hasCursorTelemetry` is three-valued: `true`, `false` when the asset was checked and has none, `null` when it was not checked — never `false` for something we failed to look at), the document reports `hasAnyCamera` and `autoFocusAll`, and each zoom reports the `renderedScale` the viewer will see plus `customScale` / `depthIsOverridden` when a custom scale makes its `depth` inert, and `hideCursor` when set. Each annotation reports its type and box in the terms the writes take (`box` frame or footage, centre `x`/`y`, `width`/`height`), plus a text's look, an arrow's `figureData` or a blur's `blurData`; each audio track its gain and fades. Each zoom also reports where its camera moves sit on the ruler, outside the pill: `zoomInFromSec`, `zoomOutUntilSec` (speed-aware, from `zoomTransitions` in `src/lib/ai-edition/timeline/zoom-transitions.ts`), `transitionSec`, `cutByTrim` (`in` / `out` / `both`) when a trim cuts a move, and `cutByJunction` when a clip junction does (the compositor renders each clip on its own, so a move running past its clip's edge is lost too), so the export jumps there (#1028). A side cut by both is blamed on the cut nearest the pill, where the jump is. Chained zooms (at most 1.5 s apart on screen, no trim or clip junction between them) report the pan instead: `panToZoomId` / `panUntilSec` on the first, `panFromZoomId` on the second, in place of its zoom-out and zoom-in (`chainedPans`). | Nothing. |
| `getTranscript` | Reads the transcript segments for an asset, or the primary asset, in full. On the production path a segment is one word, so a half-hour recording is a few thousand of them — there is no cap, and no per-model context budget to derive one from. | Nothing. |
| `getCursorTrack` | Reads the recorded pointer telemetry for an asset as REAL SAMPLES, reduced per axis against time (Douglas–Peucker) rather than summarised: every point returned is one that was recorded, carrying its source `atSec`, `cx`/`cy`, the `virtualSec` that `addZoom` takes (left off the points, with `virtualEqualsSource` on the envelope, when the two coincide everywhere), a `shape` index per distinct pointer bitmap, and `kind` / `trimmed` where they apply. `visible:false` marks a hidden pointer; absent means visible, including older sidecars. Visibility changes survive downsampling even when the pointer stays still. Answers `available:false` with `reason:"no-sidecar"` (checked, this asset has none) or `reason:"unavailable"` (could not be read from here), and the two are never conflated. | Nothing. |
| `addTrim` | Adds one source-time cut inside a clip. Like the zoom writes and `setTrim`, it reports `cutTransitions` (zoom, side, seconds lost, `by` trim or junction) when the edit newly cuts a zoom's move in or out; a warning, never a refusal. | `timeline.trimRanges`. |
| `addTrims` | Adds many cuts in one call, replaying `addTrim` per entry so the rules cannot drift apart. Each range stands alone: one that cannot be placed is refused by itself and named with its index and reason while the rest are applied, and the result leads with `requested` / `appliedCount` / `refusedCount`. Only a batch where nothing landed is an error. | `timeline.trimRanges`. |
| `removeWords` | Cuts spoken words chosen by their `getTranscriptWords` IDs (fillers, a flubbed phrase, a duplicate take), qualified by `assetId` since IDs restart per asset. Every ID is resolved to one recorded asset, valid timestamps and exactly one covering clip before anything is written; a missing, invalid, duplicated, already-cut or ambiguous ID refuses the whole request. Words consecutive in the transcript go out as one `addTrim` span, so a phrase leaves no gaps playing. The result reports each word with the trim actually stored. The transcript is untouched. | `timeline.trimRanges`. |
| `setTrim` | Moves or resizes an existing source-time trim. | The matching `timeline.trimRanges` entry. |
| `setClipRange` | Changes a clip's source in/out points, bounded by the asset's known length (a still's hold included), and relays clips back-to-back, its crop, and its rotation (`0` or `180`, the Edit clip dialog's choices). A rotation goes through `setClipRotation`, the mutator the dialog's Apply uses, so the clip's zoom focus and footage-space blurs follow the turned picture. | The clip range, crop and rotation, and any anchored regions clamped, removed or turned by the shared timeline mutators. |
| `moveClip` | Reorders a placed clip by naming the clip it should play before (`null` = last). Preserves every clip id, source range, trim and anchored modifier. | Timeline clip order; anchored modifiers' derived ms follow their clip. |
| `replaceTimeline` | Rebuilds the primary-asset timeline from kept source-time intervals. Preserves the id, origin and label of every clip an interval reproduces exactly, carries existing trims through, and never touches another asset's trims. Refused when it would merge away, shorten or drop a clip, or when the intervals are not ascending (a reorder it cannot perform — the refusal points at `moveClip`). | Timeline clips and trim ranges. |
| `addZoom` | Adds a clip-anchored zoom over virtual timeline time. `depth` is an ordinal selecting from `ZOOM_DEPTH_SCALES` (1.25×–5.0×, non-linear); the result reports the resulting `renderedScale`. It also takes the inspector's `focusMode`, `hideCursor` and `customScale`, under the same rules as `setZoom`. When the pointer track can be read for the footage under the span it also reports `cursorAnchor`: the `focus` the call used (default included) beside the median recorded pointer position over the span the zoom LANDED on, with `spread`, `offset` and the sample count. The source windows come from the stored fragments' own `sourceStartSec`/`sourceEndSec`, so a clamped or split zoom is described by the windows it really occupies; trimmed instants are left out; and the field is OMITTED — never guessed, never turned into an absence of data — when no track covers that footage. | `zoomRanges`. |
| `addZooms` | Adds many zooms in one call, replaying `addZoom` per entry, with the same per-entry refusal and reporting contract as `addTrims`. Each applied entry carries its own `cursorAnchor`. | `zoomRanges`. |
| `setZoom` | Moves, resizes, or restyles a zoom pill: level, focus, `focusMode`, `hideCursor`, 3D camera. Changing `depth` clears any `customScale` on that pill — otherwise the write is a no-op at render — and says so in the result. A `customScale` is written as the inspector writes a typed level (`zoomLevelFor`: to the hundredth, a table level as its depth) and refused past the clip's `zoomScaleLimit`; `depth` with `customScale` is refused. Reports `cursorAnchor` against the zoom's EFFECTIVE focus, read back off the document, so a span-only edit still learns what its unchanged focus now looks at. | The clip-anchored `zoomRanges` fragments represented by that pill. |
| `addSpeed` | Adds a clip-anchored speed region over virtual timeline time. | `legacyEditor.speedRegions`. |
| `setSpeed` | Moves, resizes, or changes an existing speed pill. | The corresponding `legacyEditor.speedRegions` fragments. |
| `addAnnotation` | Adds a text, arrow (`figure`) or privacy `blur` annotation over virtual timeline time. An arrow or a blur is the editor's text switched through `convertAnnotationKind`, then given its box and its `figureData` / `blurData` (validated by `figureDataSchema` / `blurDataSchema`). A text's `fontFamily` is one of `TEXT_FONT_FAMILIES`, the faces the compositor ships and draws, and its box is measured in that face. Images are left out: they need a file. A freehand blur is refused, as the inspector no longer offers it. | `annotations`. |
| `setAnnotation` | Moves, resizes, retypes or restyles an annotation. A type change goes through `convertAnnotationKind` with the footage under each fragment (`annotationFootageRect`), as the inspector's type switch does; `figureData` / `blurData` merge only the keys sent. Arguments of another kind (width on a text, blurData on an arrow) are refused. | The corresponding clip-anchored `annotations` fragments. |
| `addLayoutChange` | Changes the layout from a RAW document-timeline time until the next change. Camera presets require linked camera footage. | The shared `layoutRegions` partition, or the global preset when uniform. |
| `setLayoutPreset` | Changes one passage by an ID from `getCurrentDocument.layoutSegments`; equal neighbours merge. An unchanged preset is refused. | The same layout partition. |
| `moveLayoutBoundary` | Moves a passage's start in RAW seconds, updating both neighbours atomically. The first boundary is protected. | The same layout partition. |
| `addEffect` | Writes a shader effect (WGSL, [docs/shader-effects.md](../../docs/shader-effects.md)) and poses it over virtual timeline time, or poses one of the project's effects again by `effectId`. The compositor checks the code first (`checkShaderEffect`); code that does not compile is refused with the error at the agent's line. The result gives the cost tier and, when the tier runs long, a recommendation, never a refusal. One effect runs at a time: two cannot overlap. | `shaderEffects` (a new definition) and `shaderEffectRanges`. |
| `setEffect` | Moves, re-tunes (`values`), animates (`animate`: keyframes per parameter, each list replaced whole) or retargets an effect pill. | The pill's `shaderEffectRanges` fragments. |
| `setEffectDefinition` | Changes an effect's name, description, code or parameters, and so every region using it; new code is checked first. A removed parameter's values and keyframes drop, as do a re-typed one's keyframes. | The `shaderEffects` entry and its regions' `values` and `animate`. |
| `getEffect` | Reads one effect in full, code included; `getCurrentDocument` lists effects without their code. | Read only. |
| `removeTrim` | Deletes a trim so its source span plays and exports again. | `timeline.trimRanges`. |
| `removeModifier` | Resolves and deletes a zoom, speed, annotation, layout change, audio, or effect by ID; `removedIds` lists the identifiers of the removed items. Audio IDs identify whole tracks (track groups), even when a track contains multiple stored fragments. Removing a layout change extends the preceding passage; the first passage is protected. | The matching modifier collection. |
| `removeClip` | Deletes a placed clip, closes the gap, and drops effects anchored only to it. The result names the modifiers and trims it took with it. | Timeline clips and affected anchored modifiers. |

Clips and trims use source time. Zoom, speed, annotation and effect tools use virtual edited-timeline time; the executor converts these spans to the clip-anchored millisecond representation used by the document.

Layout point tools use RAW document-timeline seconds. `getCurrentDocument.layoutSegments`
exposes their logical IDs, bounds and presets. The document stores clip/source anchors;
`buildSceneDescription` projects them into source time for native preview and export.
Migration-only camera envelopes are derived from layout metadata rather than maintained as a
second mutable collection.

## The edit switch

When the user has **Allow edits** off, every writing tool is refused with `consent_required`, and
the instructions tell the client to state the edit and ask. Reads stay open. There is no approval
for a single call: the user turns the switch on in the MCP server menu.

## Known gaps

- Cursor telemetry is read through an injected `CursorTelemetryReader` (`electron/ipc/handlers.ts`
  builds it, behind `resolveApprovedVideoPath`). Without one, every read answers
  `reason: "unavailable"` and `hasCursorTelemetry` is `null`. There is no cache: each call that
  needs the track reads the whole file, so `addZooms` is cheaper than many `addZoom` calls.
- `readCursorSidecar` flattens `double-click`, `right-click` and `middle-click` to `move` before the
  track is built, so a client sees those clicks as plain moves.
