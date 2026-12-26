# Rendering performance

This is the measurement record for preview fluidity and export speed, and the evidence that chose the current stack. The GPU-resident native compositor this record motivated is described in [../architecture/native-compositor.md](../architecture/native-compositor.md); the export architecture that consumes these measurements is in [../architecture/export-pipeline.md](../architecture/export-pipeline.md). The product surface the measurements describe is in [../architecture/overview.md](../architecture/overview.md); the decision narrative is in [../architecture/decisions.md](../architecture/decisions.md).

The reference machine for every number in this document is an AMD Ryzen 5 7520U laptop with the integrated Radeon GPU, running Windows 11 — deliberately the weak case, and the only fully-measured machine. A discrete-GPU and Intel QSV run is owed (see [Known gaps](#known-gaps)).

**One exception, and it does not mix with the rest:** [the macOS export path](#the-macos-export-path--2026-09-0304) was measured on a Mac mini M1, on a different pipeline (Metal, VideoToolbox both ends) and a different harness. Its numbers are ratios against an ffmpeg floor taken on that machine, and none of them is comparable to a figure above. What transfers between the two records is the [measurement hazards](#measurement-hazards), which is why they share that section.

## Where it landed

**The shipped path is the D3D11 compositor in [`crates/compositor/`](../../crates/compositor/), at ~126 fps for 1080p60 with every effect on.** One `ID3D11Device`, no CPU readback between any stage:

```
demux → D3D11VA decode (×2, NV12 GPU textures) → HLSL composite
      → RGB→NV12 (2 RTV passes) → h264_amf encode (GPU→GPU) → MP4 mux
```

On the reference machine, same fixture, sustained regime:

| path | fps @ 1080p60, full effects | status |
|---|---:|---|
| **D3D11 (`crates/compositor/`)** | **~126** (median 125.9, spread 11.8 %) | **shipped** |
| WebCodecs in Chromium | 79 | removed; never released in this form |
| Rust + wgpu / Vulkan | 48–68 | [rejected](#rust--wgpu-native-poc-poc-native), driver-blocked |

That fps envelopes **the whole run** — demux, decode, composite, encode and mux — because the measured window is one `Instant::now()` before and one after everything. Nothing inside can falsify the clock.

> **This table is not the user-facing delta.** The 79 fps row is an intermediate state of the 1.8.0 cycle that no release shipped. The last released web pipeline, in v1.7.0, ran at about 8 to 10 fps on this machine.

The effect set is not a reduced one: animated layout, zooms, NV12→RGB BT.709, rounded corners and masks (SDF), drop shadows (SDF penumbra), background blur (dual-Kawase), per-velocity motion blur, custom cursor with click bounce.

### What bounds it

Windows per-engine GPU counters (`\GPU Engine\Utilization` — no elevation, no in-process probe, so it cannot poison the headline):

- **Light configs are encode-bound** (video-codec engine ~71 %); **heavy configs are composite-bound** (3d engine ~84 %). Decode never bounds — fast and bursty, ~2 ms.
- The VCN encoder is the hard ceiling at **~210 fps** for decode+encode alone (fixed-function; `-quality speed` buys +2 %). So on heavy configs the compositor is the only optimisable surface left.
- **Already parallel on the GPU.** The 3d and codec engines are both busy over the same window (84 % + 61 % = 145 %, impossible if serialised): the GPU pipelines stages across frames on its own, single-threaded CPU loop notwithstanding. An explicit CPU-side pipeline adds ~nothing — confirmed by a no-op SRV-cache trial that moved neither bound. This is the native twin of the [encoder-pipelining loss](#encoder-pipelining).

The direction is thermal-robust: absolute fps drifts with the passive iGPU's boost/throttle, but at **every state measured** the full-effects config beats both the browser and the wgpu path, throttled floor included.

### Measuring it today

The live harness is the one in `crates/`, not the deleted `npm run bench:export`:

```bash
x.bat run --release -- --cfg C0..C8 --fixture fixture --repeat 3 --out out/
```

C0..C8 are cumulative — each adds one layer, so the fps delta between two rows prices that layer ([`crates/compositor/src/config.rs`](../../crates/compositor/src/config.rs)):

| cfg | adds |
|---|---|
| C0 | decode + encode, no composite |
| C1 | + background, layout, 2 sources |
| C2 | + rounded corners |
| C3 | + drop shadows |
| C4 | + background blur |
| C5 | + animated zoom |
| C6 | + layout animation |
| C7 | + custom cursor (bounce) |
| C8 | + motion blur (velocity, 8 taps) |

It writes `out/C{0..8}.mp4` (1080p60, 360 frames), frame PNGs at 60/180/300, `out/report.json`, and a markdown table on stdout.

#### One admissible run — 2026-07-27

Reference machine, `--repeat 3`, one full C0..C8 warm-up sweep discarded first, fixture regenerated from the frozen manifest (`-c copy`, bitstream untouched). Every config passes the protocol's < 15 % spread gate. `fps` is the harness's **best of 3**, not a median — it reports `best` and derives spread from best-vs-worst ([`bench.rs:105`](../../crates/poc-d3d/src/bench.rs)).

| cfg | adds | fps | ms/f | Δ ms/f | spread |
|---|---|---:|---:|---:|---:|
| C0 | decode + encode, no composite | **236.5** | 4.23 | — | 0.6 % |
| C1 | + background, layout, 2 sources | 142.5 | 7.02 | **+2.79** | 1.6 % |
| C2 | + rounded corners | 141.4 | 7.07 | +0.05 | 5.1 % |
| C3 | + drop shadows | 134.5 | 7.43 | +0.36 | 0.9 % |
| C4 | + background blur | 121.9 | 8.21 | **+0.77** | 5.7 % |
| C5 | + animated zoom | 123.2 | 8.12 | −0.09 | 2.6 % |
| C6 | + layout animation | 125.4 | 7.97 | −0.14 | 10.6 % |
| C7 | + custom cursor (bounce) | 127.3 | 7.86 | −0.12 | 9.0 % |
| C8 | + motion blur (velocity, 8 taps) | **104.0** | 9.62 | **+1.76** | 2.4 % |

**Three layers cost; the rest are free.** Compositing at all is the big step (C0→C1, +2.79 ms/frame — the encoder's whole budget is 4.23), then background blur (+0.77) and motion blur (+1.76). Rounded corners and shadows are near-free because they draw inside a pass that already exists.

**C5–C7 read as a flat band, and that is the honest reading.** Zoom, layout animation and cursor land at 123.2 / 125.4 / 127.3 — *above* their predecessor, which is impossible for cumulative configs. The violations are +1 to +2 fps against those configs' own spreads of 2.6 / 10.6 / 9.0 %, so they are noise around a plateau, not a measurement: **those three layers do not move the needle.** Reporting them as monotone would be inventing precision the run does not have.

C8's 104.0 fps sits under the ~126 headline above. Different session and thermal state, and a different statistic (that figure is a median under protocol §C.2, this one a best-of-3) — the two are not comparable as levels. **The layer attribution is what this run claims; the absolute is not.**

> A first attempt the same day was **VOID** and is not reported: five of nine configs blew the spread gate (up to 42.5 %) while ~40 browser and Electron processes were live, and C3 came out **+15.8 fps faster than C2** — adding a layer. Cumulative configs cannot speed up; that is the tell that noise had swamped the signal. It is recorded here only because it is a clean example of why the gate exists.

### The CPU backend (WARP + software decode) — 2026-07-27

`d3d::Backend::Cpu` runs the *same* pipeline on a WARP device with libavcodec software
decode ([`cpu_frames.rs`](../../crates/compositor/src/cpu_frames_windows.rs)), for hosts with no
usable D3D11 GPU. Rendering and decoding are two independent axes — WARP covers the
first and *nothing* of the second, on any platform — so the fallback needed both halves.

Measured with a preview-shaped workload, because the CPU backend cannot reach the export
path at all: `h264_amf` requires the real GPU, and encode is a **third** axis with no
software fallback wired today. So the harness grew `--preview` (decode → compose →
readback, no encoder) and `--backend`, which is what makes the two comparable:

```bash
x.bat run --release -- --cfg C1..C8 --backend cpu --preview --frames 300 --repeat 3
```

C0 is excluded: it is "decode + encode, no composite", which has no meaning without an
encoder.

| cfg | HW fps | HW ms/f | CPU fps | CPU ms/f | Δ ms/f (CPU) | gap |
|---|---:|---:|---:|---:|---:|---:|
| C1 | 65.3 | 15.30 | 30.7 | 32.60 | — | 2.1× |
| C2 | 65.2 | 15.34 | 30.1 | 33.25 | +0.65 | 2.2× |
| C3 | 63.1 | 15.84 | 28.5 | 35.06 | +1.81 | 2.2× |
| C4 | 49.1 | 20.37 | 9.1 | 110.49 | **+75.43** | 5.4× |
| C5 | 51.2 | 19.54 | 7.9 | 126.14 | +15.65 | 6.5× |
| C6 | 54.3 | 18.42 | 9.5 | 105.78 | −20.36 | 5.7× |
| C7 | 53.9 | 18.55 | 9.2 | 108.53 | +2.75 | 5.9× |
| C8 | 48.0 | 20.85 | 6.2 | 161.18 | **+52.65** | 7.7× |

**Two shaders account for the whole gap, and both are multi-tap sampling loops.**
Background blur costs +4.53 ms on hardware and **+75.43 ms** on WARP (17×); motion blur
costs +2.30 ms and **+52.65 ms** (23×). Everything else — compositing, SDF rounded
corners, drop shadows, zoom, layout animation, cursor — runs within ~2.2× of the GPU.
So WARP is not uniformly slow: it is fine at single-pass geometry and collapses on
per-pixel sampling loops. C1–C3 at ~30 fps is a usable editing preview; C4 onward, at
6–9 fps, is not.

**The render is iso**, which is the property that makes a backend swap worth having at
all. Comparing the same fixture frame per config, full-image over all 6 220 800 channels:
93–95 % of channels bit-identical, **max deviation 3/255**, nothing above 2 outside a
handful of pixels, and matching mean levels (217.77 vs 217.81 — neither frame is blank).
Every effect layer survives the swap. The residual is rasteriser/FP difference, so any
pixel-golden test that spans backends needs a tolerance rather than an exact baseline.

> **Not an admissible run under [§ spread thresholds](#spread-thresholds).** Four of
> sixteen rows blow the 15 % gate (CPU C1 21.3 %, C3 37.7 %, C8 25.5 %; HW C7 18.8 %) —
> ~14 browser processes were live. The **layer attribution** is what this run claims and
> it is robust: both cliffs are 3–5× drops bracketed by rows at 3.7 %/10.5 % and
> 4.9 %/6.5 % spread. The **absolutes are not quotable** until a re-run on a quiet
> machine. C6's negative delta is the same C5–C7 plateau noise the
> [admissible hardware run](#one-admissible-run--2026-07-27) documents.

#### CPU export — the third axis

`ExportCodec::candidates()` already picks a working encoder per host, so the CPU backend
needs no encoder logic of its own. It needed a different **frame source**:
`VideoEncoder::send` downloads via `av_hwframe_transfer_data`, which presupposes a D3D11
pool, and WARP cannot create one (`av_hwdevice_ctx_init(D3D11VA)` fails for the same
missing `ID3D11VideoDevice` that blocks decoding). So on `Backend::Cpu` the pool is
skipped, zero-copy candidates are dropped with a stated reason, and `send_composited`
reads the composed NV12 out of the compositor directly.

`x.bat run --release -- --cfg C8 --backend cpu --export` on the fixture (360 frames):

| path | encoder chosen | fps | ms/f |
|---|---|---:|---:|
| hardware | `h264_amf` (D3D11, zero-copy) | **88.2** | 11.34 |
| CPU backend | `h264_mf` (system frames) | **4.8** | 207.87 |
| CPU, forced last resort | `libopenh264` | **4.6** | 218.91 |

All three produce valid 360-frame 1080p MP4s that decode clean under `ffmpeg -f null -`.

**`h264_mf` winning on the CPU backend is a local artefact, not the no-GPU answer.** Media
Foundation picks its own encoder MFT independently of our D3D device, so on this machine —
which *has* an AMD GPU, just not one this compositor is using — it can still reach hardware.
On a genuinely GPU-less host `h264_mf` would fall to its own software encoder or fail, and
`libopenh264` is the floor. The forced row is there precisely because the automatic one
cannot be trusted to represent that host: `OPENSCREEN_EXPORT_ENCODER=libopenh264` is the
only way to exercise the real last resort from a machine that has a GPU.

The encoder is not the bottleneck either way — the two CPU rows differ by 5 %, while the
gap to hardware is 18×. That gap is the blur and motion-blur shaders (see the table above),
not the codec.

### Animated background (C9) — 2026-09-16

The animated gradient (`background.motion`, shader mode 5) is not a `Cfg` flag: it only
exists in a scene. So its row is an A/B of two scenes that differ by that one key,
[`scene-gradient-still.json`](../../crates/fixture/scene-gradient-still.json) and
[`scene-gradient-aurora.json`](../../crates/fixture/scene-gradient-aurora.json). Aurora is
the priced motion because it is the most expensive: value noise plus three gaussians on
every output pixel.

```bash
x.bat run --release -- --cfg C3,C8 --preview --frames 300 --repeat 5 --scene fixture/scene-gradient-aurora.json
x.bat run --release -- --cfg C3,C8 --export --scene fixture/scene-gradient-aurora.json
x.bat run --release -- --cfg C3 --backend cpu --preview --frames 300 --repeat 3 --scene fixture/scene-gradient-aurora.json
```

One machine (RTX 4070 Ti, Ryzen 7 5800X, ~55 browser processes live), not the reference
iGPU. The frozen fixture media were absent, so the sources are two 6 s `-c copy` cuts of a
local 1080p60 recording. One warm-up pass discarded, then three rounds with still and
aurora interleaved. Each cell is the best of the three rounds, and each round is itself
best-of-5 (preview), best-of-3 (WARP) or a single run (export).

| path | cfg | still ms/f | aurora ms/f | Δ ms/f | spread (per round) |
|---|---|---:|---:|---:|---|
| HW preview | C3 | 4.20 | 4.20 | 0.00 | 59–70 % |
| HW preview | C8 | 6.76 | 6.77 | +0.01 | 5.8–9.0 % |
| HW export | C3 | 2.22 | 2.24 | +0.02 | 2.22–2.36 over rounds |
| HW export | C8 | 2.17 | 2.19 | +0.02 | 2.17–2.26 over rounds |
| WARP preview | C3 | 12.54 | 19.69 | **+7.15** | 5.9/6.3 % still, 3.2/2.2 % aurora |

**Free on a GPU, +57 % on WARP.** On the hardware backend the delta is below the noise in
every path. On WARP the shader costs ~7 ms per 1080p frame, the same shape as the blur
cliffs above: fine for a real GPU, heavy for a per-pixel loop on the CPU rasteriser.

> **HW preview C3 is not admissible** under [§ spread thresholds](#spread-thresholds): its
> first repeat is a cold outlier in every round, so only its best-of is readable. One WARP
> round per arm blew the gate too (still 42.8 %, aurora 24.1 %) and is left out of the
> table. The export rows are single runs per round. The export does animate: a 60 px strip
> of the aurora export moves by up to 22/255 between frames 0 and 300, against 4/255 for the
> still one.

## Preview transport — 2026-10-02

**The preview was bound by the trip of its pixels to the canvas, not by the compositor.**
The compositor composed ~57 frames per second of a 1080p60 recording in both arms below; what
reached the canvas, and what it cost the UI, depended only on how the frames travelled.

Two throwaway Electron benches (not kept in the tree), run in a hidden window on a desktop —
Ryzen 7 5800X, GeForce RTX 4070 Ti, Windows 11 — not the reference laptop: the copies are CPU
and memory work, so an iGPU laptop pays more for read-back, not less. A hidden window
throttles nothing here (`backgroundThrottling: false`, ticks on timers rather than rAF), but
it renders no React and decodes nothing alongside, so the absolutes are a floor, not the app.
Main-thread load is measured as the gaps in a back-to-back `MessageChannel` ping loop
(`setImmediate` in the main process).

**IPC alone** (synthetic buffers through `ipcRenderer.invoke` from a sandboxed preload and
`contextBridge`, as the app does), two runs:

| frame | MB | round trip p50 / p90 | renderer main thread busy at 30/s | main process busy at 30/s |
|---|---:|---:|---:|---:|
| 1920×1080 | 8.3 | 24 / 31 ms | 54-55 % | 31-37 % |
| 1650×930 | 6.1 | 18-20 / 22-25 ms | 37-39 % | 19-21 % |
| 1100×620 | 2.7 | 8-10 / 10-13 ms | 17-21 % | 9-12 % |

**End to end** (the built addon, a real 32 s 1080p60 recording with its 1080p30 webcam, the
hook's pull loop on 60 Hz ticks), two runs per arm:

| preview | arm | frames on the canvas /s | composed /s | renderer busy | main busy | main import + send p50 / p90 |
|---|---|---:|---:|---:|---:|---:|
| 1920×1080 | read-back | 20-21 | 57-59 | 57 % | 37-38 % | — |
| 1920×1080 | shared texture | 53-54 | 56-57 | 1.8-2.0 % | 0.1-0.5 % | 0.67 / 0.97 ms |
| 1650×928 | read-back | 26 | 57 | 54-56 % | 35 % | — |
| 1650×928 | shared texture | 52.5-53 | 57-58 | 2.0-2.6 % | 0.6-1.7 % | 0.67-0.73 / 1.02-1.18 ms |

The same paused frame, read back and drawn from the shared texture, differs in **0 of
8 294 400 bytes** at 1080p (0 of 6 124 800 at 1650×928).

- **Read-back stalls on its own round trip.** At 18-24 ms per 8 MB frame, the hook's pull loop
  (one read in flight, one tick in two) gets one frame every three ticks: ~20 fps on 60 Hz.
- **The transport was most of the renderer's load.** The ~44 % main-thread block measured
  during playback on 2026-09-29 (`VirtualPreview.tsx`, another machine) is the order of this
  cost alone. Every copy, structured clone and allocation landed on the thread React paints
  from.
- **Shared textures leave ~7 % of the composed frames undrawn.** Two ~60 Hz clocks — the
  render thread and the pull loop — beat against each other; a tick that finds nothing new
  is followed by one that finds two, and only the newer is drawn.

## The macOS export path — 2026-09-03/04

Everything above is the Windows reference machine. This section is a **different machine and a different pipeline**: a Mac mini M1 (8 cores, 8 GiB, macOS 26.5), Metal compositor, VideoToolbox on both ends. Nothing here transfers to the Windows numbers, and the reverse held too — of the three levers that mattered on Windows and Linux, **none applied here**.

The measured window is the whole `openscreen export` process, as [`screen-recorder-benchmark`](https://github.com/EtienneLescot/screen-recorder-benchmark) defines it: from the CLI's first event to the last byte. Every figure is a median of three scoring runs after a discarded warm-up, each divided by an ffmpeg floor measured **inside the same cycle**, with variant order rotated between cycles.

### Where the time goes

`OPENSCREEN_EXPORT_PROFILE=1` prints a per-stage breakdown to stderr; the probes cover ~99 % of the walk's own wall clock and the report prints what they do not cover, so a missing stage is visible rather than folded into a neighbour. On a 1920×1080@60 60 s S4 export (wallpaper, padding, radius, shadow, three zooms, motion blur, rendered cursor, webcam PiP):

| stage | before the decode change | after |
|---|---:|---:|
| `decode.screen` | 13.130 s (46.9 %) | 1.024 s |
| `gpu.wait` | 7.434 s (26.6 %) | 7.512 s |
| `decode.webcam` | 4.204 s (15.0 %) | 0.291 s |
| `compose.submit` | 1.110 s | 0.608 s |
| `enc.send_frame` | **0.283 s (1.0 %)** | **7.717 s (41.3 %)** |
| `nv12.passes` | 0.233 s | 0.127 s |
| `mux.drain` | 0.090 s | 0.053 s |

**Read `compose.submit` as the cost of building the frame, not of drawing it.** Metal is asynchronous: `compose_frame` only submits, and the wait for all of the frame's GPU work lands in `gpu.wait`. Same trap as [asynchronous GPU APIs](#asynchronous-gpu-apis) above.

### VideoToolbox decode is the slow path, at every resolution

`Decoder::open` already preferred the software decoder for Baseline. The claim beside that choice — that above Baseline the arbitration inverts and VideoToolbox regains the advantage — was asserted, not measured, and is wrong:

| source | software | VideoToolbox | ratio |
|---|---:|---:|---:|
| 1080p H.264 High 8-bit | 2586 fps | 212 fps | **12.2×** |
| 4K H.264 High 8-bit | 849 fps | 71 fps | **11.9×** |

The ratio barely moves with resolution, because VideoToolbox's cost is a **fixed per-frame latency** plus a `CVPixelBuffer` allocation. 4K is where hardware decode hurts *most* — 71 fps is below real time for a 4K60 timeline. End to end the export went **1.819× → 1.296×** the floor, byte-identical output. The export walk now routes 8-bit H.264 to the software decoder through `DecodeIntent::Export`; the preview keeps the old arbitration because it was never measured.

**It is not free.** The software decoder runs with `thread_count = 0`, so it takes every core: the export burns **8.4 → 29.8 CPU-seconds**, memory unchanged. That is the right trade for a batch export somebody is waiting on and possibly the wrong one on battery, which was not measured.

### After that, the export is bound by the encoder

Feeding `h264_videotoolbox` from system memory on the same machine and content, 3600 frames of 1080p60 at 8 Mbps: **decode alone 1 864 ms, encode alone 15 763 ms (228 fps)**. The composited walk runs at 191 fps. So roughly 19 % of headroom remains in the walk, and **the walk can never go below ~15.8 s on this hardware** whatever else is done to it. Both routes tried into that headroom failed — see [Rejected routes](#rejected-routes).

### The single reused `CVPixelBuffer`, and what makes it safe

`mac_frames::CpuFrames` keeps **one** `CVPixelBufferRef` and rewrites it for every decoded frame; `ensure_pixel_buffer` only reallocates when the dimensions change. The compositor wraps that buffer as Metal textures and reads it.

This is correct, for a reason written down nowhere near it: `Compositor::rgb_to_nv12` ends with `self.sync()`, a full `waitUntilCompleted` on every frame. By the time the decoder overwrites the buffer for frame N+1, the GPU has finished reading it for frame N.

**So the synchronisation that costs 40 % of the walk's wall clock is also the only thing preventing a data race.** Anyone removing the per-frame wait to let the GPU run a frame behind must give `CpuFrames` a ring first — this is the decoder's buffer being overwritten under the GPU, and it will show as intermittent tearing or a frame from the wrong time, not as a crash. It is the macOS twin of `18eb7fdf` ("do not reuse memory the encoder is still reading") on Linux. Since the decode change above, the software path is the common one rather than the rare one.

## The Linux export path — 2026-10-02

A third machine and a third pipeline: the Ryzen 5 7520U laptop of the reference record, but on Ubuntu 24.04 — wgpu over RADV (Mesa 25.2.8) on its **Radeon 610M, two compute units**, software H.264 decode, `h264_vaapi` encode from an exported dmabuf. Numbers are the [screen-recorder-benchmark](https://github.com/EtienneLescot/screen-recorder-benchmark) `full-demo` scenario (60 s of 1080p60, wallpaper, padding, radius, shadow, three zooms, motion blur, cursor trail, webcam), exported with `openscreen export`. They are not comparable to the Windows figures above.

**2.0.0-rc.12 cost 2.43× the local ffmpeg floor (55.8 s) where the last published 1.11.0-rc.1 cost 1.12× (27.3 s).** Nothing in the export loop had changed — the export thread spends the same CPU time in both — the shader had.

### One pixel shader pays for its heaviest branch

`layer.wgsl` draws every layer through one `fs_main` that branches on `layer.mode`. The branch is uniform, so a wallpaper never *executes* the ray-traced cursor — but the register allocator sizes the whole shader for its worst path, and every draw runs at the occupancy that buys. `RADV_DEBUG=shaderstats` on the layer pixel shader:

| | VGPR | waves / SIMD | instructions |
|---|---:|---:|---:|
| 1.11.0-rc.1 | 32 | 32 | 1 967 |
| 2.0.0-rc.12 | 168 | 6 | 12 406 |
| 2.0 without modes 15–17 (cursor model, click impact, device frame) | 48 | 20 | 4 793 |
| … and without the tilted modes and the webcam background effect | 32 | 32 | 1 934 |

The three 3D models alone account for 48 → 168. They now compile into a second pipeline (`LAYER_MODELS`, prefixed to the source by `layer_source`), drawn only for the layers that use them; everything else goes through the flat one. Going further down to 32 VGPR measured no faster here — past ~20 waves the screen draw is bound by the memory it shares with the CPU decoder, not by latency hiding.

**Which pipeline a layer takes is decided by its mode, at the draw** (`LayerCB::needs_models`, read by `draw_layer` in all three backends), not by the call site. The first version routed the three call sites known to draw a model and missed a fourth: a device frame's shadow is itself a mode-17 model (`device_shadow_cb` builds on `device_frame_cb`), and the flat pipeline drew nothing for it. D3D11 and Metal got the same split — `ps_main_models` compiled by `build.rs` with a `D3D_SHADER_MACRO`, a second Metal library with the macro prefixed — without being measured on either: the flat `ps_main` compiles to 40 KB of DXIL against 137 KB with the models (dxc 1.9).

The GPU time per frame, from per-pass timestamps (`TIMESTAMP_QUERY_INSIDE_PASSES`, throwaway instrumentation):

| draw | 1.11.0-rc.1 | 2.0 split pipelines | after the fixes below |
|---|---:|---:|---:|
| wallpaper | 1.57 ms | 1.66 ms | drawn once, then copied |
| screen | 0.88 ms | 1.53 ms | 0.81–1.1 ms |
| shadow | 0.59 ms | 0.85 ms | 0.76 ms |
| cursor trail composite | 0.42 ms × 981 frames | 0.50 ms × 1 884 frames | 0.01 ms |

Three more fixes came out of that table, none of them changing a pixel — the export after all four is **byte-identical** to rc.12's (same MP4, same md5):

- **`select` evaluates both operands.** The screen's corner mask was `select(sd_round_rect(…), sd_screen_under_bar(…), mb.w > 0.5)`: three continuous-corner SDFs per pixel instead of one, ~90 ALU operations on 1.7 Mpx — 0.6 ms a frame on two CUs, which is the whole screen regression. A uniform `if` evaluates one. `sd_round_rect` also returns the plain box distance away from the corners now, where the exponent and the extent cancel out, so `exp2` and two divisions run only near them.
- **The cursor trail's composite redrew the whole output.** It now scissors to the union of the trail's quads.
- **A static background is the same picture every frame.** It is drawn once and copied into the render target afterwards (`bg_cache`), keyed on everything that decides it — clear colour, layer, blur amount, render size — and never kept for an animated one. Sampling the 3840 px wallpaper without mips cost more than the screen itself.

### What bounds it

Per frame on the export thread (`OPENSCREEN_EXPORT_PROFILE=1`, with the hardware sink's waits probed): decode 2.6 ms, compose submit 0.9 ms, then **waiting for the previous frame's GPU work 3.2 ms** before the encoder takes it. The loop is GPU-bound on this iGPU, so every GPU millisecond lands in the wall clock — which is why a shader change that a desktop GPU would absorb doubled the export here. The screen trail of the zoom transitions (mode 18, new in 2.0: an isolated render of the framed screen, then 8 taps of it) is the largest item left, 6 ms on each of the ~300 frames it runs.

| | 1.11.0-rc.1 | 2.0.0-rc.12 | 2.0 + fixes |
|---|---:|---:|---:|
| benchmark median | 30.9 s | 55.8 s | 30.2 s |
| × its local floor | 1.29 | 2.43 | 1.29 |

All three in one afternoon, with the editor open in the background (~40 % of a core, flagged by the harness), which the hardware floor barely feels and a CPU-heavy export does — hence 1.29 where the published 1.11.0-rc.1 figure, from a quiet machine, is 1.12.

**Reading the GPU on this machine:** ACO's statistics come out only when a pipeline is compiled, and Mesa's disk cache skips compilation for a shader it has seen — set `MESA_SHADER_CACHE_DISABLE=true` or the shader you are measuring prints nothing. Per-pass timestamps read back synchronously every frame disturb the clocks and the overlap with decode; trust the span of a frame and repeated wall-clock runs over a single draw's number.

### The same fix on Windows — 2026-10-03

The same laptop under Windows 11 (26200): D3D11 on the Radeon iGPU, `h264_amf` encode, the same benchmark scenario, three builds in one session. Each ran from the app tree of its CI-built installer, side by side in one directory. 2.0.0-rc.13 is the build for the fix: its tag has the same `crates/`, `electron/`, `src/` and `scripts/` as `main` at `0624c148`, and its export path differs from rc.12's by `compositor_view.node` alone (the ffmpeg DLLs are hash-identical).

| | 1.11.0-rc.1 | 2.0.0-rc.12 | 2.0.0-rc.13 (= `main`) |
|---|---:|---:|---:|
| benchmark median | 34.18 s ± 0.73 | 116.79 s ± 2.36 | 35.05 s ± 0.46 |
| local `h264_amf` floor | 19.83 s | 24.42 s | 20.54 s |
| × its local floor | 1.72 | 4.78 | 1.71 |
| foreign load, export / floor | 88 % / 61 % | 154 % / 206 % | 72 % / 72 % |

**The regression was worse here than on Linux**, 4.78× against 2.43×: the export ran at half real time. The fix takes it back to 1.11 exactly. rc.12's row ran under the heaviest foreign load of the three, and its floor spread from 20.8 to 30.4 s, which inflates its cost somewhat. Its raw seconds, 3.3× rc.13's, do not depend on the floor. The load came from a Claude client, FocuSee, Steam, Discord and Slack idling; there was no remote session (Parsec's last guest left on 2026-09-30). The benchmark's `calibration.json` was the M1's, the same for all three rows, so it moves nothing between them.

**The pixels did not change.** rc.13's three scoring exports are byte-identical to rc.12's (md5 `e8ce4b86…`). Its warm-up export, the build's first run on the machine, differed in the first GOP only: 23–39 pixels off by ±2 in frames 1–29, gone at the next I-frame. A fresh copy of the build in a new directory exported `e8ce4b86…` straight away, so it did not reproduce. Twelve-second variants exported by both builds:

- **Byte-identical:** the 3D cursor with click impact and the laptop frame with its shadow; the window frame (`sd_screen_under_bar`); a solid colour with Aurora.
- **Different, invisibly:** a gradient with 70 % background blur, and an image with Waves, 40 % blur and the phone frame. Each build is deterministic on its own. Between them, PSNR is at least 76 and 67 dB, the differences are macroblock-shaped in the screen and camera content, and side-by-side crops cannot be told apart. The blurred background is now drawn once and copied, and a one-level difference upstream gets redistributed by the encoder's rate control.

In the editor (a dev build of `main` with rc.13's native directory), the preview followed every change while the static background is cached: image → colour → colour → gradient → image, blur 100 → 0 → 50, and a window resize from 1508×794 to 1028×650. Aurora kept the background moving between two programme times (mean difference 3.47 on the border), while None left it unchanged (0.01).

No register counts: Radeon GPU Analyzer was not run, so the VGPR explanation under fxc is inferred from the Linux measurement and from this outcome, not measured.

### The same fixes on Metal: Mac mini M1, 2026-10-03

The four fixes reached Metal (`ps_main` with and without `LAYER_MODELS`, the corner fast path, `bg_cache`, the trail scissor) without a measurement. Measured here on a Mac mini M1 (8 GiB, macOS 26.5), same bench and scenario, Parsec connected but idle (`parsecd` at 1.4 % of a core). "main" is `0624c148` packaged locally with `electron-builder --mac dir --arm64` and installed as `/Applications/Openscreen.app`; its `crates/`, `src/` and `electron/` are identical to 2.0.0-rc.13's.

| | 2.0.0-rc.12 | main `0624c148` |
|---|---:|---:|
| benchmark median (3 runs) | 20.60 s | 19.38 s |
| MAD | 0.02 s | 0.004 s |
| local floor | 18.17 s | 18.19 s |
| **× its local floor** | **1.134** | **1.066** |
| foreign load per run | 54 to 70 % | 52 to 69 % |
| CPU-seconds | 28.8 | 27.5 |

Both in one session, back to back; the closing control re-measured the floor at 18.18 and 18.19 s, so the machine did not drift. The foreign load is the Claude desktop app and WindowServer, the same for both. The M1 had paid far less than the Radeon 610M for the uber-shader (1.11× in the published 2.0.0-rc.12 submission, against 1.04× for 1.11.0-rc.1), and the fixes take back most of it: −6 % wall clock. 1.11.0-rc.1 was not re-measured in this session: its run was discarded when a Parsec session went live halfway through (39.9 s exports, the hardware encoder shared with the remote screen), so the comparison with it stays the published 1.04×, from another day. The Apple GPU's register allocation was not read; there is no counterpart to `RADV_DEBUG=shaderstats` in this record yet.

**Pixels are not byte-identical on Metal, unlike Linux, and the difference is rounding.** Each build is stable run to run (decoded pixels and SEI-stripped bitstream identical across three exports), but rc.12 and main differ: PSNR Y 93.5 dB on average, 66.9 dB at worst, on the bench output. VideoToolbox spreads any input change over the rest of its 12-frame GOP and moves its rate control, so the compositor was compared without it: both addons rebuilt with a lossless `ffv1` candidate added locally (`OPENSCREEN_EXPORT_ENCODER=ffv1`, measurement only, never committed), swapped into one app bundle so the addon was the only difference, five projects exported:

| project | frames that differ / 3600 | largest luma difference |
|---|---:|---|
| bench project (wallpaper, radius, shadow, zooms, motion blur, trail, webcam) | 918 | 1/255, at most 3 px per frame, on the screen's anti-aliased corners |
| laptop frame + 3D cursor + click impact + blurred wallpaper | 2 147 | 1/255 on 2 139 frames; 8 frames up to 15/255 on at most 30 px, on the laptop screen's silhouette |
| phone frame (dark) + 3D Prism Glow cursor + animated gradient | 1 660 | 1/255, one frame at 8/255 on 5 px |
| monitor frame + click impact + colour background | 1 988 | 1/255 on 1 971 frames; 17 frames up to 20/255 on at most 159 px, along the monitor's bottom bezel |
| window frame + full background blur | 42 | 1/255 |

No element is missing or displaced: the device shadows, the 3D cursor and its shadow, the click impact and the trail are where rc.12 drew them. The new corner fast path is exact in arithmetic (out of the corners `(q0 + e) − e` is `q0`), but Metal compiles `newLibraryWithSource` with fast math on, so a reshaped expression rounds differently; and the 3D models now come from their own library, whose ray-marched silhouettes flip a few edge pixels. The software encoder path writes luma only on macOS (`nv12_to_yuv420p` in `pipeline_macos.rs` is a stub, documented as never exercised), so this comparison covers the Y plane and part of the chroma, not all of it.

The editor preview was driven over CDP on the same two builds (not computer-use: nobody was at the machine to grant it): the static frame differs from rc.12 by 1 or 2 pixels of 1/255 at a screen corner; changing the wallpaper (image, gradient, colour and back), the background blur (50 % and back) and the aspect ratio (1:1 and back) gives back the exact starting frame each time; a static background stays constant over a second of playback, and an *Aurora* background changes over the same second, so the cache keeps animated backgrounds out.

## The GIF export path — 2026-10-07

[#952](https://github.com/getopenscreen/openscreen/issues/952) measured GIF at ~3 fps against ~84 for MP4 on the reference laptop. Measured here with `export_gif` end to end on a generated clip: `testsrc2`, 6 s at 60 fps, exported at 864×480 and 15 fps (90 frames), dithered, release build, on a Ryzen 7 5800X (8 cores, 16 threads). The reference laptop was not measured.

### Where the time goes

| Stage, 90 frames | Time | Share |
|---|---:|---:|
| readback | 0.25 s | 1.5 % |
| palette (median cut, every 30 frames) | 0.08 s | 0.5 % |
| nearest-colour mapping + Floyd-Steinberg | 15.48 s | 92 % |
| LZW + write | 0.77 s | 4.6 % |
| **wall** | **16.79 s** | |

**The readback is not the dominant cost**, contrary to the slice-1 brief below: 2–3 ms per frame. The mapping was a brute-force scan of all 256 palette entries per pixel, which the code assumed would autovectorize. It did not: 172 ms per frame. Undithered, it was still 112 ms.

### What changed

| Step | Dithered | Undithered |
|---|---:|---:|
| before | 15.4 s (5.8 fps) | 10.0 s (9.0 fps) |
| nearest search pruned on a red-sorted palette | 4.4 s (20.5 fps) | 3.4 s (26.5 fps) |
| mapping and LZW on a worker pool | 0.49 s (184 fps) | 0.44 s (205 fps) |

- **Pruned search.** The palette is sorted by red and the scan walks out from the pixel's red value, stopping once the red distance alone exceeds the best full distance. Sorting on the widest-spread channel instead was slower on this clip (4.5 s against 2.9 s of mapping).
- **Worker pool.** The export thread decodes, composes, reads back and builds the palette; `available_parallelism()` workers map and LZW-encode; frames are written back in order. With 1, 2, 4, 8 and 16 workers: 3.9, 2.0, 1.13, 0.68 and 0.49 s.

**The output did not change.** Every row above exports a byte-identical GIF, checked by hash. That needed one fix first: the median cut sorted `HashMap` entries with a stable sort, so ties kept the map's random per-process order and no two exports of the same project were byte-identical.

## Shader effects — 2026-10-14

An agent-written effect (`crates/compositor/src/shader_fx.rs`, [docs/shader-effects.md](../../docs/shader-effects.md)) adds one full-frame pass per active region: a copy of the render target into `ann_copy`, then the effect. Measured with `compositor_windows::tests::shader_fx_tier_calibration` (`OPENSCREEN_FX_BENCH=1`, release) on the RTX 4070 Ti: the extra time per composed frame of an effect that reads `frame()` N times, best of five runs of 200 frames.

| `frame()` reads | Tier | 1080p | 4K |
|---:|---|---:|---:|
| 1 | light | +0.030 ms | +0.138 ms |
| 8 | light | +0.061 ms | +0.211 ms |
| 32 | medium | +0.137 ms | +0.606 ms |
| 128 | heavy | +0.539 ms | +2.365 ms |
| 512 | very heavy | +2.133 ms | +8.805 ms |

- **The cost is linear in the reads,** about 4 µs per read at 1080p and 17 µs at 4K, over a fixed 0.03 ms (1080p) for the copy and the pass. It is the texture bandwidth that pays, which is why the tiers count reads.
- **The export does not notice a light effect:** 180 frames at 1752×1080 took 520 ms without, 523 ms with the spike's effect, and 521 ms with a heavier one. The preview held the source's 30 fps either way.
- **On lavapipe, the Linux CPU fallback,** the same bench (`compositor_linux::tests::shader_fx_tier_calibration`, release, best of three runs of 5 frames, WSL on 16 threads) gives about 1.4 ms per read at 1080p, 350 times the RTX:

| `frame()` reads | Tier | 1080p | 4K |
|---:|---|---:|---:|
| none (the frame alone) | | 7.5 ms | 29.5 ms |
| 1 | light | +3.2 ms | +13.4 ms |
| 8 | light | +11.2 ms | +44.4 ms |
| 32 | medium | +42.1 ms | +159 ms |
| 128 | heavy | +234 ms | +958 ms |
| 512 | very heavy | +1 035 ms | +5 068 ms |

- **The tiers keep their order on lavapipe,** but without a GPU a light effect already doubles the frame. The pipeline is ready 18 ms after `set_scene` there, module and driver compile included.

**Apple M1 (integrated GPU, Metal), the same bench** (`compositor_macos::tests::shader_fx_tier_calibration`, macOS 26.5, on mains power). Composing a frame without an effect takes 2.42 ms at 1080p and 8.98 ms at 4K.

| `frame()` reads | Tier | 1080p | 4K |
|---:|---|---:|---:|
| 1 | light | +0.413 ms | +1.225 ms |
| 8 | light | +1.260 ms | +4.575 ms |
| 32 | medium | +4.256 ms | +16.310 ms |
| 128 | heavy | +16.240 ms | +62.903 ms |
| 512 | very heavy | +49.143 ms | +201.583 ms |

- **About 0.12 ms per read at 1080p and 0.5 ms at 4K,** over a fixed 0.3 ms: thirty times the RTX. The fixed part is the copy into `ann_copy` and the full-frame pass, which are bandwidth on a 68 GB/s unified memory.
- **The reads dominate here too.** The bench effect computes a `sin` and a `cos` per read; with integer offsets instead, 128 reads cost 10.5 ms rather than 16.2.
- **naga's `force_loop_bounding` is off** (`shader_fx::to_msl`): its guard, a `volatile` read per iteration, cost 7 to 10 % of every row above. The validation has already proved each loop bounded.
- **Compiling is ten times slower than FXC.** naga, `new_library_with_source` and the pipeline state take 120 ms in the median for a source Metal has not seen (the C.6 ripple), and 160 to 375 ms for the first one in a process. A source Metal has seen comes back in 0.4 ms in the same process, 3 ms in another. All of it runs on the background thread; the preview shows the effect once it lands. An agent's `addEffect` took 152 ms through the `mcp` CLI, the compile included; `checkShaderEffect` runs on the libuv pool, off the main thread.
- **The export does not notice an effect:** 180 frames at 1752×1080 (`exportMulti`, three alternated runs after a warm-up) took 2469 ms without, 2428 ms with the ripple over the whole video, and 2375 ms with the spike's heavier effect. The M1 export is encoder-bound. The live view held 29.7 fps against a 30 fps source with and without the effect.
- **Not measured yet:** the Radeon 610M.

## Measurement hazards

### A synthetic fixture cannot price a decoder

The thread-count experiment above was run first on the generated fixture and concluded that thread count **did not matter at all** — one thread measured −0.0 % wall and −12.6 % CPU, which read as "the decoder has so much slack the knob does nothing". The same experiment on the public bundle inverts it completely: one thread is **+70 % wall**.

The fixture is flat fills and sharp text, generated to exercise the compositor. It is trivially decodable, so the decoder was never close to being the constraint and the knob had nothing to act on. It is a fine instrument for a composite measurement and a misleading one for a decode measurement — and nothing in the run's own gates says so: drift, spread and output equality were all clean on the wrong answer.

**Rule: match the fixture to the stage under test.** If the thing being measured is decode, the source has to be something a decoder actually works at.

### A baseline you built yourself is not a control

The most expensive mistake in this record's macOS chapter, and it passed every gate the harness has. An entry-point change measured **−17.2 %** against what was called "before" — three cycles, closing drift 0.9990, byte-identical output, MAD of 6 ms. Every check green. The "before" was **a variant of the same branch**, rebuilt from an incremental `dist/`. Measured again against `origin/main` built clean, the same change was worth **−0.1 %**, and the 3.9 s it claimed to remove turned out to be absent from the *shipped, unmodified* application too — 4208 ms in the morning, 481 ms in the evening, same binary, most likely memory pressure on an 8 GiB machine.

Two rules follow, and the second is the one that would have caught it:

- **The control comes from the base branch**, built clean (`rm -rf dist dist-electron`), never from a variant of the branch under test. Drift and output equality cannot detect this, because both legs are equally wrong.
- **Verify the two artefacts actually differ before measuring.** One attempt at this comparison packaged the *same* main-process bundle twice — identical content-hashed filename in both `.asar` — and dutifully reported "no difference" for twenty minutes of machine time. One `md5` would have caught it.

### An assertion that cannot fail is worse than none

The macOS export's output-equality check silently compared **nothing** for two whole experiments. `DYLD_LIBRARY_PATH` does not survive an exec of SIP-protected `/bin/sh`, so the vendored ffmpeg never loaded, `2>/dev/null` swallowed the loader error, and `md5` returned `d41d8cd98f00b204…` — the hash of the empty string, identical on every arm, so every comparison "passed". The check now refuses that specific hash and is exercised against a control file known to differ.

The same shape bit the renderer instrumentation twice over: `vite.config.ts` compiles with `drop_console: true`, so `console.*` probes are stripped from production bundles, and renderer console output does not reach stderr at all without `ELECTRON_ENABLE_LOGGING=1`. Two independent silences, each making the other look like the cause.

### Hardware encoders are not byte-reproducible

`h264_videotoolbox` gives a different file on every run of the same input, so "the output did not change" cannot be checked with an `md5` of the file. Isolated, the difference is **one byte, at offset 51, inside an SEI NAL**: strip SEI and 49 MB of bitstream are identical, and the decoded frames are identical across runs. The container hash moves too, on `creation_time`. What is stable, and what this project uses:

```bash
# the SEI-stripped bitstream — the coded picture data, without the byte VideoToolbox varies
ffmpeg -v error -i X -map 0:v:0 -c copy -bsf:v filter_units=remove_types=6 -f h264 - | md5 -q

# the decoded pixels — what the viewer actually sees
ffmpeg -v error -i X -map 0:v:0 -f rawvideo -pix_fmt yuv420p - | md5 -q
```

### Asynchronous GPU APIs

When code calls a draw function, the GPU hasn't drawn anything yet — the call just *queues* work and returns immediately. The work actually executes later, and its cost lands on **whichever operation first needs the result** (the "sync point"). Consequence: a timer around a draw call measures ~0 ms even if the draw costs 15 ms, and the 15 ms shows up in some *other* stage's timer. Three confident wrong conclusions in this project came from exactly this: the `render` timer (1.7 ms submission vs 14.5 ms execution), the pipe probe (489 MB/s "≈3 %" — frames materialised *outside* the loop), and the `copyTo` probe (1.43 ms idle vs 38.9 ms in-loop).

**Rule for any new benchmark in this project:** *what sync point am I including, and does the real loop include the same one?* If the probe does not force the work the real loop forces, it cannot price the cost of connecting the component.

The same trap produced three disguises of one wall in this pipeline: an `encodeWait` at "90 % of wall", a "readback" of 32 seconds, and a "descent" of 38.9 ms/frame. One wall, three names. **This retires "≈13 ms/frame of Chromium overhead on a path we do not control"**: it is our compositor, and we control all of it. Trust the ceiling arms, not `StageTimings`.

### Warm-up rounds, sustained vs burst regime

- **First export pays for shader compilation, decoder setup and JIT** (9.3 s vs 5.6/6.6/5.8 s for its own repeats) and lands on whichever arm ran first: a 60 % same-arm spread that voided two runs by itself. **One discarded warm-up per arm brings the spread to 2–4 %.**
- Battery and thermal drift has inverted conclusions on this hardware — up to 62 % spread on two earlier runs. Un-gated benchmarks on this hardware are noise.
- **A hidden tab is a throttled tab**, and Chromium escalates the longer it stays hidden. Same code, same machine, one session: 58.3 → 42.8 → 35.5 → 6.0 fps, and an A/B that reported 6.0 on *both* arms with a 401 % spread. The harness refuses to run when `document.hidden`. **Nothing measured from an agent-driven browser pane is admissible; the numbers in this document were taken by a human, on a visible window.**

### Clock-read placement

- A canvas in the document is presented every frame — 35 ms/frame of compositing an export never does. The render target is an OffscreenCanvas.
- `getSample(t)` per frame is a seek per frame: 122 ms/frame, three times everything else combined, on a long-GOP screen recording. Forward streams: 0.6 ms/frame.
- The harness leaked its GPU device, and six back-to-back runs decayed 19.9 → 8.6 → 7.5 fps during the very A/B meant to settle a question.
- The D3D11 POC's measured window is one `Instant::now()` before and one after the WHOLE run — decode, encode and mux inside; nothing inside can falsify the clock.

### Per-loop fps measured an empty loop, not throughput

`submit()` is non-blocking; encode is awaited only on backpressure. Under the pipeline the loop does not wait for the work — so a SLOWER composite blocks the loop LESS and reads FASTER. The naive POC arm reported 588 fps, 5× the optimised arm's, doing more work. Throughput is frames ÷ wall until they are actually composited, encoded and muxed (`finalize()` forces completion); that is the metric the harness now computes. The product owner caught this from the numbers alone.

The same artifact produced a first, larger encoder-pipelining "gain" (+205 %) that disappeared under the corrected throughput metric.

### Average fps is not cruise fps

The first frames of a 4-second export cost 358/113/28/350 ms — 10.3 ms/frame of drag, and the mean lands 26 % under the real rate. **Cruise = median of the last three quarters.**

### The instruments cost 17 %

`onSubmittedWorkDone()` per frame is a fence that forbids decode/composite/encode from overlapping; `mapAsync()` for the GPU timestamps is a sync per frame. Both are switchable, and the harness measures itself: instrumented 35.5 fps vs clean 42.8. The phase breakdown attributes; it does not price.

### Spread thresholds

- Same-arm spread above **10 %** declares the run VOID. The reference machine has voided runs at 31 % spread (B.1) and 35 % spread (naive POC arm) for real reasons; the run is still reported when the *ratio* survives the noise.
- A single 0 % spread is a warning sign, not reassurance. The 11.9 fps run above reported 0 % spread over two samples and did not survive 40 minutes later (22.2 fps).

### Bench-methodology traps

- `--effects` is per-session, not per-arm. Two effects A/B'd across two sessions is a cross-session comparison — the mistake this bench exists to prevent. Effects are now per-arm (`addEffects`), so an effect is A/B'd inside ONE interleaved run.
- The `zoom` effect injected `depth: "medium"`; `ZOOM_DEPTH_SCALES` keys on 1–6, so the lookup returned `undefined` and **the zoom never ran** — every previous zoom arm reported a clean number for an effect that did nothing. The injected region is now parsed through `zoomRegionSchema` — the pipeline's own contract.
- Saved projects carry no appearance at all (`shadowIntensity` defaults to 0), so whole effects never execute; "fixing" the shadow on a default project measures exactly zero. The `zoom` effect matters beyond its own cost: it is the only effect that changes geometry per frame, so it is what invalidates a geometry-keyed cache. **A parity test without it passes with a broken cache key**, because nothing ever asks the cache to invalidate.
- `app.getGPUFeatureStatus()` from a windowless script reports everything `disabled_software`. Probe with a real window.
- Piping via `cat` under Git Bash caps at ~70 MB/s — MSYS emulation, not Windows.
- `new VideoFrame(canvas)` is lazy. Timing the constructor measures nothing.
- `-encoders` lists what was compiled in, not what the machine can run. A portable build lists nvenc/qsv/amf everywhere; on this AMD laptop nvenc dies with "Cannot load nvcuda.dll". A one-frame smoke encode is the only way to settle it — and the unit tests passed *because the fixtures encoded the same wrong assumption as the code*.
- Electron cannot transfer an ArrayBuffer renderer→main. The transfer list takes `MessagePort[]`; transferring a buffer silently drops the whole message ([electron#34905](https://github.com/electron/electron/issues/34905)) — it works renderer→renderer.
- `Buffer.from(typedArray)` copies. Wrapping (`Buffer.from(buf.buffer, byteOffset, byteLength)`) measured +31 %.
- A stale `dist-electron` bundle runs the *previous* main process against the new renderer. It read as "export IPC not registered" once and as "the bench flag does nothing" once. The bench now refuses to run against one.
- A second instance of the same build quits silently: the lock keys on the `userData` path, so another dev build already running makes a launch exit 0 and report nothing. The installed app (`openscreen.exe`) resolves a different `userData` path and does not conflict.

## Rejected routes

### Capping the macOS decoder's thread count

**What it was.** After the export moved to the software H.264 decoder it runs with `thread_count = 0`, which in libavcodec means *automatic* — the decoder picks, from the CPU count and its own threading model, and the number it actually chose was never read back here. The export's CPU-seconds went 8.4 → 29.8. Since the walk is bound by the encoder and the decoder has seconds of slack, capping its threads looked like free CPU. **What the measurement said.** It is not free and it does not return CPU. Public bundle, S4, three cycles with a floor inside each, closing drift 0.9979, output identical across variants:

| decode threads | cost | CPU s |
|---|---:|---:|
| **auto (default)** | **1.044×** | 30.3 |
| 2 | 1.056× | 29.2 |
| 1 | **1.775×** | 27.4 |

**One thread costs +70 % of wall clock to return 9.6 % of CPU** — it throws away nearly the whole decode gain, landing back near the 2.002× the shipped build measures. The premise was wrong about the size of the effect, not its sign: CPU-seconds do fall, by 30.3 → 27.4, but nothing like proportionally, because decoding N frames costs roughly the same total work however many threads share it. Threads mostly redistribute that work rather than reduce it, and the ~10 % that does disappear is plausibly the thread pool's own overhead — which was not isolated, so treat the mechanism behind that last 10 % as unexplained rather than established. The profile shows the mechanism cleanly — at one thread `decode.screen` goes 1.05 s → 6.17 s while `enc.send_frame` goes 7.61 s → 2.16 s, the decoder eating the slack the encoder-bound pipeline left it, until the slack runs out. **One-line reason not to re-propose:** threads do not buy CPU-seconds back, and by the time the cap is low enough to matter it has already cost the export more than the optimisation gained.

### A dedicated encode thread on macOS

**What it was.** After the decode change above, the macOS export profile was two waits and almost nothing else: `enc.send_frame` 7.658 s (40.6 %, the CPU waiting on VideoToolbox) and `gpu.wait` 7.501 s (39.8 %, the CPU waiting on Metal). Two different engines, one serial loop. Put the encoder on its own thread — bounded queue, backpressure, error propagation, `av_frame_free` on the consumer side — and the two waits overlap. It is also the move that was worth −30 % on the Linux path. **What the measurement said.** **+0.2 %.** Three cycles, an ffmpeg floor inside each, closing drift 1.0003, machine 84–85 % idle: serial 23 039 ms / 1.308× floor, threaded 22 995 ms / 1.305×. Output byte-identical either way. A probe on the producer's blocking says exactly why: blocking on a full queue measured **7.631 s** where blocking inside `avcodec_send_frame` had measured **7.658 s** — 0.4 % apart. The thread **moved** the wait, it did not remove it. The export is bound by VideoToolbox's encode throughput, not by CPU serialisation: the main thread's own work is 9.64 s across 3600 frames (2.68 ms/frame, enough to feed 373 fps) against an encoder that absorbs about 191. **One-line reason not to re-propose:** the encoder is the constraint and no scheduling changes that; it could pay on an M-series Pro/Max/Ultra with more encode blocks, but that is a hypothesis and shipping unmeasured concurrency on it is the mistake this record exists to prevent.

### `h264_videotoolbox` speed knobs

**What it was.** `VideoEncoder::try_open` sets `bit_rate` and nothing else — no profile, no `realtime`, no `prio_speed`, no `max_ref_frames`. Since the export turns out to be encoder-bound, the obvious question is whether the encoder is simply configured slowly. **What the measurement said.** It is not. Same machine and content (the composited 1080p60 3600-frame render itself), 8 Mbps, `-f null` so muxing is out of it: default **17 659 ms / 203.9 fps**; `-prio_speed 1` 17 627 ms / 204.2 fps; `-profile:v high` 17 633 ms / 204.2 fps; `-realtime 1` **18 498 ms / 194.6 fps**; both together 18 500 ms. `prio_speed` and an explicit profile are inside the noise, and **`realtime` is 5 % slower** — it is a latency hint ("encode in real time *if not faster*"), not a throughput one, and it has no business on an export path. **One-line reason not to re-propose:** there is no free throughput in the option surface; the remaining levers (bitrate, `constant_bit_rate`, `spatial_aq`, `max_ref_frames`) all change the picture, so comparing them needs a quality methodology rather than the byte-equality check used here.

### Rust + wgpu native POC (`poc-native/`)

**What it was.** `poc-native/` — Rust, wgpu (Vulkan on the reference AMD iGPU), the AMD hardware encoder via ffmpeg `h264_amf`. No browser, no WebCodecs. **What the measurement said.** The compositor is portable, proven: wgpu runs `composite.wgsl` **unchanged** — the only edits are the two the web platform forces and native lacks (`texture_external` → `texture_2d`, `textureSampleBaseClampToEdge` → `textureSampleLevel`); the native frame at t=0.5 s is pixel-identical to the web POC. Encoder ceilings measured (ffmpeg, `-benchmark`): `h264_amf` with CPU-decoded frames ~180 fps; `d3d11va` decode → `h264_amf`, frames stay on GPU **256 fps** — the hardware encoder is not the wall. The naive Vulkan pipeline measured 31 fps end-to-end (decoded via wgpu, composite in WGSL, encode `h264_amf`), but the cause was measured before it was concluded: with encode pipe 31.2 fps vs without 31.7 fps, the encoder isn't the wall; the decode pipe alone (ffmpeg → /dev/null, 180 frames) is **30 fps**, 3.9 s of system time — 8 MB/frame × 180 = 1.4 GB of *uncompressed* pixels shoved between subprocesses. The wall is the subprocess raw-RGBA pipes, an artifact of reaching ffmpeg as a child process, not the descent, not the compositor (1.9 ms), not the encoder (256 fps). The CPU path was pushed to its ceiling and loses by construction: subprocess pipes 31 fps, in-process CPU decode synchronous 25 fps, in-process CPU decode threaded (overlapped) no encode 61 fps, threaded decode + composite + `h264_amf` ~48 fps, threaded no-readback no encode 68 fps — against WebCodecs 79 fps and `d3d11va` → `h264_amf` all on GPU 256 fps. Threading the decode was the real lever (25 → 61): the subprocess version's advantage was never "pipes", it was parallel decode. The CPU path plateaus UNDER the browser, and the reason is pinned by the no-readback probe: the descent (GPU→CPU) is only ~10 % (61 → 68); the wall is **CPU↔GPU transport** — 9 MB uploaded per frame on input, 8 MB read back on output, plus CPU swscale at both ends (YUV→RGBA decode, RGBA→NV12 encode). The browser pays none of this: WebCodecs decodes into GPU-backed `VideoFrame`s that `importExternalTexture` wraps with no CPU copy. **The Vulkan route is blocked on the driver:** `VK_KHR_video_maintenance1` is required and the AMD iGPU's driver (24.10.38) predates it. `crates/compositor/` delivers the same GPU-resident principle on the shipped driver and is the retained native fast path. **One-line reason not to re-propose:** portability is proven but the GPU-resident native ceiling requires a path the AMD driver doesn't expose; the same goal is reached on D3D11.

### Tauri / a separate native core

**What it was.** OpenScreen, but on Tauri, with the compositor in a Rust core. **What the measurement said.** It is not Node vs Rust, and not Electron vs Tauri. Neither the language nor the shell forces the descent — **the browser engine does.** The compositor is Pixi/WebGL/Canvas2D inside Chromium's renderer, and Chromium exposes its GPU textures to nobody. Tauri's webview on Windows is Chromium (WebView2): composite in the webview under Tauri and you pay the identical descent. Zero descent requires the compositor to stop being a web canvas and become the project's own GPU code, owning the same device as the encoder. That is reachable **from Electron too** — an N-API addon, or a native sidecar. **The shell is a consequence, not a cause**; it earns its place on bundle size and memory, never on this measurement. What would actually force the shell question is the preview: once the compositor is native, the preview must come from it too, or the product ships two compositors and loses the parity that is its entire value. Hardware findings (measured 2026-07-17, bundled ffmpeg, reference laptop): GPU decode → GPU encode, no descent, no compositing = 234 fps; Vulkan is a dead end for the encoder here (the driver exposes `video_decode_queue` only, no encode queue; AMF refuses to initialise from a Vulkan device — *"not supported"*, explicitly); `scale_d3d11` fails to create its texture (`80070057`) on every format tried; d3d11 → OpenCL `hwmap` fails on NV12's UV plane. So **the ffmpeg CLI cannot express GPU-composite → GPU-encode on this hardware** — a limit of its filter plumbing, not of the GPU. **One-line reason not to re-propose:** the engine forces the descent, not the shell; the same engine runs under Tauri.

### Native ffmpeg encode driven from the renderer

**What it was.** M2 above: composite in the Chromium renderer, copy pixels to CPU, IPC to the main process, pipe into a bundled LGPL ffmpeg with the AMD hardware encoder. **What the measurement said.** **2.1× SLOWER end-to-end** (38.5 s → 80.8 s, spread 3–4 %). ffmpeg itself consumed frames faster than WebCodecs (`encodeWait` −29 %, `flush` −94 %) — but WebCodecs encodes straight off the GPU texture and never brings a frame to the CPU. The M3 ceiling arm bounds the related "sandbox: false, direct pipe" variant: with the crossing at exactly zero (frames descended then discarded: no IPC, no ffmpeg, no muxer) the pipeline still lost, **while WebCodecs was also writing the file**. It does not even remove the crossing — it swaps a structured clone (~390 MB/s) for a pipe write (~500 MB/s), ~1.2× on one leg, bought by giving up the sandbox that guards demux/decode of untrusted media. Phase-4 GPU BGRA→NV12 packing cannot rescue either: the descent measured 6.7 ms fixed + 3.9 ms/MB (257 MB/s marginal — a sync, not a copy), so NV12 halves it and still lands at parity at best. Worker + OffscreenCanvas buys UI responsiveness, not speed; the main thread was never the throughput limit. A previous attempt to keep the composited texture on the GPU side (`a31cf49` → reverted `e6cbb45`) was implemented, measured, reverted: it moved the work, left the synchronisation where it was. **One-line reason not to re-propose:** WebCodecs encodes straight off the GPU texture and never brings a frame to the CPU; adding a descent to a wall that was already there.

### Encoder pipelining

**What it was.** Keep the encoder queue full (queue depth ≥ 2) so the compositor and the encoder overlap, rather than awaiting each frame. **What the measurement said.** C.3 (2026-07-17, reference iGPU, corrected throughput metric, interleaved A/B, spread 7–11 %, so real): encoder queue depth 4 (buffered / pipelined) **49 fps**; encoder queue depth 1 (serialised, await each frame) **79 fps**. **Pipelining is 38 % SLOWER here, not faster.** The likely cause is that an integrated GPU shares one memory bus between the WebGPU compositor and the fixed-function H.264 encoder: overlapping them makes them contend for bandwidth, where serialising lets each have it in full per turn. A first, larger "gain" from pipelining — +205 % — was the empty-loop artifact (see [Measurement hazards](#measurement-hazards)), not real. The native twin on the D3D11 path confirms: 3d 84 % + codec 61 % = 145 % over the same window, so the GPU already pipelines the stages across frames on its own; a no-op SRV-cache trial that reduced CPU overhead moved neither bound. **One-line reason not to re-propose:** a loss on the target integrated GPU; default is serialise on iGPU, keep the pipeline path behind a `queueDepth` override for discrete-GPU machines (a discrete-GPU run is owed — see [Known gaps](#known-gaps)).

### Software VP9

**What it was.** `libvpx-vp9` software encode as a fallback for the absence of a hardware VP9 encoder. **What the measurement said.** Correct output, no hardware VP9 encoder on the target reference machine (the AMD iGPU ships `h264_amf` and HEVC encode, not VP9). It is the only VP9 path available on this hardware, but it is far too slow for either preview or export — the gap to the hardware H.264 path the product actually uses is several orders of magnitude, and no in-house benchmark number survives the question of what it would buy. **One-line reason not to re-propose:** with no hardware VP9 to fall back on, software VP9 cannot reach the frame rate the product requires.

### Native GIF export — initial bench (slice 1, 2026-07-28)

> **The path chosen.** Hand-rolled pure-Rust GIF89a writer in
> [`crates/compositor/src/gif_export.rs`](../../crates/compositor/src/gif_export.rs):
> header + Graphics Control Extension + Image Descriptor + LZW
> (GIF's `palette`-as-codes-0..255-with-256-clear-257-EOI variant,
> LSB-first code packing) + trailer, hand-rolled. Palette via
> median-cut on the frame's colour histogram (the standard Heckbert
> algorithm, count-weighted split at the median of the longest-axis
> channel). No new crate deps, no swscale round-trip, no GPL
> pull-ins. The rejected alternatives were the ffmpeg
> `palettegen` + `paletteuse` filter graph — the compositor's ffmpeg
> bindings are `avformat` / `avcodec` / `avutil` / `swscale` /
> `swresample` only, **no `libavfilter`**
> ([`crates/compositor/Cargo.toml`](../../crates/compositor/Cargo.toml), [`crates/compositor/build.rs`](../../crates/compositor/build.rs)),
> so `palettegen` / `paletteuse` are not buildable — and ffmpeg's
> `gif` muxer / codec, which expects pre-quantized `PAL8` frames
> and refuses to do the quantize step itself. The "ffmpeg GIF
> muxer" route was a write-our-own-palette-and-LZW path either
> way, and the CPU readback (the dominant per-frame cost) lands
> us on CPU regardless. Writing it in pure Rust skips a swscale
> round-trip and keeps the readback / quantize / LZW layers
> auditable in one file. See [`crates/compositor/src/gif_export.rs`](../../crates/compositor/src/gif_export.rs) for
> the implementation, [`crates/poc-d3d/src/bench.rs`](../../crates/poc-d3d/src/bench.rs) for the bench.

The slice-1 bench lives at `--cfg GIF` on the existing
`crates/poc-d3d/src/bench.rs` (the same C0..C8 harness, just a separate
mode). It drives `compositor::export_gif` end-to-end on the fixture
(`fixture/screen.mp4` + `fixture/webcam.mp4` + `fixture/screen.cursor.json`,
360 frames at 60 fps = 6 s source), defaulting to 854×480 / 12 fps /
infinite loop / Floyd-Steinberg dithering (the app's default), and reports
wall time, frame count, FPS, file size, ms/frame, and spread across
`--repeat` runs.

```bash
# from crates/
x.bat run --release -- --cfg GIF --repeat 3 --out out/
# optional overrides: --gif-width 1920 --gif-height 1080 --gif-fps 24 --gif-dither 0
```

Per the brief: "**the readback is the dominant per-frame cost**." That
claim is the one the bench is built to verify. The wall-time recorded
in slice 1 is the first number; a 5× regression vs. the renderer-side
`gif.js` would block the swap (the user already chose the Rust path,
but a 5× regression isn't a win). The follow-up slice will run the
same harness against `gif.js` to settle that ratio.

**Reading the result.** Compare two numbers:
- the C0 row of the C0..C8 bench (encode alone, no descent) — the
  GPU-residency ceiling on this machine for the same source;
- the `wall_s_best` row of the GIF bench — what the native GIF path
  actually delivers, including the readback + median-cut + LZW.

The gap between them is the cost the readback + palette add on top of
the composite. If the GIF wall is within ~2× the C0 wall, the path is
viable; if it's >5×, the swap is rejected on the bench signal. The
ratio is what this section claims — the absolute number will land when
the bench runs on the reference machine.

> **Measured since:** the readback is not the dominant cost, the
> nearest-colour mapping was. See [The GIF export path](#the-gif-export-path--2026-10-07).

## Known gaps

- **The split shaders were measured on one AMD iGPU under Windows and on the M1, and no register counts were read on either.** On the Ryzen 5 7520U under Windows, the split, the static-background cache and the scissored trail together took the export from 4.78× to 1.71× its floor, level with 1.11.0-rc.1's 1.72×. The benchmark's scoring exports were byte-identical, and so were the model and frame variants; only the blurred-background variants differed, invisibly ([the Windows A/B](#the-same-fix-on-windows--2026-10-03)). On the Mac mini M1 they took it from 1.134× to 1.066× its floor, pixels within 1/255 apart from model silhouettes ([the Metal A/B](#the-same-fixes-on-metal-mac-mini-m1-2026-10-03)). Still owed: an Intel iGPU under Windows, fxc's register counts (Radeon GPU Analyzer, `ps_main` against `ps_main_models`), and the Apple GPU's register allocation. [The Linux section](#the-linux-export-path--2026-10-02) has the method: register counts first, then the export.
- **macOS export startup can cost 4 s, and nobody has reproduced it on demand.** Measured repeatedly at 4208–4502 ms between the CLI's `started` event and the first composed frame — 18 % of a 60 s export, 71 % of a 5 s one — then gone, on the same shipped binary, hours later (481 ms). It is not the compositor (init is 2.4 ms, runtime MSL compilation included), not the `<video>` metadata probes (13 ms and 6 ms), not the CLI prologue (24 ms total), and not the renderer entry point (measured at −0.1 %). It correlates with memory pressure on an 8 GiB machine — `387M unused / 2613M compressor` while it reproduced, `564M unused / 1837M compressor` after — which would fit faulting ~1.8 MB of module chunks out of a 274 MB `app.asar` while the compressor thrashes: seconds of wall clock, no CPU in either process, cost independent of the media. Untested. Recreating the pressure deliberately and watching it return is what would settle it, and then whether asar size is the lever.
- **10-bit and HEVC decode on macOS are unmeasured.** The export's decode predicate is `codec_id == H264 && format == YUV420P`, so both keep VideoToolbox untested. HEVC is the case most likely to invert the result, since its software decoder is materially more expensive. 10-bit needs work beyond the predicate first: `mac_frames::CpuFrames` converts to 8-bit NV12, so routing 10-bit through the software path would silently truncate — the predicate is currently what prevents that.
- **The macOS preview's decode backend has never been measured.** `DecodeIntent` splits preview from export precisely so the preview could keep the old arbitration; the export won on throughput, but the preview scrubs, where seek latency after `avcodec_flush_buffers` may matter more, and it shares the machine with the editor UI. Changing it without measuring it would be the same mistake the export change corrects.
- **The energy cost of software decode on macOS is unmeasured, and the CPU figure is not a proxy for it.** The export burns 3.5× the **CPU-seconds** it used to (8.4 → 29.8 s), and that is the only thing measured. It does not follow that energy moved by the same factor: on an M-series the P and E cores draw very differently, clock is not fixed, and a shorter run at higher occupancy can spend less total energy than a longer one — racing to idle. Nor is the jump waste: VideoToolbox does the same decoding in a fixed-function block that CPU accounting never sees, so the work did not grow, it moved somewhere visible and got 12× faster on the way. Capping the decoder's threads does **not** recover it (see Rejected routes); what it would buy is lower peak core occupancy — how unusable the machine feels during an export — which is a different question and also unmeasured. `powermetrics` would answer the energy half and needs sudo.
- **The C0→C8 table rests on one run, on one machine.** [Recorded above](#one-admissible-run--2026-07-27) and admissible on its own gate, but a single sweep: the C5–C7 plateau is the part most likely to move under a second run, since the layers it prices are individually smaller than the machine's own noise. A repeat on a cool machine — and on the discrete-GPU box that is [owed anyway](#known-gaps) — would settle whether those three are genuinely free or merely under the floor.
- **The fixture media is not versioned, and its cursor track has no provenance entry.** `crates/fixture/fixture.json` documents the exact `-c copy` cuts for `screen.mp4` and `webcam.mp4` (which is what made the run above reproducible), but says nothing about `screen.cursor.json`, which C7 needs. It happens to be the raw, uncut `.cursor.json` beside the origin recording — the loader windows it itself at `offset 100_000 ms, 6 s` ([`bench.rs:70`](../../crates/poc-d3d/src/bench.rs)), matching the manifest's `cut_offset_s: 100`. That is recoverable by reading the code, not by reading the manifest; the manifest should carry it.
- **One bench fixture is still corrupt, from a bug since fixed.** Two concurrent saves used to be able to interleave and truncate a project file, which destroyed at least two real ones (a valid JSON prefix followed by the tail of a longer version). `proj_de6ffaaa` (`os_parity`) is still in that state — 4006 bytes, 3485 of them valid JSON — with a byte-exact backup beside it (`*.corrupt-backup-20260716`); recovery is mechanical (truncate to the 3485-byte prefix). The bug itself is gone: `DocumentService` now serialises saves through a per-project write queue and writes atomically (unique temp file → `fsync` → rename), which is why Gate G0 was run on `proj_5b3ac6bc` instead. The reference project for M1–M4 is `proj_a7468696`.
- **A discrete-GPU and Intel QSV run is owed** (G3). Every number in this record is from a single iGPU laptop. A hybrid-GPU laptop (Intel iGPU + NVIDIA dGPU; AMD APU + AMD dGPU) is the case that must be measured and adapter-pinned before any native number is trusted there: if decode, composite and encode land on **different** adapters, the single-device zero-copy assumption breaks and a cross-adapter copy through system RAM / PCIe is forced — a descent in disguise, reintroducing exactly the wall this architecture removes.
- **Shadow-on-GPU spike.** Reimplement the exact 3-pass cascade (the SVG `feGaussianBlur` for the project's radii) in a shader, pixel-diffed against the Canvas2D output. Falsifiable: if the GPU and Canvas2D outputs do not match, the claim is wrong. Skia's real path may not follow the spec's letter. The product call (2026-07-17) that a moving camera is the norm is what makes this the remaining lever on heavy timelines.
- **Software VP9 under any target hardware is not measured** — it is recorded as a refuted route, not as a benchmarked number.
- **The "moving camera is the norm" product call** is the product owner's standing answer, not a measurement. The L7 row's 0.8 % / 54.1 % cache-miss split is the bench's answer; the user's call is what determines what fraction of a typical timeline exercises the moving-camera path. The decision the call enables — the unified GPU-resident compositor — is recorded in [../architecture/decisions.md](../architecture/decisions.md).
- **The "average fps vs cruise fps" correction** lives in the harness, not in the bench UI: cruise = median of the last three quarters. The same metric is reported everywhere.
