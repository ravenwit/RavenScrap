import { describe, expect, it } from 'vitest';
import {
  createFullPhotoLayer,
  type MediaAssetMeta,
  type Transform2D,
} from '@core/document/types';
import {
  applyCropRectToLayer,
  computeAlignedTransform,
  computeFrameFitTransform,
  computeTransformForTargetSize,
  fitCropRectToAspect,
  getInitialCropRectFromLayer,
  isLayerCropped,
  resetLayerCropGeometry,
  resizeCropRectByHandle,
  resolveCropAspectRatio,
  type AlignFrameAction,
  type CropHandleId,
  type CropRectSource,
} from '@core/geometry/crop';
import { getFragmentCanvasBounds, sourceToCanvas } from '@core/geometry/polygon';

function makeAsset(width = 1200, height = 800): MediaAssetMeta {
  return {
    id: 'asset_crop_test',
    kind: 'image',
    name: 'Test Photo.jpg',
    mimeType: 'image/jpeg',
    width,
    height,
    hash: 'crop_hash',
  };
}

describe('Non-Destructive Crop, Straighten, Align, Fit & Exact Size Geometry', () => {
  it('guarantees zero-jump pixel invariance when cropping and resetting a rotated, scaled, flipped layer', () => {
    const asset = makeAsset(1200, 800);
    const layer = createFullPhotoLayer({
      id: 'layer_1',
      name: 'Portrait',
      asset,
      canvasWidth: 1920,
      canvasHeight: 1440,
      seed: 7,
    });
    layer.transform = {
      x: 1120,
      y: 680,
      anchorX: 600,
      anchorY: 400,
      scaleX: 0.72,
      scaleY: 0.65,
      rotation: 0.37,
      flipX: true,
      flipY: false,
    };

    expect(isLayerCropped(layer, asset.width, asset.height)).toBe(false);

    const cropRect: CropRectSource = { x: 240, y: 120, width: 640, height: 480 };
    const testPoints: [number, number][] = [
      [240, 120],
      [880, 120],
      [880, 600],
      [240, 600],
      [512, 333],
    ];
    const beforeCanvasPts = testPoints.map((p) => sourceToCanvas(p, layer.transform));

    const cropped = applyCropRectToLayer(layer, cropRect, asset.width, asset.height, 0, false);
    expect(isLayerCropped(cropped, asset.width, asset.height)).toBe(true);
    expect(cropped.transform.anchorX).toBeCloseTo(240 + 320, 8);
    expect(cropped.transform.anchorY).toBeCloseTo(120 + 240, 8);
    expect(getInitialCropRectFromLayer(cropped, asset.width, asset.height)).toEqual(cropRect);

    // Every source pixel inside the crop must map to the EXACT same canvas coordinate (< 1e-9 error)
    testPoints.forEach((p, idx) => {
      const after = sourceToCanvas(p, cropped.transform);
      expect(after[0]).toBeCloseTo(beforeCanvasPts[idx][0], 9);
      expect(after[1]).toBeCloseTo(beforeCanvasPts[idx][1], 9);
    });

    // Straighten adds exact radian delta & Clean Edge overrides edgeStyle when requested
    const straightened = applyCropRectToLayer(layer, cropRect, asset.width, asset.height, 7.5, true);
    expect(straightened.transform.rotation).toBeCloseTo(
      layer.transform.rotation + (7.5 * Math.PI) / 180,
      10
    );
    expect(straightened.edgeStyle.styleId).toBe('clean');

    // Resetting crop restores full asset [0..1200, 0..800] while still preserving zero-jump invariance!
    const restored = resetLayerCropGeometry(cropped, asset.width, asset.height);
    expect(isLayerCropped(restored, asset.width, asset.height)).toBe(false);
    testPoints.forEach((p, idx) => {
      const afterReset = sourceToCanvas(p, restored.transform);
      expect(afterReset[0]).toBeCloseTo(beforeCanvasPts[idx][0], 9);
      expect(afterReset[1]).toBeCloseTo(beforeCanvasPts[idx][1], 9);
    });
  });

  it('keeps all 8 crop handles and interior pan strictly bounded and ratio-accurate across Free & Locked presets', () => {
    const assetW = 1000;
    const assetH = 800;
    const initial: CropRectSource = { x: 200, y: 150, width: 400, height: 400 };
    const handles: CropHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'move'];

    // 1. Free ratio: drag every handle outward and inward, including past asset edges
    for (const handle of handles) {
      for (const [dx, dy] of [
        [120, 80],
        [-140, -90],
        [2000, 2000],
        [-2000, -2000],
      ]) {
        const res = resizeCropRectByHandle({
          initialRect: initial,
          handle,
          startSrc: [400, 350],
          pointerSrc: [400 + dx, 350 + dy],
          assetWidth: assetW,
          assetHeight: assetH,
          aspectRatio: null,
        });
        expect(res.x).toBeGreaterThanOrEqual(-1e-9);
        expect(res.y).toBeGreaterThanOrEqual(-1e-9);
        expect(res.x + res.width).toBeLessThanOrEqual(assetW + 1e-9);
        expect(res.y + res.height).toBeLessThanOrEqual(assetH + 1e-9);
        expect(res.width).toBeGreaterThanOrEqual(16 - 1e-9);
        expect(res.height).toBeGreaterThanOrEqual(16 - 1e-9);
      }
    }

    // 2. Locked aspect ratios: 1:1, 16:9, 4:5, 9:16, original
    const presetIds = ['original', '1:1', '4:3', '3:2', '4:5', '16:9', '9:16'] as const;
    for (const preset of presetIds) {
      const ratio = resolveCropAspectRatio(preset, assetW, assetH)!;
      const fitted = fitCropRectToAspect(initial, ratio, assetW, assetH);
      expect(fitted.width / fitted.height).toBeCloseTo(ratio, 6);
      expect(fitted.x).toBeGreaterThanOrEqual(-1e-9);
      expect(fitted.y).toBeGreaterThanOrEqual(-1e-9);
      expect(fitted.x + fitted.width).toBeLessThanOrEqual(assetW + 1e-9);
      expect(fitted.y + fitted.height).toBeLessThanOrEqual(assetH + 1e-9);

      for (const handle of handles) {
        const anchorPt: [number, number] = [
          fitted.x + fitted.width * 0.5,
          fitted.y + fitted.height * 0.5,
        ];
        for (const [dx, dy] of [
          [90, 45],
          [-80, -30],
          [1500, -1500],
          [-1500, 1500],
        ]) {
          const next = resizeCropRectByHandle({
            initialRect: fitted,
            handle,
            startSrc: anchorPt,
            pointerSrc: [anchorPt[0] + dx, anchorPt[1] + dy],
            assetWidth: assetW,
            assetHeight: assetH,
            aspectRatio: ratio,
          });
          expect(next.x).toBeGreaterThanOrEqual(-1e-9);
          expect(next.y).toBeGreaterThanOrEqual(-1e-9);
          expect(next.x + next.width).toBeLessThanOrEqual(assetW + 1e-9);
          expect(next.y + next.height).toBeLessThanOrEqual(assetH + 1e-9);
          expect(next.width / next.height).toBeCloseTo(ratio, 6);
        }
      }
    }

    // 3. Opposite-corner anchoring check on SE handle with 16:9 ratio
    const fitted169 = fitCropRectToAspect(initial, 16 / 9, assetW, assetH);
    const draggedSE = resizeCropRectByHandle({
      initialRect: fitted169,
      handle: 'se',
      startSrc: [fitted169.x + fitted169.width, fitted169.y + fitted169.height],
      pointerSrc: [fitted169.x + fitted169.width + 160, fitted169.y + fitted169.height + 90],
      assetWidth: assetW,
      assetHeight: assetH,
      aspectRatio: 16 / 9,
    });
    expect(draggedSE.x).toBeCloseTo(fitted169.x, 8);
    expect(draggedSE.y).toBeCloseTo(fitted169.y, 8);
    expect(draggedSE.width / draggedSE.height).toBeCloseTo(16 / 9, 8);
  });

  it('aligns rotated layers flush to all 6 frame edges/centers and computes Fit, Fill, 100%, Reset & Exact Size', () => {
    const asset = makeAsset(800, 600);
    const layer = createFullPhotoLayer({
      id: 'layer_align',
      name: 'Rotated Photo',
      asset,
      canvasWidth: 1920,
      canvasHeight: 1080,
    });
    const rotated: Transform2D = {
      ...layer.transform,
      x: 500,
      y: 400,
      scaleX: 0.6,
      scaleY: 0.6,
      rotation: 0.45,
    };
    const fw = 1920;
    const fh = 1080;

    const actions: AlignFrameAction[] = ['left', 'center-h', 'right', 'top', 'center-v', 'bottom'];
    for (const action of actions) {
      const t = computeAlignedTransform(layer.mask, rotated, fw, fh, action);
      const b = getFragmentCanvasBounds(layer.mask, t);
      if (action === 'left') expect(b.minX).toBeCloseTo(0, 6);
      if (action === 'center-h') expect((b.minX + b.maxX) * 0.5).toBeCloseTo(fw * 0.5, 6);
      if (action === 'right') expect(b.maxX).toBeCloseTo(fw, 6);
      if (action === 'top') expect(b.minY).toBeCloseTo(0, 6);
      if (action === 'center-v') expect((b.minY + b.maxY) * 0.5).toBeCloseTo(fh * 0.5, 6);
      if (action === 'bottom') expect(b.maxY).toBeCloseTo(fh, 6);
    }

    // Fit (Contain): fits completely inside [1920 x 1080] and touches at least one pair of edges
    const fitted = computeFrameFitTransform(layer.mask, rotated, fw, fh, 'fit');
    const fb = getFragmentCanvasBounds(layer.mask, fitted);
    expect(fb.width).toBeLessThanOrEqual(fw + 1e-6);
    expect(fb.height).toBeLessThanOrEqual(fh + 1e-6);
    expect(Math.min(Math.abs(fb.width - fw), Math.abs(fb.height - fh))).toBeLessThan(1e-4);
    expect((fb.minX + fb.maxX) * 0.5).toBeCloseTo(fw * 0.5, 5);
    expect((fb.minY + fb.maxY) * 0.5).toBeCloseTo(fh * 0.5, 5);

    // Fill (Cover): covers entire [1920 x 1080] frame with zero empty margins
    const filled = computeFrameFitTransform(layer.mask, rotated, fw, fh, 'fill');
    const cb = getFragmentCanvasBounds(layer.mask, filled);
    expect(cb.width).toBeGreaterThanOrEqual(fw - 1e-6);
    expect(cb.height).toBeGreaterThanOrEqual(fh - 1e-6);
    expect(Math.min(Math.abs(cb.width - fw), Math.abs(cb.height - fh))).toBeLessThan(1e-4);

    // 100% Actual Size
    const actual = computeFrameFitTransform(layer.mask, rotated, fw, fh, 'actual-size');
    expect(actual.scaleX).toBe(1);
    expect(actual.scaleY).toBe(1);

    // Reset Transform
    const reset = computeFrameFitTransform(layer.mask, rotated, fw, fh, 'reset');
    expect(reset.x).toBeCloseTo(fw * 0.5, 6);
    expect(reset.y).toBeCloseTo(fh * 0.5, 6);
    expect(reset.rotation).toBe(0);
    expect(reset.flipX).toBe(false);
    expect(reset.flipY).toBe(false);

    // Exact rendered pixel sizing (locked and unlocked)
    const sizedLocked = computeTransformForTargetSize(layer.mask, rotated, 'width', 1200, true);
    expect(800 * sizedLocked.scaleX).toBeCloseTo(1200, 6);
    expect(600 * sizedLocked.scaleY).toBeCloseTo(900, 6);

    const sizedUnlocked = computeTransformForTargetSize(layer.mask, rotated, 'height', 300, false);
    expect(600 * sizedUnlocked.scaleY).toBeCloseTo(300, 6);
    expect(sizedUnlocked.scaleX).toBeCloseTo(rotated.scaleX, 6);
  });
});
