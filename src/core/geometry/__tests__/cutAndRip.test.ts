import { describe, expect, it } from 'vitest';
import { createFullPhotoLayer, type ImageAssetMeta } from '@core/document/types';
import {
  canvasToSource,
  pointInPolygon,
  polygonArea,
  sourceToCanvas,
} from '@core/geometry/polygon';
import { simplifyPolyline } from '@core/geometry/simplify';
import {
  buildPresetShapeLoop,
  performClosedLoopCutout,
  performRipSplit,
} from '@core/geometry/cutAndRip';

const mockAsset: ImageAssetMeta = {
  id: 'asset_test1',
  name: 'Test Photo',
  mimeType: 'image/jpeg',
  width: 1000,
  height: 800,
  hash: 'abc123456789',
};

describe('2D Polygon & Coordinate Transform Math', () => {
  it('round-trips sourceToCanvas and canvasToSource under rotation, scale, and flips', () => {
    const layer = createFullPhotoLayer({
      id: 'l1',
      name: 'Rotated Photo',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1500,
    });
    layer.transform = {
      x: 730,
      y: 615,
      anchorX: 410,
      anchorY: 320,
      scaleX: 0.65,
      scaleY: 1.25,
      rotation: 0.73,
      flipX: true,
      flipY: false,
    };

    const samples: [number, number][] = [
      [0, 0],
      [1000, 800],
      [410, 320],
      [123.45, 678.9],
    ];

    for (const pt of samples) {
      const canvasPt = sourceToCanvas(pt, layer.transform);
      const back = canvasToSource(canvasPt, layer.transform);
      expect(back[0]).toBeCloseTo(pt[0], 7);
      expect(back[1]).toBeCloseTo(pt[1], 7);
    }
  });

  it('simplifies noisy collinear polylines while preserving corners', () => {
    const noisy: [number, number][] = [
      [0, 0],
      [25, 0.2],
      [50, -0.3],
      [100, 0],
      [100.1, 45],
      [100, 100],
    ];
    const simplified = simplifyPolyline(noisy, 1.0);
    expect(simplified.length).toBe(3);
    expect(simplified[0]).toEqual([0, 0]);
    expect(simplified[1]).toEqual([100, 0]);
    expect(simplified[2]).toEqual([100, 100]);
  });
});

describe('Paper Ripping & Recursive Multi-Fragment Splitting', () => {
  it('splits a photo into 2 fragments along a single rip line and conserves polygon area', () => {
    const layer = createFullPhotoLayer({
      id: 'l_rip',
      name: 'Photo',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1600,
    });
    // Place 1:1 centered at (1000, 800) -> spans X:[500..1500], Y:[400..1200]
    layer.transform.scaleX = 1;
    layer.transform.scaleY = 1;
    layer.transform.x = 1000;
    layer.transform.y = 800;

    const origArea = polygonArea(layer.mask);
    expect(origArea).toBeCloseTo(800_000, 2);

    // Vertical rip line straight down X = 900
    const res = performRipSplit({
      layer,
      canvasTearLines: [
        [
          [900, 350],
          [910, 800],
          [895, 1250],
        ],
      ],
      nudgeDistanceCanvas: 0,
    });

    expect(res.didSplit).toBe(true);
    expect(res.fragments.length).toBe(2);

    const sumArea = res.fragments.reduce((s, f) => s + polygonArea(f.mask), 0);
    // 0.1px wide slit over ~800px height removes ~80 px^2 out of 800,000 px^2 (0.01%)
    expect(Math.abs(origArea - sumArea) / origArea).toBeLessThan(0.001);
  });

  it('shatters a photo into 4 fragments in Multi-Rip X-cross mode', () => {
    const layer = createFullPhotoLayer({
      id: 'l_multi',
      name: 'Multi Rip Photo',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1600,
    });
    layer.transform.scaleX = 1;
    layer.transform.scaleY = 1;
    layer.transform.x = 1000;
    layer.transform.y = 800;

    const res = performRipSplit({
      layer,
      canvasTearLines: [
        [
          [450, 350],
          [1550, 1250],
        ],
        [
          [1550, 350],
          [450, 1250],
        ],
      ],
      nudgeDistanceCanvas: 8,
    });

    expect(res.didSplit).toBe(true);
    expect(res.fragments.length).toBe(4);
  });

  it('preserves exact pixel alignment on rotated/flipped fragments during recursive tearing', () => {
    const layer = createFullPhotoLayer({
      id: 'l_rec',
      name: 'Rotated Source',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1600,
    });
    layer.transform.rotation = Math.PI / 5;
    layer.transform.flipX = true;
    layer.transform.scaleX = 0.8;
    layer.transform.scaleY = 0.8;

    const topEdgeCanvas = sourceToCanvas([500, -30], layer.transform);
    const botEdgeCanvas = sourceToCanvas([500, 830], layer.transform);

    // First rip (zero nudge so we can verify exact mathematical pixel invariance)
    const firstRip = performRipSplit({
      layer,
      canvasTearLines: [[topEdgeCanvas, botEdgeCanvas]],
      nudgeDistanceCanvas: 0,
    });
    expect(firstRip.didSplit).toBe(true);
    expect(firstRip.fragments.length).toBe(2);

    // Verify any vertex p of child fragment maps to the EXACT same canvas point as in parent
    for (const frag of firstRip.fragments) {
      const sampleVertex = frag.mask.outer[0];
      const inParent = sourceToCanvas(sampleVertex, layer.transform);
      const inChild = sourceToCanvas(sampleVertex, frag.transform);
      expect(inChild[0]).toBeCloseTo(inParent[0], 6);
      expect(inChild[1]).toBeCloseTo(inParent[1], 6);
    }

    // Second recursive rip across the first sub-fragment
    const pieceA = firstRip.fragments[0];
    const leftPt = sourceToCanvas([-30, 400], pieceA.transform);
    const rightPt = sourceToCanvas([1030, 400], pieceA.transform);
    const secondRip = performRipSplit({
      layer: pieceA,
      canvasTearLines: [[leftPt, rightPt]],
      nudgeDistanceCanvas: 6,
    });
    expect(secondRip.didSplit).toBe(true);
    expect(secondRip.fragments.length).toBe(2);
  });
});

describe('Closed-Loop Freehand & Shape Cutouts', () => {
  it('punches out a shape and leaves a true hit-tested hole in the remainder piece', () => {
    const layer = createFullPhotoLayer({
      id: 'l_punch',
      name: 'Punch Target',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1600,
    });
    layer.transform.scaleX = 1;
    layer.transform.scaleY = 1;
    layer.transform.x = 1000;
    layer.transform.y = 800;

    // Punch a 200x200 rectangle right out of the center (canvas 900..1100, 700..900 -> source 400..600, 300..500)
    const circleLoop = buildPresetShapeLoop('rectangle', [900, 700], [1100, 900]);
    const res = performClosedLoopCutout({
      layer,
      canvasLoop: circleLoop,
      mode: 'punch-and-split',
      simplifyEpsilonCanvas: 0,
    });

    expect(res.didCut).toBe(true);
    expect(res.replacementLayers.length).toBe(2);

    const remainder = res.replacementLayers[0];
    const extracted = res.replacementLayers[1];

    expect(remainder.mask.holes.length).toBe(1);
    // Center of hole (source 500, 400) must NOT hit remainder, while outer frame (100, 100) MUST hit remainder
    expect(pointInPolygon([500, 400], remainder.mask)).toBe(false);
    expect(pointInPolygon([100, 100], remainder.mask)).toBe(true);
    expect(pointInPolygon([500, 400], extracted.mask)).toBe(true);
  });

  it('auto-cleans self-intersecting figure-8 freehand loops and filters tiny slivers', () => {
    const layer = createFullPhotoLayer({
      id: 'l_fig8',
      name: 'Self Intersect',
      asset: mockAsset,
      canvasWidth: 2000,
      canvasHeight: 1600,
    });
    layer.transform.scaleX = 1;
    layer.transform.scaleY = 1;
    layer.transform.x = 1000;
    layer.transform.y = 800;

    // Figure-8 bow-tie crossing over itself inside the photo
    const bowTie: [number, number][] = [
      [800, 600],
      [1200, 900],
      [1200, 600],
      [800, 900],
    ];
    const res = performClosedLoopCutout({
      layer,
      canvasLoop: bowTie,
      mode: 'keep-inside',
      simplifyEpsilonCanvas: 0,
    });

    expect(res.didCut).toBe(true);
    expect(res.replacementLayers.length).toBe(2);
    for (const p of res.replacementLayers) {
      expect(polygonArea(p.mask)).toBeGreaterThan(1000);
    }

    // Microscopic 1x1px loop (< 16 px^2) must be discarded cleanly
    const tinyLoop: [number, number][] = [
      [900, 700],
      [901, 700],
      [901, 701],
    ];
    const tinyRes = performClosedLoopCutout({
      layer,
      canvasLoop: tinyLoop,
      mode: 'keep-inside',
      simplifyEpsilonCanvas: 0,
    });
    expect(tinyRes.didCut).toBe(false);
  });
});
