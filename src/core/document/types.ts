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

export const TICKS_PER_SECOND = 600; // lcm(12, 24, 25, 30, 50, 60)

export type MediaKind = 'image' | 'video' | 'audio' | 'mask';

export interface MediaAssetMeta {
  id: string;
  name: string;
  kind?: MediaKind; // defaults to 'image' (or 'mask' when isMaskAsset)
  mimeType: string;
  width: number;  // 0 for pure audio
  height: number; // 0 for pure audio
  /** Content hash for deduplication in IndexedDB and .ravenscrap.zip archives. */
  hash: string;
  /** True when this asset blob stores a painted grayscale brush mask PNG rather than a user photo. */
  isMaskAsset?: boolean;
  /** Video & audio natural duration in canonical ticks (600 ticks/sec). */
  durationTicks?: number;
  /** Source video frame rate (estimated or probed). */
  fps?: number;
  /** True when a video container includes an embedded audio stream. */
  hasAudio?: boolean;
  /** Audio sample rate (e.g., 48000). */
  sampleRate?: number;
  /** Audio channel count (1 or 2). */
  channels?: number;
  /** Compact normalized [0..1] peak amplitude array for instant timeline waveform drawing. */
  waveformPeaks?: number[];
  /** Stored media byte size for IndexedDB quota telemetry. */
  byteSize?: number;
  /** Persistence mode: local IndexedDB blob or external file relink. */
  storageMode?: 'indexeddb' | 'external-relink';
  /** True when backed by a camera RAW sensor file / Float16 linear Smart Preview. */
  isRaw?: boolean;
  /** Decoded camera make & model (e.g., "Canon EOS R5", "Apple iPhone 15 Pro"). */
  rawCameraName?: string;
  /** Full upright sensor crop dimensions prior to 4096px canonical normalization. */
  rawOriginalWidth?: number;
  rawOriginalHeight?: number;
}

/** Backward-compatible alias for MediaAssetMeta. */
export type ImageAssetMeta = MediaAssetMeta;

export interface FragmentLayer {
  id: string;
  name: string;
  assetId: string;
  /** Visual media backing kind (defaults to 'image'). */
  mediaKind?: 'image' | 'video';
  /** Photo Mode visibility. */
  visible: boolean;
  /** Independent Video Mode visibility (defaults to true). */
  visibleInVideo?: boolean;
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
  /** Optional ID of the Photoshop-style LayerGroup containing this layer. */
  groupId?: string;
}

/**
 * Photoshop-style collapsible layer group folder.
 * Member layers reference this group via `FragmentLayer.groupId` and occupy a contiguous slice
 * of `ProjectDocument.layers` (bottom-to-top).
 */
export interface LayerGroup {
  id: string;
  name: string;
  /** Non-destructive Photo Mode visibility (hides members without mutating their individual flags). */
  visible: boolean;
  /** Independent non-destructive Video Mode visibility (defaults to true). */
  visibleInVideo?: boolean;
  /** Non-destructive group lock (locks all members without mutating their individual flags). */
  locked: boolean;
  /** Collapsed state in the Layers panel tree. */
  collapsed: boolean;
  /** Oriented bounding box display angle in radians (tracks collective group rotations & flips). */
  rotation?: number;
}

export type MaskAnimatableChannel =
  | 'maskX'
  | 'maskY'
  | 'maskScaleX'
  | 'maskScaleY'
  | 'maskRotation'
  | 'maskOpacity';

export type VideoAnimatableChannel =
  | 'x'
  | 'y'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'anchorX'
  | 'anchorY'
  | 'opacity'
  | 'shadowBlur'
  | 'shadowLift'
  | 'exposure'
  | 'contrast'
  | 'saturation'
  | 'temperature'
  | 'blur'
  | 'developMix' // 0..1 smooth GPU blend between base image & full Lightroom Develop
  | MaskAnimatableChannel;

export type AudioAnimatableChannel = 'volume'; // 0..2 linear gain

export type KeyframeEasing = 'linear' | 'hold' | 'cubic-bezier';

export interface Keyframe {
  id: string;
  /** Integer tick on TICKS_PER_SECOND (600) grid. */
  tick: number;
  value: number;
  easing: KeyframeEasing;
  /** [x1, y1, x2, y2], with x1 & x2 in [0, 1]; y1/y2 may overshoot for paper-snap bounce. */
  bezier?: [number, number, number, number];
}

export interface ClipTransition {
  kind: 'cross-dissolve' | 'dip-to-black';
  durationTicks: number;
}

export interface VideoClip {
  id: string;
  trackId: string;
  /** 1:1 link to FragmentLayer (photo or video craft layer). */
  layerId: string;
  /** Sequence start tick (inclusive). */
  inTick: number;
  /** Sequence end tick (exclusive). */
  outTick: number;
  /** Media trim start in source ticks (0 for static photos). */
  sourceInTick: number;
  /** Playback speed: [0.25..4.0] forward or [-4.0..-0.25] reverse. */
  speed: number;
  linkedAudioClipId?: string;
  /** True until moved/keyframed in Video Mode (tracks Photo layout via center-anchored bijection). */
  syncTransformWithPhoto: boolean;
  /** Independent Video Mode pose in Video Sequence coordinates. */
  videoTransform?: Transform2D;
  keyframes: Partial<Record<VideoAnimatableChannel, Keyframe[]>>;
  adjustmentMaskKeyframes?: Record<
    string,
    Partial<Record<MaskAnimatableChannel, Keyframe[]>>
  >;
  /** Optional posterize-time rate (e.g., 6, 8, or 12 fps) for stop-motion paper flutter. */
  stopMotionFps?: number;
  transitionIn?: ClipTransition;
  transitionOut?: ClipTransition;
}

export type AudioFadeCurve =
  | 'linear'
  | 'constant-power'
  | 'exponential'
  | 's-curve'
  | 'ease-in'
  | 'ease-out';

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
  /** Base linear volume gain (0..2). */
  gain: number;
  fadeInTicks: number;
  fadeOutTicks: number;
  /** Perceptual / easing curve applied to fade-in ramp (defaults to 'linear'). */
  fadeInCurve?: AudioFadeCurve;
  /** Perceptual / easing curve applied to fade-out ramp (defaults to 'linear'). */
  fadeOutCurve?: AudioFadeCurve;
  keyframes: Partial<Record<AudioAnimatableChannel, Keyframe[]>>;
}

export interface TimelineTrack {
  id: string;
  kind: 'video' | 'audio';
  /** V1, V2, ... / A1, A2, ... */
  name: string;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  /** Video track visibility. */
  visible: boolean;
}

export interface TimelineMarker {
  id: string;
  tick: number;
  label: string;
  color: string;
}

export type TimelineFps = 12 | 24 | 25 | 30 | 50 | 60;

/** Controls how Photo Studio coordinates map into a differently-sized Video Sequence frame. */
export type PhotoToVideoFitMode = 'contain' | 'cover' | 'native';

export interface TimelineDocument {
  /** Independent even integer width (e.g., 1920 or 1080). */
  width: number;
  /** Independent even integer height (e.g., 1080 or 1920). */
  height: number;
  /** When true, Video Sequence dimensions automatically mirror even-clamped Photo Artboard dimensions. */
  matchCanvasDimensions?: boolean;
  /** Proportional mapping strategy when Video Sequence dimensions differ from Photo Artboard (default: 'contain'). */
  photoFitMode?: PhotoToVideoFitMode;
  fps: TimelineFps;
  durationTicks: number;
  tracks: TimelineTrack[];
  videoClips: VideoClip[];
  audioClips: AudioClip[];
  markers: TimelineMarker[];
  /**
   * Layer IDs preserved in `doc.layers` (Photo Studio / Craft Layers) that were explicitly
   * removed from the video timeline (Premiere Project Bin vs. Timeline separation).
   */
  unplacedLayerIds?: string[];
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
  schemaVersion: 1 | 2;
  id: string;
  name: string;
  updatedAt: number;
  canvas: CanvasConfig;
  assets: Record<string, MediaAssetMeta>;
  /** Ordered bottom-to-top. */
  layers: FragmentLayer[];
  /** Optional Photoshop-style collapsible layer groups/folders. */
  groups?: LayerGroup[];
  /** Present in v2; auto-hydrated on load for v1 projects. */
  timeline?: TimelineDocument;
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

export function createDefaultTimeline(
  durationSeconds = 10,
  width = 1920,
  height = 1080,
  fps: TimelineFps = 30,
  matchCanvasDimensions = false,
  photoFitMode: PhotoToVideoFitMode = 'contain'
): TimelineDocument {
  return {
    width: Math.max(64, Math.min(4096, Math.round(width / 2) * 2)),
    height: Math.max(64, Math.min(4096, Math.round(height / 2) * 2)),
    matchCanvasDimensions,
    photoFitMode,
    fps,
    durationTicks: Math.max(TICKS_PER_SECOND, Math.round(durationSeconds * TICKS_PER_SECOND)),
    tracks: [
      {
        id: 'track_v1',
        kind: 'video',
        name: 'V1',
        muted: false,
        solo: false,
        locked: false,
        visible: true,
      },
      {
        id: 'track_a1',
        kind: 'audio',
        name: 'A1',
        muted: false,
        solo: false,
        locked: false,
        visible: true,
      },
    ],
    videoClips: [],
    audioClips: [],
    markers: [],
  };
}

export function createEmptyDocument(name = 'Untitled RavenScrap'): ProjectDocument {
  const defaultWidth = 1920;
  const defaultHeight = 1440;
  return {
    schemaVersion: 2,
    id: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    updatedAt: Date.now(),
    canvas: {
      width: defaultWidth,
      height: defaultHeight,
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
    timeline: createDefaultTimeline(10, defaultWidth, defaultHeight, 30, true, 'contain'),
  };
}

export function createFullPhotoLayer(params: {
  id: string;
  name: string;
  asset: MediaAssetMeta;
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
  const mediaKind: 'image' | 'video' = asset.kind === 'video' ? 'video' : 'image';

  return {
    id,
    name,
    assetId: asset.id,
    mediaKind,
    visible: true,
    visibleInVideo: true,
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

/**
 * Computes a centered aspect-preserving `contain` transform placing an `assetWidth × assetHeight`
 * image cleanly inside a `targetWidth × targetHeight` frame (evaluates to exact 1:1 when sizes match).
 */
export function createContainedSnapshotTransform(
  assetWidth: number,
  assetHeight: number,
  targetWidth: number,
  targetHeight: number
): Transform2D {
  const w = Math.max(1, assetWidth);
  const h = Math.max(1, assetHeight);
  const tw = Math.max(1, targetWidth);
  const th = Math.max(1, targetHeight);
  const fitScale = Math.min(tw / w, th / h);
  return {
    x: tw * 0.5,
    y: th * 0.5,
    anchorX: w * 0.5,
    anchorY: h * 0.5,
    scaleX: fitScale,
    scaleY: fitScale,
    rotation: 0,
    flipX: false,
    flipY: false,
  };
}

/**
 * Creates a pixel-registered artboard/frame snapshot `FragmentLayer`:
 * - Clean Cut edge (`borderWidth: 0`) so snapshot edges stay crisp while remaining tearable.
 * - Neutral Develop, `paperGrain: 0`, and `shadow.enabled: false` so effects aren't double-applied.
 * - Default transform maps `[0..asset.width, 0..asset.height]` edge-to-edge onto `[0..canvasWidth, 0..canvasHeight]`.
 */
export function createSnapshotPhotoLayer(params: {
  id: string;
  name: string;
  asset: MediaAssetMeta;
  canvasWidth: number;
  canvasHeight: number;
  seed?: number;
  transform?: Transform2D;
}): FragmentLayer {
  const { id, name, asset, canvasWidth, canvasHeight, seed, transform } = params;
  const w = Math.max(1, asset.width);
  const h = Math.max(1, asset.height);
  const cw = Math.max(1, canvasWidth);
  const ch = Math.max(1, canvasHeight);
  const rectRing: Ring2D = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];

  const resolvedTransform: Transform2D = transform ?? {
    x: cw * 0.5,
    y: ch * 0.5,
    anchorX: w * 0.5,
    anchorY: h * 0.5,
    scaleX: cw / w,
    scaleY: ch / h,
    rotation: 0,
    flipX: false,
    flipY: false,
  };

  return {
    id,
    name,
    assetId: asset.id,
    mediaKind: 'image',
    visible: true,
    visibleInVideo: true,
    locked: false,
    mask: {
      outer: rectRing,
      holes: [],
    },
    transform: resolvedTransform,
    edgeStyle: {
      styleId: 'clean',
      seed: seed ?? Math.floor(Math.random() * 0x7fffffff),
      params: {
        borderWidth: 0,
        borderColor: '#ffffff',
      },
    },
    appearance: {
      ...createDefaultAppearance(),
      opacity: 1,
      blendMode: 'source-over',
      shadow: {
        enabled: false,
        blur: 14,
        offsetX: 3,
        offsetY: 6,
        color: 'rgba(0, 0, 0, 0.34)',
      },
      paperGrain: 0,
      color: createDefaultColorAdjustments(),
    },
    adjustmentMasks: [],
  };
}

