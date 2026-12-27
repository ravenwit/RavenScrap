import { describe, expect, it } from 'vitest';
import type { FragmentLayer, Transform2D } from '@core/document/types';
import { createDefaultAppearance, createDefaultEdgeStyle } from '@core/document/types';
import { canvasToSource, sourceToCanvas } from '@core/geometry/polygon';
import type { MaskRuntime } from '@engine/storage/maskStorage';
import {
  applyMatrix2D,
  buildGradientAlphaStops,
  composeMatrix2D,
  computeCanvasToMaskMatrix,
  computeSourceToCanvasMatrix,
  evaluateGradientProfile,
  getGradientMidpointHandle,
  hitTestGradientGizmo,
  projectMidpointOnAxis,
  snapGradientEndpoint,
} from '../maskGradientEngine';
import {
  computeLayerToMaskProjectionMatrix,
  computeMagicWandField,
  edt2DSquared,
  offsetAndFeatherAlphaBuffer,
  thresholdWandFieldToAlpha,
} from '../maskShapeEngine';

describe('maskGradientEngine mathematical precision', () => {
  it('satisfies exact midpoint G(m) === 0.5 and boundary invariants across all midpoints and smoothness values', () => {
    const midpoints = [0.1, 0.25, 0.5, 0.72, 0.9];
    const smoothnesses = [0, 0.4, 1];

    for (const m of midpoints) {
      for (const s of smoothnesses) {
        expect(evaluateGradientProfile(0, m, s, false)).toBeCloseTo(1, 12);
        expect(evaluateGradientProfile(1, m, s, false)).toBeCloseTo(0, 12);
        expect(evaluateGradientProfile(m, m, s, false)).toBeCloseTo(0.5, 12);

        // Reversed swaps 0 and 1 while preserving G(m) === 0.5
        expect(evaluateGradientProfile(0, m, s, true)).toBeCloseTo(0, 12);
        expect(evaluateGradientProfile(1, m, s, true)).toBeCloseTo(1, 12);
        expect(evaluateGradientProfile(m, m, s, true)).toBeCloseTo(0.5, 12);

        // Monotonicity check
        let prev = evaluateGradientProfile(0, m, s, false);
        for (let step = 1; step <= 40; step++) {
          const cur = evaluateGradientProfile(step / 40, m, s, false);
          expect(cur).toBeLessThanOrEqual(prev + 1e-12);
          prev = cur;
        }
      }
    }
  });

  it('bounds piecewise-linear CanvasGradient stop error and symmetric reflected profile accurately', () => {
    const reflected = buildGradientAlphaStops({
      kind: 'reflected',
      midpoint: 0.4,
      smoothness: 1,
      reversed: false,
      invertAlphaForErase: false,
      opacity: 1,
    });
    const centerStop = reflected.find(([off]) => Math.abs(off - 0.5) < 1e-9);
    expect(centerStop).toBeDefined();
    expect(centerStop![1]).toBeCloseTo(1, 6);
    expect(reflected[0][1]).toBeCloseTo(0, 6);
    expect(reflected[reflected.length - 1][1]).toBeCloseTo(0, 6);

    // Symmetric left/right stops around 0.5
    for (let i = 0; i < reflected.length; i++) {
      const [sL, aL] = reflected[i];
      const [sR, aR] = reflected[reflected.length - 1 - i];
      expect(sL + sR).toBeCloseTo(1, 10);
      expect(aL).toBeCloseTo(aR, 10);
    }
  });

  it('maps Canvas <-> Source <-> Mask coordinates identically under rotation, flip, and anisotropic scaling', () => {
    const transform: Transform2D = {
      x: 845.5,
      y: 612.25,
      anchorX: 600,
      anchorY: 450,
      scaleX: 0.73,
      scaleY: 1.29, // unlocked anisotropic aspect ratio!
      rotation: -0.618,
      flipX: true,
      flipY: false,
    };
    const sourceW = 1600;
    const sourceH = 1200;
    const maskW = 1024;
    const maskH = 768;

    const sToC = computeSourceToCanvasMatrix(transform);
    const cToM = computeCanvasToMaskMatrix(transform, maskW, maskH, sourceW, sourceH);
    const sToM = composeMatrix2D(cToM, sToC);

    const testPoints: [number, number][] = [
      [0, 0],
      [sourceW, 0],
      [sourceW, sourceH],
      [0, sourceH],
      [600, 450],
      [312.4, 987.1],
    ];

    for (const pt of testPoints) {
      const canvasRef = sourceToCanvas(pt, transform);
      const canvasMat = applyMatrix2D(sToC, pt);
      expect(canvasMat[0]).toBeCloseTo(canvasRef[0], 9);
      expect(canvasMat[1]).toBeCloseTo(canvasRef[1], 9);

      const roundTripSrc = canvasToSource(canvasRef, transform);
      expect(roundTripSrc[0]).toBeCloseTo(pt[0], 9);
      expect(roundTripSrc[1]).toBeCloseTo(pt[1], 9);

      const maskPt = applyMatrix2D(cToM, canvasRef);
      expect(maskPt[0]).toBeCloseTo((pt[0] * maskW) / sourceW, 9);
      expect(maskPt[1]).toBeCloseTo((pt[1] * maskH) / sourceH, 9);

      const composedMaskPt = applyMatrix2D(sToM, pt);
      expect(composedMaskPt[0]).toBeCloseTo(maskPt[0], 9);
      expect(composedMaskPt[1]).toBeCloseTo(maskPt[1], 9);
    }
  });

  it('snaps gradient angles to 15-degree increments and projects midpoint handle accurately', () => {
    const snapped = snapGradientEndpoint([100, 100], [200, 125]); // ~14.03 deg -> snaps to 15 deg
    const angleDeg = (Math.atan2(snapped[1] - 100, snapped[0] - 100) * 180) / Math.PI;
    expect(angleDeg).toBeCloseTo(15, 8);

    const mid = getGradientMidpointHandle([100, 200], [300, 400], 0.35);
    expect(mid[0]).toBeCloseTo(170, 8);
    expect(mid[1]).toBeCloseTo(270, 8);
    expect(projectMidpointOnAxis([100, 200], [300, 400], [170, 270])).toBeCloseTo(0.35, 8);
    expect(hitTestGradientGizmo([100, 200], [300, 400], 0.35, [172, 269], 10)).toBe('midpoint');
  });
});

describe('maskShapeEngine mathematical precision', () => {
  it('projects cross-layer cutout coordinates accurately across two independently rotated/flipped layers', () => {
    const makeLayer = (id: string, t: Transform2D): FragmentLayer => ({
      id,
      name: id,
      assetId: `asset_${id}`,
      visible: true,
      locked: false,
      mask: {
        outer: [
          [0, 0],
          [1000, 0],
          [1000, 800],
          [0, 800],
        ],
        holes: [],
      },
      transform: t,
      edgeStyle: createDefaultEdgeStyle(1),
      appearance: createDefaultAppearance(),
    });

    const srcLayer = makeLayer('src', {
      x: 520,
      y: 440,
      anchorX: 500,
      anchorY: 400,
      scaleX: 0.65,
      scaleY: 0.65,
      rotation: 0.42,
      flipX: false,
      flipY: true,
    });

    const dstLayer = makeLayer('dst', {
      x: 610,
      y: 500,
      anchorX: 800,
      anchorY: 600,
      scaleX: 0.9,
      scaleY: 1.1,
      rotation: -0.28,
      flipX: true,
      flipY: false,
    });

    const dstMask = {
      id: 'm_dst',
      width: 1024,
      height: 768,
      sourceWidth: 1600,
      sourceHeight: 1200,
    } as MaskRuntime;

    const proj = computeLayerToMaskProjectionMatrix(srcLayer, dstLayer, dstMask);
    const sampleSrcPt: [number, number] = [250, 620];

    // Ground truth via explicit sourceToCanvas -> canvasToSource -> mask scale
    const canvasPt = sourceToCanvas(sampleSrcPt, srcLayer.transform);
    const dstSrcPt = canvasToSource(canvasPt, dstLayer.transform);
    const expectedMaskPt = [
      (dstSrcPt[0] * dstMask.width) / dstMask.sourceWidth,
      (dstSrcPt[1] * dstMask.height) / dstMask.sourceHeight,
    ];

    const actualMaskPt = applyMatrix2D(proj, sampleSrcPt);
    expect(actualMaskPt[0]).toBeCloseTo(expectedMaskPt[0], 9);
    expect(actualMaskPt[1]).toBeCloseTo(expectedMaskPt[1], 9);
  });

  it('computes exact 2D squared Euclidean distances and half-pixel centered isotropic offsets', () => {
    const w = 21;
    const h = 21;
    const grid = new Uint8Array(w * h);
    grid[10 * w + 10] = 1; // single foreground pixel at (10, 10)

    const dSq = edt2DSquared(grid, w, h, 1);
    expect(dSq[10 * w + 10]).toBe(0);
    expect(dSq[10 * w + 13]).toBe(9); // dx = 3 -> d^2 = 9
    expect(dSq[14 * w + 13]).toBe(25); // (3, 4) -> d^2 = 25

    // Expand a 5x5 square by +2px and check preservation at 0px
    const alpha = new Uint8Array(w * h);
    for (let y = 8; y <= 12; y++) {
      for (let x = 8; x <= 12; x++) {
        alpha[y * w + x] = 255;
      }
    }
    const unchanged = offsetAndFeatherAlphaBuffer(alpha, w, h, 0, 0);
    expect(unchanged[10 * w + 10]).toBe(255);
    expect(unchanged[10 * w + 7]).toBe(0);

    const expanded = offsetAndFeatherAlphaBuffer(alpha, w, h, 2, 0);
    expect(expanded[10 * w + 6]).toBeGreaterThan(200); // 2px outside original x=8 edge is now inside
    expect(expanded[10 * w + 4]).toBe(0); // 4px outside remains 0

    const contracted = offsetAndFeatherAlphaBuffer(alpha, w, h, -2, 0);
    expect(contracted[10 * w + 10]).toBe(255); // center 1x1 survives
    expect(contracted[10 * w + 8]).toBe(0); // outer 2px ring eroded away
  });

  it('isolates contiguous objects via Dial 256-bucket minimax flood while global mode selects disconnected matches', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Fill dark blue background, with two disconnected bright amber objects:
    // Object A: x in [2..5], y in [2..5]; Object B: x in [10..13], y in [10..13]
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inA = x >= 2 && x <= 5 && y >= 2 && y <= 5;
        const inB = x >= 10 && x <= 13 && y >= 10 && y <= 13;
        const i = (y * w + x) * 4;
        if (inA || inB) {
          rgba[i] = 245;
          rgba[i + 1] = 160;
          rgba[i + 2] = 20;
          rgba[i + 3] = 255;
        } else {
          rgba[i] = 15;
          rgba[i + 1] = 25;
          rgba[i + 2] = 80;
          rgba[i + 3] = 255;
        }
      }
    }

    // Contiguous click on Object A (3, 3) must select Object A and NOT jump across dark background to Object B
    const contigField = computeMagicWandField({
      rgba,
      width: w,
      height: h,
      seedX: 3,
      seedY: 3,
      edgeWeight: 0.6,
      contiguous: true,
    });
    const contigAlpha = thresholdWandFieldToAlpha(contigField, 25);
    expect(contigAlpha[3 * w + 3]).toBe(255);
    expect(contigAlpha[4 * w + 4]).toBe(255);
    expect(contigAlpha[0 * w + 0]).toBe(0); // background excluded
    expect(contigAlpha[11 * w + 11]).toBe(0); // disconnected Object B excluded!

    // Global Color Range (contiguous: false) click on Object A selects BOTH Object A and Object B
    const globalField = computeMagicWandField({
      rgba,
      width: w,
      height: h,
      seedX: 3,
      seedY: 3,
      edgeWeight: 0.6,
      contiguous: false,
    });
    const globalAlpha = thresholdWandFieldToAlpha(globalField, 25);
    expect(globalAlpha[3 * w + 3]).toBe(255);
    expect(globalAlpha[11 * w + 11]).toBe(255); // Object B included!
    expect(globalAlpha[0 * w + 0]).toBe(0); // dark blue background still excluded
  });

  it('handles noisy/textured objects and torn-edge clicks cleanly in Magic Wand', () => {
    const w = 20;
    const h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Region x in [4..15], y in [4..15] is a textured warm object with +/-18 sensor noise;
    // x < 4 is transparent (outside torn polygon edge!), x > 15 is dark background.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x < 4 || y < 4) {
          rgba[i + 3] = 0; // outside torn cutout polygon
        } else if (x <= 15 && y <= 15) {
          const noise = ((x * 37 + y * 19) % 37) - 18;
          rgba[i] = Math.min(255, Math.max(0, 210 + noise));
          rgba[i + 1] = Math.min(255, Math.max(0, 130 + noise));
          rgba[i + 2] = Math.min(255, Math.max(0, 80 + noise));
          rgba[i + 3] = 255;
        } else {
          rgba[i] = 20;
          rgba[i + 1] = 30;
          rgba[i + 2] = 45;
          rgba[i + 3] = 255;
        }
      }
    }

    // Click slightly outside torn edge at (2, 8) -> snaps to nearest valid pixel at (4, 8) and floods textured object at default 24% tolerance!
    const field = computeMagicWandField({
      rgba,
      width: w,
      height: h,
      seedX: 2,
      seedY: 8,
      edgeWeight: 0.6,
      contiguous: true,
    });
    const alpha = thresholdWandFieldToAlpha(field, 24);
    expect(alpha[8 * w + 8]).toBe(255);
    expect(alpha[12 * w + 12]).toBe(255);
    expect(alpha[8 * w + 18]).toBe(0); // dark background excluded
    expect(alpha[8 * w + 1]).toBe(0); // outside torn edge remains 0
  });
});

import {
  computeCanvasAlignedStampTransform,
  computeInitialStampTransform,
} from '../maskShapeEngine';
import { getFragmentCanvasBounds, polygonCentroid } from '@core/geometry/polygon';

describe('cutout stamp alignment & disjoint auto-fit', () => {
  const makeCutoutLayer = (
    id: string,
    outer: [number, number][],
    t: Transform2D
  ): FragmentLayer => ({
    id,
    name: id,
    assetId: `asset_${id}`,
    visible: true,
    locked: false,
    mask: { outer, holes: [] },
    transform: t,
    edgeStyle: createDefaultEdgeStyle(1),
    appearance: createDefaultAppearance(),
  });

  it('preserves exact world-space vertex positions when re-anchoring an overlapping cutout', () => {
    const cutout = makeCutoutLayer(
      'heart',
      [
        [200, 100],
        [420, 120],
        [380, 360],
        [180, 310],
      ],
      {
        x: 540,
        y: 420,
        anchorX: 500,
        anchorY: 400,
        scaleX: 0.8,
        scaleY: 0.8,
        rotation: 0.35,
        flipX: true,
        flipY: false,
      }
    );

    const aligned = computeCanvasAlignedStampTransform(cutout);
    for (const v of cutout.mask.outer) {
      const origCanvas = sourceToCanvas(v, cutout.transform);
      const alignedCanvas = sourceToCanvas(v, aligned);
      expect(alignedCanvas[0]).toBeCloseTo(origCanvas[0], 9);
      expect(alignedCanvas[1]).toBeCloseTo(origCanvas[1], 9);
    }

    const targetOverlapping = makeCutoutLayer(
      'photo',
      [
        [0, 0],
        [1000, 0],
        [1000, 800],
        [0, 800],
      ],
      {
        x: 550,
        y: 430,
        anchorX: 500,
        anchorY: 400,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        flipX: false,
        flipY: false,
      }
    );

    const initOverlap = computeInitialStampTransform(cutout, targetOverlapping);
    expect(initOverlap.wasAutoFitted).toBe(false);

    // Non-overlapping cutout far away on the table auto-centers & fits inside target photo!
    const targetFarAway = makeCutoutLayer(
      'photo_far',
      [
        [0, 0],
        [1000, 0],
        [1000, 800],
        [0, 800],
      ],
      {
        x: 2400,
        y: 1800,
        anchorX: 500,
        anchorY: 400,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        flipX: false,
        flipY: false,
      }
    );

    const initDisjoint = computeInitialStampTransform(cutout, targetFarAway);
    expect(initDisjoint.wasAutoFitted).toBe(true);

    // Centroid maps to exact target centroid (2400, 1800) and entire fitted box sits strictly inside target photo!
    const fittedCentroid = sourceToCanvas(
      polygonCentroid(cutout.mask),
      initDisjoint.transform
    );
    expect(fittedCentroid[0]).toBeCloseTo(2400, 9);
    expect(fittedCentroid[1]).toBeCloseTo(1800, 9);

    const targetBounds = getFragmentCanvasBounds(
      targetFarAway.mask,
      targetFarAway.transform
    );
    const fittedBounds = getFragmentCanvasBounds(cutout.mask, initDisjoint.transform);
    expect(fittedBounds.minX).toBeGreaterThan(targetBounds.minX);
    expect(fittedBounds.maxX).toBeLessThan(targetBounds.maxX);
    expect(fittedBounds.minY).toBeGreaterThan(targetBounds.minY);
    expect(fittedBounds.maxY).toBeLessThan(targetBounds.maxY);
  });
});

