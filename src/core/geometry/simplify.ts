import type { Point2D, Ring2D } from '@core/document/types';
import { distance, distanceSq } from './polygon';

function perpendicularDistance(pt: Point2D, lineStart: Point2D, lineEnd: Point2D): number {
  const dx = lineEnd[0] - lineStart[0];
  const dy = lineEnd[1] - lineStart[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return distance(pt, lineStart);
  }
  const num = Math.abs(dy * pt[0] - dx * pt[1] + lineEnd[0] * lineStart[1] - lineEnd[1] * lineStart[0]);
  return num / Math.sqrt(lenSq);
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 */
export function simplifyPolyline(points: Point2D[], epsilon = 1.5): Point2D[] {
  if (points.length <= 2) return points.slice();

  // Deduplicate near-identical consecutive samples first
  const deduped: Point2D[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (distanceSq(points[i], deduped[deduped.length - 1]) > 1e-4) {
      deduped.push(points[i]);
    }
  }
  if (deduped.length <= 2) return deduped;

  const rdp = (pts: Point2D[]): Point2D[] => {
    let dMax = 0;
    let index = 0;
    const end = pts.length - 1;
    for (let i = 1; i < end; i++) {
      const d = perpendicularDistance(pts[i], pts[0], pts[end]);
      if (d > dMax) {
        index = i;
        dMax = d;
      }
    }
    if (dMax > epsilon) {
      const left = rdp(pts.slice(0, index + 1));
      const right = rdp(pts.slice(index));
      return left.slice(0, -1).concat(right);
    }
    return [pts[0], pts[end]];
  };

  return rdp(deduped);
}

/**
 * Subdivides a closed ring so no edge exceeds `stepPx`, returning vertices with
 * outward unit normals and cumulative arc-length `s` for procedural edge styles.
 */
export interface SubdividedVertex {
  point: Point2D;
  normal: Point2D;
  arcLength: number;
}

export function subdivideRingWithNormals(
  ring: Ring2D,
  stepPx: number,
  outwardSign: 1 | -1 = 1
): SubdividedVertex[] {
  const n = ring.length;
  if (n < 3) return [];
  const safeStep = Math.max(1.5, stepPx);

  // Determine ring winding so outward normal actually points outward
  let signedArea2 = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    signedArea2 += x1 * y2 - x2 * y1;
  }
  // In screen/image coords (Y down): signedArea2 > 0 is clockwise; outward normal of edge (dx, dy) is (dy, -dx)
  // If signedArea2 < 0 (CCW in Y-down), outward normal is (-dy, dx).
  const winding = (signedArea2 >= 0 ? 1 : -1) * outwardSign;

  const result: SubdividedVertex[] = [];
  let cumulativeArc = 0;

  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-6) continue;

    const nx = (winding * dy) / segLen;
    const ny = (-winding * dx) / segLen;
    const subdivisions = Math.max(1, Math.ceil(segLen / safeStep));

    for (let s = 0; s < subdivisions; s++) {
      const t = s / subdivisions;
      result.push({
        point: [p1[0] + dx * t, p1[1] + dy * t],
        normal: [nx, ny],
        arcLength: cumulativeArc + segLen * t,
      });
    }
    cumulativeArc += segLen;
  }

  return result;
}
