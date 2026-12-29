# RavenScrap — Premiere-Style Video Motion Studio Specification

> **Status**: Validated Design Specification (Ready for Phased Implementation)  
> **Scope**: Local-first, browser-based Premiere Pro–style Video & Motion Studio integrated directly into RavenScrap with seamless Photo ↔ Video layer sharing, full-craft video clips, multi-track audio, animated masks & color keyframes, independent Video aspect ratios, and deterministic offline `MP4` / `WebM` export.  
> **Companion Specs**: [`docs/DESIGN_SPEC.md`](./DESIGN_SPEC.md), [`docs/TOOL_MERGE_SPEC.md`](./TOOL_MERGE_SPEC.md)

---

## 1. Understanding Summary

- **What is being built**: A second studio workspace tab (`[ Photo Studio | Video Motion ]`) inside RavenScrap operating on the **same unified `ProjectDocument`**. Users can animate every torn-paper photo scrap, import video clips as **full craft layers** (rippable, maskable, edge-styled, color-gradable), edit multi-track audio with waveforms, choreograph motion/masks/color with Premiere-style Effect Controls and a Bezier Speed Graph, and export frame-accurate `MP4` / `WebM` videos 100% locally in the browser.
- **Why it exists**: Turns RavenScrap's tactile torn-paper collage & Lightroom Develop suite into an editorial mixed-media motion studio (animated paper-cutout reels, kinetic zines, live-video paper rips, music-synced collage edits) with zero manual layer export between photo and video tools.
- **Key Architectural Constraints**:
  - **100% Client-Side & GitHub Pages Compatible**: Zero servers, zero API keys, zero `ffmpeg.wasm` / `SharedArrayBuffer` (`COOP`/`COEP` header) dependencies.
  - **Single Craft Truth + Independent Mode Control**: Cutting, ripping, masking, craft edge styles, and Lightroom Develop settings stay live across Photo and Video tabs, while transforms, visibility, and output aspect ratios can be controlled independently per mode.
  - **Locked 60 FPS Preview & Deterministic Offline Export**: Scale-bucket pinning, cached video edge `Path2D`/fiber rims, A/B GPU pre-buffered mask & develop compositing, and WebCodecs offline frame encoding.
- **Explicit Non-Goals (v1)**:
  - No Nested Sequences / Pre-Comps or animated Text/Title layers (deferred to v2).
  - No DAW audio effects (parametric EQ, compressor, live mic voiceover recording, beat auto-detection — deferred to v2).
  - No full 50-slider WebGL2 port of `developKernel` in v1 (handled cleanly via GPU core color channels + `Develop Mix 0–100%`; full WebGL2 shader port deferred to v2 if ever needed).

---

## 2. Validated Decision Log

| # | Area | Locked Decision | Alternatives Considered | Rationale |
|---|---|---|---|---|
| **1** | **Tool Dock Integration** | Option A: 4-slot merged dock (`Select`, `Cut ▾`, `Mask ▾`, `Pan`) + inline sub-tool HUD, usable in both Photo & Video tabs | Pure flyout only; hide Cut tools in Video tab | Saves 46% dock width and lets users rip/mask photos & playing video clips right inside Video Mode. |
| **2** | **Imported Video Clips** | **Full craft layers** (polygon cutouts, recursive ripping, all 6 craft edge styles, masking, motion keyframes, GPU preview color) | Rectangular-only video layers; Hybrid (no ripping/edges) | Existing `EdgeStylePlugin.renderFragment` already accepts `CanvasImageSource` (`HTMLVideoElement` / `VideoFrame`), enabling signature live-video tearing. |
| **3** | **Animated Masks & Color/Develop** | **GPU-fast v1**: full Mask Transforms (`X, Y, Scale, Rotation, Opacity` for Layer & Adjustment masks) + core GPU color channels (`Exposure, Contrast, Saturation, Temperature, Blur`) + **`Develop Mix 0–100%`** | Full WebGL2 Develop shader port in v1; static-only color in v1 | Reuses existing `LiveBrushPreviewSession` A/B GPU compositing for locked 60 fps with minimal v1 risk. |
| **4** | **Timeline Track Model** | **Premiere multi-clip tracks (`V1, V2, V3…` + `A1, A2…`)**; Photo layers auto-stack on separate tracks; Razor Split keeps sequential cuts on the same track backed by independent craft `FragmentLayer`s | Strict After Effects 1-layer-per-track | Clean Premiere montage ergonomics while keeping every split piece independently rippable, maskable, and gradable. |
| **5** | **Photo Tab Layer Display** | **Always show all visual layers in Photo Mode** (ignore clip `In`/`Out` times); video layers render their poster / current playhead frame in Photo Mode | Playhead-filtered Photo Mode; Frame-0-only Photo Mode | Nothing ever "vanishes" in Photo Mode; every visual scrap or video clip remains directly editable. |
| **6** | **Photo ↔ Video Sync & Independence** | **Linked-until-edited transforms + independent per-mode visibility**: shared craft content; new layers start position-synced centered in Video Frame, then detach to independent `videoTransform` on first Video edit/keyframe (with 1-click `Sync from Photo` / `Push to Photo`); `◆ Animated` badge in Photo Mode (Option B) | Always independent from creation; strict single shared transform | Lets users work seamlessly across both tabs OR independently adjust Photo vs. Video framing without ruining either layout. |
| **7** | **Audio Scope (v1)** | **Core Premiere Audio**: multi-track `A1/A2…`, canvas waveforms, auto-linked video audio + 1-click **Unlink**, clip Trim & Razor Split, track Mute/Solo, keyframeable volume rubberband + drag Fade In/Out handles, mixed `AAC`/`Opus` in export | Pro Audio Suite (EQ/mic/beat detect); single background track only | Full music/dialogue sync workflow without DAW complexity bloat. |
| **8** | **Large Media Storage** | **Smart Local Storage**: IndexedDB blob storage with quota readout + `Clean Unused Media`; `.ravenscrap.zip` uses zero-compression `STORE` for video/audio + choice between **Full Self-Contained Bundle** vs. **Lightweight Relink Project** (Premiere-style) for large media | Always DEFLATE everything into `.zip`; session-only external links | Avoids browser RAM crashes on hundreds of MB of compressed video while preserving offline portability. |
| **9** | **Premiere Timeline Features (v1)** | Slip/Trim, Razor Split (`Cmd/Ctrl+K`), Snap Magnet, Ripple Delete, Clip Speed (`0.25x–4x` + Reverse), Cross-Dissolve / Dip-to-Black transitions, Timeline Markers, Keyframe Bezier Speed Graph, 1-click Collage Motion Presets (`Drop-In`, `Peel`, `Torn Pop`, `Stop-Motion Paper Flutter`) | Essential motion only (no speed/transitions); Full Premiere + Nested Sequences + Text | Delivers authentic Premiere editing & signature paper-collage motion in a shippable v1 scope. |
| **10** | **Aspect Ratio & Export** | **Independent Video Aspect Ratio & Resolution** (`16:9`, `9:16`, `1:1`, `4:5`, up to 4K; dimmed off-frame pasteboard) + FPS (`12`, `24`, `30`, `60`) + deterministic offline WebCodecs export to **`MP4` (H.264 + AAC)** and **`WebM` (VP9 + Opus)** | Shared Photo/Video canvas aspect only; MP4-only export | One photo collage can drive vertical Reels, widescreen edits, or square loops with stutter-free local export. |

---

## 3. Unified Document & Timeline Data Schema (`schemaVersion: 2`)

Backward-compatible with existing `schemaVersion: 1` documents via an automatic lossless `v1 → v2` hydrator (every existing photo project automatically initializes a default `timeline` containing all its layers stacked on `V1..Vn` spanning `[0, durationTicks]`).

```ts
export const TICKS_PER_SECOND = 600; // lcm(12, 24, 25, 30, 50, 60)

export type MediaKind = 'image' | 'video' | 'audio' | 'mask';

export interface MediaAssetMeta {
  id: string;
  name: string;
  kind: MediaKind;
  mimeType: string;
  width: number;            // 0 for pure audio
  height: number;           // 0 for pure audio
  hash: string;             // SHA-256 content hash
  isMaskAsset?: boolean;
  durationTicks?: number;   // video & audio natural duration
  fps?: number;             // video source fps
  hasAudio?: boolean;       // video container includes audio stream
  sampleRate?: number;      // e.g., 48000
  channels?: number;        // 1 or 2
  waveformPeaks?: number[]; // compact normalized peak array for instant timeline drawing
  byteSize?: number;        // for IndexedDB quota dashboard
  storageMode?: 'indexeddb' | 'external-relink';
}

// FragmentLayer additions (all existing fields preserved verbatim)
export interface FragmentLayer {
  id: string;
  name: string;
  assetId: string;
  mediaKind?: 'image' | 'video'; // defaults to 'image'
  visible: boolean;              // Photo Mode visibility
  visibleInVideo?: boolean;      // Independent Video Mode visibility (default true)
  locked: boolean;
  mask: PolygonWithHoles;
  transform: Transform2D;        // Photo Mode pose
  edgeStyle: EdgeStyleConfig;
  appearance: LayerAppearance;
  layerMask?: LayerMaskConfig;
  adjustmentMasks?: AdjustmentMaskLayer[];
}

export type MaskAnimatableChannel =
  | 'maskX' | 'maskY' | 'maskScaleX' | 'maskScaleY' | 'maskRotation' | 'maskOpacity';

export type VideoAnimatableChannel =
  | 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation' | 'anchorX' | 'anchorY'
  | 'opacity' | 'shadowBlur' | 'shadowLift'
  | 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'blur'
  | 'developMix' // 0..1 smooth GPU blend between base image & full Lightroom Develop
  | MaskAnimatableChannel;

export type AudioAnimatableChannel = 'volume'; // 0..2 linear gain

export interface Keyframe {
  id: string;
  tick: number; // integer tick on TICKS_PER_SECOND (600) grid
  value: number;
  easing: 'linear' | 'hold' | 'cubic-bezier';
  bezier?: [number, number, number, number]; // [x1, y1, x2, y2], x1 & x2 in [0, 1]
}

export interface ClipTransition {
  kind: 'cross-dissolve' | 'dip-to-black';
  durationTicks: number;
}

export interface VideoClip {
  id: string;
  trackId: string;
  layerId: string;                 // 1:1 link to FragmentLayer (photo or video craft layer)
  inTick: number;                  // sequence start tick
  outTick: number;                 // sequence end tick
  sourceInTick: number;            // media trim start (0 for static photos)
  speed: number;                   // [0.25..4.0] or [-4.0..-0.25] for reverse
  linkedAudioClipId?: string;
  syncTransformWithPhoto: boolean; // true until moved/keyframed in Video Mode
  videoTransform?: Transform2D;    // independent Video Mode pose in Video frame coords
  keyframes: Partial<Record<VideoAnimatableChannel, Keyframe[]>>;
  adjustmentMaskKeyframes?: Record<string, Partial<Record<MaskAnimatableChannel, Keyframe[]>>>;
  stopMotionFps?: number;          // optional posterize-time (e.g., 6, 8, or 12 fps)
  transitionIn?: ClipTransition;
  transitionOut?: ClipTransition;
}

export interface AudioClip {
  id: string;
  trackId: string;
  assetId: string;
  name: string;
  inTick: number;
  outTick: number;
  sourceInTick: number;
  speed: number;
  linkedVideoClipId?: string;
  gain: number;                    // base volume (0..2)
  fadeInTicks: number;
  fadeOutTicks: number;
  keyframes: Partial<Record<AudioAnimatableChannel, Keyframe[]>>;
}

export interface TimelineTrack {
  id: string;
  kind: 'video' | 'audio';
  name: string;                    // V1, V2, ... / A1, A2, ...
  muted: boolean;
  solo: boolean;
  locked: boolean;
  visible: boolean;                // video track visibility
}

export interface TimelineMarker {
  id: string;
  tick: number;
  label: string;
  color: string;
}

export interface TimelineDocument {
  width: number;                   // independent even integer width (e.g., 1080 or 1920)
  height: number;                  // independent even integer height (e.g., 1920 or 1080)
  fps: 12 | 24 | 25 | 30 | 60;
  durationTicks: number;
  tracks: TimelineTrack[];
  videoClips: VideoClip[];
  audioClips: AudioClip[];
  markers: TimelineMarker[];
}

export interface ProjectDocument {
  schemaVersion: 1 | 2;
  id: string;
  name: string;
  updatedAt: number;
  canvas: CanvasConfig;            // Photo Artboard config
  assets: Record<string, MediaAssetMeta>;
  layers: FragmentLayer[];         // Ordered bottom-to-top
  timeline?: TimelineDocument;     // Present in v2; auto-hydrated on load for v1 projects
}
```

---

## 4. Architecture & Module Layout

Strictly preserves RavenScrap's unidirectional 4-layer dependency rule (`ui → engine → plugins → core`):

```text
src/
├── core/
│   ├── document/
│   │   ├── types.ts                 # v2 ProjectDocument, MediaAssetMeta, TimelineDocument
│   │   └── migrations.ts            # Lossless v1 -> v2 project hydration
│   ├── commands/
│   │   └── timelineCommands.ts      # Reversible Undo/Redo commands with gesture coalescing
│   └── timeline/                    # Pure TypeScript (zero DOM/React), 100% Vitest-covered
│       ├── timebase.ts              # 600 ticks/sec math, timecode, speed/reverse mapping
│       ├── keyframes.ts             # Cubic Bezier Newton-Raphson solver, Linear/Hold interpolation
│       ├── evaluator.ts             # evaluateVideoFrameAtTick(doc, tick) + Photo<->Video transform bijection
│       ├── trackOps.ts              # Slip, Trim, Razor Split, Ripple Delete, Snap, Link/Unlink
│       └── motionPresets.ts         # Keyframe generators: Drop-In, Peel, Torn Pop, Stop-Motion Paper Flutter
├── engine/
│   ├── media/
│   │   ├── videoDecoderRuntime.ts   # HTMLVideoElement playback pool + WebCodecs VideoDecoder (reverse/export)
│   │   └── audioEngine.ts           # Web Audio live scheduler + waveform peak extractor + OfflineAudioContext mixdown
│   ├── renderer/
│   │   ├── compositor.ts            # Video Frame matte/pasteboard, Motion Path overlay, Transitions
│   │   ├── fragmentCache.ts         # Playback scale-bucket pinning, cached Video Edge Path2D/Rim, A/B GPU DevelopMix & MaskTransform
│   │   └── videoExporter.ts         # Deterministic frame-by-frame WebCodecs VideoEncoder + AudioEncoder + mp4-muxer/webm-muxer
│   └── storage/
│       └── indexedDbStore.ts        # Media blob persistence, quota telemetry, Clean Unused Media, external-relink registry
├── plugins/
│   └── exporters/
│       └── exporters.ts             # STORE compression for media in .ravenscrap.zip + Lightweight Relink export option
└── ui/
    ├── layout/
    │   └── EditorShell.tsx          # Workspace mode ('photo' | 'video'), unified shortcuts (Cmd/Ctrl+K, Space, arrows)
    ├── toolbar/
    │   └── TopBar.tsx               # [ Photo Studio | Video Motion ] switcher + mode-aware Export button
    ├── timeline/
    │   ├── TimelinePanel.tsx        # Resizable bottom dock, Track Headers (Mute/Solo/Eye/Lock/Twirl), Timeline Toolbar
    │   ├── TimelineCanvas.tsx       # High-DPI zoomable ruler, clips, waveforms, transitions, draggable keyframe diamonds
    │   └── TransportBar.tsx         # Play/Pause, ±1f step, timecode, FPS & Sequence Aspect selector, Loop, Snap
    ├── components/
    │   ├── MotionInspector.tsx      # Premiere Effect Controls (Stopwatch, < ◆ >, Scrubbers, Mask Transform, Sync 🔗, Presets)
    │   └── EasingCurveEditor.tsx    # Interactive Cubic Bezier / Speed Graph curve editor
    └── modals/
        └── ExportModal.tsx          # Mode-aware Image Export (4K PNG/JPG/WebP) vs. Video Export (MP4/WebM + progress/cancel)
```

---

## 5. Mathematical Sanity Checks

### 5.1 Drift-Free Integer Timebase
- Canonical grid: $T = \text{lcm}(12, 24, 25, 30, 50, 60) = 2^3 \cdot 3 \cdot 5^2 = \mathbf{600\text{ ticks/sec}}$.
- Exact integer ticks per frame ($\Delta t = 600 / \text{fps}$):
  - $12\text{ fps} \to 50$, $24\text{ fps} \to 25$, $25\text{ fps} \to 24$, $30\text{ fps} \to 20$, $50\text{ fps} \to 12$, $60\text{ fps} \to 10$.
- Eliminates floating-point drift on frame stepping (`frame++`), keyframe hit-testing, and changing project FPS.

### 5.2 Clip Speed, Reverse & Razor Split Continuity
For a clip spanning timeline ticks $[t_{\text{in}}, t_{\text{out}})$ with media window $[s_{\text{in}}, s_{\text{out}})$ where $s_{\text{out}} = s_{\text{in}} + |v|(t_{\text{out}} - t_{\text{in}})$ and playback speed $v \in [-4, -0.25] \cup [0.25, 4]$:

- **Forward ($v > 0$)**:
  $$s(t) = s_{\text{in}} + (t - t_{\text{in}}) \cdot v \quad\Rightarrow\quad s(t_{\text{in}}) = s_{\text{in}},\;\; s(t_{\text{out}}) = s_{\text{out}}$$
- **Reverse ($v < 0$, $|v| = -v$)**:
  $$s(t) = s_{\text{out}} - (t - t_{\text{in}}) \cdot |v| \quad\Rightarrow\quad s(t_{\text{in}}) = s_{\text{out}},\;\; s(t_{\text{out}}) = s_{\text{in}}$$
- **Razor Split at $t_{\text{split}} \in (t_{\text{in}}, t_{\text{out}})$**:
  - Forward: Left gets $[s_{\text{in}}, s_{\text{split}})$, Right gets $[s_{\text{split}}, s_{\text{out}})$ with $s_{\text{split}} = s(t_{\text{split}})$.
  - Reverse: Left plays $[s_{\text{split}}, s_{\text{out}}]$ backwards; Right plays $[s_{\text{in}}, s_{\text{split}}]$ backwards. Zero frame discontinuity at the cut boundary.

### 5.3 Cubic Bezier Keyframe Easing
Between $(t_0, v_0)$ and $(t_1, v_1)$ with normalized progress $u = \frac{t - t_0}{t_1 - t_0} \in [0, 1]$ and handles $(x_1, y_1, x_2, y_2)$ ($x_1, x_2 \in [0, 1]$):
- Solve $X(s) = 3(1-s)^2 s x_1 + 3(1-s) s^2 x_2 + s^3 = u$ via 5 Newton-Raphson iterations with bisection fallback ($< 10^{-6}$ precision in $O(1)$ time).
- Evaluate $v(t) = v_0 + (v_1 - v_0)\cdot Y(s)$. Allowing $y_1 < 0$ or $y_2 > 1$ natively supports elastic bounce / paper-snap overshoot.
- Rotation interpolates continuously in radians (never wrapped modulo $2\pi$) so multi-turn spins work naturally.

### 5.4 Photo ↔ Video Proportional Coordinate Bijection & Match Photo Mode
Let Photo Artboard size be $(W_p, H_p)$ with center $C_p = (W_p/2, H_p/2)$, and Video Sequence size be even dimensions $(W_v, H_v)$ ($W_v \equiv H_v \equiv 0 \pmod 2$ for H.264/VP9 4:2:0 chroma subsampling) with center $C_v = (W_v/2, H_v/2)$.

- New projects and `v1 → v2` migrations default to `matchCanvasDimensions: true` ($W_v = \text{even}(W_p),\; H_v = \text{even}(H_p)$), giving an exact $1:1$ identity mapping ($s = 1$) with zero scrap movement when switching tabs.
- When Video Sequence uses an independent preset or custom dimensions, `photoFitMode` determines the uniform scalar $s > 0$:
  - **`contain` (default)**: $s = \min(W_v / W_p,\; H_v / H_p)$ — entire Photo artboard fits inside Video frame with zero clipping (exact full-frame match when aspect ratios match).
  - **`cover`**: $s = \max(W_v / W_p,\; H_v / H_p)$ — fills Video frame edge-to-edge full-bleed.
  - **`native`**: $s = 1$ — preserves raw unscaled pixel sizes centered.
- **Photo → Video (when `syncTransformWithPhoto === true`)**:
  $$(x_v, y_v) = \left(\frac{W_v}{2} + \left(x_p - \frac{W_p}{2}\right)\cdot s,\;\; \frac{H_v}{2} + \left(y_p - \frac{H_p}{2}\right)\cdot s\right), \quad (\text{scaleX}_v, \text{scaleY}_v) = (\text{scaleX}_p\cdot s,\; \text{scaleY}_p\cdot s)$$
- **Video → Photo (`Push to Photo` & synced Video-mode rips/crops)**:
  $$(x_p, y_p) = \left(\frac{W_p}{2} + \frac{x_v - W_v/2}{s},\;\; \frac{H_p}{2} + \frac{y_v - H_v/2}{s}\right), \quad (\text{scaleX}_p, \text{scaleY}_p) = \left(\frac{\text{scaleX}_v}{s},\; \frac{\text{scaleY}_v}{s}\right)$$
- Example: Photo `2560×1440` ($16:9$) → Video `1920×1080` ($16:9$) gives $s = 0.75$. Every corner and cropped seam maps $100\%$ identically into the `1080p` frame with zero off-frame clipping. On deliberate Video edit (past the click-drag deadzone) or keyframe, `videoTransform` snapshots the Video-space coordinates and detaches `syncTransformWithPhoto = false`, keeping Photo layout untouched.

### 5.5 60 FPS Live Playback & Offline Export Budgets
- **Frame budget at $60\text{ fps}$**: $1000 / 60 \approx \mathbf{16.67\text{ ms}}$.
- **Typical heavy live scene**:
  - 20 cached photo scraps (scale-bucket pinned during playback so `SCALE_BUCKETS` never re-rasterizes mid-animation): $\approx 2.0\text{ ms}$.
  - 2 concurrent 1080p full-craft video clips (pre-cached inner `Path2D` clip + pre-rendered static paper-fiber rim overlay + GPU `ctx.filter`): $\approx 3.6\text{ ms}$.
  - 3 animated Mask Transforms + `Develop Mix` layers (A/B pre-buffered GPU `drawImage` + `destination-in` with mask affine transform): $\approx 1.5\text{ ms}$.
  - **Total estimated frame render**: $\approx \mathbf{7.1\text{ ms}}$ ($\approx 43\%$ of frame budget).
- **Offline Video & Audio Export (60 s @ 1080p30)**:
  - Total frames: $60 \times 30 = \mathbf{1{,}800\text{ frames}}$.
  - Export canvas buffer: $1920 \times 1080 \times 4 = 8{,}294{,}400\text{ B} \approx \mathbf{7.91\text{ MiB}}$ (4K UHD: $3840 \times 2160 \times 4 \approx \mathbf{31.64\text{ MiB}}$).
  - 60 s stereo 48 kHz float32 PCM audio mixdown (`OfflineAudioContext`): $60 \times 48{,}000 \times 2 \times 4 = 23{,}040{,}000\text{ B} \approx \mathbf{21.97\text{ MiB}}$.
  - Encoded MP4 size ($8\text{ Mbps}$ video + $192\text{ kbps}$ AAC): $\approx \frac{8.192}{8} \times 60 = \mathbf{61.44\text{ MB}}$.
- **`.ravenscrap.zip` Storage**:
  - Uses `compression: 'STORE'` for `.mp4`/`.webm`/`.mp3`/`.m4a` blobs to eliminate CPU compression stalls and $2\text{–}3\times$ RAM spikes.
  - **Lightweight Relink Mode** stores photos, masks, and timeline JSON only ($\approx 5\text{–}25\text{ MB}$), prompting to relink heavy video/audio files by filename/hash when opened on another machine.

---

## 6. Key Edge Cases & Technical Mitigations

| Risk / Edge Case | Mitigation |
|---|---|
| **Scale-bucket cache thrashing during zoom/scale animations** | Pin each animated layer's `FragmentBitmapCache` bucket to its peak playback scale (or lock re-rasterization while playing) to prevent mid-playback CPU stalls. |
| **Reverse video live preview** (`HTMLVideoElement` rejects negative `playbackRate`) | Step-seek backwards with a small decoded-frame ring buffer for live preview; use exact WebCodecs `VideoDecoder` frame extraction during offline export. |
| **Browser `AudioEncoder` codec variance** (AAC vs. Opus across Safari/Chrome/Firefox) | Probe `VideoEncoder.isConfigSupported()` & `AudioEncoder.isConfigSupported()` at export time; use `AAC` for MP4 and `Opus` for WebM, with graceful fallback to WebM or `MediaRecorder`. |
| **Ripping a layer that already has timeline clips/keyframes** | New torn fragments automatically inherit the parent clip's `inTick`, `outTick`, `speed`, `sourceInTick`, and motion keyframes (preserving the tear separation nudge cleanly so animated paper rips work seamlessly). |
| **Undo/Redo bloat during timeline drags/scrubbing** | Route all clip trims, keyframe drags, and slider scrubs through existing `coalesceKey` history coalescing in [`src/core/commands/history.ts`](../src/core/commands/history.ts). |
| **IndexedDB quota exhaustion with large videos** | Surface live `navigator.storage.estimate()` usage indicator + 1-click `Clean Unused Media` garbage collector (sweeps unreferenced hashes from IndexedDB `assets`). |

---

## 7. Phased Execution Roadmap

1. **Phase 1 — Smart Merged Tool Dock & Context HUD** *(see [`TOOL_MERGE_SPEC.md`](./TOOL_MERGE_SPEC.md))*
   - Standalone UI cleanup PR: 4-slot floating dock, inline sub-tool HUD switcher, `▾` flyout, `C`/`M` group shortcuts.
2. **Phase 2 — Pure Timeline, Keyframe & Track Core (`src/core/timeline/`)**
   - `v1 → v2` document schema & migrations, `600 ticks/sec` timebase, Bezier/Hold evaluator, Photo ↔ Video transform bijection, Slip/Trim/Split/Ripple/Snap/Link operations, timeline Undo/Redo commands, and comprehensive Vitest unit suite.
3. **Phase 3 — Video/Audio Runtime & Smart Storage (`src/engine/`)**
   - `videoDecoderRuntime` (`HTMLVideoElement` live pool + WebCodecs frame reader), cached Video Craft Edge `Path2D`/fiber rim renderer, A/B GPU Mask Transform + `Develop Mix` compositor, playback scale-bucket pinning, `audioEngine` (Web Audio live playback + waveform peaks + `OfflineAudioContext` mixdown), and Smart IndexedDB / `STORE` `.ravenscrap.zip` + Lightweight Relink support.
4. **Phase 4 — Premiere Video Workspace UI (`src/ui/`)**
   - TopBar `[ Photo Studio | Video Motion ]` switcher, Program Monitor pasteboard + Motion Path overlay, Transport Bar, resizable Multi-Track Timeline (`V1/V2…` + `A1/A2…` with waveforms, transitions, markers, keyframe lanes), `Motion` Effect Controls Inspector (Stopwatch, `< ◆ >`, Mask Transform, Sync 🔗), interactive Bezier Speed Graph, and 1-click Collage Motion Presets.
5. **Phase 5 — Deterministic Offline Video Exporter (`MP4` + `WebM`)**
   - Integrate lightweight `mp4-muxer` + `webm-muxer` with WebCodecs `VideoEncoder` + `AudioEncoder` + `OfflineAudioContext`, progress/cancellation UI inside [`ExportModal.tsx`](../src/ui/modals/ExportModal.tsx), and codec capability fallbacks.
