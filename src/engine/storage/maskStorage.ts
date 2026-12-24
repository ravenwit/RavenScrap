import { boxBlurFloat32 } from '@core/imaging/developKernel';

export interface MaskRuntime {
  id: string;
  /** Offscreen canvas storing white pixels (255,255,255) with alpha in [0..255]. */
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Natural dimensions of the parent source photo asset for exact [0..sourceW, 0..sourceH] registration. */
  sourceWidth: number;
  sourceHeight: number;
  /** Monotonic counter incremented on every brush stroke / fill / invert to invalidate caches cleanly. */
  version: number;
  /** Compact B&W Photoshop-style mask thumbnail data URL. */
  thumbUrl: string;
}

const MAX_MASK_SIDE = 1024;

export function computeMaskDimensions(
  sourceWidth: number,
  sourceHeight: number
): { width: number; height: number } {
  const scale = Math.min(1, MAX_MASK_SIDE / Math.max(1, sourceWidth, sourceHeight));
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  };
}

export function renderMaskThumbnail(maskCanvas: HTMLCanvasElement): string {
  if (typeof document === 'undefined') return '';
  const maxSide = 64;
  const scale = Math.min(1, maxSide / Math.max(1, maskCanvas.width, maskCanvas.height));
  const w = Math.max(1, Math.round(maskCanvas.width * scale));
  const h = Math.max(1, Math.round(maskCanvas.height * scale));
  const thumb = document.createElement('canvas');
  thumb.width = w;
  thumb.height = h;
  const ctx = thumb.getContext('2d');
  if (!ctx) return '';

  // Classic Photoshop mask look: black = 0% masked, white = 100% masked
  ctx.fillStyle = '#0d0d10';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(maskCanvas, 0, 0, w, h);

  const url = thumb.toDataURL('image/png');
  thumb.width = 0;
  thumb.height = 0;
  return url;
}

export function createBlankMaskRuntime(params: {
  id: string;
  sourceWidth: number;
  sourceHeight: number;
  /** Initial fill: true = 100% white/reveal (default for Layer Transparency Mask), false = 0% black/empty (default for Local Adjustment Brush Mask). */
  fillWhite: boolean;
}): MaskRuntime {
  const { id, sourceWidth, sourceHeight, fillWhite } = params;
  const { width, height } = computeMaskDimensions(sourceWidth, sourceHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    if (fillWhite) {
      ctx.fillStyle = 'rgba(255, 255, 255, 1)';
      ctx.fillRect(0, 0, width, height);
    }
  }

  return {
    id,
    canvas,
    width,
    height,
    sourceWidth,
    sourceHeight,
    version: 1,
    thumbUrl: renderMaskThumbnail(canvas),
  };
}

export function cloneMaskCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  const ctx = copy.getContext('2d');
  if (ctx) {
    ctx.drawImage(source, 0, 0);
  }
  return copy;
}

export function fillMaskRuntime(mask: MaskRuntime, fillWhite: boolean): void {
  const ctx = mask.canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, mask.width, mask.height);
  if (fillWhite) {
    ctx.fillStyle = 'rgba(255, 255, 255, 1)';
    ctx.fillRect(0, 0, mask.width, mask.height);
  }
  ctx.restore();
  mask.version++;
  mask.thumbUrl = renderMaskThumbnail(mask.canvas);
}

export function encodeMaskToPngBlob(mask: MaskRuntime): Promise<Blob> {
  return new Promise((resolve, reject) => {
    mask.canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode mask PNG'));
    }, 'image/png');
  });
}

export async function hydrateMaskRuntimeFromImage(
  id: string,
  img: HTMLImageElement,
  sourceWidth: number,
  sourceHeight: number
): Promise<MaskRuntime> {
  const { width, height } = computeMaskDimensions(sourceWidth, sourceHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
  }
  return {
    id,
    canvas,
    width,
    height,
    sourceWidth,
    sourceHeight,
    version: 1,
    thumbUrl: renderMaskThumbnail(canvas),
  };
}

/**
 * Projects a MaskRuntime (in [0..sourceW, 0..sourceH]) onto a fragment bitmap's exact
 * sub-region (offsetX, offsetY, scale, targetW, targetH) and extracts a 1-byte-per-pixel
 * alpha buffer (with optional soft feather blur!).
 */
export function sampleAlignedMaskAlpha(params: {
  mask: MaskRuntime;
  offsetX: number;
  offsetY: number;
  scale: number;
  targetW: number;
  targetH: number;
  featherPx?: number;
}): Uint8Array {
  const { mask, offsetX, offsetY, scale, targetW, targetH, featherPx = 0 } = params;
  const temp = document.createElement('canvas');
  temp.width = targetW;
  temp.height = targetH;
  const ctx = temp.getContext('2d', { willReadFrequently: true });
  const out = new Uint8Array(targetW * targetH);
  if (!ctx) return out;

  drawAlignedMaskToContext(ctx, mask, offsetX, offsetY, scale);

  const imgData = ctx.getImageData(0, 0, targetW, targetH).data;
  temp.width = 0;
  temp.height = 0;

  if (featherPx < 0.5) {
    for (let p = 0, i = 3; p < out.length; p++, i += 4) {
      out[p] = imgData[i];
    }
    return out;
  }

  // Smooth O(1) separable box-blur feathering
  const floatAlpha = new Float32Array(out.length);
  for (let p = 0, i = 3; p < out.length; p++, i += 4) {
    floatAlpha[p] = imgData[i];
  }
  const blurRadius = Math.max(1, Math.round(featherPx * Math.max(0.35, scale)));
  const blurred = boxBlurFloat32(floatAlpha, targetW, targetH, blurRadius);
  for (let p = 0; p < out.length; p++) {
    const v = blurred[p];
    out[p] = v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0;
  }
  return out;
}

/**
 * Draws `mask.canvas` aligned to fragment source space `(offsetX, offsetY, scale)` onto `ctx`.
 */
export function drawAlignedMaskToContext(
  ctx: CanvasRenderingContext2D,
  mask: MaskRuntime,
  offsetX: number,
  offsetY: number,
  scale: number
): void {
  // Source photo coordinates [0..sourceWidth, 0..sourceHeight] map to bitmap coords:
  // dx = (0 - offsetX) * scale, dw = sourceWidth * scale
  const dx = -offsetX * scale;
  const dy = -offsetY * scale;
  const dw = mask.sourceWidth * scale;
  const dh = mask.sourceHeight * scale;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(mask.canvas, 0, 0, mask.width, mask.height, dx, dy, dw, dh);
  ctx.restore();
}
