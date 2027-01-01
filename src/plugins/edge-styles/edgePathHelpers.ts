import type { EdgeStyleRenderInput } from '@core/registries/registry';
import type { Point2D, PolygonWithHoles, Ring2D } from '@core/document/types';

export function toBitmapPoint(
  pt: Point2D,
  offsetX: number,
  offsetY: number,
  scale: number
): Point2D {
  return [(pt[0] - offsetX) * scale, (pt[1] - offsetY) * scale];
}

export function traceRingOnContext(
  ctx: CanvasRenderingContext2D,
  ring: Ring2D,
  offsetX: number,
  offsetY: number,
  scale: number
): void {
  if (ring.length < 3) return;
  const [x0, y0] = toBitmapPoint(ring[0], offsetX, offsetY, scale);
  ctx.moveTo(x0, y0);
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = toBitmapPoint(ring[i], offsetX, offsetY, scale);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export function tracePolygonOnContext(
  ctx: CanvasRenderingContext2D,
  poly: PolygonWithHoles,
  offsetX: number,
  offsetY: number,
  scale: number
): void {
  ctx.beginPath();
  traceRingOnContext(ctx, poly.outer, offsetX, offsetY, scale);
  for (const hole of poly.holes) {
    traceRingOnContext(ctx, hole, offsetX, offsetY, scale);
  }
}

function resolveSourceIntrinsicSize(
  source: CanvasImageSource,
  fallbackW: number,
  fallbackH: number
): { width: number; height: number } {
  const s = source as unknown as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  const w =
    (typeof s.naturalWidth === 'number' && s.naturalWidth > 0 ? s.naturalWidth : 0) ||
    (typeof s.videoWidth === 'number' && s.videoWidth > 0 ? s.videoWidth : 0) ||
    (typeof s.width === 'number' && s.width > 0 ? s.width : 0) ||
    fallbackW;
  const h =
    (typeof s.naturalHeight === 'number' && s.naturalHeight > 0 ? s.naturalHeight : 0) ||
    (typeof s.videoHeight === 'number' && s.videoHeight > 0 ? s.videoHeight : 0) ||
    (typeof s.height === 'number' && s.height > 0 ? s.height : 0) ||
    fallbackH;
  return { width: w, height: h };
}

/**
 * Draws only the overlapping sub-rectangle of `input.source` into `ctx` with exact sub-pixel alignment,
 * or blits `input.preAlignedRoiSource` `1:1` when developed from a scene-linear `Float16` RAW ROI.
 */
export function drawAlignedSourceImage(
  ctx: CanvasRenderingContext2D,
  input: EdgeStyleRenderInput
): void {
  const targetW = ctx.canvas.width;
  const targetH = ctx.canvas.height;
  if (targetW <= 0 || targetH <= 0) return;

  if (input.preAlignedRoiSource) {
    ctx.drawImage(input.preAlignedRoiSource, 0, 0, targetW, targetH);
    return;
  }

  const { source, sourceWidth, sourceHeight, offsetX, offsetY, scale } = input;
  if (sourceWidth <= 0 || sourceHeight <= 0) return;

  const { width: imgW, height: imgH } = resolveSourceIntrinsicSize(
    source,
    sourceWidth,
    sourceHeight
  );
  const rx = imgW / sourceWidth;
  const ry = imgH / sourceHeight;
  const safeScale = Math.max(1e-6, scale);

  const sx = Math.max(0, Math.floor(offsetX * rx));
  const sy = Math.max(0, Math.floor(offsetY * ry));
  const sx2 = Math.min(imgW, Math.ceil((offsetX + targetW / safeScale) * rx));
  const sy2 = Math.min(imgH, Math.ceil((offsetY + targetH / safeScale) * ry));
  const sw = sx2 - sx;
  const sh = sy2 - sy;
  if (sw <= 0 || sh <= 0) return;

  const dx = (sx / rx - offsetX) * scale;
  const dy = (sy / ry - offsetY) * scale;
  const dw = (sw / rx) * scale;
  const dh = (sh / ry) * scale;

  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
}
