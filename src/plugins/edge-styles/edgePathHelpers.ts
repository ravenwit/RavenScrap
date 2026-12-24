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

/**
 * Draws only the overlapping sub-rectangle of `input.source` into `ctx` with exact sub-pixel alignment.
 */
export function drawAlignedSourceImage(
  ctx: CanvasRenderingContext2D,
  input: EdgeStyleRenderInput
): void {
  const { source, sourceWidth, sourceHeight, offsetX, offsetY, scale } = input;
  const targetW = ctx.canvas.width;
  const targetH = ctx.canvas.height;

  const sx = Math.max(0, Math.floor(offsetX));
  const sy = Math.max(0, Math.floor(offsetY));
  const sx2 = Math.min(sourceWidth, Math.ceil(offsetX + targetW / Math.max(1e-6, scale)));
  const sy2 = Math.min(sourceHeight, Math.ceil(offsetY + targetH / Math.max(1e-6, scale)));
  const sw = sx2 - sx;
  const sh = sy2 - sy;
  if (sw <= 0 || sh <= 0) return;

  const dx = (sx - offsetX) * scale;
  const dy = (sy - offsetY) * scale;
  const dw = sw * scale;
  const dh = sh * scale;

  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
}
