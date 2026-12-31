import type { FragmentLayer, Point2D, Transform2D } from '@core/document/types';
import type { AlignFrameAction, FitFrameAction } from './crop';
import {
  getFragmentCanvasBounds,
  sourceToCanvas,
  type BoundingBox,
} from './polygon';

const MIN_LAYER_SCALE = 0.02;
const MAX_LAYER_SCALE = 20;

export interface TransformTargetEntry {
  id: string;
  mask: FragmentLayer['mask'];
  transform: Transform2D;
}

/**
 * Oriented Bounding Box (OBB) in canvas space aligned with `angle` (radians).
 * When `angle === 0`, this reduces to the exact axis-aligned union bounding box.
 */
export interface SelectionOBB {
  angle: number;
  center: Point2D;
  width: number;
  height: number;
  /** Bounds in the unrotated local frame rotated by `-angle` around the origin. */
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  corners: {
    nw: Point2D;
    ne: Point2D;
    se: Point2D;
    sw: Point2D;
  };
}

function rotateVec(x: number, y: number, angle: number): Point2D {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c - y * s, x * s + y * c];
}

/**
 * Computes the tight axis-aligned union bounding box of one or more transformed fragments.
 */
export function computeSelectionAABB(
  entries: readonly TransformTargetEntry[]
): BoundingBox | null {
  if (entries.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const entry of entries) {
    if (entry.mask.outer.length === 0) continue;
    const b = getFragmentCanvasBounds(entry.mask, entry.transform);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Computes the tight Oriented Bounding Box (OBB) of `entries` aligned to `angle` (radians).
 * Exact invariant: rotating every member by `delta` around `obb.center` and evaluating the new OBB
 * at `angle + delta` preserves `width`, `height`, and `center` identically.
 */
export function computeSelectionOBB(
  entries: readonly TransformTargetEntry[],
  angle = 0
): SelectionOBB | null {
  if (entries.length === 0) return null;
  const safeAngle = Number.isFinite(angle) ? angle : 0;
  const cos = Math.cos(safeAngle);
  const sin = Math.sin(safeAngle);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const entry of entries) {
    for (const srcPt of entry.mask.outer) {
      const [qx, qy] = sourceToCanvas(srcPt, entry.transform);
      // Project into rotated group frame via R(-angle)
      const u = qx * cos + qy * sin;
      const v = -qx * sin + qy * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }

  if (!Number.isFinite(minU) || !Number.isFinite(minV)) return null;

  const toCanvas = (u: number, v: number): Point2D => [
    u * cos - v * sin,
    u * sin + v * cos,
  ];

  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;

  return {
    angle: safeAngle,
    center: toCanvas(cu, cv),
    width: Math.max(0, maxU - minU),
    height: Math.max(0, maxV - minV),
    minU,
    maxU,
    minV,
    maxV,
    corners: {
      nw: toCanvas(minU, minV),
      ne: toCanvas(maxU, minV),
      se: toCanvas(maxU, maxV),
      sw: toCanvas(minU, maxV),
    },
  };
}

/**
 * Tests whether a canvas point lies inside an oriented bounding box.
 */
export function pointInOBB(canvasPt: Point2D, obb: SelectionOBB): boolean {
  const cos = Math.cos(obb.angle);
  const sin = Math.sin(obb.angle);
  const u = canvasPt[0] * cos + canvasPt[1] * sin;
  const v = -canvasPt[0] * sin + canvasPt[1] * cos;
  return u >= obb.minU && u <= obb.maxU && v >= obb.minV && v <= obb.maxV;
}

/**
 * Translates every transform by exact vector `(dx, dy)`.
 */
export function translateGroupTransforms(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  dx: number,
  dy: number
): Record<string, Transform2D> {
  const out: Record<string, Transform2D> = {};
  for (const [id, t] of Object.entries(initialTransforms)) {
    out[id] = {
      ...t,
      x: t.x + dx,
      y: t.y + dy,
    };
  }
  return out;
}

/**
 * Rotates every transform around canvas pivot `pivot` by `deltaRad` radians.
 * Exact SO(2) composition: `t' = pivot + R(delta) * (t - pivot)`, `rotation' = rotation + delta`.
 * Valid for arbitrary child rotations, non-uniform scales, and flips (`flipX`/`flipY`).
 */
export function rotateGroupTransforms(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  pivot: Point2D,
  deltaRad: number
): Record<string, Transform2D> {
  const [cx, cy] = pivot;
  const cos = Math.cos(deltaRad);
  const sin = Math.sin(deltaRad);
  const out: Record<string, Transform2D> = {};

  for (const [id, t] of Object.entries(initialTransforms)) {
    const rx = t.x - cx;
    const ry = t.y - cy;
    out[id] = {
      ...t,
      x: cx + rx * cos - ry * sin,
      y: cy + rx * sin + ry * cos,
      rotation: t.rotation + deltaRad,
    };
  }
  return out;
}

/**
 * Computes the globally safe uniform scale multiplier `k` across all transforms so no child
 * violates `[MIN_LAYER_SCALE, MAX_LAYER_SCALE]` — preventing relative distortion at bounds.
 */
export function clampUniformGroupScaleFactor(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  rawScale: number
): number {
  let kMin = 0;
  let kMax = Infinity;
  for (const t of Object.values(initialTransforms)) {
    const minS = Math.max(1e-6, Math.min(t.scaleX, t.scaleY));
    const maxS = Math.max(1e-6, Math.max(t.scaleX, t.scaleY));
    kMin = Math.max(kMin, MIN_LAYER_SCALE / minS);
    kMax = Math.min(kMax, MAX_LAYER_SCALE / maxS);
  }
  if (!Number.isFinite(rawScale) || rawScale <= 0) return 1;
  if (kMin > kMax) return 1;
  return Math.max(kMin, Math.min(kMax, rawScale));
}

/**
 * Uniformly scales every transform by `scaleFactor` around canvas pivot `pivot`.
 * Exact similarity transform: `t' = pivot + k * (t - pivot)`, `scaleX' = k * scaleX`, `scaleY' = k * scaleY`.
 */
export function scaleGroupTransformsUniform(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  pivot: Point2D,
  scaleFactor: number
): Record<string, Transform2D> {
  const k = clampUniformGroupScaleFactor(initialTransforms, scaleFactor);
  const [cx, cy] = pivot;
  const out: Record<string, Transform2D> = {};

  for (const [id, t] of Object.entries(initialTransforms)) {
    out[id] = {
      ...t,
      x: cx + (t.x - cx) * k,
      y: cy + (t.y - cy) * k,
      scaleX: t.scaleX * k,
      scaleY: t.scaleY * k,
    };
  }
  return out;
}

/**
 * Non-uniformly scales every transform by `(kx, ky)` along the group frame oriented at `frameAngle`
 * around `pivot`. Reduces identically to `scaleGroupTransformsUniform` when `kx === ky`, and is
 * shear-free exact whenever each child's angle differs from `frameAngle` by a multiple of 90°.
 */
export function scaleGroupTransformsNonUniform(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  pivot: Point2D,
  kx: number,
  ky: number,
  frameAngle = 0
): Record<string, Transform2D> {
  const safeKx = Number.isFinite(kx) && kx > 0 ? kx : 1;
  const safeKy = Number.isFinite(ky) && ky > 0 ? ky : 1;
  if (Math.abs(safeKx - safeKy) < 1e-6) {
    return scaleGroupTransformsUniform(initialTransforms, pivot, safeKx);
  }

  const [cx, cy] = pivot;
  const out: Record<string, Transform2D> = {};

  for (const [id, t] of Object.entries(initialTransforms)) {
    // 1. Scale anchor offset in group local frame: pivot + R(phi) * diag(kx, ky) * R(-phi) * (t - pivot)
    const [lu, lv] = rotateVec(t.x - cx, t.y - cy, -frameAngle);
    const [wx, wy] = rotateVec(lu * safeKx, lv * safeKy, frameAngle);

    // 2. Project directional stretch onto child's local X/Y basis vectors
    const alpha = t.rotation - frameAngle;
    const cosA = Math.cos(alpha);
    const sinA = Math.sin(alpha);
    const factorX = Math.hypot(safeKx * cosA, safeKy * sinA);
    const factorY = Math.hypot(safeKx * sinA, safeKy * cosA);

    out[id] = {
      ...t,
      x: cx + wx,
      y: cy + wy,
      scaleX: Math.min(MAX_LAYER_SCALE, Math.max(MIN_LAYER_SCALE, t.scaleX * factorX)),
      scaleY: Math.min(MAX_LAYER_SCALE, Math.max(MIN_LAYER_SCALE, t.scaleY * factorY)),
    };
  }
  return out;
}

/**
 * Reflects every transform collectively across vertical line `X = pivot[0]` (`axis === 'x'`)
 * or horizontal line `Y = pivot[1]` (`axis === 'y'`).
 *
 * Exact matrix identities:
 *   F_x * R(theta) = R(-theta) * F_x
 *   F_y * R(theta) = R(-theta) * F_y
 * Therefore negating `rotation` and toggling `flipX` (or `flipY`) yields an exact point-for-point
 * reflection for every child regardless of its initial rotation or flip state!
 */
export function flipGroupTransforms(
  initialTransforms: Readonly<Record<string, Transform2D>>,
  pivot: Point2D,
  axis: 'x' | 'y'
): Record<string, Transform2D> {
  const [cx, cy] = pivot;
  const out: Record<string, Transform2D> = {};

  for (const [id, t] of Object.entries(initialTransforms)) {
    if (axis === 'x') {
      out[id] = {
        ...t,
        x: 2 * cx - t.x,
        y: t.y,
        rotation: -t.rotation,
        flipX: !t.flipX,
      };
    } else {
      out[id] = {
        ...t,
        x: t.x,
        y: 2 * cy - t.y,
        rotation: -t.rotation,
        flipY: !t.flipY,
      };
    }
  }
  return out;
}

/**
 * Aligns an entire group/multi-selection as a single cohesive unit against `[0..frameW, 0..frameH]`,
 * preserving exact relative positions among all members.
 */
export function alignGroupTransformsToFrame(
  entries: readonly TransformTargetEntry[],
  frameWidth: number,
  frameHeight: number,
  action: AlignFrameAction
): Record<string, Transform2D> {
  const initialMap: Record<string, Transform2D> = {};
  for (const e of entries) initialMap[e.id] = e.transform;

  const bounds = computeSelectionAABB(entries);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return initialMap;

  let dx = 0;
  let dy = 0;
  switch (action) {
    case 'left':
      dx = -bounds.minX;
      break;
    case 'center-h':
      dx = frameWidth * 0.5 - (bounds.minX + bounds.maxX) * 0.5;
      break;
    case 'right':
      dx = frameWidth - bounds.maxX;
      break;
    case 'top':
      dy = -bounds.minY;
      break;
    case 'center-v':
      dy = frameHeight * 0.5 - (bounds.minY + bounds.maxY) * 0.5;
      break;
    case 'bottom':
      dy = frameHeight - bounds.maxY;
      break;
  }

  return translateGroupTransforms(initialMap, dx, dy);
}

/**
 * Fits, fills, normalizes to 100% average scale, or resets a group/multi-selection collectively
 * relative to `[0..frameW, 0..frameH]`, preserving inter-layer layout.
 */
export function fitGroupTransformsToFrame(
  entries: readonly TransformTargetEntry[],
  frameWidth: number,
  frameHeight: number,
  action: FitFrameAction,
  currentGroupRotation = 0
): { transforms: Record<string, Transform2D>; nextGroupRotation: number } {
  const initialMap: Record<string, Transform2D> = {};
  for (const e of entries) initialMap[e.id] = e.transform;

  const fw = Math.max(1, frameWidth);
  const fh = Math.max(1, frameHeight);
  const bounds = computeSelectionAABB(entries);
  if (!bounds || bounds.width <= 1e-4 || bounds.height <= 1e-4) {
    return { transforms: initialMap, nextGroupRotation: currentGroupRotation };
  }

  const center: Point2D = [
    (bounds.minX + bounds.maxX) * 0.5,
    (bounds.minY + bounds.maxY) * 0.5,
  ];

  if (action === 'actual-size') {
    const avgScale =
      entries.reduce((sum, e) => sum + (e.transform.scaleX + e.transform.scaleY) * 0.5, 0) /
      Math.max(1, entries.length);
    const mult = avgScale > 1e-4 ? 1 / avgScale : 1;
    return {
      transforms: scaleGroupTransformsUniform(initialMap, center, mult),
      nextGroupRotation: currentGroupRotation,
    };
  }

  if (action === 'reset') {
    // Undo group display rotation if any, then fit nicely inside 65% of frame centered
    const unrotated =
      Math.abs(currentGroupRotation) > 1e-6
        ? rotateGroupTransforms(initialMap, center, -currentGroupRotation)
        : initialMap;
    const unrotEntries = entries.map((e) => ({
      ...e,
      transform: unrotated[e.id],
    }));
    const ub = computeSelectionAABB(unrotEntries);
    if (!ub || ub.width <= 1e-4 || ub.height <= 1e-4) {
      return { transforms: unrotated, nextGroupRotation: 0 };
    }
    const uCenter: Point2D = [(ub.minX + ub.maxX) * 0.5, (ub.minY + ub.maxY) * 0.5];
    const mult = Math.min(1, (fw * 0.65) / ub.width, (fh * 0.65) / ub.height);
    const scaled = scaleGroupTransformsUniform(unrotated, uCenter, mult);
    const scaledEntries = entries.map((e) => ({ ...e, transform: scaled[e.id] }));
    const sb = computeSelectionAABB(scaledEntries)!;
    const dx = fw * 0.5 - (sb.minX + sb.maxX) * 0.5;
    const dy = fh * 0.5 - (sb.minY + sb.maxY) * 0.5;
    return {
      transforms: translateGroupTransforms(scaled, dx, dy),
      nextGroupRotation: 0,
    };
  }

  const mult =
    action === 'fill'
      ? Math.max(fw / bounds.width, fh / bounds.height)
      : Math.min(fw / bounds.width, fh / bounds.height);

  const scaled = scaleGroupTransformsUniform(initialMap, center, mult);
  const scaledEntries = entries.map((e) => ({ ...e, transform: scaled[e.id] }));
  const sb = computeSelectionAABB(scaledEntries);
  if (!sb) {
    return { transforms: scaled, nextGroupRotation: currentGroupRotation };
  }
  const dx = fw * 0.5 - (sb.minX + sb.maxX) * 0.5;
  const dy = fh * 0.5 - (sb.minY + sb.maxY) * 0.5;
  return {
    transforms: translateGroupTransforms(scaled, dx, dy),
    nextGroupRotation: currentGroupRotation,
  };
}

/**
 * Resizes a group/multi-selection to a target OBB width or height around its OBB center.
 */
export function resizeGroupTransformsForTargetSize(
  entries: readonly TransformTargetEntry[],
  axis: 'width' | 'height',
  targetPx: number,
  lockAspect: boolean,
  groupAngle = 0
): Record<string, Transform2D> {
  const initialMap: Record<string, Transform2D> = {};
  for (const e of entries) initialMap[e.id] = e.transform;

  const obb = computeSelectionOBB(entries, groupAngle);
  if (!obb) return initialMap;

  const safeTarget = Math.max(4, Math.min(16384, targetPx));
  const curDim = axis === 'width' ? obb.width : obb.height;
  if (curDim <= 1e-4) return initialMap;

  const factor = safeTarget / curDim;
  if (lockAspect) {
    return scaleGroupTransformsUniform(initialMap, obb.center, factor);
  }
  return scaleGroupTransformsNonUniform(
    initialMap,
    obb.center,
    axis === 'width' ? factor : 1,
    axis === 'height' ? factor : 1,
    groupAngle
  );
}
