import type { FragmentLayer } from '@core/document/types';
import { getPolygonBounds } from '@core/geometry/polygon';
import { edgeStyleRegistry } from '@core/registries/registry';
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

/**
 * Renders a single FragmentLayer into a target HTMLCanvasElement (either newly allocated for LRU preview
 * or a reusable scratch canvas during sequential 4K export).
 */
export function rasterizeFragmentToCanvas(
  layer: FragmentLayer,
  asset: LoadedAssetRuntime,
  desiredScale: number,
  maxBitmapSide: number,
  reuseCanvas?: HTMLCanvasElement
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

  const ctx = canvas.getContext('2d');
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

  // 2. Apply per-piece color adjustments / filter preset
  applyColorAdjustmentsToCanvas(canvas, layer.appearance.color);

  // 3. Apply subtle paper grain overlay clipped strictly to non-transparent pixels of this fragment
  if (layer.appearance.paperGrain > 0.01) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    drawPaperFiberOverlay(ctx, targetW, targetH, layer.appearance.paperGrain);
    ctx.restore();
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
 * Bounded LRU cache of per-fragment preview bitmaps (default budget 120 MiB, max preview side 1024px)
 * so tablet browsers (iPad Safari) never hit canvas memory limits even with 50+ fragments.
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

  private buildSignature(layer: FragmentLayer, bucketScale: number): string {
    const outerLen = layer.mask.outer.length;
    const p0 = layer.mask.outer[0] ?? [0, 0];
    const pMid = layer.mask.outer[Math.floor(outerLen / 2)] ?? [0, 0];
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
      bucketScale.toFixed(2),
    ].join('|');
  }

  getOrRender(
    layer: FragmentLayer,
    asset: LoadedAssetRuntime,
    viewportZoom: number,
    dpr: number
  ): RenderedFragmentBitmap | null {
    const rawScale =
      Math.max(layer.transform.scaleX, layer.transform.scaleY) * viewportZoom * dpr;
    const bucket = pickScaleBucket(rawScale);
    const signature = this.buildSignature(layer, bucket);

    const existing = this.entries.get(layer.id);
    if (existing && existing.signature === signature) {
      // Refresh LRU order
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

  evictKey(layerId: string): void {
    const existing = this.entries.get(layerId);
    if (!existing) return;
    this.totalBytes -= existing.byteSize;
    // Explicitly release backing store memory in WebKit/Blink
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
