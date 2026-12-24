# RavenScrap

A local-first, browser-based photo collage editor built specifically for **tactile paper-tearing art**. Cut photos in any freehand or geometric shape, rip fragments repeatedly along single or intersecting tear lines, style edges with procedural paper fibers or charred borders, and export artwork up to **4K (`4096×4096`)**—all 100% locally in your browser with zero external APIs.

## Quick Start

```bash
npm install
npm run dev
```

- **Run automated unit tests**: `npm test`
- **Production build**: `npm run build`

## Core Capabilities

- **Dual Tearing & Cutting**:
  - **Paper Rip Line (`R`)**: Draw across any photo or fragment to rip it into independent movable pieces—or switch to **Multi-Rip** to sketch intersecting tear lines and shatter a photo into many fragments at once. Every resulting piece remains recursively tearable.
  - **Freehand Tear Cutout (`L`)** & **Shape Cutout (`S`)**: Punch out closed shapes (keeping the remainder with a true hit-tested hole), trim inside, or extract copies.
  - **Move & Transform (`V`)**: Hit-tests exact irregular polygons (including holes), with drag, corner resize, rotation, and horizontal/vertical flip.
- **6 Pluggable Craft Edge Styles**: `Torn Paper`, `Burnt / Charred`, `Pinking Shears`, `Postage Stamp`, `Wet-Tear / Bleed`, and `Clean Cut`, each with seeded deterministic contours and a **Re-roll Edge** button.
- **Lightroom-Grade Color & Detail Develop Suite**:
  - **Tone Curves**: Monotone cubic Hermite point curves (`RGB`, `R`, `G`, `B`) + Parametric region sliders (`Highlights`, `Lights`, `Darks`, `Shadows`) + live histogram backdrop.
  - **Basic Tone & White Balance**: `Temp`, `Tint`, `Exposure (EV)`, `Contrast`, `Highlights`, `Shadows`, `Whites`, `Blacks`, `Vibrance`, and `Saturation`.
  - **8-Band HSL Color Mixer & 3-Way Color Grading**: Interactive swatch HSL mixer (`Red` → `Magenta`) and circular `Shadows`, `Midtones`, `Highlights` colorist wheels with `Blending` and `Balance`.
  - **Texture, Details, Dehaze & Film Grain**: Multi-scale frequency-separated `Texture`, `Clarity`, `Sharpening`, atmospheric `Dehaze`, and midtone-weighted `Film Grain`.
- **Photoshop & Lightroom Brush Masking (`B`)**:
  - **5 Brush Tip Styles**: `Soft Airbrush`, `Hard Round`, `Chalk / Charcoal`, `Watercolor Wash`, and `Stipple / Splatter` (`[` / `]` resize, `Alt` erase, `O` Ruby Red Mask Overlay).
  - **Dual Masking Workflow**: Non-destructive **Photoshop Layer Blend Mask** (brush away or feather parts of a scrap) + stackable **Local Adjustment Masks** (apply any Develop edit selectively inside brushed masks at 60 fps via A/B GPU pre-buffering).
- **Photoshop-Style Layering & Paper Depth**: Layer z-reordering, hide/lock, duplicate, 12 blend modes, opacity, elevation drop shadows, surface paper grain, and 4 procedural artboard surfaces (`Cotton Art Paper`, `Kraft Cardboard`, `Solid Color`, `Transparent Alpha`).
- **Local-First & Portable**: Automatic IndexedDB saves (with hash-deduplicated photo & mask blobs), portable `.ravenscrap.zip` project archives, and sequential memory-safe 4K `PNG`, `WebP`, and `JPG` exports.

## Modular 4-Layer Architecture

Dependencies strictly flow in one direction (`ui → engine → plugins → core`):

- `src/core/` — Pure TypeScript document schema, seeded PRNG/fBm noise, 2D polygon clipping & slit-subtraction ripping math, command-pattern Undo/Redo (with gesture coalescing), and typed plugin registries.
- `src/plugins/` — Self-contained feature plugins (`edge-styles/`, `tools/`, `filters/`, `backgrounds/`, `exporters/`). Adding a new edge style or tool requires adding one module here and registering it in [`src/plugins/index.ts`](./src/plugins/index.ts)—the right-hand inspector renders controls automatically from the plugin's `paramsSchema`.
- `src/engine/` — Bounded 120 MiB LRU fragment preview cache, 60 fps Canvas 2D viewport compositor, sequential single-scratch 4K exporter, unified Pointer Events controller (mouse, trackpad, two-finger touch pinch-zoom, stylus palm rejection), and IndexedDB adapter.
- `src/ui/` — Thin React + Zustand studio shell.

See [`docs/DESIGN_SPEC.md`](./docs/DESIGN_SPEC.md) for the full architectural specification and decision log.

## License

Licensed under the [Apache License 2.0](./LICENSE).

