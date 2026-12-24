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

export type DevelopPresetId =
  | 'none'
  | 'bw'
  | 'sepia'
  | 'vintage'
  | 'high-contrast'
  | 'matte-cinema'
  | 'teal-amber';

export interface ToneCurveSettings {
  /** Control points [x, y] in [0..1, 0..1], sorted by x. */
  master: Point2D[];
  r: Point2D[];
  g: Point2D[];
  b: Point2D[];
  /** Lightroom-style parametric curve region sliders (-100 to 100). */
  parametricHighlights: number;
  parametricLights: number;
  parametricDarks: number;
  parametricShadows: number;
}

export type HslBandId =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

export interface HslBandAdjustment {
  hue: number;        // -100 to 100
  saturation: number; // -100 to 100
  luminance: number;  // -100 to 100
}

export type HslMixerSettings = Record<HslBandId, HslBandAdjustment>;

export interface ColorWheelZone {
  hue: number;        // 0 to 360 degrees
  saturation: number; // 0 to 100
  luminance: number;  // -100 to 100
}

export interface ColorGradingSettings {
  shadows: ColorWheelZone;
  midtones: ColorWheelZone;
  highlights: ColorWheelZone;
  blending: number; // 0 to 100 (default 50)
  balance: number;  // -100 to 100 (default 0)
}

export interface FilmGrainSettings {
  amount: number;    // 0 to 100
  size: number;      // 10 to 100 (default 35)
  roughness: number; // 0 to 100 (default 50)
}

export interface DetailEffectsSettings {
  texture: number;    // -100 to 100
  clarity: number;    // -100 to 100
  sharpening: number; // 0 to 100
  dehaze: number;     // -100 to 100
  grain: FilmGrainSettings;
}

/**
 * Full Lightroom-grade Develop settings (backward-compatible superset of v0.1 ColorAdjustments).
 */
export interface ColorAdjustments {
  preset: DevelopPresetId;
  // White balance
  temperature: number; // -100 to 100
  tint: number;        // -100 to 100
  // Basic tone
  exposure: number;    // -3.0 to +3.0 EV
  brightness: number;  // -100 to 100 (legacy & quick trim)
  contrast: number;    // -100 to 100
  highlights: number;  // -100 to 100
  shadows: number;     // -100 to 100
  whites: number;      // -100 to 100
  blacks: number;      // -100 to 100
  vibrance: number;    // -100 to 100
  saturation: number;  // -100 to 100
  // Pro modules
  curves: ToneCurveSettings;
  hsl: HslMixerSettings;
  grading: ColorGradingSettings;
  details: DetailEffectsSettings;
}

export type PhotoDevelopSettings = ColorAdjustments;

/**
 * Non-destructive Photoshop-style Layer Transparency Mask (white = visible, black = hidden).
 * Stored in normalized [0..asset.width, 0..asset.height] source space so ripping or changing
 * craft edge styles preserves exact sub-pixel mask registration!
 */
export interface LayerMaskConfig {
  /** Key in ProjectDocument.assets (stored as lossless grayscale/alpha PNG blob) or runtime mask pool. */
  maskId: string;
  enabled: boolean;
  inverted: boolean;
  feather: number; // 0 to 30 px
}

/**
 * Stackable Lightroom / Photoshop Clipped Local Adjustment Mask Layer.
 * Applies a full independent PhotoDevelopSettings suite strictly through the painted brush mask.
 */
export interface AdjustmentMaskLayer {
  id: string;
  name: string;
  maskId: string;
  enabled: boolean;
  inverted: boolean;
  opacity: number; // 0 to 1
  feather: number; // 0 to 30 px
  develop: PhotoDevelopSettings;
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
  /** Optional Photoshop-style non-destructive brush erase/reveal transparency mask. */
  layerMask?: LayerMaskConfig;
  /** Optional stack of Lightroom/Photoshop local adjustment brush masks. */
  adjustmentMasks?: AdjustmentMaskLayer[];
}

export interface ImageAssetMeta {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  /** Content hash for deduplication in IndexedDB and .ravenscrap.zip archives. */
  hash: string;
  /** True when this asset blob stores a painted grayscale brush mask PNG rather than a user photo. */
  isMaskAsset?: boolean;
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

export const HSL_BAND_IDS: HslBandId[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'aqua',
  'blue',
  'purple',
  'magenta',
];

export function createDefaultCurves(): ToneCurveSettings {
  return {
    master: [
      [0, 0],
      [1, 1],
    ],
    r: [
      [0, 0],
      [1, 1],
    ],
    g: [
      [0, 0],
      [1, 1],
    ],
    b: [
      [0, 0],
      [1, 1],
    ],
    parametricHighlights: 0,
    parametricLights: 0,
    parametricDarks: 0,
    parametricShadows: 0,
  };
}

export function createDefaultHslMixer(): HslMixerSettings {
  return {
    red: { hue: 0, saturation: 0, luminance: 0 },
    orange: { hue: 0, saturation: 0, luminance: 0 },
    yellow: { hue: 0, saturation: 0, luminance: 0 },
    green: { hue: 0, saturation: 0, luminance: 0 },
    aqua: { hue: 0, saturation: 0, luminance: 0 },
    blue: { hue: 0, saturation: 0, luminance: 0 },
    purple: { hue: 0, saturation: 0, luminance: 0 },
    magenta: { hue: 0, saturation: 0, luminance: 0 },
  };
}

export function createDefaultColorGrading(): ColorGradingSettings {
  return {
    shadows: { hue: 220, saturation: 0, luminance: 0 },
    midtones: { hue: 40, saturation: 0, luminance: 0 },
    highlights: { hue: 45, saturation: 0, luminance: 0 },
    blending: 50,
    balance: 0,
  };
}

export function createDefaultDetailEffects(): DetailEffectsSettings {
  return {
    texture: 0,
    clarity: 0,
    sharpening: 0,
    dehaze: 0,
    grain: {
      amount: 0,
      size: 35,
      roughness: 50,
    },
  };
}

export function createDefaultColorAdjustments(): ColorAdjustments {
  return {
    preset: 'none',
    temperature: 0,
    tint: 0,
    exposure: 0,
    brightness: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    vibrance: 0,
    saturation: 0,
    curves: createDefaultCurves(),
    hsl: createDefaultHslMixer(),
    grading: createDefaultColorGrading(),
    details: createDefaultDetailEffects(),
  };
}

/**
 * Hydrates partial or v0.1 legacy ColorAdjustments into a complete, deep-cloned ColorAdjustments object.
 */
export function normalizeColorAdjustments(
  partial?: Partial<ColorAdjustments> | null
): ColorAdjustments {
  const base = createDefaultColorAdjustments();
  if (!partial) return base;

  const curves = partial.curves;
  const hsl = partial.hsl;
  const grading = partial.grading;
  const details = partial.details;

  const nextHsl = createDefaultHslMixer();
  if (hsl) {
    for (const band of HSL_BAND_IDS) {
      if (hsl[band]) {
        nextHsl[band] = {
          hue: Number(hsl[band].hue ?? 0),
          saturation: Number(hsl[band].saturation ?? 0),
          luminance: Number(hsl[band].luminance ?? 0),
        };
      }
    }
  }

  return {
    preset: partial.preset ?? 'none',
    temperature: Number(partial.temperature ?? 0),
    tint: Number(partial.tint ?? 0),
    exposure: Number(partial.exposure ?? 0),
    brightness: Number(partial.brightness ?? 0),
    contrast: Number(partial.contrast ?? 0),
    highlights: Number(partial.highlights ?? 0),
    shadows: Number(partial.shadows ?? 0),
    whites: Number(partial.whites ?? 0),
    blacks: Number(partial.blacks ?? 0),
    vibrance: Number(partial.vibrance ?? 0),
    saturation: Number(partial.saturation ?? 0),
    curves: curves
      ? {
          master: curves.master?.length >= 2 ? curves.master.map((p) => [p[0], p[1]]) : base.curves.master,
          r: curves.r?.length >= 2 ? curves.r.map((p) => [p[0], p[1]]) : base.curves.r,
          g: curves.g?.length >= 2 ? curves.g.map((p) => [p[0], p[1]]) : base.curves.g,
          b: curves.b?.length >= 2 ? curves.b.map((p) => [p[0], p[1]]) : base.curves.b,
          parametricHighlights: Number(curves.parametricHighlights ?? 0),
          parametricLights: Number(curves.parametricLights ?? 0),
          parametricDarks: Number(curves.parametricDarks ?? 0),
          parametricShadows: Number(curves.parametricShadows ?? 0),
        }
      : base.curves,
    hsl: nextHsl,
    grading: grading
      ? {
          shadows: { ...base.grading.shadows, ...(grading.shadows ?? {}) },
          midtones: { ...base.grading.midtones, ...(grading.midtones ?? {}) },
          highlights: { ...base.grading.highlights, ...(grading.highlights ?? {}) },
          blending: Number(grading.blending ?? 50),
          balance: Number(grading.balance ?? 0),
        }
      : base.grading,
    details: details
      ? {
          texture: Number(details.texture ?? 0),
          clarity: Number(details.clarity ?? 0),
          sharpening: Number(details.sharpening ?? 0),
          dehaze: Number(details.dehaze ?? 0),
          grain: {
            ...base.details.grain,
            ...(details.grain ?? {}),
          },
        }
      : base.details,
  };
}

export function cloneColorAdjustments(c: ColorAdjustments): ColorAdjustments {
  return normalizeColorAdjustments(c);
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
    color: createDefaultColorAdjustments(),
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
    adjustmentMasks: [],
  };
}
