export type Point2D = [number, number];

/** Open polygon ring of >= 3 vertices in 2D coordinates. */
export type Ring2D = Point2D[];

/** A single connected polygon region with an outer boundary and zero or more inner holes. */
export interface PolygonWithHoles {
  outer: Ring2D;
  holes: Ring2D[];
}

export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'luminosity';

export interface Transform2D {
  /** Canvas X coordinate of the fragment's anchor point. */
  x: number;
  /** Canvas Y coordinate of the fragment's anchor point. */
  y: number;
  /** Source-photo X coordinate of the fragment's pivot/anchor (typically mask centroid). */
  anchorX: number;
  /** Source-photo Y coordinate of the fragment's pivot/anchor (typically mask centroid). */
  anchorY: number;
  scaleX: number;
  scaleY: number;
  /** Rotation angle in radians. */
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

export interface EdgeStyleConfig {
  styleId: string;
  /** Deterministic integer seed so procedural torn fibers never flicker across frames/exports. */
  seed: number;
  params: Record<string, unknown>;
}

export interface ShadowConfig {
  enabled: boolean;
  blur: number;
  offsetX: number;
  offsetY: number;
  color: string;
}

export interface ColorAdjustments {
  brightness: number; // -100 to 100 (0 = neutral)
  contrast: number;   // -100 to 100 (0 = neutral)
  saturation: number; // -100 to 100 (0 = neutral)
  preset: 'none' | 'bw' | 'sepia' | 'vintage' | 'high-contrast';
}

export interface LayerAppearance {
  opacity: number; // 0 to 1
  blendMode: BlendMode;
  shadow: ShadowConfig;
  /** Paper fiber grain intensity (0 to 1). */
  paperGrain: number;
  color: ColorAdjustments;
}

export interface FragmentLayer {
  id: string;
  name: string;
  assetId: string;
  visible: boolean;
  locked: boolean;
  /** Polygon mask in source-photo pixel coordinates [0..asset.width, 0..asset.height]. */
  mask: PolygonWithHoles;
  transform: Transform2D;
  edgeStyle: EdgeStyleConfig;
  appearance: LayerAppearance;
}

export interface ImageAssetMeta {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  /** Content hash for deduplication in IndexedDB and .ravenscrap.zip archives. */
  hash: string;
}

export interface BackgroundConfig {
  pluginId: string;
  params: Record<string, unknown>;
}

export interface CanvasConfig {
  width: number;
  height: number;
  background: BackgroundConfig;
}

export interface ProjectDocument {
  schemaVersion: 1;
  id: string;
  name: string;
  updatedAt: number;
  canvas: CanvasConfig;
  assets: Record<string, ImageAssetMeta>;
  /** Ordered bottom-to-top. */
  layers: FragmentLayer[];
}

export function createDefaultAppearance(): LayerAppearance {
  return {
    opacity: 1,
    blendMode: 'source-over',
    shadow: {
      enabled: true,
      blur: 14,
      offsetX: 3,
      offsetY: 6,
      color: 'rgba(0, 0, 0, 0.34)',
    },
    paperGrain: 0.14,
    color: {
      brightness: 0,
      contrast: 0,
      saturation: 0,
      preset: 'none',
    },
  };
}

export function createDefaultEdgeStyle(seed?: number): EdgeStyleConfig {
  return {
    styleId: 'torn-paper',
    seed: seed ?? Math.floor(Math.random() * 0x7fffffff),
    params: {
      roughness: 7,
      fiberWidth: 5,
      paperColor: '#f7f3ea',
      detail: 3,
    },
  };
}

export function createEmptyDocument(name = 'Untitled RavenScrap'): ProjectDocument {
  return {
    schemaVersion: 1,
    id: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    updatedAt: Date.now(),
    canvas: {
      width: 1920,
      height: 1440,
      background: {
        pluginId: 'paper-grain',
        params: {
          baseColor: '#ebe4d6',
          grainIntensity: 0.25,
        },
      },
    },
    assets: {},
    layers: [],
  };
}

export function createFullPhotoLayer(params: {
  id: string;
  name: string;
  asset: ImageAssetMeta;
  canvasWidth: number;
  canvasHeight: number;
  seed?: number;
  offsetIndex?: number;
}): FragmentLayer {
  const { id, name, asset, canvasWidth, canvasHeight, seed, offsetIndex = 0 } = params;
  const w = asset.width;
  const h = asset.height;
  const rectRing: Ring2D = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  // Fit comfortably inside 65% of canvas so multiple photos are easy to grab and tear
  const maxTargetW = canvasWidth * 0.65;
  const maxTargetH = canvasHeight * 0.65;
  const fitScale = Math.min(1, maxTargetW / Math.max(1, w), maxTargetH / Math.max(1, h));
  const cascade = (offsetIndex % 6) * 28;

  return {
    id,
    name,
    assetId: asset.id,
    visible: true,
    locked: false,
    mask: {
      outer: rectRing,
      holes: [],
    },
    transform: {
      x: canvasWidth / 2 + cascade,
      y: canvasHeight / 2 + cascade,
      anchorX: w / 2,
      anchorY: h / 2,
      scaleX: fitScale,
      scaleY: fitScale,
      rotation: 0,
      flipX: false,
      flipY: false,
    },
    edgeStyle: createDefaultEdgeStyle(seed),
    appearance: createDefaultAppearance(),
  };
}
