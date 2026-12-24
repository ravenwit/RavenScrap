# RavenScrap — Design Specification

> **Status**: Validated Design Specification (Ready for Implementation Planning)  
> **Scope**: Local-first, browser-based modular photo collage editor specialized in tactile paper-tearing art.

---

## 1. Understanding Summary

- **What is being built**: A browser-based, Photoshop-style layered photo collage editor specialized in **paper-tearing art**. Users import multiple photos, cut them using freehand drawing or shapes, rip photos (and existing fragments) repeatedly along one or multiple tear lines into independent movable fragments, apply tactile craft edge styles, and compose them into finished artwork.
- **Why it exists**: To deliver an expressive, tactile paper-tearing collage experience directly in the browser without the complexity of heavy desktop photo editors or manual masking workflows.
- **Who it is for**: Primarily personal creative photo editing (and anyone on a modern desktop or tablet browser), with zero sign-up or cloud dependency.
- **Core v1 Capabilities**:
  - **Cutting & Tearing**: Freehand draw cutouts, shape cutouts, single rip-line splitting, and multi-rip shattering—all working **recursively** on any fragment.
  - **Craft Edge Styles** (pluggable & non-destructive): Clean Cut, Torn Paper (jagged fibers + exposed white/cream paper border + depth), Burnt/Charred, Pinking Shears (zig-zag), Postage Stamp (perforated), and Wet-Tear / Watercolor Bleed—each with adjustable parameters.
  - **Photoshop-Style Layering & Transforms**: Layer stack (reorder, hide/lock, duplicate, delete), transforms (move, resize, rotate, flip), opacity, blend modes (`multiply`, `screen`, `overlay`, etc.), drop shadows, paper grain texture, and per-piece color/tone adjustments (brightness, contrast, saturation, B&W/sepia/vintage presets).
  - **Canvas Backgrounds**: Transparent, solid color, procedural/textured paper & cardboard backgrounds, and custom dimensions/aspect ratios.
  - **Persistence & Export**: Local-first IndexedDB auto-save, portable project archives (`.ravenscrap.zip`), and full-resolution image export up to **4K** (`PNG`, `JPG`, `WebP`).
  - **Undo/Redo**: Deep command-based history (50+ steps).
- **Key Constraints**:
  - **100% Client-Side & Private**: Zero backend servers, zero user accounts, zero external APIs or API keys. Photos never leave the user's device.
  - **Modular & Extensible**: Clean plugin architecture so new edge styles, tools, filters, backgrounds, exporters, or future patches can be added without modifying core logic.
  - **Desktop + Tablet/Stylus Support**: Smooth mouse/trackpad and touch/stylus interactions (freehand tearing, pinch-zoom/pan, touch-sized handles).
  - **Performance & Memory Budget**: Smooth ~60 fps editing with 20–50 fragments on both desktop and tablet browsers, exporting cleanly up to $4096 \times 4096\text{ px}$.
- **Explicit Non-Goals (v1)**:
  - No decorative extras (washi tape strips, text layers, freehand pen/marker drawing).
  - No cloud sync, accounts, backend storage, or social sharing.
  - Smart selection / local AI background removal is **deferred as an optional future plugin** (strictly local-only via WASM/WebGPU if ever added; never an external API).

---

## 2. Assumptions & Non-Functional Requirements

| Category | Requirement / Assumption |
|---|---|
| **Browser Support** | Modern evergreen browsers (Chrome, Safari / iPadOS Safari, Firefox, Edge) supporting HTML5 Canvas 2D, Pointer Events, and IndexedDB. |
| **Scale & Storage** | Single-user local workspace; IndexedDB holds active projects within browser storage quota, complemented by portable `.ravenscrap.zip` project files for archival and cross-device transfer. |
| **Offline & Reliability** | Works completely offline once loaded (PWA-ready); debounced local auto-save prevents work loss on accidental page refreshes. |
| **Privacy & Security** | Zero telemetry or image uploads; all processing occurs strictly inside browser memory and local storage. |
| **Maintainability** | Solo/small-maintainer friendly TypeScript codebase with minimal, focused dependencies and strict unidirectional module boundaries. |

### Memory & Performance Sanity Check
- A single uncompressed 4K RGBA canvas ($4096 \times 4096 \times 4\text{ bytes}$) requires **$64\text{ MiB}$**.
- Naively storing 50 full-4K raster layers in RAM would require $50 \times 64\text{ MiB} = 3{,}200\text{ MiB}$ ($3.125\text{ GiB}$), crashing tablet browsers (iPad Safari caps canvas backing memory around ~256–384 MiB).
- **Solution**:
  - **Geometry footprint**: Storing ~200 polygon vertices per fragment ($200 \times 2\text{ float64s} \times 8\text{ bytes} = 3.125\text{ KiB}$) across 50 fragments uses only **$156.25\text{ KiB}$**.
  - **Live preview cache**: Tightly bounded offscreen fragment caches (capped at $1024\text{ px}$ max side, LRU-managed): 50 average $512 \times 512$ fragments use $50 \times 1\text{ MiB} = \mathbf{50\text{ MiB}}$; 30 large $1024 \times 1024$ fragments use $30 \times 4\text{ MiB} = \mathbf{120\text{ MiB}}$.
  - **4K export peak**: Sequential fragment rendering onto a single $4096 \times 4096$ canvas ($64\text{ MiB}$) plus one reusable scratch canvas (up to $64\text{ MiB}$) keeps peak export canvas RAM $\le \mathbf{128\text{ MiB}}$.

---

## 3. Decision Log

| # | Decision | Alternatives Considered | Rationale |
|---|---|---|---|
| 1 | Local-first browser app (IndexedDB auto-save + `.ravenscrap.zip` portable files, zero backend/APIs) | Stateless export-only session; Cloud app with accounts | Full photo privacy, offline capability, zero server or API key overhead |
| 2 | Dual cutting modes: closed-loop extraction + recursive single/multi rip-line splitting | Closed-loop only; Rip-line only; Separate cutting board | Captures authentic tactile paper-tearing art and enables tearing fragments repeatedly |
| 3 | Modular plugin-oriented architecture (`EdgeStyles`, `Tools`, `Filters`, `Backgrounds`, `Exporters`) | Monolithic hardcoded tools & styles | Makes future features and patches drop-in additions without touching core logic |
| 4 | Desktop + tablet/touch/stylus support, smooth with 20–50 fragments, export up to 4K | Desktop-only; 300 DPI print posters; Web-only 2K | Balances natural hand-drawn tablet tearing with crisp high-res artwork output |
| 5 | Defer smart selection / local AI cutout to an optional future plugin (strictly no external APIs) | Bundled v1 WASM AI; Cloud cutout API | Keeps v1 lightweight and reliable while preserving a clean `ToolPlugin` hook |
| 6 | **Option 1 Architecture**: Pure-TS Core + Custom Canvas 2D Renderer + Thin React/Vite UI | Konva.js (`react-konva`); PixiJS/WebGL shaders | Maximum control over multi-pass paper fibers/burnt edges, predictable iPad memory, zero WebGL context-loss risks, lowest lock-in |
| 7 | Include 6 v1 Edge Styles: Clean, Torn Paper, Burnt, Pinking Shears, Postage Stamp, Wet-Tear | Only Clean, Torn, Burnt | Showcases the modular Edge Style registry right away and broadens artistic collage styles |
| 8 | Unified slit-subtraction polygon boolean engine ($0.01\text{ px}$ slit) for single & multi-rip splitting | Custom edge-intersection graph splitter | Uniformly handles concave polygons, existing holes, and weaving/intersecting multi-rip lines with negligible ($0.00025\%$) gap |

---

## 4. Final Design

### 4.1 Modular 4-Layer Architecture

Dependencies strictly flow in **one direction** (`ui → engine → plugins → core`):

```text
src/
├── core/                      # Pure TypeScript (zero DOM/React dependencies)
│   ├── document/              # ProjectDocument, FragmentLayer, ImageAsset types & schema migrations
│   ├── geometry/              # RDP simplification, polygon boolean clipping, slit-rip splitting, transforms
│   ├── commands/              # Command interface, HistoryManager (undo/redo + gesture coalescing)
│   ├── registries/            # Typed PluginRegistry for EdgeStyles, Tools, Filters, Backgrounds, Exporters
│   └── prng/                  # Deterministic seeded PRNG (e.g., mulberry32) & 1D value noise
├── plugins/                   # Self-contained drop-in feature modules
│   ├── edge-styles/           # clean, torn-paper, burnt, pinking-shears, postage-stamp, wet-tear
│   ├── tools/                 # select-transform, freehand-cut, shape-cut, rip-line (+ future smart-select)
│   ├── filters/               # brightness-contrast, saturation, bw, sepia, vintage
│   ├── backgrounds/           # transparent, solid, paper-grain, cardboard
│   └── exporters/             # png, jpg, webp, project-zip
├── engine/                    # Browser runtime (Canvas 2D, Pointer Events, Storage)
│   ├── viewport/              # Pan/zoom camera, Pointer Events (mouse/touch/stylus + palm rejection)
│   ├── renderer/              # Fragment LRU bitmap cache, live 60fps compositor, 4K sequential exporter
│   └── storage/               # IndexedDB adapter (projects + hash-deduplicated asset blobs)
└── ui/                        # Thin React + Zustand presentation shell
    ├── canvas/                # Canvas host & interactive overlay (gizmos, live cut/rip strokes)
    ├── panels/                # Layer stack panel, dynamic plugin inspector (auto-rendered from paramsSchema)
    ├── toolbar/               # Tool picker, undo/redo, zoom controls, import/export
    └── layout/                # Responsive desktop + tablet drawer layout
```

#### Core Plugin Contracts

Every plugin declares a `paramsSchema` (typed sliders, toggles, colors, enums) so the UI inspector renders controls automatically without custom per-plugin UI code:

```ts
export interface ParamField {
  key: string;
  label: string;
  type: 'number' | 'color' | 'boolean' | 'select';
  defaultValue: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: { label: string; value: string }[];
}

export interface EdgeStylePlugin {
  id: string;
  name: string;
  paramsSchema: ParamField[];
  /** Extra padding (px in source space) needed outside base polygon for fibers/rims. */
  getPadding(params: Record<string, unknown>): number;
  /** Renders the clipped & styled photo fragment onto the target 2D context. */
  renderFragment(
    ctx: CanvasRenderingContext2D,
    input: {
      source: ImageBitmap | HTMLCanvasElement;
      mask: PolygonWithHoles;
      seed: number;
      params: Record<string, unknown>;
      scale: number; // ratio from source space to target bitmap space
    }
  ): void;
}
```

Analogous interfaces (`ToolPlugin`, `FilterPlugin`, `BackgroundPlugin`, `ExporterPlugin`) follow the same pattern and register cleanly at app bootstrap.

---

### 4.2 Document Model & Cutting/Ripping Engine

#### Document Schema (`schemaVersion: 1`)
- **`assets: Record<AssetId, ImageAsset>`**: Imported photos stored once by SHA-256 content hash (`id`, `mimeType`, `width`, `height`, `blobRef`).
- **`canvas`**: `{ width, height, background: { pluginId, params } }`.
- **`layers: FragmentLayer[]`** (bottom-to-top z-order):
  - `id`, `name`, `assetId`, `visible`, `locked`
  - `mask: PolygonWithHoles` — outer ring + optional inner hole rings in **source-photo pixel coordinates**
  - `transform`: `{ x, y, scaleX, scaleY, rotation, flipX, flipY }` (pivoted around mask centroid)
  - `edgeStyle`: `{ styleId, seed, params }`
  - `appearance`: `{ opacity, blendMode, shadow: { enabled, blur, offsetX, offsetY, color }, paperGrain: number, filters: FilterInstance[] }`

#### Cutting & Recursive Multi-Fragment Ripping
1. **Stroke Capture & Simplification**: Raw mouse/touch/stylus points are mapped into the target fragment's local source-image coordinates and simplified via Ramer–Douglas–Peucker ($\varepsilon \approx 1.5\text{ px}$ in viewport space).
2. **Closed-Loop Cutout (Freehand or Preset Shape)**:
   - Self-intersecting loops are auto-cleaned via polygon union.
   - Intersected with `fragment.mask` to support three modes:
     - **Keep Inside** (trims fragment in place)
     - **Extract Copy** (creates new fragment from selection, keeps original intact)
     - **Cut Out & Keep Remainder** (creates inner fragment *and* updates outer fragment with the cutout hole)
3. **Rip-Line & Multi-Rip Splitting**:
   - Supports **Single Rip** (release pointer → immediate rip) and **Multi-Rip** (draw multiple intersecting tear lines, then tap **Rip** to shatter into $N$ pieces at once).
   - Each tear polyline is converted into an ultra-thin slit polygon ($\delta = 0.01\text{ px}$ in source space, i.e., $0.00025\%$ of a $4000\text{ px}$ image) and subtracted from `fragment.mask` via 2D polygon boolean difference.
   - Produces $2 \dots N$ valid `PolygonWithHoles` components; microscopic slivers ($< 16\text{ px}^2$) are discarded.
   - Each resulting piece becomes an independent `FragmentLayer` inheriting the parent's `assetId`, `transform`, `edgeStyle` (with fresh per-fragment `seed` offset), and `appearance`, gently nudged outward by $6\text{–}10\text{ px}$ along its centroid offset for immediate tactile feedback.

---

### 4.3 Rendering Pipeline & Craft Edge Styles

#### Built-in v1 Edge Style Plugins
1. **`clean`**: Crisp anti-aliased polygon clip.
2. **`torn-paper`**: Edge subdivision + seeded multi-octave 1D normal displacement; Pass 1 fills an expanded fibrous warm-white/cream paper-pulp rim; Pass 2 clips to the inner jagged photo contour and draws the photo + subtle edge grain.
3. **`burnt`**: Irregular heat-warped contour; clips photo, then composites a `multiply`-blended charred dark inner edge and faint scorched amber inner glow.
4. **`pinking-shears`**: Generates deterministic triangular/scalloped craft-scissor teeth along the perimeter (configurable tooth size/sharpness).
5. **`postage-stamp`**: Generates a crisp white stamp margin with evenly spaced semicircular punch-out arcs along the outer boundary.
6. **`wet-tear`**: Multi-pass feathered fibrous mask with soft alpha falloff along the torn perimeter for watercolor/mixed-media blending.

#### Two-Mode Compositor
- **Interactive Viewport Renderer (60 fps)**:
  - Maintains an LRU cache of per-fragment offscreen bitmaps sized to the fragment's screen-space bounding box (capped at $1024\text{ px}$ max side).
  - Cache invalidates only when `mask`, `edgeStyle`, `filters`, or `paperGrain` change (or after debounced zoom-in beyond threshold).
  - Frame loop draws canvas background, then iterates visible layers applying transform matrix, `globalAlpha`, `globalCompositeOperation` (blend mode), drop shadow, and cached fragment bitmap.
- **4K Offscreen Exporter**:
  - Creates one target export canvas (up to $4096 \times 4096$) and **one** reusable temporary scratch canvas.
  - Renders each visible fragment sequentially at full export scale (`EdgeStylePlugin.renderFragment` + filters + grain), composites onto the export canvas, and clears the scratch canvas—producing pixel-accurate 4K `PNG`, `JPG`, or `WebP` output without exceeding tablet memory limits.

---

### 4.4 Data Flow, Persistence, Edge Cases & Testing

#### Command Pattern & Undo/Redo
- All document mutations execute via reversible `Command` objects (`AddAssetCommand`, `TransformLayerCommand`, `RipFragmentCommand`, `CutoutFragmentCommand`, `UpdateEdgeStyleCommand`, `UpdateAppearanceCommand`, `ReorderLayersCommand`, etc.).
- Rapid pointer gestures (dragging, resizing, rotating, slider scrubbing) emit live preview updates and commit **one coalesced command** on pointer-up (50+ undo steps with minimal memory footprint).

#### Local Persistence
- **IndexedDB Auto-Save**: Debounced (~1 s) persistence split into `projects` (lightweight JSON documents) and `assets` (binary photo blobs keyed by content hash) so edits never rewrite multi-megabyte images.
- **Portable `.ravenscrap.zip` Archive**: Contains `project.json` (with `schemaVersion`) + `assets/<hash>.<ext>` files for local backup and cross-device portability.

#### Input, Edge Cases & Key Risks

| Risk / Edge Case | Mitigation |
|---|---|
| **Tablet canvas memory crashes** (iPad Safari ~256–384 MiB limit) | Bounded $1024\text{ px}$ LRU preview cache + sequential single-scratch 4K export + explicit `canvas.width = 0` cleanup |
| **Degenerate / self-intersecting freehand paths** | RDP simplification + polygon self-intersection normalization + automatic discarding of slivers $< 16\text{ px}^2$ |
| **Accidental palm input while drawing with Apple Pencil / stylus** | Pointer Events tracking `pointerType`: prioritize `pen` when active, isolate 2-finger touch strictly to pinch-zoom/pan |
| **Oversized imports ($> 4096\text{ px}$) or IndexedDB quota errors** | Non-blocking toast warning offering one-click safe downscale (for imports) or `.ravenscrap.zip` download (on quota error) |
| **Polygon boolean library edge cases** | Wrap third-party boolean clipper behind `src/core/geometry/boolean.ts` adapter with strict fuzz/unit tests so the underlying solver is swappable |

#### Suggested Tech Stack (Minimal & Modular)
- **Build & UI**: Vite + TypeScript + React + Zustand (thin state binding) + CSS/Tailwind
- **Geometry & Files**: `polygon-clipping` (wrapped behind a core adapter), `jszip` (for `.ravenscrap.zip`), `idb` (thin IndexedDB wrapper)
- **Testing**: Vitest (`src/core/` unit tests) + Playwright/browser visual verification for Canvas 2D edge styles and touch gestures

#### Testing Strategy
1. **Pure-Core Unit Tests (Vitest)**: Single & multi-rip splitting on convex, concave, and holed polygons; closed-loop cutouts (all 3 modes); self-intersecting loop cleanup; sliver filtering; command undo/redo round-trips; project schema serialization/migration.
2. **Rendering & Export Parity**: Deterministic seed verification (same seed → identical contour & pixels) and automated 4K export integrity checks.
3. **Interactive & Device QA**: Mouse, trackpad, touch pinch-zoom, and stylus freehand tearing checks across desktop and tablet viewports.
