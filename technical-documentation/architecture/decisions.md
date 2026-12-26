# Decision ledger

The choices that shape the architecture, and the ones that were tried and rejected. This file
exists so nobody re-litigates a settled question or re-proposes a route that has already been
measured and lost. It is the only doc here that names things which no longer exist — everywhere
else, the docs describe what is.

A decision leaves this list only when the code stops honouring it.

## In force

| Decision | Why |
|---|---|
| **One document is the single source of truth.** `AxcutDocument` (`src/lib/ai-edition/schema/index.ts`) holds the whole project; the timeline, the preview, the captions and the exporter are all projections of it. No view keeps parallel edit state. | Every desync bug this editor has had came from two surfaces owning the same fact. See [document-model.md](document-model.md). |
| **Modifiers are authored above the timeline and stored down on the clip.** Zoom, speed and annotation ranges are anchored to a clip, not to absolute timeline time. | Trimming or reordering a clip must carry its modifiers with it. Absolute anchoring silently desyncs preview from render. See [timeline-model.md](timeline-model.md). |
| **Clips on the timeline are always contiguous** — no gaps, no overlap. | The export segment loop and the audio junction logic both depend on it; permitting holes would double the state space for no user-visible gain. See [export-pipeline.md](export-pipeline.md). |
| **A tool call never free-writes the document.** The MCP tools are a fixed, validated set, and a client takes a checkpoint before a series of edits. | A model emitting raw JSON patches can corrupt a project in a way the user cannot undo. See [agent-tools.md](agent-tools.md). |
| **Native helpers own capture, timing and encoding; Electron owns session orchestration and persistence.** | Frame timing cannot be made reliable across an IPC boundary. See [recording.md](recording.md). |
| **Windows production recording does not silently fall back to `getDisplayMedia` / `MediaRecorder`.** A native path that fails, fails loudly. | A silent fallback produced recordings that were subtly worse with no signal to the user. |
| **Compositing and encoding run in one native D3D11 engine**, shared by live preview and export. | See [native-compositor.md](native-compositor.md), and [../engineering/rendering-performance.md](../engineering/rendering-performance.md) for the measurements that chose it. |
| **Webcam segmentation runs on the ONNX Runtime CPU execution provider, and the mask is composited by the shader.** The model never produces pixels — it produces a mask, uploaded into `t3` and consumed by the compositor, so preview and export are identical by construction. | Measured across three rounds on the target integrated GPU ([PR #493](https://github.com/getopenscreen/openscreen/pull/493)): the CPU EP costs +0.47 ms/frame against DirectML's +1.03, and its cost does not scale with input resolution. Choosing it deletes the D3D11-D3D12 shared-handle interop, the adapter-LUID matching, the cross-queue fence and a packaging dependency, and collapses three per-platform inference stories into one. See [../engineering/webcam-segmentation.md](../engineering/webcam-segmentation.md). |
| **Local transcription is bundled and never gated.** It runs on-device; no audio leaves the machine. | It is the foundation the caption and transcript features stand on, and gating it would make the privacy story conditional. See [transcription-and-captions.md](transcription-and-captions.md). |
| **The editor is a viewer.** An agent edits; the window shows the result, plays it and exports it. It adds components and tracks and has no other editing control. | The owner wants to see what the agent did, not a second way to do it. See [editor-shell.md](editor-shell.md). |
| **No model in the app.** The user's own agent connects over MCP or edits `edit.json`; the app stores no provider key and calls no provider. | A built-in chat needed its own providers, credentials and history to do what the user's agent already does. |
| **The project file extension is `.openscreen`.** Builds that wrote `.axcut` are read and renamed forward on first open. | Users already recognise the extension; `electron/ai-edition/document-service.ts:23` holds both. |
| **Migrations are forward-only.** A document is migrated up to the current `schemaVersion` on open and never written back down. | Round-tripping through an older schema loses fields silently. |
| **Captions are derived from the transcript, not injected as annotations.** | The earlier design generated annotation objects from captions, which then drifted from the transcript the moment either was edited. The transcript is the SSOT for spoken words. |
| **One package, one repository.** No sidecar process, no local HTTP server, no monorepo. | The editing engine was adopted from a project that had a Python worker and a Fastify server; both were replaced by in-process TypeScript and Electron IPC. Adding a second runtime back is a large, permanent cost. |
| **Agent-written shader effects are WGSL, translated by naga 24 and compiled off the render thread; an effect is a pure function of the frame, time, pointer and its parameters.** One source for the three backends; the document keeps only that source, never a binary. Cost is an indicative tier, never a refusal; the one hard rule is literal loop bounds. | The Windows spike measured +0.04 ms per 1080p frame for a heavy effect and an unchanged export time, and preview and export agreeing within codec noise. naga 25+ emits D3D12 sampler heaps that FXC `ps_5_0` rejects. A budget measured on the authoring machine was rejected: it would refuse high-end effects on a modest machine although the export renders them fine. See [docs/shader-effects.md](../../docs/shader-effects.md). |

## Rejected, with the reason

Each of these was actually built or measured. Do not re-propose one without new evidence that
contradicts the reason given.

| Route | What happened |
|---|---|
| **Rust + wgpu native compositor** | Built as a POC. Zero-copy Vulkan video decode required driver features not available on the target hardware. The principle — a GPU-resident pipeline — was right; D3D11 delivers it without the driver dependency. |
| **Tauri / separate native core** | Would have split the app across two runtimes and two build systems to solve a problem that was measured to be in the compositor, not in Electron. |
| **Encoder pipelining** | Implemented and measured: a *loss* on the target integrated GPU, because encode and composite contend for the same queue. |
| **Software VP9 export** | Worked correctly end to end, but with no hardware VP9 encoder on the target GPU it was far too slow to ship. Removed rather than left as a trap. |
| **Proxy MP4 files for scrubbing** | Dropped in favour of streaming decode. If long-recording scrub latency becomes the top complaint again, the revival path is a per-asset "generate proxy" action, not a background pass over every import. |
| **Server-sent events for project changes** | Meaningless in a single-user desktop app; the document store already notifies every subscriber. |
| **Auto-generating annotations from captions** | See "captions are derived" above. |

## Surfaces that were removed

Older docs and code comments still refer to these. They are gone; the second column is where the
behaviour lives now.

| Removed | Replaced by |
|---|---|
| `VideoEditor`, then `NewEditorShell` with its panels, inspector and Media/Edit/Rec modes | the viewer, `src/components/viewer/` — see [editor-shell.md](editor-shell.md) |
| The built-in chat, its providers and `workbench/` | MCP clients — see [agent-tools.md](agent-tools.md) and [mcp-server.md](mcp-server.md) |
| The browser-based exporter | the native compositor export path — see [export-pipeline.md](export-pipeline.md) |
| CTranslate2 speech-to-text | whisper.cpp — see [transcription-and-captions.md](transcription-and-captions.md) |
