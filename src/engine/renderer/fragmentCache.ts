import type { FragmentLayer } from '@core/document/types';
import { getPolygonBounds } from '@core/geometry/polygon';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import { edgeStyleRegistry } from '@core/registries/registry';
import {
  drawAlignedMaskToContext,
  sampleAlignedMaskAlpha,
  type MaskRuntime,
} from '@engine/storage/maskStorage';
import { drawPaperFiberOverlay } from '@plugins/backgrounds/backgrounds';
import { applyColorAdjustmentsToCanvas } from '@plugins/filters/colorFilters';

export interface LoadedAssetRuntime {
  id: string;
  blob: Blob;
  objectUrl: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  thumbUrl: string;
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

  // 1. Render clipped photo + craft edge style
  plugin.renderFragment(ctx, {
    source: asset.image,
    sourceWidth: asset.width,
    sourceHeight: asset.height,
    mask: layer.mask,
    offsetX,
    offsetY,
    scale,
    seed: layer.edgeStyle.seed,
    params: layer.edgeStyle.params,
  });

  // 2. Apply Global Lightroom-grade Develop settings
  applyColorAdjustmentsToCanvas(canvas, layer.appearance.color, {
    pixelScale: scale,
    seed: layer.edgeStyle.seed,
  });

  // 3. Apply stacked Local Adjustment Masks
  const adjMasks = layer.adjustmentMasks ?? [];
  for (let idx = 0; idx < adjMasks.length; idx++) {
    const am = adjMasks[idx];
    if (!am.enabled || am.opacity <= 0.002) continue;
    if (options?.skipAdjustmentMaskId === am.id) continue;
    if (isNeutralDevelopSettings(am.develop)) continue;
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
 * Bounded LRU cache of per-fragment preview bitmaps (default budget 120 MiB, max preview side 1024px).
 */
export class FragmentBitmapCache {
  private entries = new Map<string, CacheEntry>();
  private totalBytes = 0;
  private readonly maxBytes: number;
  private readonly maxPreviewSide: number;

  constructor(maxBytes = 120 * 1024 * 1024, maxPreviewSide = 1024) {
    this.maxBytes = maxBytes;
    this.maxPreviewSide = maxPreviewSide;
  }

  private buildSignature(
    layer: FragmentLayer,
    masks: Map<string, MaskRuntime>,
    bucketScale: number
  ): string {
    const outerLen = layer.mask.outer.length;
    const p0 = layer.mask.outer[0] ?? [0, 0];
    const pMid = layer.mask.outer[Math.floor(outerLen / 2)] ?? [0, 0];

    const lm = layer.layerMask;
    const lmSig = lm
      ? `${lm.maskId}:${lm.enabled}:${lm.inverted}:${lm.feather}:${masks.get(lm.maskId)?.version ?? 0}`
      : 'nolm';

    const amSig = (layer.adjustmentMasks ?? [])
      .map(
        (am) =>
          `${am.id}:${am.enabled}:${am.inverted}:${am.opacity.toFixed(2)}:${am.feather}:${
            masks.get(am.maskId)?.version ?? 0
          }:${JSON.stringify(am.develop)}`
      )
      .join(';');

    return [
      layer.assetId,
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
      JSON.stringify(layer.appearance.color),
      lmSig,
      amSig,
      bucketScale.toFixed(2),
    ].join('|');
  }

  getOrRender(
    layer: FragmentLayer,
    asset: LoadedAssetRuntime,
    masks: Map<string, MaskRuntime>,
    viewportZoom: number,
    dpr: number
  ): RenderedFragmentBitmap | null {
    const rawScale =
      Math.max(layer.transform.scaleX, layer.transform.scaleY) * viewportZoom * dpr;
    const bucket = pickScaleBucket(rawScale);
    const signature = this.buildSignature(layer, masks, bucket);

    const existing = this.entries.get(layer.id);
    if (existing && existing.signature === signature) {
      this.entries.delete(layer.id);
      this.entries.set(layer.id, existing);
      return existing;
    }

    if (existing) {
      this.evictKey(layer.id);
    }

    const rendered = rasterizeFragmentToCanvas(
      layer,
      asset,
      masks,
      bucket,
      this.maxPreviewSide
    );
    if (!rendered) return null;

    while (
      this.totalBytes + rendered.byteSize > this.maxBytes &&
      this.entries.size > 0
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.evictKey(oldestKey);
    }

    const entry: CacheEntry = {
      ...rendered,
      key: layer.id,
      signature,
    };
    this.entries.set(layer.id, entry);
    this.totalBytes += entry.byteSize;
    return entry;
  }

  getCachedBitmap(layerId: string): RenderedFragmentBitmap | undefined {
    return this.entries.get(layerId);
  }

  evictKey(layerId: string): void {
    const existing = this.entries.get(layerId);
    if (!existing) return;
    this.totalBytes -= existing.byteSize;
    existing.canvas.width = 0;
    existing.canvas.height = 0;
    this.entries.delete(layerId);
  }

  pruneRemovedLayers(activeLayerIds: Set<string>): void {
    for (const key of Array.from(this.entries.keys())) {
      if (!activeLayerIds.has(key)) {
        this.evictKey(key);
      }
    }
  }

  clear(): void {
    for (const key of Array.from(this.entries.keys())) {
      this.evictKey(key);
    }
    this.totalBytes = 0;
  }
}
