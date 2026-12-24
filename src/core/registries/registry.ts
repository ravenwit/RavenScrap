import type {
  ColorAdjustments,
  FragmentLayer,
  Point2D,
  PolygonWithHoles,
  ProjectDocument,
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
  /** Returns effective adjustments or pixel transform descriptor. */
  transformAdjustments(base: ColorAdjustments): {
    brightness: number;
    contrast: number;
    saturation: number;
    sepia: number;
    grayscale: number;
    warmTint: number;
  };
}

export interface ToolOverlayContext {
  ctx: CanvasRenderingContext2D;
  viewportZoom: number;
  toolParams: Record<string, unknown>;
  activeStroke: Point2D[];
  queuedStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;
  selectedLayers: FragmentLayer[];
}

export interface ToolPlugin {
  id: string;
  name: string;
  shortLabel: string;
  description: string;
  iconName: string;
  shortcut: string;
  cursor: string;
  paramsSchema: ParamField[];
  renderOverlay?(overlay: ToolOverlayContext): void;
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
