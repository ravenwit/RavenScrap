import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping';
import type { Point2D, PolygonWithHoles, Ring2D } from '@core/document/types';
import { polygonArea } from './polygon';

/** Minimum fragment area (in source square pixels) kept after boolean cuts/rips. */
export const MIN_FRAGMENT_AREA_PX2 = 16;

function toClosedRing(ring: Ring2D): Ring {
  if (ring.length === 0) return [];
  const closed: Ring = ring.map(([x, y]) => [x, y]);
  const first = closed[0];
  const last = closed[closed.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    closed.push([first[0], first[1]]);
  }
  return closed;
}

function toOpenRing(ring: Ring): Ring2D {
  if (ring.length === 0) return [];
  const out: Ring2D = [];
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (
      i === ring.length - 1 &&
      out.length > 0 &&
      Math.hypot(x - out[0][0], y - out[0][1]) < 1e-7
    ) {
      continue;
    }
    if (
      out.length > 0 &&
      Math.hypot(x - out[out.length - 1][0], y - out[out.length - 1][1]) < 1e-7
    ) {
      continue;
    }
    out.push([x, y]);
  }
  return out;
}

function toClipperPolygon(poly: PolygonWithHoles): Polygon {
  return [toClosedRing(poly.outer), ...poly.holes.map(toClosedRing)];
}

function fromClipperMultiPolygon(
  mp: MultiPolygon,
  minArea = MIN_FRAGMENT_AREA_PX2
): PolygonWithHoles[] {
  const results: PolygonWithHoles[] = [];
  for (const poly of mp) {
    if (poly.length === 0) continue;
    const outer = toOpenRing(poly[0]);
    if (outer.length < 3) continue;
    const holes = poly
      .slice(1)
      .map(toOpenRing)
      .filter((h) => h.length >= 3);
    const candidate: PolygonWithHoles = { outer, holes };
    if (polygonArea(candidate) >= minArea) {
      results.push(candidate);
    }
  }
  return results;
}

/**
 * Normalizes a potentially self-intersecting user-drawn closed loop into clean non-overlapping polygons.
 */
export function normalizeLoopToPolygons(
  loop: Point2D[],
  minArea = MIN_FRAGMENT_AREA_PX2
): PolygonWithHoles[] {
  if (loop.length < 3) return [];
  const closed = toClosedRing(loop);
  if (closed.length < 4) return [];
  const mp = polygonClipping.union([closed]);
  return fromClipperMultiPolygon(mp, minArea);
}

/**
 * Intersects a subject PolygonWithHoles against one or more clip PolygonWithHoles.
 */
export function intersectPolygons(
  subject: PolygonWithHoles,
  clips: PolygonWithHoles[],
  minArea = MIN_FRAGMENT_AREA_PX2
): PolygonWithHoles[] {
  if (clips.length === 0) return [];
  const clipMulti: MultiPolygon = clips.map(toClipperPolygon);
  const mp = polygonClipping.intersection([toClipperPolygon(subject)], clipMulti);
  return fromClipperMultiPolygon(mp, minArea);
}

/**
 * Subtracts one or more clip polygons from a subject PolygonWithHoles.
 */
export function subtractPolygons(
  subject: PolygonWithHoles,
  clips: PolygonWithHoles[],
  minArea = MIN_FRAGMENT_AREA_PX2
): PolygonWithHoles[] {
  if (clips.length === 0) return [subject];
  const clipMulti: MultiPolygon = clips.map(toClipperPolygon);
  const mp = polygonClipping.difference([toClipperPolygon(subject)], clipMulti);
  return fromClipperMultiPolygon(mp, minArea);
}

/**
 * Converts a polyline into a thin miter-clamped slit polygon and normalizes self-crossings.
 * Default halfWidth = 0.05px (total slit width 0.1px: 10^11x above float64 epsilon, visually invisible).
 */
export function polylineToSlitPolygons(
  polyline: Point2D[],
  halfWidth = 0.05,
  extendEndsPx = 16
): PolygonWithHoles[] {
  // Filter duplicate consecutive points
  const pts: Point2D[] = [];
  for (const p of polyline) {
    if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-3) {
      pts.push([p[0], p[1]]);
    }
  }
  if (pts.length < 2) return [];

  // Extend start and end slightly along their tangent directions so tears cleanly exit jagged borders
  if (extendEndsPx > 0) {
    const first = pts[0];
    const second = pts[1];
    const len0 = Math.hypot(second[0] - first[0], second[1] - first[1]);
    if (len0 > 1e-6) {
      pts[0] = [
        first[0] - ((second[0] - first[0]) / len0) * extendEndsPx,
        first[1] - ((second[1] - first[1]) / len0) * extendEndsPx,
      ];
    }
    const lastIdx = pts.length - 1;
    const prev = pts[lastIdx - 1];
    const last = pts[lastIdx];
    const len1 = Math.hypot(last[0] - prev[0], last[1] - prev[1]);
    if (len1 > 1e-6) {
      pts[lastIdx] = [
        last[0] + ((last[0] - prev[0]) / len1) * extendEndsPx,
        last[1] + ((last[1] - prev[1]) / len1) * extendEndsPx,
      ];
    }
  }

  const segNormals: Point2D[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy);
    segNormals.push([-dy / len, dx / len]);
  }

  const leftRail: Point2D[] = [];
  const rightRail: Point2D[] = [];

  for (let i = 0; i < pts.length; i++) {
    let nx: number;
    let ny: number;
    let miter = halfWidth;

    if (i === 0) {
      [nx, ny] = segNormals[0];
    } else if (i === pts.length - 1) {
      [nx, ny] = segNormals[segNormals.length - 1];
    } else {
      const n0 = segNormals[i - 1];
      const n1 = segNormals[i];
      const bx = n0[0] + n1[0];
      const by = n0[1] + n1[1];
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-5) {
        [nx, ny] = n1;
      } else {
        nx = bx / bLen;
        ny = by / bLen;
        const dot = Math.max(0.35, nx * n1[0] + ny * n1[1]);
        miter = halfWidth / dot;
      }
    }

    leftRail.push([pts[i][0] + nx * miter, pts[i][1] + ny * miter]);
    rightRail.push([pts[i][0] - nx * miter, pts[i][1] - ny * miter]);
  }

  const ribbonRing: Point2D[] = [...leftRail, ...rightRail.reverse()];
  return normalizeLoopToPolygons(ribbonRing, 1e-6);
}
