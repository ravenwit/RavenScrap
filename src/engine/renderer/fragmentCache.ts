import type {
  AdjustmentMaskLayer,
  FragmentLayer,
  MediaKind,
} from '@core/document/types';
import { getPolygonBounds } from '@core/geometry/polygon';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import {
  developLinearRawRoiToRgba8,
  type LinearLocalMaskSpec,
} from '@core/imaging/rawDevelopKernel';
import { edgeStyleRegistry } from '@core/registries/registry';
import type {
  EvaluatedGpuColor,
  EvaluatedMaskTransform,
} from '@core/timeline/evaluator';
import {
  linearRawCache,
  type LinearRawCacheInput,
} from '@engine/media/linearRawCache';
import {
  drawAlignedMaskToContext,
  sampleAlignedMaskAlpha,
  type MaskRuntime,
} from '@engine/storage/maskStorage';
import { drawPaperFiberOverlay } from '@plugins/backgrounds/backgrounds';
import {
  bakeVideoEdgeLayers,
  type BakedVideoEdgeLayers,
} from '@plugins/edge-styles/videoEdgeBake';
import { applyColorAdjustmentsToCanvas } from '@plugins/filters/colorFilters';

export interface LoadedAssetRuntime {
  id: string;
  kind?: MediaKind;
  blob: Blob;
  objectUrl: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  thumbUrl: string;
  /** Content hash for linearRawCache & IndexedDB lookup. */
  hash?: string;
  /** True when backed by a camera RAW file / Float16 scene-linear Smart Preview. */
  isRaw?: boolean;
  /** True during Stage 1 (<20ms embedded JPEG preview) while Stage 2 Worker finishes Float16 decode. */
  isRawDeveloping?: boolean;
  /** Monotonic counter bumped when Stage 2 completes or wakes from IndexedDB to invalidate caches. */
  rawVersion?: number;
  /** Optional cold original RAW File/Blob handle (disk-backed, ~0 B RAM) when `blob` holds `neutralBlob`. */
  rawSourceBlob?: Blob;
  /** Human-readable camera make & model (e.g., "Canon EOS R5"). */
  rawCameraName?: string;
  posterCanvas?: HTMLCanvasElement;
  audioBuffer?: AudioBuffer | null;
  durationTicks?: number;
  hasAudio?: boolean;
  waveformPeaks?: number[];
}

export interface RenderedFragmentBitmap {
  canvas: HTMLCanvasElement;
  /** Top-left X of this bitmap in source-photo coordinates. */
  offsetX: number;
  /** Top-left Y of this bitmap in source-photo coordinates. */
  offsetY: number;
  /** Bitmap pixels per source-photo pixel. */
  scale: number;
  byteSize: number;
}

interface CacheEntry extends RenderedFragmentBitmap {
  key: string;
  signature: string;
}

const SCALE_BUCKETS = [0.2, 0.35, 0.5, 0.75, 1.0, 1.4];

function pickScaleBucket(desiredScale: number): number {
  for (const b of SCALE_BUCKETS) {
    if (desiredScale <= b * 1.12) return b;
  }
  return SCALE_BUCKETS[SCALE_BUCKETS.length - 1];
}

let linearRoiScratchCanvas: HTMLCanvasElement | null = null;

function renderLinearRawRoiScratchCanvas(params: {
  linearRaw: LinearRawCacheInput;
  docWidth: number;
  docHeight: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  targetW: number;
  targetH: number;
  layer: FragmentLayer;
  masks: Map<string, MaskRuntime>;
  skipDevelop?: boolean;
  skipAdjustmentMaskId?: string;
  skipAdjustmentMaskIds?: ReadonlySet<string>;
  forceFullAdjustmentMaskId?: string;
}): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const {
    linearRaw,
    docWidth,
    docHeight,
    offsetX,
    offsetY,
    scale,
    targetW,
    targetH,
    layer,
    masks,
    skipDevelop = false,
    skipAdjustmentMaskId,
    skipAdjustmentMaskIds,
    forceFullAdjustmentMaskId,
  } = params;

  if (!linearRoiScratchCanvas) {
    linearRoiScratchCanvas = document.createElement('canvas');
  }
  if (
    linearRoiScratchCanvas.width !== targetW ||
    linearRoiScratchCanvas.height !== targetH
  ) {
    linearRoiScratchCanvas.width = targetW;
    linearRoiScratchCanvas.height = targetH;
  }

  const roiCtx = linearRoiScratchCanvas.getContext('2d', {
    willReadFrequently: true,
  });
  if (!roiCtx) return null;

  const localMasks: LinearLocalMaskSpec[] = [];
  if (!skipDevelop) {
    const adjMasks = layer.adjustmentMasks ?? [];
    for (let idx = 0; idx < adjMasks.length; idx++) {
      const am = adjMasks[idx];
      const isForcedFull = forceFullAdjustmentMaskId === am.id;
      if (!isForcedFull && (!am.enabled || am.opacity <= 0.002)) continue;
      if (
        skipAdjustmentMaskId === am.id ||
        skipAdjustmentMaskIds?.has(am.id)
      ) {
        continue;
      }
      if (isNeutralDevelopSettings(am.develop)) continue;

      if (isForcedFull) {
        localMasks.push({
          develop: am.develop,
          maskAlpha: null,
          opacity: 1,
          inverted: false,
          seedOffset: (idx + 1) * 997,
        });
        continue;
      }

      const mRuntime = masks.get(am.maskId);
      if (!mRuntime) continue;

      const maskAlpha = sampleAlignedMaskAlpha({
        mask: mRuntime,
        offsetX,
        offsetY,
        scale,
        targetW,
        targetH,
        featherPx: am.feather,
      });
      localMasks.push({
        develop: am.develop,
        maskAlpha,
        opacity: am.opacity,
        inverted: am.inverted,
        seedOffset: (idx + 1) * 997,
      });
    }
  }

  const imgData = roiCtx.getImageData(0, 0, targetW, targetH);
  developLinearRawRoiToRgba8({
    f16Rgb: linearRaw.f16Rgb,
    linearWidth: linearRaw.width,
    linearHeight: linearRaw.height,
    docWidth,
    docHeight,
    toneHint: linearRaw.toneHint,
    offsetX,
    offsetY,
    scale,
    targetW,
    targetH,
    develop: skipDevelop ? null : layer.appearance.color,
    localMasks,
    seed: layer.edgeStyle.seed,
    rgbaOut: imgData.data,
  });
  roiCtx.putImageData(imgData, 0, 0);
  return linearRoiScratchCanvas;
}

function applyLayerTransparencyMask(
  canvas: HTMLCanvasElement,
  layer: FragmentLayer,
  masks: Map<string, MaskRuntime>,
  offsetX: number,
  offsetY: number,
  scale: number
): void {
  const lm = layer.layerMask;
  if (!lm || !lm.enabled) return;
  const maskRuntime = masks.get(lm.maskId);
  if (!maskRuntime) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  // Fast GPU path when feather == 0
  if (lm.feather < 0.5) {
    ctx.save();
    ctx.globalCompositeOperation = lm.inverted ? 'destination-out' : 'destination-in';
    drawAlignedMaskToContext(ctx, maskRuntime, offsetX, offsetY, scale);
    ctx.restore();
    return;
  }

  // Feathered alpha path
  const alphaArr = sampleAlignedMaskAlpha({
    mask: maskRuntime,
    offsetX,
    offsetY,
    scale,
    targetW: canvas.width,
    targetH: canvas.height,
    featherPx: lm.feather,
  });
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let p = 0, i = 3; p < alphaArr.length; p++, i += 4) {
    if (d[i] === 0) continue;
    const m = lm.inverted ? 255 - alphaArr[p] : alphaArr[p];
    d[i] = ((d[i] * m + 127) / 255) | 0;
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Renders a single FragmentLayer (including Global Develop, Local Adjustment Masks, Paper Grain,
 * and Layer Transparency Mask) into a target HTMLCanvasElement.
 */
export function rasterizeFragmentToCanvas(
  layer: FragmentLayer,
  asset: LoadedAssetRuntime,
  masks: Map<string, MaskRuntime>,
  desiredScale: number,
  maxBitmapSide: number,
  reuseCanvas?: HTMLCanvasElement,
  options?: {
    skipLayerMask?: boolean;
    skipAdjustmentMaskId?: string;
    skipAdjustmentMaskIds?: ReadonlySet<string>;
    forceFullAdjustmentMaskId?: string;
    skipDevelop?: boolean;
    sourceOverride?: CanvasImageSource;
    linearRawOverride?: LinearRawCacheInput | null;
  }
): RenderedFragmentBitmap | null {
  const bounds = getPolygonBounds(layer.mask);
  if (bounds.width <= 0.5 || bounds.height <= 0.5) return null;

  const plugin = edgeStyleRegistry.getOrFirst(layer.edgeStyle.styleId);
  const pad = plugin.getPadding(layer.edgeStyle.params);

  const offsetX = bounds.minX - pad;
  const offsetY = bounds.minY - pad;
  const paddedSrcW = bounds.width + pad * 2;
  const paddedSrcH = bounds.height + pad * 2;

  const capScale = maxBitmapSide / Math.max(1, paddedSrcW, paddedSrcH);
  const scale = Math.max(0.02, Math.min(desiredScale, capScale));

  const targetW = Math.max(1, Math.ceil(paddedSrcW * scale));
  const targetH = Math.max(1, Math.ceil(paddedSrcH * scale));

  const canvas = reuseCanvas ?? document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, targetW, targetH);

  const activeLinearRaw =
    !options?.sourceOverride
      ? options?.linearRawOverride ??
        (asset.isRaw && asset.hash ? linearRawCache.getIfLoaded(asset.hash) : undefined)
      : undefined;

  const preAlignedRoiSource = activeLinearRaw
    ? renderLinearRawRoiScratchCanvas({
        linearRaw: activeLinearRaw,
        docWidth: asset.width,
        docHeight: asset.height,
        offsetX,
        offsetY,
        scale,
        targetW,
        targetH,
        layer,
        masks,
        skipDevelop: options?.skipDevelop,
        skipAdjustmentMaskId: options?.skipAdjustmentMaskId,
        skipAdjustmentMaskIds: options?.skipAdjustmentMaskIds,
        forceFullAdjustmentMaskId: options?.forceFullAdjustmentMaskId,
      }) ?? undefined
    : undefined;

  // 1. Render clipped photo/video + craft edge style
  // When `preAlignedRoiSource` is present, photo pixels were already developed in 16-bit scene-linear
  // Float16 space BEFORE craft edge rendering, keeping paper pulp borders pure untinted white!
  plugin.renderFragment(ctx, {
    source: options?.sourceOverride ?? asset.posterCanvas ?? asset.image,
    sourceWidth: asset.width,
    sourceHeight: asset.height,
    mask: layer.mask,
    offsetX,
    offsetY,
    scale,
    seed: layer.edgeStyle.seed,
    params: layer.edgeStyle.params,
    preAlignedRoiSource,
  });

  if (!options?.skipDevelop && !preAlignedRoiSource) {
    // 2. Apply Global Lightroom-grade Develop settings (8-bit fallback / standard raster path)
    applyColorAdjustmentsToCanvas(canvas, layer.appearance.color, {
      pixelScale: scale,
      seed: layer.edgeStyle.seed,
    });

    // 3. Apply stacked Local Adjustment Masks
    const adjMasks = layer.adjustmentMasks ?? [];
    for (let idx = 0; idx < adjMasks.length; idx++) {
      const am = adjMasks[idx];
      const isForcedFull = options?.forceFullAdjustmentMaskId === am.id;
      if (!isForcedFull && (!am.enabled || am.opacity <= 0.002)) continue;
      if (
        options?.skipAdjustmentMaskId === am.id ||
        options?.skipAdjustmentMaskIds?.has(am.id)
      ) {
        continue;
      }
      if (isNeutralDevelopSettings(am.develop)) continue;

      if (isForcedFull) {
        applyColorAdjustmentsToCanvas(canvas, am.develop, {
          pixelScale: scale,
          seed: (layer.edgeStyle.seed + (idx + 1) * 997) >>> 0,
        });
        continue;
      }

      const mRuntime = masks.get(am.maskId);
      if (!mRuntime) continue;

      const maskAlpha = sampleAlignedMaskAlpha({
        mask: mRuntime,
        offsetX,
        offsetY,
        scale,
        targetW,
        targetH,
        featherPx: am.feather,
      });

      applyColorAdjustmentsToCanvas(canvas, am.develop, {
        pixelScale: scale,
        seed: (layer.edgeStyle.seed + (idx + 1) * 997) >>> 0,
        maskAlpha,
        maskOpacity: am.opacity,
        maskInverted: am.inverted,
      });
    }
  }

  // 4. Apply subtle paper grain overlay clipped strictly to non-transparent pixels
  if (layer.appearance.paperGrain > 0.01) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    drawPaperFiberOverlay(ctx, targetW, targetH, layer.appearance.paperGrain);
    ctx.restore();
  }

  // 5. Apply non-destructive Photoshop-style Layer Transparency Mask
  if (!options?.skipLayerMask) {
    applyLayerTransparencyMask(canvas, layer, masks, offsetX, offsetY, scale);
  }

  return {
    canvas,
    offsetX,
    offsetY,
    scale,
    byteSize: targetW * targetH * 4,
  };
}

/**
 * Pre-buffered A/B GPU compositor for locked 60-120fps live brush painting!
 * Pre-renders Buffer A (without target mask) and Buffer B (100% adjusted) ONCE at pointerdown,
 * so every pointermove brush dab composites solely via GPU Canvas 2D drawImage (< 0.5 ms/frame).
 */
export class LiveBrushPreviewSession {
  readonly layerId: string;
  readonly targetKind: 'layer-mask' | 'adjustment-mask';
  readonly adjustmentMaskId?: string;
  readonly maskId: string;

  private baseBitmap: RenderedFragmentBitmap;
  private fullAdjustedCanvas: HTMLCanvasElement | null = null;
  private scratchCanvas: HTMLCanvasElement;
  private outputCanvas: HTMLCanvasElement;
  private lastCompositedVersion = -1;

  constructor(params: {
    layer: FragmentLayer;
    asset: LoadedAssetRuntime;
    masks: Map<string, MaskRuntime>;
    targetKind: 'layer-mask' | 'adjustment-mask';
    adjustmentMaskId?: string;
    viewportZoom: number;
    dpr: number;
  }) {
    const {
      layer,
      asset,
      masks,
      targetKind,
      adjustmentMaskId,
      viewportZoom,
      dpr,
    } = params;

    this.layerId = layer.id;
    this.targetKind = targetKind;
    this.adjustmentMaskId = adjustmentMaskId;

    const rawScale =
      Math.max(layer.transform.scaleX, layer.transform.scaleY) * viewportZoom * dpr;
    const bucket = Math.min(1.0, pickScaleBucket(rawScale));

    if (targetKind === 'layer-mask') {
      this.maskId = layer.layerMask?.maskId ?? '';
      const base = rasterizeFragmentToCanvas(layer, asset, masks, bucket, 896, undefined, {
        skipLayerMask: true,
      });
      if (!base) throw new Error('Failed to initialize live brush base buffer');
      this.baseBitmap = base;
    } else {
      const am = (layer.adjustmentMasks ?? []).find((m) => m.id === adjustmentMaskId);
      this.maskId = am?.maskId ?? '';
      const base = rasterizeFragmentToCanvas(layer, asset, masks, bucket, 896, undefined, {
        skipLayerMask: true,
        skipAdjustmentMaskId: adjustmentMaskId,
      });
      if (!base) throw new Error('Failed to initialize live adjustment brush buffer');
      this.baseBitmap = base;

      if (am && !isNeutralDevelopSettings(am.develop)) {
        if (asset.isRaw && asset.hash && linearRawCache.has(asset.hash)) {
          // Scene-linear Float16 A/B buffer so live brush dabs reveal true >1.0 RAW highlight recovery!
          const fullRawAdj = rasterizeFragmentToCanvas(
            layer,
            asset,
            masks,
            bucket,
            896,
            undefined,
            {
              skipLayerMask: true,
              forceFullAdjustmentMaskId: adjustmentMaskId,
            }
          );
          this.fullAdjustedCanvas = fullRawAdj?.canvas ?? null;
        } else {
          const adj = document.createElement('canvas');
          adj.width = base.canvas.width;
          adj.height = base.canvas.height;
          const actx = adj.getContext('2d', { willReadFrequently: true });
          if (actx) {
            actx.drawImage(base.canvas, 0, 0);
            applyColorAdjustmentsToCanvas(adj, am.develop, {
              pixelScale: base.scale,
              seed: layer.edgeStyle.seed + 777,
            });
          }
          this.fullAdjustedCanvas = adj;
        }
      }
    }

    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = this.baseBitmap.canvas.width;
    this.scratchCanvas.height = this.baseBitmap.canvas.height;

    this.outputCanvas = document.createElement('canvas');
    this.outputCanvas.width = this.baseBitmap.canvas.width;
    this.outputCanvas.height = this.baseBitmap.canvas.height;
  }

  compositeFrame(
    layer: FragmentLayer,
    masks: Map<string, MaskRuntime>
  ): RenderedFragmentBitmap {
    const maskRuntime = masks.get(this.maskId);
    const curVer = maskRuntime?.version ?? 0;

    if (curVer !== this.lastCompositedVersion) {
      this.lastCompositedVersion = curVer;
      const w = this.outputCanvas.width;
      const h = this.outputCanvas.height;
      const outCtx = this.outputCanvas.getContext('2d')!;
      outCtx.clearRect(0, 0, w, h);
      outCtx.drawImage(this.baseBitmap.canvas, 0, 0);

      if (this.targetKind === 'layer-mask' && maskRuntime) {
        const inverted = layer.layerMask?.inverted ?? false;
        outCtx.save();
        outCtx.globalCompositeOperation = inverted ? 'destination-out' : 'destination-in';
        drawAlignedMaskToContext(
          outCtx,
          maskRuntime,
          this.baseBitmap.offsetX,
          this.baseBitmap.offsetY,
          this.baseBitmap.scale
        );
        outCtx.restore();
      } else if (
        this.targetKind === 'adjustment-mask' &&
        maskRuntime &&
        this.fullAdjustedCanvas
      ) {
        const am = (layer.adjustmentMasks ?? []).find(
          (m) => m.id === this.adjustmentMaskId
        );
        if (am && am.enabled && am.opacity > 0.002) {
          const sCtx = this.scratchCanvas.getContext('2d')!;
          sCtx.clearRect(0, 0, w, h);
          sCtx.drawImage(this.fullAdjustedCanvas, 0, 0);
          sCtx.save();
          sCtx.globalCompositeOperation = am.inverted
            ? 'destination-out'
            : 'destination-in';
          drawAlignedMaskToContext(
            sCtx,
            maskRuntime,
            this.baseBitmap.offsetX,
            this.baseBitmap.offsetY,
            this.baseBitmap.scale
          );
          sCtx.restore();

          outCtx.save();
          outCtx.globalAlpha = am.opacity;
          outCtx.drawImage(this.scratchCanvas, 0, 0);
          outCtx.restore();
        }
        // Re-apply Layer Transparency Mask if present
        if (layer.layerMask?.enabled) {
          const lmRuntime = masks.get(layer.layerMask.maskId);
          if (lmRuntime) {
            outCtx.save();
            outCtx.globalCompositeOperation = layer.layerMask.inverted
              ? 'destination-out'
              : 'destination-in';
            drawAlignedMaskToContext(
              outCtx,
              lmRuntime,
              this.baseBitmap.offsetX,
              this.baseBitmap.offsetY,
              this.baseBitmap.scale
            );
            outCtx.restore();
          }
        }
      }
    }

    return {
      canvas: this.outputCanvas,
      offsetX: this.baseBitmap.offsetX,
      offsetY: this.baseBitmap.offsetY,
      scale: this.baseBitmap.scale,
      byteSize: this.baseBitmap.byteSize,
    };
  }

  dispose(): void {
    this.baseBitmap.canvas.width = 0;
    this.baseBitmap.canvas.height = 0;
    if (this.fullAdjustedCanvas) {
      this.fullAdjustedCanvas.width = 0;
      this.fullAdjustedCanvas.height = 0;
    }
    this.scratchCanvas.width = 0;
    this.scratchCanvas.height = 0;
    this.outputCanvas.width = 0;
    this.outputCanvas.height = 0;
  }
}

/**
 * Builds a fast hardware-accelerated Canvas 2D `ctx.filter` string for GPU preview color channels.
 */
export function buildGpuColorFilter(
  gpuColor: EvaluatedGpuColor | undefined,
  scale = 1
): string {
  if (!gpuColor) return 'none';
  const parts: string[] = [];

  if (Math.abs(gpuColor.exposure) >= 0.01) {
    const b = Math.max(0.05, Math.min(8, Math.pow(2, gpuColor.exposure)));
    parts.push(`brightness(${b.toFixed(3)})`);
  }
  if (Math.abs(gpuColor.contrast) >= 0.5) {
    const c = Math.max(0, Math.min(3, 1 + gpuColor.contrast / 100));
    parts.push(`contrast(${c.toFixed(3)})`);
  }
  if (Math.abs(gpuColor.saturation) >= 0.5) {
    const s = Math.max(0, Math.min(3, 1 + gpuColor.saturation / 100));
    parts.push(`saturate(${s.toFixed(3)})`);
  }
  if (gpuColor.blur >= 0.1) {
    const px = Math.max(0, gpuColor.blur * Math.max(0.2, scale));
    parts.push(`blur(${px.toFixed(2)}px)`);
  }

  return parts.length > 0 ? parts.join(' ') : 'none';
}

function applyTemperatureTint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  temperature: number
): void {
  if (Math.abs(temperature) < 0.5) return;
  const strength = Math.min(0.45, (Math.abs(temperature) / 100) * 0.36);
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle =
    temperature > 0
      ? `rgba(255, 168, 56, ${strength.toFixed(3)})`
      : `rgba(72, 162, 255, ${strength.toFixed(3)})`;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/**
 * Draws a MaskRuntime with animated affine transform (`maskX`, `maskY`, `maskScaleX`, `maskScaleY`,
 * `maskRotation`, `maskOpacity`) pivoted around source center.
 */
export function drawTransformedMaskToContext(
  ctx: CanvasRenderingContext2D,
  mask: MaskRuntime,
  offsetX: number,
  offsetY: number,
  scale: number,
  maskTransform?: EvaluatedMaskTransform
): void {
  const opacity = maskTransform
    ? Math.max(0, Math.min(1, maskTransform.opacity))
    : 1;
  const isSpatialIdentity =
    !maskTransform ||
    (Math.abs(maskTransform.x) < 1e-4 &&
      Math.abs(maskTransform.y) < 1e-4 &&
      Math.abs(maskTransform.scaleX - 1) < 1e-4 &&
      Math.abs(maskTransform.scaleY - 1) < 1e-4 &&
      Math.abs(maskTransform.rotation) < 1e-4);

  if (isSpatialIdentity) {
    ctx.save();
    ctx.globalAlpha *= opacity;
    drawAlignedMaskToContext(ctx, mask, offsetX, offsetY, scale);
    ctx.restore();
    return;
  }

  const cx = (mask.sourceWidth * 0.5 - offsetX + maskTransform.x) * scale;
  const cy = (mask.sourceHeight * 0.5 - offsetY + maskTransform.y) * scale;
  const dw = mask.sourceWidth * scale;
  const dh = mask.sourceHeight * scale;

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(cx, cy);
  ctx.rotate(maskTransform.rotation);
  ctx.scale(maskTransform.scaleX, maskTransform.scaleY);
  ctx.drawImage(mask.canvas, 0, 0, mask.width, mask.height, -dw * 0.5, -dh * 0.5, dw, dh);
  ctx.restore();
}

function ensureSizedCanvas(
  current: HTMLCanvasElement | null,
  w: number,
  h: number
): HTMLCanvasElement {
  const canvas = current ?? document.createElement('canvas');
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return canvas;
}

/**
 * Renders an exact adjustment-mask weight map into `scratch`:
 * - Non-inverted: alpha = opacity * m(p)
 * - Inverted:     alpha = opacity * (1 - m(p)) via Porter-Duff `source-out`
 * Applies GPU Gaussian feather blur safely in `source-over` before any compositing.
 */
function renderAdjustmentMaskWeightCanvas(params: {
  scratch: HTMLCanvasElement;
  mask: MaskRuntime;
  offsetX: number;
  offsetY: number;
  scale: number;
  maskTransform: EvaluatedMaskTransform;
  inverted: boolean;
  featherPx: number;
}): void {
  const {
    scratch,
    mask,
    offsetX,
    offsetY,
    scale,
    maskTransform,
    inverted,
    featherPx,
  } = params;
  const ctx = scratch.getContext('2d');
  if (!ctx) return;

  const w = scratch.width;
  const h = scratch.height;
  const opacity = Math.max(0, Math.min(1, maskTransform.opacity));
  const blurFilter =
    featherPx >= 0.5
      ? `blur(${Math.max(0.5, featherPx * Math.max(0.35, scale) * 0.5).toFixed(2)}px)`
      : 'none';

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  if (!inverted) {
    ctx.filter = blurFilter;
    drawTransformedMaskToContext(ctx, mask, offsetX, offsetY, scale, {
      ...maskTransform,
      opacity,
    });
  } else {
    ctx.filter = blurFilter;
    drawTransformedMaskToContext(ctx, mask, offsetX, offsetY, scale, {
      ...maskTransform,
      opacity: 1,
    });
    ctx.filter = 'none';
    ctx.globalCompositeOperation = 'source-out';
    ctx.fillStyle = `rgba(255, 255, 255, ${opacity.toFixed(4)})`;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.restore();
}

/**
 * Composites `fullAdjustedCanvas` onto `targetCtx` weighted by `maskWeightCanvas` alpha `w(p)`
 * using `destination-in` + `destination-out` + `lighter` so edge alpha `a(p)` is preserved linearly:
 *   a_out = (1 - w)*a + w*a = a,  P_out = a * ((1 - w)*C_base + w*C_adj).
 */
function blendAdjustedCanvasWithWeightMask(params: {
  targetCtx: CanvasRenderingContext2D;
  fullAdjustedCanvas: HTMLCanvasElement;
  maskWeightCanvas: HTMLCanvasElement;
  adjScratch: HTMLCanvasElement;
  w: number;
  h: number;
}): void {
  const { targetCtx, fullAdjustedCanvas, maskWeightCanvas, adjScratch, w, h } = params;
  const adjCtx = adjScratch.getContext('2d');
  if (!adjCtx) return;

  adjCtx.save();
  adjCtx.clearRect(0, 0, w, h);
  adjCtx.globalCompositeOperation = 'source-over';
  adjCtx.globalAlpha = 1;
  adjCtx.drawImage(fullAdjustedCanvas, 0, 0, w, h);
  adjCtx.globalCompositeOperation = 'destination-in';
  adjCtx.drawImage(maskWeightCanvas, 0, 0, w, h);
  adjCtx.restore();

  targetCtx.save();
  targetCtx.globalAlpha = 1;
  targetCtx.globalCompositeOperation = 'destination-out';
  targetCtx.drawImage(maskWeightCanvas, 0, 0, w, h);
  targetCtx.globalCompositeOperation = 'lighter';
  targetCtx.drawImage(adjScratch, 0, 0, w, h);
  targetCtx.restore();
}

function applyAnimatedLayerMaskToContext(params: {
  ctx: CanvasRenderingContext2D;
  layerMask: NonNullable<FragmentLayer['layerMask']>;
  maskRuntime: MaskRuntime;
  maskScratch: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  scale: number;
  maskTransform?: EvaluatedMaskTransform;
}): void {
  const {
    ctx,
    layerMask,
    maskRuntime,
    maskScratch,
    offsetX,
    offsetY,
    scale,
    maskTransform,
  } = params;

  const w = maskScratch.width;
  const h = maskScratch.height;
  const opacity = maskTransform
    ? Math.max(0, Math.min(1, maskTransform.opacity))
    : 1;

  // Explicit 0-opacity handling avoids browser globalAlpha===0 drawImage early-out quirks
  if (opacity <= 0.002) {
    if (!layerMask.inverted) {
      ctx.clearRect(0, 0, w, h);
    }
    return;
  }

  // Always render into full-size maskScratch first so destination-in clears pixels outside
  // scaled/translated mask bounds consistently across Chrome, Safari/WebKit, and Firefox.
  const mCtx = maskScratch.getContext('2d');
  if (mCtx) {
    mCtx.save();
    mCtx.clearRect(0, 0, w, h);
    if (layerMask.feather >= 0.5) {
      mCtx.filter = `blur(${Math.max(0.5, layerMask.feather * Math.max(0.35, scale) * 0.5).toFixed(2)}px)`;
    }
    drawTransformedMaskToContext(
      mCtx,
      maskRuntime,
      offsetX,
      offsetY,
      scale,
      maskTransform
    );
    mCtx.restore();

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = layerMask.inverted
      ? 'destination-out'
      : 'destination-in';
    ctx.drawImage(maskScratch, 0, 0, w, h);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.globalCompositeOperation = layerMask.inverted
    ? 'destination-out'
    : 'destination-in';
  drawTransformedMaskToContext(
    ctx,
    maskRuntime,
    offsetX,
    offsetY,
    scale,
    maskTransform
  );
  ctx.restore();
}

interface ExtendedCacheEntry extends CacheEntry {
  contentSig: string;
  renderedWithLinear16: boolean;
}

/**
 * Bounded LRU cache of per-fragment preview bitmaps (default budget 120 MiB, max preview side 1024px)
 * with playback scale-bucket pinning and A/B GPU DevelopMix / animated MaskTransform compositing.
 */
export class FragmentBitmapCache {
  private entries = new Map<string, ExtendedCacheEntry>();
  private totalBytes = 0;
  private readonly maxBytes: number;
  private readonly maxPreviewSide: number;
  private playbackPinned = false;
  private interactiveColorDrag = false;
  private interactiveColorDragLayerId: string | null = null;
  private compositeScratch: HTMLCanvasElement | null = null;
  private filterScratch: HTMLCanvasElement | null = null;
  private adjScratch: HTMLCanvasElement | null = null;
  private maskScratch: HTMLCanvasElement | null = null;

  constructor(maxBytes = 120 * 1024 * 1024, maxPreviewSide = 1024) {
    this.maxBytes = maxBytes;
    this.maxPreviewSide = maxPreviewSide;
  }

  /**
   * Pin scale buckets during video playback so animated scaleX/scaleY curves never trigger CPU stalls.
   */
  setPlaybackPinned(pinned: boolean): void {
    this.playbackPinned = pinned;
  }

  /**
   * Caps live Develop slider drag previews to `512px` (`<3 ms/frame` on CPU Float16 ROI),
   * scoped to `layerId` (when provided) so untouched background layers keep 100% cache hits,
   * refining automatically to full `1024-1536px` 100ms after slider release.
   */
  setInteractiveColorDrag(active: boolean, layerId?: string | null): void {
    this.interactiveColorDrag = active;
    this.interactiveColorDragLayerId = active ? (layerId ?? null) : null;
  }

  isInteractiveColorDrag(layerId?: string): boolean {
    if (!this.interactiveColorDrag) return false;
    if (!layerId || this.interactiveColorDragLayerId === null) return true;
    return this.interactiveColorDragLayerId === layerId;
  }

  private buildContentSignature(
    layer: FragmentLayer,
    asset: LoadedAssetRuntime,
    masks: Map<string, MaskRuntime>,
    options?: {
      skipDevelop?: boolean;
      skipLayerMask?: boolean;
      skipAdjustmentMaskIds?: ReadonlySet<string>;
    }
  ): string {
    const outerLen = layer.mask.outer.length;
    const p0 = layer.mask.outer[0] ?? [0, 0];
    const pMid = layer.mask.outer[Math.floor(outerLen / 2)] ?? [0, 0];

    const lm = layer.layerMask;
    const lmSig =
      !options?.skipLayerMask && lm
        ? `${lm.maskId}:${lm.enabled}:${lm.inverted}:${lm.feather}:${masks.get(lm.maskId)?.version ?? 0}`
        : 'nolm';

    const amSig = options?.skipDevelop
      ? 'nodev'
      : (layer.adjustmentMasks ?? [])
          .map((am) =>
            options?.skipAdjustmentMaskIds?.has(am.id)
              ? `${am.id}:skipped`
              : `${am.id}:${am.enabled}:${am.inverted}:${am.opacity.toFixed(2)}:${am.feather}:${
                  masks.get(am.maskId)?.version ?? 0
                }:${JSON.stringify(am.develop)}`
          )
          .join(';');

    const rawStateSig = asset.isRaw ? `raw:${asset.rawVersion ?? 0}` : 'std';

    return [
      layer.assetId,
      rawStateSig,
      outerLen,
      layer.mask.holes.length,
      p0[0].toFixed(2),
      p0[1].toFixed(2),
      pMid[0].toFixed(2),
      pMid[1].toFixed(2),
      layer.edgeStyle.styleId,
      layer.edgeStyle.seed,
      JSON.stringify(layer.edgeStyle.params),
      layer.appearance.paperGrain.toFixed(2),
      options?.skipDevelop ? 'raw' : JSON.stringify(layer.appearance.color),
      lmSig,
      amSig,
    ].join('|');
  }

  private storeEntry(
    cacheKey: string,
    entry: ExtendedCacheEntry,
    protectKeys?: ReadonlySet<string>
  ): ExtendedCacheEntry {
    const existing = this.entries.get(cacheKey);
    if (existing) {
      this.evictKey(cacheKey);
    }
    if (this.totalBytes + entry.byteSize > this.maxBytes && this.entries.size > 0) {
      for (const candidateKey of Array.from(this.entries.keys())) {
        if (this.totalBytes + entry.byteSize <= this.maxBytes) break;
        if (candidateKey === cacheKey || protectKeys?.has(candidateKey)) continue;
        this.evictKey(candidateKey);
      }
    }
    this.entries.set(cacheKey, entry);
    this.totalBytes += entry.byteSize;
    return entry;
  }

  getOrRender(
    layer: FragmentLayer,
    asset: LoadedAssetRuntime,
    masks: Map<string, MaskRuntime>,
    viewportZoom: number,
    dpr: number,
    options?: {
      scaleOverride?: number;
      skipDevelop?: boolean;
      skipLayerMask?: boolean;
      skipAdjustmentMaskIds?: ReadonlySet<string>;
      keySuffix?: string;
      protectKeys?: ReadonlySet<string>;
    }
  ): RenderedFragmentBitmap | null {
    const cacheKey = options?.keySuffix ? `${layer.id}::${options.keySuffix}` : layer.id;
    const rawScale =
      options?.scaleOverride ??
      Math.max(layer.transform.scaleX, layer.transform.scaleY) * viewportZoom * dpr;
    const bucket = pickScaleBucket(rawScale);

    const settledMaxSide =
      asset.isRaw && this.maxPreviewSide >= 1024 ? 1536 : this.maxPreviewSide;
    const isDraggingThisLayer =
      this.interactiveColorDrag &&
      (this.interactiveColorDragLayerId === null ||
        this.interactiveColorDragLayerId === layer.id);
    const effectiveMaxSide = isDraggingThisLayer
      ? Math.min(settledMaxSide, 512)
      : settledMaxSide;

    const hasLinearNow = Boolean(asset.isRaw && asset.hash && linearRawCache.has(asset.hash));
    const contentSig = this.buildContentSignature(layer, asset, masks, options);
    const signature = `${contentSig}|${bucket.toFixed(2)}|ms${effectiveMaxSide}`;

    const existing = this.entries.get(cacheKey);
    const needsLinearUpgrade = Boolean(existing && hasLinearNow && !existing.renderedWithLinear16);
    if (
      existing &&
      !needsLinearUpgrade &&
      (existing.signature === signature ||
        (this.playbackPinned && existing.contentSig === contentSig))
    ) {
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, existing);
      return existing;
    }

    const rendered = rasterizeFragmentToCanvas(
      layer,
      asset,
      masks,
      bucket,
      effectiveMaxSide,
      undefined,
      {
        skipDevelop: options?.skipDevelop,
        skipLayerMask: options?.skipLayerMask,
        skipAdjustmentMaskIds: options?.skipAdjustmentMaskIds,
      }
    );
    if (!rendered) return null;

    return this.storeEntry(
      cacheKey,
      {
        ...rendered,
        key: cacheKey,
        signature,
        contentSig,
        renderedWithLinear16: hasLinearNow,
      },
      options?.protectKeys
    );
  }

  /**
   * Caches a 100%-adjusted buffer for an animated Adjustment Mask so every playback frame
   * composites its animated Mask Transform purely on GPU at 60 fps.
   */
  private getOrRenderAdjustmentMaskBuffer(params: {
    layer: FragmentLayer;
    asset: LoadedAssetRuntime;
    masks: Map<string, MaskRuntime>;
    am: AdjustmentMaskLayer;
    amIndex: number;
    baseDevBitmap: RenderedFragmentBitmap;
    baseContentSig: string;
    baseKeySuffix: string;
    skipLayerMask: boolean;
    skipAdjustmentMaskIds: ReadonlySet<string>;
    protectKeys?: ReadonlySet<string>;
  }): RenderedFragmentBitmap | null {
    const {
      layer,
      asset,
      masks,
      am,
      amIndex,
      baseDevBitmap,
      baseContentSig,
      baseKeySuffix,
      skipLayerMask,
      skipAdjustmentMaskIds,
      protectKeys,
    } = params;
    const cacheKey = `${layer.id}::adj_${am.id}_${baseKeySuffix}`;
    const contentSig = `${baseContentSig}|adjfull:${am.id}:${JSON.stringify(am.develop)}`;
    const signature = `${contentSig}|${baseDevBitmap.scale.toFixed(3)}|${baseDevBitmap.canvas.width}x${baseDevBitmap.canvas.height}`;
    const hasLinearNow = Boolean(asset.isRaw && asset.hash && linearRawCache.has(asset.hash));

    const existing = this.entries.get(cacheKey);
    const needsLinearUpgrade = Boolean(existing && hasLinearNow && !existing.renderedWithLinear16);
    if (
      existing &&
      !needsLinearUpgrade &&
      existing.canvas.width === baseDevBitmap.canvas.width &&
      existing.canvas.height === baseDevBitmap.canvas.height &&
      (existing.signature === signature ||
        (this.playbackPinned && existing.contentSig === contentSig))
    ) {
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, existing);
      return existing;
    }

    const w = baseDevBitmap.canvas.width;
    const h = baseDevBitmap.canvas.height;

    if (hasLinearNow) {
      const otherSkipped = new Set(skipAdjustmentMaskIds);
      otherSkipped.delete(am.id);
      const rawRendered = rasterizeFragmentToCanvas(
        layer,
        asset,
        masks,
        baseDevBitmap.scale,
        Math.max(w, h),
        undefined,
        {
          skipLayerMask,
          skipAdjustmentMaskIds: otherSkipped,
          forceFullAdjustmentMaskId: am.id,
        }
      );
      if (
        rawRendered &&
        rawRendered.canvas.width === w &&
        rawRendered.canvas.height === h
      ) {
        return this.storeEntry(
          cacheKey,
          {
            ...rawRendered,
            key: cacheKey,
            signature,
            contentSig,
            renderedWithLinear16: true,
          },
          protectKeys
        );
      }
    }

    const adjCanvas = document.createElement('canvas');
    adjCanvas.width = w;
    adjCanvas.height = h;
    const aCtx = adjCanvas.getContext('2d', { willReadFrequently: true });
    if (!aCtx) return null;

    aCtx.drawImage(baseDevBitmap.canvas, 0, 0, w, h);
    applyColorAdjustmentsToCanvas(adjCanvas, am.develop, {
      pixelScale: baseDevBitmap.scale,
      seed: (layer.edgeStyle.seed + (amIndex + 1) * 997) >>> 0,
    });

    return this.storeEntry(
      cacheKey,
      {
        canvas: adjCanvas,
        offsetX: baseDevBitmap.offsetX,
        offsetY: baseDevBitmap.offsetY,
        scale: baseDevBitmap.scale,
        byteSize: w * h * 4,
        key: cacheKey,
        signature,
        contentSig,
        renderedWithLinear16: false,
      },
      protectKeys
    );
  }

  /**
   * GPU-fast animated photo composite supporting A/B Develop Mix (0..1) with linear alpha
   * preservation, animated Adjustment Mask transforms, animated GPU color channels,
   * animated Layer Mask affine transform, and Dip-to-Black transitions.
   */
  getOrRenderAnimatedPhoto(params: {
    layer: FragmentLayer;
    asset: LoadedAssetRuntime;
    masks: Map<string, MaskRuntime>;
    viewportZoom: number;
    dpr: number;
    scaleOverride: number;
    gpuColor: EvaluatedGpuColor;
    layerMaskTransform: EvaluatedMaskTransform;
    adjustmentMaskTransforms?: Record<string, EvaluatedMaskTransform>;
    dipToBlack: number;
  }): RenderedFragmentBitmap | null {
    const {
      layer,
      asset,
      masks,
      viewportZoom,
      dpr,
      scaleOverride,
      gpuColor,
      layerMaskTransform,
      adjustmentMaskTransforms,
      dipToBlack,
    } = params;

    const animatedAdjMasks: Array<{
      am: AdjustmentMaskLayer;
      idx: number;
      transform: EvaluatedMaskTransform;
    }> = [];
    const animatedAdjIdSet = new Set<string>();
    const adjMasks = layer.adjustmentMasks ?? [];
    for (let idx = 0; idx < adjMasks.length; idx++) {
      const am = adjMasks[idx];
      if (!am.enabled || isNeutralDevelopSettings(am.develop)) continue;
      const mt = adjustmentMaskTransforms?.[am.id];
      if (mt && !mt.isIdentity) {
        animatedAdjMasks.push({ am, idx, transform: mt });
        animatedAdjIdSet.add(am.id);
      }
    }

    const hasMaskAnim = Boolean(layer.layerMask?.enabled && !layerMaskTransform.isIdentity);
    const hasAdjAnim = animatedAdjMasks.length > 0;
    const needsDevMix = gpuColor.developMix < 0.995;
    const needsGpuPass =
      !gpuColor.isNeutral || hasMaskAnim || hasAdjAnim || dipToBlack > 0.005;

    if (!needsGpuPass) {
      return this.getOrRender(layer, asset, masks, viewportZoom, dpr, {
        scaleOverride,
      });
    }

    const adjKeyPart = hasAdjAnim
      ? `noadj_${Array.from(animatedAdjIdSet).sort().join(',')}`
      : '';
    const devKeySuffix =
      [hasMaskAnim ? 'dev_nolm' : '', adjKeyPart].filter(Boolean).join('_') ||
      undefined;
    const devCacheKey = devKeySuffix ? `${layer.id}::${devKeySuffix}` : layer.id;
    const rawKeySuffix = hasMaskAnim ? 'raw_nolm' : 'raw';
    const rawCacheKey = `${layer.id}::${rawKeySuffix}`;
    const frameProtectKeys = new Set<string>([devCacheKey, rawCacheKey]);

    const devBitmap = this.getOrRender(layer, asset, masks, viewportZoom, dpr, {
      scaleOverride,
      skipLayerMask: hasMaskAnim,
      skipAdjustmentMaskIds: hasAdjAnim ? animatedAdjIdSet : undefined,
      keySuffix: devKeySuffix,
      protectKeys: frameProtectKeys,
    });
    if (!devBitmap) return null;

    const rawBitmap = needsDevMix
      ? this.getOrRender(layer, asset, masks, viewportZoom, dpr, {
          scaleOverride,
          skipDevelop: true,
          skipLayerMask: hasMaskAnim,
          keySuffix: rawKeySuffix,
          protectKeys: frameProtectKeys,
        })
      : null;

    const w = devBitmap.canvas.width;
    const h = devBitmap.canvas.height;
    this.compositeScratch = ensureSizedCanvas(this.compositeScratch, w, h);
    const out = this.compositeScratch;
    const ctx = out.getContext('2d');
    if (!ctx) return devBitmap;

    const mix = Math.max(0, Math.min(1, gpuColor.developMix));

    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // 1. Base developed buffer + GPU-composited animated Adjustment Masks (when developMix > 0)
    if (hasAdjAnim && mix > 0.001) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(devBitmap.canvas, 0, 0, w, h);

      const baseContentSig = this.buildContentSignature(layer, asset, masks, {
        skipLayerMask: hasMaskAnim,
        skipAdjustmentMaskIds: animatedAdjIdSet,
      });
      this.maskScratch = ensureSizedCanvas(this.maskScratch, w, h);
      this.adjScratch = ensureSizedCanvas(this.adjScratch, w, h);

      for (const { am, idx, transform } of animatedAdjMasks) {
        if (transform.opacity <= 0.002) continue;
        const mr = masks.get(am.maskId);
        if (!mr) continue;
        const fullAdj = this.getOrRenderAdjustmentMaskBuffer({
          layer,
          asset,
          masks,
          am,
          amIndex: idx,
          baseDevBitmap: devBitmap,
          baseContentSig,
          baseKeySuffix: devKeySuffix ?? 'base',
          skipLayerMask: hasMaskAnim,
          skipAdjustmentMaskIds: animatedAdjIdSet,
          protectKeys: frameProtectKeys,
        });
        if (!fullAdj) continue;

        renderAdjustmentMaskWeightCanvas({
          scratch: this.maskScratch,
          mask: mr,
          offsetX: devBitmap.offsetX,
          offsetY: devBitmap.offsetY,
          scale: devBitmap.scale,
          maskTransform: transform,
          inverted: am.inverted,
          featherPx: am.feather,
        });
        blendAdjustedCanvasWithWeightMask({
          targetCtx: ctx,
          fullAdjustedCanvas: fullAdj.canvas,
          maskWeightCanvas: this.maskScratch,
          adjScratch: this.adjScratch,
          w,
          h,
        });
      }
    }

    // 2. Linear A/B Develop Mix (0..1) preserving feathered/semi-transparent edge alpha
    if (rawBitmap && needsDevMix) {
      let devSourceCanvas: HTMLCanvasElement = devBitmap.canvas;
      if (hasAdjAnim && mix > 0.001) {
        this.adjScratch = ensureSizedCanvas(this.adjScratch, w, h);
        const copyCtx = this.adjScratch.getContext('2d');
        if (copyCtx) {
          copyCtx.save();
          copyCtx.globalCompositeOperation = 'copy';
          copyCtx.drawImage(out, 0, 0, w, h);
          copyCtx.restore();
          devSourceCanvas = this.adjScratch;
        }
      }

      ctx.clearRect(0, 0, w, h);
      if (mix <= 0.001) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.drawImage(rawBitmap.canvas, 0, 0, w, h);
      } else if (mix >= 0.999) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.drawImage(devSourceCanvas, 0, 0, w, h);
      } else {
        // Premultiplied linear interpolation via source-over (1 - mix) + lighter (mix):
        // alpha_out = (1 - m)*a + m*a = a (zero alpha thickening on feathered edges!)
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1 - mix;
        ctx.drawImage(rawBitmap.canvas, 0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = mix;
        ctx.drawImage(devSourceCanvas, 0, 0, w, h);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    } else if (!hasAdjAnim || mix <= 0.001) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(devBitmap.canvas, 0, 0, w, h);
    }

    // 3. Apply animated GPU color channels (exposure, contrast, saturation, blur) on the true blended image
    const gpuFilter = buildGpuColorFilter(gpuColor, devBitmap.scale);
    if (gpuFilter !== 'none') {
      this.filterScratch = ensureSizedCanvas(this.filterScratch, w, h);
      const fCtx = this.filterScratch.getContext('2d');
      if (fCtx) {
        fCtx.save();
        fCtx.globalCompositeOperation = 'copy';
        fCtx.drawImage(out, 0, 0, w, h);
        fCtx.restore();

        ctx.clearRect(0, 0, w, h);
        ctx.filter = gpuFilter;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.drawImage(this.filterScratch, 0, 0, w, h);
        ctx.filter = 'none';
      }
    }

    applyTemperatureTint(ctx, w, h, gpuColor.temperature);

    // 4. Apply animated Layer Transparency Mask
    if (hasMaskAnim && layer.layerMask?.enabled) {
      const lm = layer.layerMask;
      const maskRuntime = masks.get(lm.maskId);
      if (maskRuntime) {
        this.maskScratch = ensureSizedCanvas(this.maskScratch, w, h);
        applyAnimatedLayerMaskToContext({
          ctx,
          layerMask: lm,
          maskRuntime,
          maskScratch: this.maskScratch,
          offsetX: devBitmap.offsetX,
          offsetY: devBitmap.offsetY,
          scale: devBitmap.scale,
          maskTransform: layerMaskTransform,
        });
      }
    }

    // 5. Optional Dip-to-Black transition darkening
    if (dipToBlack > 0.005) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, dipToBlack).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    ctx.restore();

    return {
      canvas: out,
      offsetX: devBitmap.offsetX,
      offsetY: devBitmap.offsetY,
      scale: devBitmap.scale,
      byteSize: w * h * 4,
    };
  }

  getCachedBitmap(layerId: string): RenderedFragmentBitmap | undefined {
    return this.entries.get(layerId);
  }

  evictKey(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.totalBytes -= existing.byteSize;
    existing.canvas.width = 0;
    existing.canvas.height = 0;
    this.entries.delete(key);
  }

  pruneRemovedLayers(activeLayerIds: Set<string>): void {
    for (const key of Array.from(this.entries.keys())) {
      const baseId = key.includes('::') ? key.slice(0, key.indexOf('::')) : key;
      if (!activeLayerIds.has(baseId)) {
        this.evictKey(key);
      }
    }
  }

  clear(): void {
    for (const key of Array.from(this.entries.keys())) {
      this.evictKey(key);
    }
    this.totalBytes = 0;
    for (const scratch of [
      this.compositeScratch,
      this.filterScratch,
      this.adjScratch,
      this.maskScratch,
    ]) {
      if (scratch) {
        scratch.width = 0;
        scratch.height = 0;
      }
    }
    this.compositeScratch = null;
    this.filterScratch = null;
    this.adjScratch = null;
    this.maskScratch = null;
  }
}

interface VideoEdgeCacheEntry {
  key: string;
  signature: string;
  contentSig: string;
  baked: BakedVideoEdgeLayers;
}

/**
 * High-speed GPU Video Craft Edge Cache:
 * Pre-bakes static torn-paper/burnt/wet-tear/postage-stamp/pinking-shears/clean masks & fiber rims ONCE,
 * then composites live playing video frames at 60 FPS using 3-5 GPU drawImage calls.
 */
export class VideoEdgeStyleCache {
  private entries = new Map<string, VideoEdgeCacheEntry>();
  private totalBytes = 0;
  private readonly maxBytes: number;
  private readonly maxSide: number;
  private playbackPinned = false;
  private videoScratch: HTMLCanvasElement | null = null;
  private outputScratch: HTMLCanvasElement | null = null;
  private adjFullScratch: HTMLCanvasElement | null = null;
  private adjScratch: HTMLCanvasElement | null = null;
  private maskScratch: HTMLCanvasElement | null = null;

  constructor(maxBytes = 96 * 1024 * 1024, maxSide = 1280) {
    this.maxBytes = maxBytes;
    this.maxSide = maxSide;
  }

  setPlaybackPinned(pinned: boolean): void {
    this.playbackPinned = pinned;
  }

  private buildContentSig(layer: FragmentLayer): string {
    const outerLen = layer.mask.outer.length;
    const p0 = layer.mask.outer[0] ?? [0, 0];
    const pMid = layer.mask.outer[Math.floor(outerLen / 2)] ?? [0, 0];
    return [
      outerLen,
      layer.mask.holes.length,
      p0[0].toFixed(2),
      p0[1].toFixed(2),
      pMid[0].toFixed(2),
      pMid[1].toFixed(2),
      layer.edgeStyle.styleId,
      layer.edgeStyle.seed,
      JSON.stringify(layer.edgeStyle.params),
    ].join('|');
  }

  private getOrBake(
    layer: FragmentLayer,
    desiredScale: number,
    maxSideOverride?: number
  ): BakedVideoEdgeLayers | null {
    const bucket = maxSideOverride ? desiredScale : pickScaleBucket(desiredScale);
    const contentSig = this.buildContentSig(layer);
    const signature = `${contentSig}|${bucket.toFixed(3)}|${maxSideOverride ?? this.maxSide}`;
    const existing = this.entries.get(layer.id);

    if (
      existing &&
      (existing.signature === signature ||
        (!maxSideOverride && this.playbackPinned && existing.contentSig === contentSig))
    ) {
      this.entries.delete(layer.id);
      this.entries.set(layer.id, existing);
      return existing.baked;
    }

    if (existing) {
      this.evictKey(layer.id);
    }

    const baked = bakeVideoEdgeLayers({
      mask: layer.mask,
      edgeStyle: layer.edgeStyle,
      desiredScale: bucket,
      maxBitmapSide: maxSideOverride ?? this.maxSide,
    });
    if (!baked) return null;

    while (this.totalBytes + baked.byteSize > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.evictKey(oldestKey);
    }

    this.entries.set(layer.id, {
      key: layer.id,
      signature,
      contentSig,
      baked,
    });
    this.totalBytes += baked.byteSize;
    return baked;
  }

  renderLiveVideoFragment(params: {
    layer: FragmentLayer;
    source: CanvasImageSource;
    sourceWidth: number;
    sourceHeight: number;
    masks: Map<string, MaskRuntime>;
    desiredScale: number;
    maxSideOverride?: number;
    gpuColor?: EvaluatedGpuColor;
    layerMaskTransform?: EvaluatedMaskTransform;
    adjustmentMaskTransforms?: Record<string, EvaluatedMaskTransform>;
    dipToBlack?: number;
  }): RenderedFragmentBitmap | null {
    const {
      layer,
      source,
      sourceWidth,
      sourceHeight,
      masks,
      desiredScale,
      maxSideOverride,
      gpuColor,
      layerMaskTransform,
      adjustmentMaskTransforms,
      dipToBlack = 0,
    } = params;

    const baked = this.getOrBake(layer, desiredScale, maxSideOverride);
    if (!baked) return null;

    this.videoScratch = ensureSizedCanvas(this.videoScratch, baked.width, baked.height);
    this.outputScratch = ensureSizedCanvas(this.outputScratch, baked.width, baked.height);

    const vCanvas = this.videoScratch;
    const oCanvas = this.outputScratch;
    const vCtx = vCanvas.getContext('2d');
    const oCtx = oCanvas.getContext('2d');
    if (!vCtx || !oCtx) return null;

    // Combine layer static Develop core sliders (scaled by developMix) + animated GPU color channels
    const devMix = gpuColor?.developMix ?? 1;
    const baseCol = layer.appearance.color;
    const combinedColor: EvaluatedGpuColor = {
      exposure: (gpuColor?.exposure ?? 0) + baseCol.exposure * devMix,
      contrast: (gpuColor?.contrast ?? 0) + baseCol.contrast * devMix,
      saturation: (gpuColor?.saturation ?? 0) + baseCol.saturation * devMix,
      temperature: (gpuColor?.temperature ?? 0) + baseCol.temperature * devMix,
      blur: gpuColor?.blur ?? 0,
      developMix: devMix,
      isNeutral: false,
    };

    // Pass 1: Draw live video source aligned into scratch canvas with GPU filter
    vCtx.save();
    vCtx.clearRect(0, 0, baked.width, baked.height);
    vCtx.filter = buildGpuColorFilter(combinedColor, baked.scale);

    const sx = Math.max(0, Math.floor(baked.offsetX));
    const sy = Math.max(0, Math.floor(baked.offsetY));
    const sx2 = Math.min(sourceWidth, Math.ceil(baked.offsetX + baked.width / baked.scale));
    const sy2 = Math.min(sourceHeight, Math.ceil(baked.offsetY + baked.height / baked.scale));
    const sw = sx2 - sx;
    const sh = sy2 - sy;
    if (sw > 0 && sh > 0) {
      const dx = (sx - baked.offsetX) * baked.scale;
      const dy = (sy - baked.offsetY) * baked.scale;
      vCtx.drawImage(source, sx, sy, sw, sh, dx, dy, sw * baked.scale, sh * baked.scale);
    }
    vCtx.filter = 'none';

    applyTemperatureTint(vCtx, baked.width, baked.height, combinedColor.temperature);

    // Pass 2: Clip video cleanly using pre-baked craft photoMaskCanvas (including wet-tear feather!)
    vCtx.globalCompositeOperation = 'destination-in';
    vCtx.drawImage(baked.photoMaskCanvas, 0, 0);
    vCtx.globalCompositeOperation = 'source-over';

    // Pass 2.5: Apply GPU-fast static & animated Adjustment Mask Transforms on live video
    const adjMasks = layer.adjustmentMasks ?? [];
    if (adjMasks.length > 0 && devMix > 0.001) {
      for (const am of adjMasks) {
        if (!am.enabled || isNeutralDevelopSettings(am.develop)) continue;
        const mt: EvaluatedMaskTransform = adjustmentMaskTransforms?.[am.id] ?? {
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: am.opacity,
          isIdentity: true,
        };
        if (mt.opacity <= 0.002) continue;
        const mr = masks.get(am.maskId);
        if (!mr) continue;

        const amColor: EvaluatedGpuColor = {
          exposure: am.develop.exposure * devMix,
          contrast: am.develop.contrast * devMix,
          saturation: (am.develop.saturation + am.develop.vibrance * 0.4) * devMix,
          temperature: am.develop.temperature * devMix,
          blur: 0,
          developMix: devMix,
          isNeutral: false,
        };
        const amFilter = buildGpuColorFilter(amColor, baked.scale);
        if (amFilter === 'none' && Math.abs(amColor.temperature) < 0.5) continue;

        this.adjFullScratch = ensureSizedCanvas(
          this.adjFullScratch,
          baked.width,
          baked.height
        );
        this.adjScratch = ensureSizedCanvas(
          this.adjScratch,
          baked.width,
          baked.height
        );
        this.maskScratch = ensureSizedCanvas(
          this.maskScratch,
          baked.width,
          baked.height
        );

        const afCtx = this.adjFullScratch.getContext('2d');
        if (!afCtx) continue;
        afCtx.save();
        afCtx.clearRect(0, 0, baked.width, baked.height);
        afCtx.filter = amFilter;
        afCtx.drawImage(vCanvas, 0, 0);
        afCtx.filter = 'none';
        applyTemperatureTint(afCtx, baked.width, baked.height, amColor.temperature);
        afCtx.restore();

        renderAdjustmentMaskWeightCanvas({
          scratch: this.maskScratch,
          mask: mr,
          offsetX: baked.offsetX,
          offsetY: baked.offsetY,
          scale: baked.scale,
          maskTransform: mt,
          inverted: am.inverted,
          featherPx: am.feather,
        });
        blendAdjustedCanvasWithWeightMask({
          targetCtx: vCtx,
          fullAdjustedCanvas: this.adjFullScratch,
          maskWeightCanvas: this.maskScratch,
          adjScratch: this.adjScratch,
          w: baked.width,
          h: baked.height,
        });
      }
    }

    // Pass 3: Optional multiply scorch overlay (burnt style)
    if (baked.multiplyOverlayCanvas) {
      vCtx.globalCompositeOperation = 'multiply';
      vCtx.drawImage(baked.multiplyOverlayCanvas, 0, 0);
      vCtx.globalCompositeOperation = 'destination-in';
      vCtx.drawImage(baked.photoMaskCanvas, 0, 0);
    }
    vCtx.restore();

    // Pass 4: Composite backing (paper pulp / stamp margin / border) + clipped video + top rim overlay
    oCtx.save();
    oCtx.clearRect(0, 0, baked.width, baked.height);
    if (baked.backingCanvas) {
      oCtx.drawImage(baked.backingCanvas, 0, 0);
    }
    oCtx.drawImage(vCanvas, 0, 0);
    if (baked.overlayCanvas) {
      oCtx.drawImage(baked.overlayCanvas, 0, 0);
    }

    // Pass 5: Optional animated Layer Transparency Mask
    if (layer.layerMask?.enabled) {
      const mr = masks.get(layer.layerMask.maskId);
      if (mr) {
        this.maskScratch = ensureSizedCanvas(
          this.maskScratch,
          baked.width,
          baked.height
        );
        applyAnimatedLayerMaskToContext({
          ctx: oCtx,
          layerMask: layer.layerMask,
          maskRuntime: mr,
          maskScratch: this.maskScratch,
          offsetX: baked.offsetX,
          offsetY: baked.offsetY,
          scale: baked.scale,
          maskTransform: layerMaskTransform,
        });
      }
    }

    // Pass 6: Optional Dip-to-Black transition darkening
    if (dipToBlack > 0.005) {
      oCtx.save();
      oCtx.globalCompositeOperation = 'source-atop';
      oCtx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, dipToBlack).toFixed(3)})`;
      oCtx.fillRect(0, 0, baked.width, baked.height);
      oCtx.restore();
    }

    oCtx.restore();

    return {
      canvas: oCanvas,
      offsetX: baked.offsetX,
      offsetY: baked.offsetY,
      scale: baked.scale,
      byteSize: baked.width * baked.height * 4,
    };
  }

  private evictKey(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.totalBytes -= entry.baked.byteSize;
    entry.baked.photoMaskCanvas.width = 0;
    entry.baked.photoMaskCanvas.height = 0;
    if (entry.baked.backingCanvas) {
      entry.baked.backingCanvas.width = 0;
      entry.baked.backingCanvas.height = 0;
    }
    if (entry.baked.multiplyOverlayCanvas) {
      entry.baked.multiplyOverlayCanvas.width = 0;
      entry.baked.multiplyOverlayCanvas.height = 0;
    }
    if (entry.baked.overlayCanvas) {
      entry.baked.overlayCanvas.width = 0;
      entry.baked.overlayCanvas.height = 0;
    }
    this.entries.delete(key);
  }

  pruneRemovedLayers(activeLayerIds: Set<string>): void {
    for (const key of Array.from(this.entries.keys())) {
      if (!activeLayerIds.has(key)) this.evictKey(key);
    }
  }

  clear(): void {
    for (const key of Array.from(this.entries.keys())) {
      this.evictKey(key);
    }
    this.totalBytes = 0;
    for (const scratch of [
      this.videoScratch,
      this.outputScratch,
      this.adjFullScratch,
      this.adjScratch,
      this.maskScratch,
    ]) {
      if (scratch) {
        scratch.width = 0;
        scratch.height = 0;
      }
    }
    this.videoScratch = null;
    this.outputScratch = null;
    this.adjFullScratch = null;
    this.adjScratch = null;
    this.maskScratch = null;
  }
}
