import { describe, expect, it } from 'vitest';
import { createDefaultCurves } from '@core/document/types';
import {
  bakeCurveLuts,
  computeRgbaHistogram,
  createMonotoneSplineEvaluator,
  CURVE_PRESETS,
} from '@core/imaging/curves';

describe('Lightroom-Grade Monotone Cubic Hermite Curves & Parametric LUTs', () => {
  it('maps identity curve [[0,0],[1,1]] to exact i -> i for all 256 levels', () => {
    const luts = bakeCurveLuts(createDefaultCurves());
    for (let i = 0; i < 256; i++) {
      expect(luts.master[i]).toBe(i);
      expect(luts.combinedR[i]).toBe(i);
      expect(luts.combinedG[i]).toBe(i);
      expect(luts.combinedB[i]).toBe(i);
    }
  });

  it('preserves strict monotonicity without ringing/overshoot across sharp step points', () => {
    const ev = createMonotoneSplineEvaluator([
      [0, 0],
      [0.2, 0.05],
      [0.45, 0.85],
      [0.8, 0.9],
      [1, 1],
    ]);

    let prev = -1;
    for (let step = 0; step <= 200; step++) {
      const y = ev(step / 200);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = y;
    }
  });

  it('evaluates S-curve and Invert presets accurately', () => {
    const curves = createDefaultCurves();
    curves.master = CURVE_PRESETS['invert'].points;
    const invLuts = bakeCurveLuts(curves);
    expect(invLuts.master[0]).toBe(255);
    expect(invLuts.master[255]).toBe(0);
    expect(invLuts.master[128]).toBeCloseTo(127, 0);

    const sCurves = createDefaultCurves();
    sCurves.master = CURVE_PRESETS['s-contrast'].points;
    const sLuts = bakeCurveLuts(sCurves);
    // Midpoint (0.5) stays anchored while shadows darken and highlights brighten
    expect(Math.abs(sLuts.master[128] - 128)).toBeLessThanOrEqual(2);
    expect(sLuts.master[64]).toBeLessThan(54);
    expect(sLuts.master[192]).toBeGreaterThan(202);
  });

  it('isolates Parametric Shadows vs Highlights without clipping 0 and 255 endpoints', () => {
    const c = createDefaultCurves();
    c.parametricShadows = 80;
    const luts = bakeCurveLuts(c);

    // Endpoints stay pinned at 0 and 255
    expect(luts.master[0]).toBe(0);
    expect(luts.master[255]).toBe(255);
    // Deep shadows (~40) lift noticeably while bright highlights (~225) stay nearly unchanged
    expect(luts.master[40]).toBeGreaterThan(55);
    expect(Math.abs(luts.master[225] - 225)).toBeLessThanOrEqual(2);
  });

  it('computes normalized RGBA histograms ignoring transparent pixels', () => {
    const buf = new Uint8ClampedArray(16 * 4);
    // 8 opaque mid-gray pixels (128), 8 transparent white pixels (255, alpha=0)
    for (let i = 0; i < 8; i++) {
      buf[i * 4] = 128;
      buf[i * 4 + 1] = 128;
      buf[i * 4 + 2] = 128;
      buf[i * 4 + 3] = 255;
    }
    for (let i = 8; i < 16; i++) {
      buf[i * 4] = 255;
      buf[i * 4 + 1] = 255;
      buf[i * 4 + 2] = 255;
      buf[i * 4 + 3] = 0;
    }
    const hist = computeRgbaHistogram(buf);
    expect(hist.luma[128]).toBe(1);
    expect(hist.luma[255]).toBe(0);
  });
});
