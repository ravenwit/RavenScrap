# RavenScrap — Smart Merged Tool Dock & Unified Context HUD Spec

> **Status**: Validated Design Specification (Ready for Implementation)  
> **Scope**: Consolidate Cutting (`Rip`, `Freehand`, `Shape Cut`) and Masking (`Brush`, `Gradient`, `Object`) into a clean, smart 4-slot floating Studio Dock with inline sub-tool switching and flyout access.  
> **Companion Spec**: [`docs/VIDEO_STUDIO_SPEC.md`](./VIDEO_STUDIO_SPEC.md)

---

## 1. Problem & Goal

Currently, [`src/ui/toolbar/ToolRail.tsx`](../src/ui/toolbar/ToolRail.tsx) displays **8 flat buttons** (`Select`, `Rip`, `Freehand`, `Shape Cut`, `Brush`, `Gradient`, `Object`, `Pan`).

- `rip-line`, `freehand-cut`, and `shape-cut` are all **Cutting** tools (geometric polygon splitting/cutout).
- `mask-brush`, `mask-gradient`, and `mask-object` are all **Masking** tools (non-destructive raster alpha & local adjustment masking).
- At 8 flat buttons ($\approx 728\text{ px}$ wide), the bottom dock feels crowded, duplicates switching UI already present in [`MaskingPanel.tsx`](../src/ui/components/MaskingPanel.tsx), overflows narrow tablet viewports, and competes for space with the upcoming Video Motion Studio.

**Goal**: Reduce the primary bottom dock from **8 → 4 crisp slots** (`Select`, `Cut ▾`, `Mask ▾`, `Pan`) while keeping every sub-tool 1 click or 1 keystroke away and preserving RavenScrap's modular plugin architecture.

---

## 2. Validated Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | **Group at the Registry/UI layer — keep all 6 `ToolPlugin` modules separate** | Preserves clean per-tool `paramsSchema`, `renderOverlay`, `toolParamsById`, and [`WorkspacePointerController`](../src/engine/viewport/pointerController.ts) dispatch without creating monolithic tool plugins. |
| 2 | **Option A: Smart Grouped Dock + Inline Context HUD Switcher + `▾` Flyout** | Clicking `Cut` or `Mask` activates your **last-used sub-tool** in that group; the existing floating HUD bar directly above the dock shows `[ Rip \| Freehand \| Shape ]` or `[ Brush \| Gradient \| Object ]` inline for instant 1-click switching; clicking the chevron `▾` (or long-press on touch) opens a compact upward flyout to jump straight to any sub-tool from `Select`/`Pan`. |
| 3 | **Visual Group Coding** | Color-code `Cut` (amber/orange accent — geometric cuts) and `Mask` (cyan/rose accent — non-destructive alpha/develop masks) so the mental model is immediately clear. |
| 4 | **Muscle-Memory-Safe Shortcuts** | All direct shortcuts (`V`, `R`, `L`, `S`, `B`, `G`, `W`, `H`) remain active globally and update `lastToolByGroup`. Add group shortcuts in Photo Mode: `C` (activate `Cut` group / cycle with `Shift+C`), `M` (activate `Mask` group / cycle with `Shift+M`). |
| 5 | **Shared Across Photo & Video Modes** | All 4 grouped canvas tools remain usable in both Photo Studio and Video Motion tabs so users can rip, cutout, or brush-mask photos and playing video clips without switching tabs. |

---

## 3. Mathematical Sanity Check (Layout Footprint)

- **Before (8 flat buttons)**: $8 \times 86\text{ px} + 7 \times 4\text{ px (gaps)} + 12\text{ px (padding)} = \mathbf{728\text{ px}}$.
- **After (4 grouped slots)**: $4 \times 92\text{ px} + 3 \times 4\text{ px (gaps)} + 12\text{ px (padding)} = \mathbf{392\text{ px}}$.
- **Width reduction**: $\frac{728 - 392}{728} = \frac{336}{728} \approx \mathbf{46.15\%}$ narrower — fits comfortably on $768\text{ px}$ tablet viewports and sits cleanly above the Video Timeline dock.

---

## 4. Concrete Technical Changes

### 4.1 Core Registry (`src/core/registries/registry.ts`)
Extend `ToolPlugin` with optional group metadata:

```ts
export type ToolGroupId = 'cut' | 'mask';

export interface ToolPlugin {
  id: string;
  name: string;
  shortLabel: string;
  description: string;
  iconName: string;
  shortcut: string;
  cursor: string;
  group?: ToolGroupId;
  groupLabel?: string;       // 'Cut' | 'Mask'
  groupShortcut?: string;    // 'C' | 'M'
  groupOrder?: number;       // ordering within the group
  paramsSchema: ParamField[];
  renderOverlay?(overlay: ToolOverlayContext): void;
}
```

### 4.2 Tool Metadata (`src/plugins/tools/tools.ts`)
- Tag `ripLineTool` (`group: 'cut'`, `groupOrder: 0`), `freehandCutTool` (`group: 'cut'`, `groupOrder: 1`), `shapeCutTool` (`group: 'cut'`, `groupOrder: 2`).
- Tag `maskBrushTool` (`group: 'mask'`, `groupOrder: 0`), `maskGradientTool` (`group: 'mask'`, `groupOrder: 1`), `maskObjectTool` (`group: 'mask'`, `groupOrder: 2`).
- Leave `selectTransformTool` and `panHandTool` ungrouped (standalone primary pills).

### 4.3 Store State (`src/ui/store/useEditorStore.ts`)
- Add helper `isCuttingToolId(toolId: string): boolean` alongside existing `isMaskingToolId(toolId: string)`.
- Add `lastToolByGroup: Record<ToolGroupId, string>` initialized to `{ cut: 'rip-line', mask: 'mask-brush' }`.
- Update `setActiveTool(toolId)` so activating any grouped tool updates `lastToolByGroup[plugin.group] = toolId`.
- Add `activateToolGroup(group: ToolGroupId)` (activates `lastToolByGroup[group]`) and `cycleToolInGroup(group: ToolGroupId)` (cycles to the next sub-tool in `groupOrder`).
- Auto-sync Inspector tab sensibly: entering `mask` group switches Inspector to `'masks'` (existing behavior); entering `cut` group does not forcefully leave `'develop'` unless desired, or gently highlights Cut options at top of Inspector.

### 4.4 Floating Bottom Dock (`src/ui/toolbar/ToolRail.tsx` & `src/styles/studio.css`)
Render 4 dock slots:
1. `Select` (`MousePointer2`, `V`)
2. `Cut ▾` (renders active Cut sub-tool icon + `Cut` or active shortLabel, amber active indicator, split chevron button / long-press 350 ms on touch)
3. `Mask ▾` (renders active Mask sub-tool icon + `Mask` or active shortLabel, cyan/rose active indicator, split chevron button / long-press 350 ms on touch)
4. `Pan` (`Hand`, `H`)

**Flyout Popover**:
- Opens upward anchored to the group pill when clicking the `▾` chevron, clicking the active group pill a second time, or long-pressing on touch/stylus.
- Lists each sub-tool with icon, full name, 1-line hint, and shortcut badge (`R`, `L`, `S` or `B`, `G`, `W`).
- Dismisses on selection, outside click, or `Escape`.

### 4.5 Unified Floating Context HUD (`src/ui/canvas/CanvasWorkspace.tsx`)
Upgrade `.floating-context-bar` directly above `ToolRail`:
- **When `isCuttingToolId(activeToolId)`**:
  - Leading segmented switcher: `[ Rip | Freehand | Shape ]`
  - Divider `│`
  - Active sub-tool quick controls:
    - `Rip`: `[ Single | Multi ]` + (when Multi: queued line count + `Rip All (N)` + Clear `×`)
    - `Freehand`: `[ Punch | Trim | Copy ]`
    - `Shape`: `[ Ellipse | Circle | Rect | Heart | Star | Tri ]` + `[ Punch | Trim | Copy ]`
- **When `isMaskingToolId(activeToolId)`**:
  - Leading segmented switcher: `[ Brush | Gradient | Object ]`
  - Divider `│`
  - Active sub-tool quick controls (existing Brush `+`/`-`/tips, Gradient kind/mode/reverse/Done, Object method/boolean/Done) + `Ruby (O)` eye button + quick `Develop` jump button when editing an Adjustment Mask.
- **When `select-transform` with a single selection**: unchanged piece quick actions (`Re-roll Edge`, Flip H/V, Duplicate, Delete).

### 4.6 Inspector Cleanup (`src/ui/components/MaskingPanel.tsx` & `src/ui/panels/InspectorPanel.tsx`)
- Keep `MaskingPanel` synced cleanly with the active mask sub-tool while tightening/minimizing duplicate chrome so the right panel prioritizes **Target Mask Effect (`Cut / Hide Photo` vs. `Color / Tone`)**, **Mask Layers stack**, **Cutout Stamp library**, and **Feather/Invert/Refinement** controls.
- In `InspectorPanel`, ensure active Cut tool options stay concise and synchronized with the bottom HUD quick pills.

### 4.7 Keyboard Shortcuts (`src/ui/layout/EditorShell.tsx`)
- Preserve all direct tool keys: `V`, `R`, `L`, `S`, `B`, `G`, `W`, `H`.
- Add `C` → `activateToolGroup('cut')` (or `cycleToolInGroup('cut')` if already in Cut group / holding `Shift+C`).
- Add `M` → `activateToolGroup('mask')` (or `cycleToolInGroup('mask')` if already in Mask group / holding `Shift+M`).
- *(Note for Video Mode compatibility)*: When the Video Timeline is active, Razor Split uses `Cmd/Ctrl+K` (Premiere standard) and Play/Pause uses `Space`, avoiding conflicts with `C`/`M`/`R`/`L`/`S`/`B`/`G`/`W`.

---

## 5. Verification Plan

### Automated Checks
- `npm run build` (`tsc -b && vite build`) passes cleanly with zero TypeScript errors.
- `npm test` (existing Vitest suite + unit tests for `lastToolByGroup`, `activateToolGroup`, `cycleToolInGroup`, and `ToolPlugin` group ordering).

### Manual UI & Interaction Verification
1. Verify bottom dock renders exactly 4 primary pills (`Select`, `Cut ▾`, `Mask ▾`, `Pan`) at both desktop and $768\text{ px}$ tablet widths with no overflow.
2. Verify clicking `Cut` recalls last-used Cut sub-tool (`Rip` by default), inline HUD switches `Rip ↔ Freehand ↔ Shape` in 1 click, and `▾` flyout opens/closes cleanly via click and `Escape`.
3. Verify clicking `Mask` recalls last-used Mask sub-tool (`Brush` by default), inline HUD switches `Brush ↔ Gradient ↔ Object` in 1 click, and Ruby overlay (`O`), brush resize (`[`/`]`), and `Alt`/`X` toggles all behave identically to before.
4. Verify all direct shortcuts (`V`, `R`, `L`, `S`, `B`, `G`, `W`, `H`) and group shortcuts (`C`, `Shift+C`, `M`, `Shift+M`) work cleanly and never trigger inside text inputs.
