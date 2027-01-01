import type {
  ColorAdjustments,
  FragmentLayer,
  Point2D,
  PolygonWithHoles,
  ProjectDocument,
  Transform2D,
} from '@core/document/types';

export interface ParamFieldOption {
  label: string;
  value: string;
}

export interface ParamField {
  key: string;
  label: string;
  type: 'number' | 'color' | 'boolean' | 'select';
  defaultValue: number | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: ParamFieldOption[];
}

export function getDefaultParams(schema: ParamField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of schema) {
    out[field.key] = field.defaultValue;
  }
  return out;
}

export interface EdgeStyleRenderInput {
  /** Source photo image/canvas. */
  source: CanvasImageSource;
  sourceWidth: number;
  sourceHeight: number;
  /** Fragment polygon in source-photo pixel coordinates. */
  mask: PolygonWithHoles;
  /** Top-left offset of the target offscreen bitmap in source-photo coordinates. */
  offsetX: number;
  offsetY: number;
  /** Scale factor from source-photo pixels to target bitmap pixels. */
  scale: number;
  /** Deterministic seed for reproducible edge fibers/teeth. */
  seed: number;
  params: Record<string, unknown>;
  /**
   * Optional pre-aligned, pre-developed tight ROI bitmap (`targetW x targetH`) for scene-linear RAW fragments.
   * When present, `drawAlignedSourceImage` draws it `1:1` inside the craft clip so paper fibers stay pure white!
   */
  preAlignedRoiSource?: CanvasImageSource;
}

export interface EdgeStylePlugin {
  id: string;
  name: string;
  description: string;
  paramsSchema: ParamField[];
  /** Extra padding (in source-photo pixels) required outside `mask` bounds for borders/fibers. */
  getPadding(params: Record<string, unknown>): number;
  /** Renders the clipped & edge-styled photo fragment onto `ctx`. */
  renderFragment(ctx: CanvasRenderingContext2D, input: EdgeStyleRenderInput): void;
}

export interface BackgroundPlugin {
  id: string;
  name: string;
  paramsSchema: ParamField[];
  renderBackground(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    params: Record<string, unknown>,
    isExport: boolean
  ): void;
}

export interface FilterPresetPlugin {
  id: ColorAdjustments['preset'];
  name: string;
}

export interface ActiveGradientGizmoOverlay {
  layerId: string;
  maskId: string;
  startCanvas: Point2D;
  endCanvas: Point2D;
  midpoint: number;
  kind: 'linear' | 'radial' | 'reflected';
  reversed: boolean;
  activeHandle?: 'start' | 'end' | 'midpoint' | null;
}

export interface ActiveCutoutStampGizmoOverlay {
  targetLayerId: string;
  sourceLayer: FragmentLayer;
  stampTransform: Transform2D;
}

export interface WandLiveFeedbackOverlay {
  seedCanvas: Point2D;
  currentCanvas: Point2D;
  tolerance: number;
  mode: 'replace' | 'add' | 'subtract' | 'intersect';
}

export interface ActiveCropGizmoOverlay {
  layerId: string;
  assetId: string;
  assetWidth: number;
  assetHeight: number;
  /** Transform with live straighten rotation applied (in active workspace coordinates). */
  liveTransform: Transform2D;
  rect: { x: number; y: number; width: number; height: number };
  straightenDeg: number;
  activeHandle: string | null;
}

export interface ToolOverlayContext {
  ctx: CanvasRenderingContext2D;
  viewportZoom: number;
  toolParams: Record<string, unknown>;
  activeStroke: Point2D[];
  queuedStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;
  hoverCanvasPt: Point2D | null;
  altPressed: boolean;
  selectedLayers: FragmentLayer[];
  activeGradientGizmo?: ActiveGradientGizmoOverlay | null;
  activeCutoutStampGizmo?: ActiveCutoutStampGizmoOverlay | null;
  activeCropGizmo?: ActiveCropGizmoOverlay | null;
  wandFeedback?: WandLiveFeedbackOverlay | null;
}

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

export type ToolDockSlot =
  | { kind: 'standalone'; tool: ToolPlugin }
  | {
      kind: 'group';
      group: ToolGroupId;
      groupLabel: string;
      groupShortcut: string;
      tools: ToolPlugin[];
    };

export function getToolsInGroup(
  group: ToolGroupId,
  tools: ToolPlugin[] = toolRegistry.list()
): ToolPlugin[] {
  return tools
    .filter((t) => t.group === group)
    .sort((a, b) => (a.groupOrder ?? 0) - (b.groupOrder ?? 0));
}

export function buildToolDockSlots(
  tools: ToolPlugin[] = toolRegistry.list()
): ToolDockSlot[] {
  const slots: ToolDockSlot[] = [];
  const emittedGroups = new Set<ToolGroupId>();

  for (const tool of tools) {
    if (!tool.group) {
      slots.push({ kind: 'standalone', tool });
      continue;
    }
    if (emittedGroups.has(tool.group)) continue;
    emittedGroups.add(tool.group);

    const groupTools = getToolsInGroup(tool.group, tools);
    const defaultLabel = tool.group === 'cut' ? 'Cut' : 'Mask';
    const defaultShortcut = tool.group === 'cut' ? 'C' : 'M';
    slots.push({
      kind: 'group',
      group: tool.group,
      groupLabel: groupTools[0]?.groupLabel ?? defaultLabel,
      groupShortcut: groupTools[0]?.groupShortcut ?? defaultShortcut,
      tools: groupTools,
    });
  }

  return slots;
}

export interface ExportContext {
  document: ProjectDocument;
  getAssetBlob: (assetId: string) => Promise<Blob | undefined>;
  renderFullCanvas: (maxDimension: number, transparentIfSupported: boolean) => Promise<HTMLCanvasElement>;
}

export interface ExportOptions {
  maxDimension: number; // e.g., 1920, 2560, 4096
  quality: number;      // 0.1 to 1.0
}

export interface ExporterPlugin {
  id: string;
  name: string;
  extension: string;
  mimeType: string;
  isImageExport: boolean;
  supportsQuality: boolean;
  exportFile(context: ExportContext, options: ExportOptions): Promise<Blob>;
}

export class PluginRegistry<T extends { id: string }> {
  private items = new Map<string, T>();

  register(plugin: T): void {
    this.items.set(plugin.id, plugin);
  }

  get(id: string): T | undefined {
    return this.items.get(id);
  }

  getOrFirst(id: string): T {
    const found = this.items.get(id);
    if (found) return found;
    const first = this.items.values().next().value;
    if (!first) {
      throw new Error(`Registry is empty when looking up "${id}"`);
    }
    return first;
  }

  list(): T[] {
    return Array.from(this.items.values());
  }
}

export const edgeStyleRegistry = new PluginRegistry<EdgeStylePlugin>();
export const backgroundRegistry = new PluginRegistry<BackgroundPlugin>();
export const filterPresetRegistry = new PluginRegistry<FilterPresetPlugin>();
export const toolRegistry = new PluginRegistry<ToolPlugin>();
export const exporterRegistry = new PluginRegistry<ExporterPlugin>();
