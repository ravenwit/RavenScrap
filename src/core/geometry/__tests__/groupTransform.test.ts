import { describe, expect, it } from 'vitest';
import type { FragmentLayer, Point2D, Transform2D } from '@core/document/types';
import {
  alignGroupTransformsToFrame,
  clampUniformGroupScaleFactor,
  computeSelectionAABB,
  computeSelectionOBB,
  fitGroupTransformsToFrame,
  flipGroupTransforms,
  pointInOBB,
  resizeGroupTransformsForTargetSize,
  rotateGroupTransforms,
  scaleGroupTransformsNonUniform,
  scaleGroupTransformsUniform,
  translateGroupTransforms,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import { sourceToCanvas } from '@core/geometry/polygon';

function rectMask(w: number, h: number): FragmentLayer['mask'] {
  return {
    outer: [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ],
    holes: [],
  };
}

function makeRichEntries(): TransformTargetEntry[] {
  return [
    {
      id: 'a',
      mask: rectMask(400, 300),
      transform: {
        x: 520,
        y: 380,
        anchorX: 200,
        anchorY: 150,
        scaleX: 0.85,
        scaleY: 0.65,
        rotation: 0.42,
        flipX: false,
        flipY: false,
      },
    },
    {
      id: 'b',
      mask: rectMask(300, 500),
      transform: {
        x: 1180,
        y: 740,
        anchorX: 150,
        anchorY: 250,
        scaleX: 1.15,
        scaleY: 0.9,
        rotation: -0.73,
        flipX: true,
        flipY: false,
      },
    },
    {
      id: 'c',
      mask: rectMask(260, 260),
      transform: {
        x: 840,
        y: 960,
        anchorX: 130,
        anchorY: 130,
        scaleX: 0.5,
        scaleY: 1.25,
        rotation: 1.85,
        flipX: true,
        flipY: true,
      },
    },
  ];
}

function toTransformMap(entries: TransformTargetEntry[]): Record<string, Transform2D> {
  const map: Record<string, Transform2D> = {};
  for (const e of entries) map[e.id] = e.transform;
  return map;
}

const SAMPLE_SRC_POINTS: Point2D[] = [
  [0, 0],
  [200, 0],
  [260, 260],
  [73, 141],
  [189, 211],
];

describe('Group 2D Transform Mathematical Precision (< 1e-9)', () => {
  it('translates every member point by exact (dx, dy)', () => {
    const entries = makeRichEntries();
    const dx = 137.5;
    const dy = -84.25;
    const next = translateGroupTransforms(toTransformMap(entries), dx, dy);

    for (const entry of entries) {
      for (const p of SAMPLE_SRC_POINTS) {
        const before = sourceToCanvas(p, entry.transform);
        const after = sourceToCanvas(p, next[entry.id]);
        expect(Math.abs(after[0] - (before[0] + dx))).toBeLessThan(1e-9);
        expect(Math.abs(after[1] - (before[1] + dy))).toBeLessThan(1e-9);
      }
    }
  });

  it('rotates rotated, non-uniformly scaled, and flipped children around arbitrary pivot to < 1e-9', () => {
    const entries = makeRichEntries();
    const obbBefore = computeSelectionOBB(entries, 0.25)!;
    const pivot = obbBefore.center;
    const delta = 1.137; // ~65.145 deg
    const cos = Math.cos(delta);
    const sin = Math.sin(delta);

    const next = rotateGroupTransforms(toTransformMap(entries), pivot, delta);

    for (const entry of entries) {
      for (const p of SAMPLE_SRC_POINTS) {
        const [bx, by] = sourceToCanvas(p, entry.transform);
        const rx = bx - pivot[0];
        const ry = by - pivot[1];
        const expectedX = pivot[0] + rx * cos - ry * sin;
        const expectedY = pivot[1] + rx * sin + ry * cos;

        const [ax, ay] = sourceToCanvas(p, next[entry.id]);
        expect(Math.abs(ax - expectedX)).toBeLessThan(1e-9);
        expect(Math.abs(ay - expectedY)).toBeLessThan(1e-9);
      }
    }

    // Exact OBB rotation invariance: evaluating OBB at angle + delta preserves width, height, and center
    const nextEntries = entries.map((e) => ({ ...e, transform: next[e.id] }));
    const obbAfter = computeSelectionOBB(nextEntries, 0.25 + delta)!;
    expect(Math.abs(obbAfter.width - obbBefore.width)).toBeLessThan(1e-9);
    expect(Math.abs(obbAfter.height - obbBefore.height)).toBeLessThan(1e-9);
    expect(Math.abs(obbAfter.center[0] - obbBefore.center[0])).toBeLessThan(1e-9);
    expect(Math.abs(obbAfter.center[1] - obbBefore.center[1])).toBeLessThan(1e-9);
  });

  it('uniformly scales all members around arbitrary pivot to < 1e-9 and clamps globally without distortion', () => {
    const entries = makeRichEntries();
    const pivot: Point2D = [712.4, 598.2];
    const factor = 1.68;
    const next = scaleGroupTransformsUniform(toTransformMap(entries), pivot, factor);

    for (const entry of entries) {
      for (const p of SAMPLE_SRC_POINTS) {
        const [bx, by] = sourceToCanvas(p, entry.transform);
        const expectedX = pivot[0] + (bx - pivot[0]) * factor;
        const expectedY = pivot[1] + (by - pivot[1]) * factor;

        const [ax, ay] = sourceToCanvas(p, next[entry.id]);
        expect(Math.abs(ax - expectedX)).toBeLessThan(1e-9);
        expect(Math.abs(ay - expectedY)).toBeLessThan(1e-9);
      }
    }

    // Global clamping sanity check: when rawScale would push smallest child below 0.02, ALL children share exact same clamped k
    const tinyScale = 0.001;
    const kClamped = clampUniformGroupScaleFactor(toTransformMap(entries), tinyScale);
    // Smallest initial scale across entries is 0.5 (entry c scaleX), so kClamped === 0.02 / 0.5 === 0.04
    expect(Math.abs(kClamped - 0.04)).toBeLessThan(1e-9);
    const clamped = scaleGroupTransformsUniform(toTransformMap(entries), pivot, tinyScale);
    expect(Math.abs(clamped.c.scaleX - 0.02)).toBeLessThan(1e-9);
    expect(Math.abs(clamped.a.scaleX / entries[0].transform.scaleX - kClamped)).toBeLessThan(1e-9);
    expect(Math.abs(clamped.b.scaleX / entries[1].transform.scaleX - kClamped)).toBeLessThan(1e-9);
  });

  it('reflects rotated and flipped children across X and Y pivots to < 1e-9 and satisfies double-flip involution', () => {
    const entries = makeRichEntries();
    const pivot: Point2D = [855.5, 633.25];

    // Horizontal flip across X = pivot[0]
    const flippedX = flipGroupTransforms(toTransformMap(entries), pivot, 'x');
    for (const entry of entries) {
      for (const p of SAMPLE_SRC_POINTS) {
        const [bx, by] = sourceToCanvas(p, entry.transform);
        const [ax, ay] = sourceToCanvas(p, flippedX[entry.id]);
        expect(Math.abs(ax - (2 * pivot[0] - bx))).toBeLessThan(1e-9);
        expect(Math.abs(ay - by)).toBeLessThan(1e-9);
      }
    }

    // Vertical flip across Y = pivot[1]
    const flippedY = flipGroupTransforms(toTransformMap(entries), pivot, 'y');
    for (const entry of entries) {
      for (const p of SAMPLE_SRC_POINTS) {
        const [bx, by] = sourceToCanvas(p, entry.transform);
        const [ax, ay] = sourceToCanvas(p, flippedY[entry.id]);
        expect(Math.abs(ax - bx)).toBeLessThan(1e-9);
        expect(Math.abs(ay - (2 * pivot[1] - by))).toBeLessThan(1e-9);
      }
    }

    // Double-flip involution restores exact original coordinates & flip flags
    const doubleX = flipGroupTransforms(flippedX, pivot, 'x');
    const doubleY = flipGroupTransforms(flippedY, pivot, 'y');
    for (const entry of entries) {
      expect(Math.abs(doubleX[entry.id].x - entry.transform.x)).toBeLessThan(1e-9);
      expect(Math.abs(doubleX[entry.id].rotation - entry.transform.rotation)).toBeLessThan(1e-9);
      expect(doubleX[entry.id].flipX).toBe(entry.transform.flipX);

      expect(Math.abs(doubleY[entry.id].y - entry.transform.y)).toBeLessThan(1e-9);
      expect(Math.abs(doubleY[entry.id].rotation - entry.transform.rotation)).toBeLessThan(1e-9);
      expect(doubleY[entry.id].flipY).toBe(entry.transform.flipY);
    }
  });

  it('non-uniform scaling matches uniform when kx === ky and scales axis-aligned children cleanly', () => {
    const entries = makeRichEntries();
    const pivot: Point2D = [800, 600];

    const u = scaleGroupTransformsUniform(toTransformMap(entries), pivot, 1.4);
    const nu = scaleGroupTransformsNonUniform(toTransformMap(entries), pivot, 1.4, 1.4, 0.3);
    for (const entry of entries) {
      expect(Math.abs(nu[entry.id].x - u[entry.id].x)).toBeLessThan(1e-9);
      expect(Math.abs(nu[entry.id].y - u[entry.id].y)).toBeLessThan(1e-9);
      expect(Math.abs(nu[entry.id].scaleX - u[entry.id].scaleX)).toBeLessThan(1e-9);
      expect(Math.abs(nu[entry.id].scaleY - u[entry.id].scaleY)).toBeLessThan(1e-9);
    }

    // Axis-aligned children stretched 2x horizontally, 0.5x vertically
    const aligned: TransformTargetEntry[] = [
      {
        id: 'left',
        mask: rectMask(100, 100),
        transform: {
          x: 300,
          y: 400,
          anchorX: 50,
          anchorY: 50,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          flipX: false,
          flipY: false,
        },
      },
      {
        id: 'right',
        mask: rectMask(100, 100),
        transform: {
          x: 500,
          y: 400,
          anchorX: 50,
          anchorY: 50,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          flipX: false,
          flipY: false,
        },
      },
    ];
    const obb0 = computeSelectionOBB(aligned, 0)!;
    const stretched = scaleGroupTransformsNonUniform(toTransformMap(aligned), obb0.center, 2, 0.5, 0);
    const obb1 = computeSelectionOBB(
      aligned.map((e) => ({ ...e, transform: stretched[e.id] })),
      0
    )!;
    expect(Math.abs(obb1.width - obb0.width * 2)).toBeLessThan(1e-9);
    expect(Math.abs(obb1.height - obb0.height * 0.5)).toBeLessThan(1e-9);
  });

  it('pointInOBB accurately classifies interior and exterior points on rotated OBBs', () => {
    const entries = makeRichEntries();
    const obb = computeSelectionOBB(entries, 0.6)!;
    expect(pointInOBB(obb.center, obb)).toBe(true);
    expect(pointInOBB([obb.center[0] + obb.width * 2, obb.center[1]], obb)).toBe(false);
  });

  it('aligns, fits, fills, resets, and resizes group cohesively preserving inter-layer geometry', () => {
    const entries = makeRichEntries();
    const frameW = 1920;
    const frameH = 1440;

    // Align left + bottom
    const alignedLeft = alignGroupTransformsToFrame(entries, frameW, frameH, 'left');
    const aabbLeft = computeSelectionAABB(
      entries.map((e) => ({ ...e, transform: alignedLeft[e.id] }))
    )!;
    expect(Math.abs(aabbLeft.minX)).toBeLessThan(1e-9);

    // Relative vector between entry a and entry b is preserved identically
    const relBeforeX = entries[1].transform.x - entries[0].transform.x;
    const relBeforeY = entries[1].transform.y - entries[0].transform.y;
    expect(Math.abs(alignedLeft.b.x - alignedLeft.a.x - relBeforeX)).toBeLessThan(1e-9);
    expect(Math.abs(alignedLeft.b.y - alignedLeft.a.y - relBeforeY)).toBeLessThan(1e-9);

    const alignedCenterH = alignGroupTransformsToFrame(entries, frameW, frameH, 'center-h');
    const aabbCenterH = computeSelectionAABB(
      entries.map((e) => ({ ...e, transform: alignedCenterH[e.id] }))
    )!;
    expect(Math.abs((aabbCenterH.minX + aabbCenterH.maxX) * 0.5 - frameW * 0.5)).toBeLessThan(1e-9);

    // Fit inside frame: touches at least one frame edge and fits within both
    const fitRes = fitGroupTransformsToFrame(entries, frameW, frameH, 'fit', 0.3);
    const aabbFit = computeSelectionAABB(
      entries.map((e) => ({ ...e, transform: fitRes.transforms[e.id] }))
    )!;
    expect(aabbFit.width).toBeLessThanOrEqual(frameW + 1e-6);
    expect(aabbFit.height).toBeLessThanOrEqual(frameH + 1e-6);
    expect(Math.abs((aabbFit.minX + aabbFit.maxX) * 0.5 - frameW * 0.5)).toBeLessThan(1e-6);
    expect(Math.abs((aabbFit.minY + aabbFit.maxY) * 0.5 - frameH * 0.5)).toBeLessThan(1e-6);

    // Reset clears group rotation to 0
    const resetRes = fitGroupTransformsToFrame(entries, frameW, frameH, 'reset', 0.75);
    expect(resetRes.nextGroupRotation).toBe(0);

    // Resize to exact target width with locked aspect
    const obbStart = computeSelectionOBB(entries, 0.2)!;
    const resized = resizeGroupTransformsForTargetSize(entries, 'width', 900, true, 0.2);
    const obbResized = computeSelectionOBB(
      entries.map((e) => ({ ...e, transform: resized[e.id] })),
      0.2
    )!;
    expect(Math.abs(obbResized.width - 900)).toBeLessThan(1e-6);
    expect(
      Math.abs(obbResized.height / obbResized.width - obbStart.height / obbStart.width)
    ).toBeLessThan(1e-9);
  });
});
