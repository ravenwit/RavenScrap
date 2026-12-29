# RavenScrap v2.1

A local-first, offline-ready **Tactile Photo Collage & Premiere-Style Video Motion Studio** built for desktop browsers, **iPad Safari**, and **offline fullscreen PWA** installation. Tear and cut photos or video frames into procedural paper fragments, grade them with Lightroom-grade color tools and precision masks, animate everything on a multi-track Premiere Pro-style timeline with Bézier keyframes and rubberband audio curves, and export **4K stills** or **deterministic MP4 / WebM video**—100% locally in your browser with zero external APIs.

**Live App (GitHub Pages):** [https://ravenwit.github.io/RavenScrap/](https://ravenwit.github.io/RavenScrap/)

> **Vibe-Coded Project:** Built with **Gemini Neon XHigh** and **Carbon**.

---

## Quick Start

```bash
npm install
npm run dev
```

- **Run automated unit tests**: `npm test`
- **Type-check & production PWA build**: `npm run build`
- **Preview production build (LAN / iPad testing)**: `npm run preview`

---

## What's New in v2.1 — Artboard Snapshot, Framing Sync & Non-Destructive Crop

- **Snap Artboard & Video Frame to New Layer (`Cmd/Ctrl+Shift+E`)**:
  - **Photo Studio**: Flatten the current artboard at exact 1:1 native pixel resolution into a lossless PNG image asset and insert it on top of the layer stack—immediately tearable, maskable, color-gradable, and reversible in one Undo step. Use **Layers Only** (`Cmd/Ctrl+Alt+Shift+E` or `Alt+Click`) to stamp only visible layers onto pure transparent alpha without the backdrop.
  - **Video Motion Studio**: Capture the exact evaluated playhead frame (honoring keyframes, transitions, stop-motion, and video frame seeking) either as a **fixed-duration Freeze Clip** (configurable `1s / 2s / 3s / 5s` or custom seconds placed at the playhead on the top video track) or as a **full Still Image Layer** across the sequence.
- **Photo ↔ Video Framing Sync**: Match Video Sequence dimensions 1:1 to the Photo Artboard (`Match Photo`), choose `Fit / Fill / 1:1 px` proportional framing modes, or bulk re-sync detached clips in one click.
- **Interactive Non-Destructive Crop & Straighten (`K`)**: Rule-of-thirds / horizon grid, aspect presets, straighten rotation, zero-jump pixel invariance, 90° rotate, frame alignment/fit, keyboard arrow nudging, and one-click Auto Enhance.

---

## Video Motion Studio (v2.0+)

Switch seamlessly between **Photo Studio** and **Video Motion** from the top workspace switcher—your torn-paper scraps, develop color grades, and masks stay live-synced across both modes.

- **Multi-Track Non-Linear Timeline (`V1..Vn` + `A1..An`)**:
  - High-DPI interactive timeline supporting photos, native video clips, and audio tracks with mute/solo/hide/lock controls, drag-and-drop media import, and sequences up to **4 hours** (`16:9 HD`, `9:16 Reels`, `1:1 Square`, `4:5 Portrait`, `16:9 4K UHD`, and `24 / 25 / 30 / 60 fps`).
  - **Premiere Pro Editing Tools**: Razor Split at playhead (`Cmd/Ctrl+K`), Ripple Delete (`Shift+Backspace`), Slip Media In-Point (`Alt/Opt+Drag`), linked A/V Unlink, Magnetic Snapping, Sequence Markers, and draggable sequence end handle with edge auto-scroll.
  - **Premiere Pro Zoom & Track Ergonomics**: Cursor-anchored horizontal zoom (`Alt/Opt+Scroll`, `Cmd/Ctrl+Scroll`, `=`, `-`, `\` / `Shift+Z` fit-toggle), Premiere-style bottom horizontal scroll & zoom bar with resize handles, and independent vertical track-height zoom (`Shift+=/-` all, `Cmd/Ctrl+=/-` video, `Alt/Opt+=/-` audio, `Shift+0` reset).
- **Effect Controls, Keyframes & Cubic Bézier Speed Graph**:
  - Stopwatch-armed keyframing for Transform (`Position`, `Scale`, `Rotation`), `Opacity`, Craft Edge depth, Develop color grading, and per-adjustment-mask effects.
  - Interactive **Cubic Bézier Easing Curve Editor** with draggable handles, segment readouts, and one-click **Motion Presets** (paper fly-ins, Ken Burns, wiggle, pop-ins).
- **Audio Engineering & Rubberband Volume Automation**:
  - Live waveform peak rendering, interactive yellow **volume rubberband line** (click line to add keyframes, drag diamonds in time or gain/dB, `Alt/Opt+Click` to remove), draggable **fade-in / fade-out** corner handles with selectable curve shapes, live Web Audio playback scheduler, and sample-accurate offline audio mixdown.
- **Deterministic Hardware-Accelerated Video Export**:
  - Client-side **WebCodecs** `MP4` (`H.264` + `AAC`) and `WebM` (`VP9/VP8` + `Opus`) rendering using built-in zero-dependency MP4/WebM muxers, automatic `MediaRecorder` fallback, resolution/bitrate presets (`720p` → `4K`), and live progress reporting.
- **Interactive Shortcuts Guide (`?` / `F1`)**: Searchable, categorized Adobe-style keyboard & gesture cheat sheet built right into the studio.

---

## Core Photo Studio & Tactile Craft Capabilities

- **Grouped Tool Dock (`V` Move, `C` Cut Group, `M` Mask Group, `H` Hand)**:
  - **Paper Rip Line (`R`)**: Draw across any photo or fragment to rip it into independent movable pieces—or switch to **Multi-Rip** to sketch intersecting tear lines and shatter a photo at once. Every resulting piece stays recursively tearable.
  - **Freehand Tear Cutout (`L`)** & **Shape Cutout (`S`)**: Punch out closed shapes (keeping the remainder with a true hit-tested hole), trim inside, or extract copies.
  - **Move & Transform (`V`)**: Exact irregular polygon hit-testing (including holes) with drag, corner resize, rotation, and flip.
- **6 Pluggable Craft Edge Styles**: `Torn Paper`, `Burnt / Charred`, `Pinking Shears`, `Postage Stamp`, `Wet-Tear / Bleed`, and `Clean Cut`—all seeded deterministically with a **Re-roll Edge** control and video-frame edge baking support.
- **Lightroom-Grade Develop Suite**:
  - **Tone Curves**: Monotone cubic Hermite point curves (`RGB`, `R`, `G`, `B`), parametric sliders, and live histogram backdrop.
  - **Basic Tone & White Balance**: `Temp`, `Tint`, `Exposure (EV)`, `Contrast`, `Highlights`, `Shadows`, `Whites`, `Blacks`, `Vibrance`, `Saturation`.
  - **8-Band HSL Mixer & 3-Way Color Grading**: Swatch-based HSL (`Red` → `Magenta`) + circular `Shadows / Midtones / Highlights` color wheels with `Blending` and `Balance`.
  - **Texture, Details, Dehaze & Film Grain**: Multi-scale `Texture`, `Clarity`, `Sharpening`, `Dehaze`, and midtone-weighted `Film Grain`.
- **Precision Masking (`B` Brush, `G` Gradient, `W` Object Wand)**:
  - **5 Brush Tips** (`Soft Airbrush`, `Hard Round`, `Chalk / Charcoal`, `Watercolor Wash`, `Stipple / Splatter`), linear/radial gradient gizmos, object-selection wand/lasso, and `O` Ruby Red Mask Overlay.
  - Non-destructive **Layer Blend Masks** + stackable **Local Adjustment Masks** (also keyframeable in Video Motion mode).
- **Local-First Storage & Portable Archives**:
  - Automatic IndexedDB persistence with SHA-256 hash deduplication, local storage quota indicator & unused media cleaner, portable `.ravenscrap.zip` archives, and 4K (`4096×4096`) `PNG`, `WebP`, and `JPG` exports.

---

## iPad Browser & Offline Fullscreen App (PWA)

RavenScrap is engineered for full touch & Apple Pencil workflows both in Safari and installed offline:

1. Open [https://ravenwit.github.io/RavenScrap/](https://ravenwit.github.io/RavenScrap/) in **iPad Safari**.
2. Tap **Share → Add to Home Screen** to launch in **fullscreen standalone mode** (all assets precached via Service Worker for 100% offline editing).
3. **Tablet-Smart Ergonomics**:
   - **2-Finger Pinch-to-Zoom & Pan** on both the **Main Canvas** and the **Multi-Track Timeline** (anchor-invariant horizontal zoom + vertical track scroll).
   - **Touch-Adaptive Hit Targets**: Generous finger hit radii on timeline trims, keyframes, rubberband curves, fades, and coarse-pointer controls—while preserving surgical precision for **Apple Pencil** (`pen`) and mouse/trackpad.
   - **Safe-Area & Responsive Layout**: Respects iPadOS status bar and Home Indicator insets (`viewport-fit=cover`, `env(safe-area-inset-*)`), auto-adapts sidebars across iPad Portrait/Split View (`< 960px` mutually exclusive drawers with backdrop dismiss) and Landscape (`1024–1194px`), and keeps modals scrollable on compact viewports.

---

## Modular 4-Layer Architecture

Dependencies flow strictly in one direction (`ui → engine → plugins → core`):

- `src/core/` — Pure TypeScript v2 document schema & migrations, seeded PRNG/fBm noise, 2D polygon clipping & slit-subtraction ripping math, timeline timebase/keyframe/track/evaluator engines, motion presets, command-pattern Undo/Redo, and typed plugin registries.
- `src/plugins/` — Self-contained feature plugins (`edge-styles/`, `tools/`, `filters/`, `backgrounds/`, `exporters/`), registered in [`src/plugins/index.ts`](./src/plugins/index.ts).
- `src/engine/` — Bounded LRU fragment preview cache, 60 fps Canvas 2D compositor, WebCodecs MP4/WebM video exporter & muxers, video decoder pool, Web Audio scheduler & offline mixdown engine, brush/gradient/wand mask engines, unified Pointer Events viewport controller, and IndexedDB storage adapter.
- `src/ui/` — Thin React + Zustand studio shell (`Photo Studio`, `Video Motion` multi-track timeline, Effect Controls / Bézier curve editor, export & shortcuts modals).

See [`docs/DESIGN_SPEC.md`](./docs/DESIGN_SPEC.md), [`docs/VIDEO_STUDIO_SPEC.md`](./docs/VIDEO_STUDIO_SPEC.md), and [`docs/TOOL_MERGE_SPEC.md`](./docs/TOOL_MERGE_SPEC.md) for detailed technical specifications.

---

## License

Licensed under the [Apache License 2.0](./LICENSE).
