import type { Point2D, PolygonWithHoles, Ring2D, Transform2D } from '@core/document/types';

export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function distanceSq(a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return dx * dx + dy * dy;
}

export function getRingBounds(ring: Ring2D): BoundingBox {
  if (ring.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function getPolygonBounds(poly: PolygonWithHoles): BoundingBox {
  return getRingBounds(poly.outer);
}

/**
 * Signed area of an open ring using the Shoelace formula.
 */
export function ringSignedArea(ring: Ring2D): number {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    sum += x1 * y2 - x2 * y1;
  }
  return sum * 0.5;
}

export function ringArea(ring: Ring2D): number {
  return Math.abs(ringSignedArea(ring));
}

export function polygonArea(poly: PolygonWithHoles): number {
  let area = ringArea(poly.outer);
  for (const hole of poly.holes) {
    area -= ringArea(hole);
  }
  return Math.max(0, area);
}

/**
 * Area-weighted centroid of a single ring, with safe fallback to bbox center for near-zero area.
 */
export function ringCentroid(ring: Ring2D): Point2D {
  const n = ring.length;
  if (n === 0) return [0, 0];
  if (n < 3) {
    const bx = ring.reduce((s, p) => s + p[0], 0) / n;
    const by = ring.reduce((s, p) => s + p[1], 0) / n;
    return [bx, by];
  }

  let area2 = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    const cross = x1 * y2 - x2 * y1;
    area2 += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }

  if (Math.abs(area2) < 1e-5) {
    const b = getRingBounds(ring);
    return [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5];
  }

  const factor = 1 / (3 * area2);
  return [cx * factor, cy * factor];
}

/**
 * Area-weighted centroid of a PolygonWithHoles.
 */
export function polygonCentroid(poly: PolygonWithHoles): Point2D {
  const outerA = ringArea(poly.outer);
  const outerC = ringCentroid(poly.outer);
  if (poly.holes.length === 0 || outerA < 1e-5) {
    return outerC;
  }

  let netA = outerA;
  let wx = outerA * outerC[0];
  let wy = outerA * outerC[1];

  for (const hole of poly.holes) {
    const hA = ringArea(hole);
    const hC = ringCentroid(hole);
    netA -= hA;
    wx -= hA * hC[0];
    wy -= hA * hC[1];
  }

  if (netA <= 1e-5) {
    return outerC;
  }

  return [wx / netA, wy / netA];
}

/**
 * Ray-casting point-in-ring test.
 */
export function pointInRing(pt: Point2D, ring: Ring2D): boolean {
  const [px, py] = pt;
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(pt: Point2D, poly: PolygonWithHoles): boolean {
  if (!pointInRing(pt, poly.outer)) return false;
  for (const hole of poly.holes) {
    if (pointInRing(pt, hole)) return false;
  }
  return true;
}

/**
 * Maps a point from fragment source-photo coordinates -> canvas coordinates.
 * q = (x, y) + R(rotation) * diag(fx * scaleX, fy * scaleY) * (p - anchor)
 */
export function sourceToCanvas(pt: Point2D, t: Transform2D): Point2D {
  const ux = pt[0] - t.anchorX;
  const uy = pt[1] - t.anchorY;
  const vx = (t.flipX ? -1 : 1) * t.scaleX * ux;
  const vy = (t.flipY ? -1 : 1) * t.scaleY * uy;
  const cos = Math.cos(t.rotation);
  const sin = Math.sin(t.rotation);
  const wx = vx * cos - vy * sin;
  const wy = vx * sin + vy * cos;
  return [t.x + wx, t.y + wy];
}

/**
 * Inverse map from canvas coordinates -> fragment source-photo coordinates.
 */
export function canvasToSource(pt: Point2D, t: Transform2D): Point2D {
  const wx = pt[0] - t.x;
  const wy = pt[1] - t.y;
  const cos = Math.cos(t.rotation);
  const sin = Math.sin(t.rotation);
  const vx = wx * cos + wy * sin;
  const vy = -wx * sin + wy * cos;
  const sx = (t.flipX ? -1 : 1) * Math.max(1e-6, t.scaleX);
  const sy = (t.flipY ? -1 : 1) * Math.max(1e-6, t.scaleY);
  return [vx / sx + t.anchorX, vy / sy + t.anchorY];
}

/**
 * Computes the axis-aligned bounding box of a fragment polygon in canvas coordinates.
 */
export function getFragmentCanvasBounds(
  poly: PolygonWithHoles,
  t: Transform2D
): BoundingBox {
  const transformed = poly.outer.map((p) => sourceToCanvas(p, t));
  return getRingBounds(transformed);
}
