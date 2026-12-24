import type { Point2D, ToneCurveSettings } from '@core/document/types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Normalizes, clamps, and sorts curve control points by strictly ascending X.
 */
export function sanitizeCurvePoints(points: Point2D[]): Point2D[] {
  if (!points || points.length === 0) {
    return [
      [0, 0],
      [1, 1],
    ];
  }
  const clamped: Point2D[] = points.map(([x, y]) => [clamp01(x), clamp01(y)]);
  clamped.sort((a, b) => a[0] - b[0]);

  const unique: Point2D[] = [clamped[0]];
  for (let i = 1; i < clamped.length; i++) {
    const prev = unique[unique.length - 1];
    if (clamped[i][0] - prev[0] < 1e-4) {
      // Replace duplicate X with latest Y
      unique[unique.length - 1] = [prev[0], clamped[i][1]];
    } else {
      unique.push(clamped[i]);
    }
  }

  if (unique.length === 1) {
    const y = unique[0][1];
    return [
      [0, y],
      [1, y],
    ];
  }
  return unique;
}

export function isIdentityPointCurve(points: Point2D[]): boolean {
  if (!points || points.length !== 2) return false;
  return (
    Math.abs(points[0][0]) < 1e-4 &&
    Math.abs(points[0][1]) < 1e-4 &&
    Math.abs(points[1][0] - 1) < 1e-4 &&
    Math.abs(points[1][1] - 1) < 1e-4
  );
}

export function isNeutralCurves(curves?: ToneCurveSettings): boolean {
  if (!curves) return true;
  return (
    isIdentityPointCurve(curves.master) &&
    isIdentityPointCurve(curves.r) &&
    isIdentityPointCurve(curves.g) &&
    isIdentityPointCurve(curves.b) &&
    Math.abs(curves.parametricHighlights) < 0.5 &&
    Math.abs(curves.parametricLights) < 0.5 &&
    Math.abs(curves.parametricDarks) < 0.5 &&
    Math.abs(curves.parametricShadows) < 0.5
  );
}

/**
 * Builds a Fritsch-Carlson monotone cubic Hermite spline evaluator f(x) in [0, 1].
 * Guarantees zero overshoot/ringing between control points (matching Lightroom & Photoshop).
 */
export function createMonotoneSplineEvaluator(rawPoints: Point2D[]): (x: number) => number {
  const pts = sanitizeCurvePoints(rawPoints);
  const n = pts.length;

  if (n === 2 && isIdentityPointCurve(pts)) {
    return (x: number) => clamp01(x);
  }

  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);

  const hs = new Float64Array(n - 1);
  const deltas = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    hs[i] = xs[i + 1] - xs[i];
    deltas[i] = (ys[i + 1] - ys[i]) / hs[i];
  }

  const ms = new Float64Array(n);
  ms[0] = deltas[0];
  ms[n - 1] = deltas[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (deltas[i - 1] * deltas[i] <= 0) {
      ms[i] = 0;
    } else {
      ms[i] = 0.5 * (deltas[i - 1] + deltas[i]);
    }
  }

  // Fritsch-Carlson monotonicity clamp: alpha^2 + beta^2 <= 9
  for (let i = 0; i < n - 1; i++) {
    const d = deltas[i];
    if (Math.abs(d) < 1e-9) {
      ms[i] = 0;
      ms[i + 1] = 0;
    } else {
      const alpha = ms[i] / d;
      const beta = ms[i + 1] / d;
      const magSq = alpha * alpha + beta * beta;
      if (magSq > 9) {
        const tau = 3 / Math.sqrt(magSq);
        ms[i] = tau * alpha * d;
        ms[i + 1] = tau * beta * d;
      }
    }
  }

  return (xInput: number): number => {
    const x = clamp01(xInput);
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];

    // Binary search interval [xs[lo], xs[lo+1]]
    let lo = 0;
    let hi = n - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (x < xs[mid]) {
        hi = mid - 1;
      } else if (x > xs[mid + 1]) {
        lo = mid + 1;
      } else {
        lo = mid;
        break;
      }
    }

    const h = hs[lo];
    const t = (x - xs[lo]) / h;
    const t2 = t * t;
    const t3 = t2 * t;

    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    const y = h00 * ys[lo] + h10 * h * ms[lo] + h01 * ys[lo + 1] + h11 * h * ms[lo + 1];
    return clamp01(y);
  };
}

function raisedCosineBell(y: number, center: number, halfWidth: number): number {
  const dist = Math.abs(y - center);
  if (dist >= halfWidth) return 0;
  const c = Math.cos((Math.PI * dist) / (2 * halfWidth));
  // Endpoint protection so pure 0 and pure 1 don't clip unless moved via Point Curve
  const endpointGuard = Math.min(1, y / 0.05, (1 - y) / 0.05);
  return c * c * Math.max(0, endpointGuard);
}

/**
 * Applies Lightroom-style Parametric Tone Curve regional offsets (Shadows, Darks, Lights, Highlights).
 */
export function applyParametricOffsets(
  y: number,
  params: Pick<
    ToneCurveSettings,
    'parametricShadows' | 'parametricDarks' | 'parametricLights' | 'parametricHighlights'
  >
): number {
  const sh = params.parametricShadows / 100;
  const dk = params.parametricDarks / 100;
  const lt = params.parametricLights / 100;
  const hi = params.parametricHighlights / 100;

  if (
    Math.abs(sh) < 1e-4 &&
    Math.abs(dk) < 1e-4 &&
    Math.abs(lt) < 1e-4 &&
    Math.abs(hi) < 1e-4
  ) {
    return y;
  }

  const delta =
    sh * 0.22 * raisedCosineBell(y, 0.16, 0.26) +
    dk * 0.22 * raisedCosineBell(y, 0.38, 0.28) +
    lt * 0.22 * raisedCosineBell(y, 0.62, 0.28) +
    hi * 0.22 * raisedCosineBell(y, 0.84, 0.26);

  return clamp01(y + delta);
}

export interface BakedCurveLuts {
  master: Uint8Array;
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
  /** Pre-composed R/G/B LUTs: combinedR[v] = master[r[v]], saving 3 lookups/pixel! */
  combinedR: Uint8Array;
  combinedG: Uint8Array;
  combinedB: Uint8Array;
}

export function bakeCurveLuts(curves: ToneCurveSettings): BakedCurveLuts {
  const evalM = createMonotoneSplineEvaluator(curves.master);
  const evalR = createMonotoneSplineEvaluator(curves.r);
  const evalG = createMonotoneSplineEvaluator(curves.g);
  const evalB = createMonotoneSplineEvaluator(curves.b);

  const master = new Uint8Array(256);
  const r = new Uint8Array(256);
  const g = new Uint8Array(256);
  const b = new Uint8Array(256);

  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const mVal = applyParametricOffsets(evalM(x), curves);
    master[i] = Math.round(clamp01(mVal) * 255);
    r[i] = Math.round(evalR(x) * 255);
    g[i] = Math.round(evalG(x) * 255);
    b[i] = Math.round(evalB(x) * 255);
  }

  const combinedR = new Uint8Array(256);
  const combinedG = new Uint8Array(256);
  const combinedB = new Uint8Array(256);

  for (let i = 0; i < 256; i++) {
    combinedR[i] = master[r[i]];
    combinedG[i] = master[g[i]];
    combinedB[i] = master[b[i]];
  }

  return { master, r, g, b, combinedR, combinedG, combinedB };
}

export interface ImageHistogram {
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  luma: Float32Array;
}

/**
 * Computes normalized [0..1] 256-bin RGB & Luma histograms from raw RGBA pixel data
 * (ignoring transparent pixels), subsampling large buffers so it always runs in < 0.8 ms.
 */
export function computeRgbaHistogram(
  rgba: Uint8ClampedArray,
  maxSamples = 40000
): ImageHistogram {
  const rBins = new Uint32Array(256);
  const gBins = new Uint32Array(256);
  const bBins = new Uint32Array(256);
  const lBins = new Uint32Array(256);

  const totalPixels = rgba.length >>> 2;
  const stride = Math.max(1, Math.floor(totalPixels / maxSamples)) * 4;

  for (let i = 0; i < rgba.length; i += stride) {
    if (rgba[i + 3] < 24) continue;
    const rv = rgba[i];
    const gv = rgba[i + 1];
    const bv = rgba[i + 2];
    const lv = (rv * 54 + gv * 183 + bv * 19) >>> 8;
    rBins[rv]++;
    gBins[gv]++;
    bBins[bv]++;
    lBins[lv]++;
  }

  // Normalize ignoring extreme clipping bins 0 and 255 so midtone hills remain legible
  let peak = 1;
  for (let b = 2; b < 254; b++) {
    if (lBins[b] > peak) peak = lBins[b];
    if (rBins[b] > peak) peak = rBins[b];
    if (gBins[b] > peak) peak = gBins[b];
    if (bBins[b] > peak) peak = bBins[b];
  }

  const inv = 1 / peak;
  const norm = (arr: Uint32Array): Float32Array => {
    const out = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      out[i] = Math.min(1, arr[i] * inv);
    }
    return out;
  };

  return {
    r: norm(rBins),
    g: norm(gBins),
    b: norm(bBins),
    luma: norm(lBins),
  };
}

export const CURVE_PRESETS: Record<
  'linear' | 's-contrast' | 'matte-fade' | 'bright-pop' | 'invert',
  { label: string; points: Point2D[] }
> = {
  linear: {
    label: 'Linear',
    points: [
      [0, 0],
      [1, 1],
    ],
  },
  's-contrast': {
    label: 'S-Curve Contrast',
    points: [
      [0, 0],
      [0.24, 0.17],
      [0.5, 0.5],
      [0.76, 0.83],
      [1, 1],
    ],
  },
  'matte-fade': {
    label: 'Matte Film Lift',
    points: [
      [0, 0.09],
      [0.26, 0.23],
      [0.74, 0.78],
      [1, 0.94],
    ],
  },
  'bright-pop': {
    label: 'Airy Highlights',
    points: [
      [0, 0],
      [0.32, 0.38],
      [0.7, 0.79],
      [1, 1],
    ],
  },
  invert: {
    label: 'Invert Negative',
    points: [
      [0, 1],
      [1, 0],
    ],
  },
};
