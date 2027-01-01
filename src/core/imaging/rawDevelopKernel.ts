import {
  normalizeColorAdjustments,
  type ColorAdjustments,
} from '@core/document/types';
import {
  applyResolvedDevelopStages,
  isNeutralDevelopSettings,
  isNeutralPostLinearDisplaySettings,
  resolvePresetEffectiveSettings,
  type ResolvedPresetDevelopSettings,
} from './developKernel';
import { F16_TO_F32 } from './float16';

export interface RawToneHint {
  /** Camera / DNG baseline exposure offset in EV stops (applied in linear light as `2 ** exposure`). */
  exposure: number;
  /** DNG / camera reference tone curve `[input, output]` pairs in `[0..1]`, or null/empty for linear. */
  curve?: Array<[number, number]> | null;
}

export interface LinearLocalMaskSpec {
  develop: Partial<ColorAdjustments>;
  /** 1-byte-per-pixel aligned mask alpha `[0..255]` of length `targetW * targetH`, or null for full 100% fill. */
  maskAlpha?: Uint8Array | null;
  opacity: number;
  inverted?: boolean;
  seedOffset?: number;
}

function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

function clampByte(v: number): number {
  return v > 0 ? (v >= 255 ? 255 : (v + 0.5) | 0) : 0;
}

/**
 * Exact IEC 61966-2-1 sRGB OETF (scene-linear [0..1] -> display sRGB [0..1]).
 */
export function linearToSrgbExact(xIn: number): number {
  const x = xIn > 0 ? (xIn < 1 ? xIn : 1) : 0;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

const SRGB_SQRT_LUT_SIZE = 4096;
const SRGB_SQRT_LUT_MAX = SRGB_SQRT_LUT_SIZE - 1;

/**
 * 4,096-entry (`16 KiB`) `sqrt(x)`-indexed sRGB OETF lookup table.
 * Max interpolation error across `[0, 1]` is `< 3.2e-8` (~60,000x finer than 8-bit 1 LSB)
 * while avoiding 3 `Math.pow(x, 1/2.4)` calls per pixel.
 */
const LINEAR_TO_SRGB_SQRT_LUT: Float32Array = (() => {
  const lut = new Float32Array(SRGB_SQRT_LUT_SIZE);
  for (let i = 0; i < SRGB_SQRT_LUT_SIZE; i++) {
    const u = i / SRGB_SQRT_LUT_MAX;
    lut[i] = linearToSrgbExact(u * u);
  }
  return lut;
})();

export function linearToSrgbFast(xIn: number): number {
  if (!(xIn > 0)) return 0;
  if (xIn >= 1) return 1;
  if (xIn <= 0.0031308) return 12.92 * xIn;
  const pos = Math.sqrt(xIn) * SRGB_SQRT_LUT_MAX;
  const i0 = pos | 0;
  if (i0 >= SRGB_SQRT_LUT_MAX) return 1;
  const frac = pos - i0;
  return LINEAR_TO_SRGB_SQRT_LUT[i0] + (LINEAR_TO_SRGB_SQRT_LUT[i0 + 1] - LINEAR_TO_SRGB_SQRT_LUT[i0]) * frac;
}

const TONE_CURVE_SQRT_LUT_SIZE = 2048;
const TONE_CURVE_SQRT_LUT_MAX = TONE_CURVE_SQRT_LUT_SIZE - 1;

const toneCurveCache = new Map<string, Float32Array | null>();

function buildToneCurveEvaluator(rawCurve: Array<[number, number]>): ((x: number) => number) | null {
  if (!rawCurve || rawCurve.length < 2) return null;

  const sorted: Array<[number, number]> = rawCurve
    .map(([x, y]): [number, number] => [clamp01(Number(x)), clamp01(Number(y))])
    .sort((a, b) => a[0] - b[0]);

  const pts: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = pts[pts.length - 1];
    // Preserve fine deep-shadow knots down to 1e-8 (~ -26.5 EV)
    if (sorted[i][0] - prev[0] < 1e-8) {
      pts[pts.length - 1] = [prev[0], sorted[i][1]];
    } else {
      pts.push(sorted[i]);
    }
  }

  const n = pts.length;
  if (n < 2) return null;

  // Identity curve check
  let isIdentity = true;
  for (let i = 0; i < n; i++) {
    if (Math.abs(pts[i][0] - pts[i][1]) > 1e-4) {
      isIdentity = false;
      break;
    }
  }
  if (isIdentity && pts[0][0] <= 1e-4 && pts[n - 1][0] >= 1 - 1e-4) {
    return null;
  }

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = pts[i][0];
    ys[i] = pts[i][1];
  }

  // Dense pre-sampled tone curves (> 32 knots): binary-searched piecewise linear interpolation
  if (n > 32) {
    return (xIn: number): number => {
      const x = clamp01(xIn);
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      let lo = 0;
      let hi = n - 2;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (x < xs[mid]) hi = mid - 1;
        else if (x > xs[mid + 1]) lo = mid + 1;
        else {
          lo = mid;
          break;
        }
      }
      const t = (x - xs[lo]) / (xs[lo + 1] - xs[lo]);
      return clamp01(ys[lo] + (ys[lo + 1] - ys[lo]) * t);
    };
  }

  // Sparse DNG ProfileToneCurve (<= 32 knots): Fritsch-Carlson C^1 monotone cubic Hermite spline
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
    ms[i] = deltas[i - 1] * deltas[i] <= 0 ? 0 : 0.5 * (deltas[i - 1] + deltas[i]);
  }
  for (let i = 0; i < n - 1; i++) {
    const d = deltas[i];
    if (Math.abs(d) < 1e-12) {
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

  return (xIn: number): number => {
    const x = clamp01(xIn);
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0;
    let hi = n - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (x < xs[mid]) hi = mid - 1;
      else if (x > xs[mid + 1]) lo = mid + 1;
      else {
        lo = mid;
        break;
      }
    }
    const h = hs[lo];
    const t = (x - xs[lo]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y =
      (2 * t3 - 3 * t2 + 1) * ys[lo] +
      (t3 - 2 * t2 + t) * h * ms[lo] +
      (-2 * t3 + 3 * t2) * ys[lo + 1] +
      (t3 - t2) * h * ms[lo + 1];
    return clamp01(y);
  };
}

/**
 * Bakes (and caches) a 2,048-entry `sqrt(x)`-indexed `Float32Array` lookup table for a DNG / FlashRaw
 * reference tone curve, giving 64x finer deep-shadow precision at -10 EV than linear indexing.
 */
export function bakeRawToneCurveLut(
  curve?: Array<[number, number]> | null
): Float32Array | null {
  if (!curve || curve.length < 2) return null;

  // Compact cache key from length + endpoints + sampled interior points
  const n = curve.length;
  const mid = curve[n >>> 1];
  const q1 = curve[n >>> 2];
  const q3 = curve[(n * 3) >>> 2];
  const sig = `${n}:${curve[0][0].toFixed(5)},${curve[0][1].toFixed(5)}:${q1[0].toFixed(5)},${q1[1].toFixed(5)}:${mid[0].toFixed(5)},${mid[1].toFixed(5)}:${q3[0].toFixed(5)},${q3[1].toFixed(5)}:${curve[n - 1][0].toFixed(5)},${curve[n - 1][1].toFixed(5)}`;

  if (toneCurveCache.has(sig)) {
    return toneCurveCache.get(sig) ?? null;
  }

  const evaluator = buildToneCurveEvaluator(curve);
  if (!evaluator) {
    toneCurveCache.set(sig, null);
    return null;
  }

  const lut = new Float32Array(TONE_CURVE_SQRT_LUT_SIZE);
  for (let i = 0; i < TONE_CURVE_SQRT_LUT_SIZE; i++) {
    const u = i / TONE_CURVE_SQRT_LUT_MAX;
    lut[i] = evaluator(u * u);
  }

  if (toneCurveCache.size > 32) {
    const oldest = toneCurveCache.keys().next().value;
    if (oldest !== undefined) toneCurveCache.delete(oldest);
  }
  toneCurveCache.set(sig, lut);
  return lut;
}

function sampleToneCurveLut(lut: Float32Array, xIn: number): number {
  if (xIn <= 0) return lut[0];
  if (xIn >= 1) return lut[TONE_CURVE_SQRT_LUT_MAX];
  const pos = Math.sqrt(xIn) * TONE_CURVE_SQRT_LUT_MAX;
  const i0 = pos | 0;
  if (i0 >= TONE_CURVE_SQRT_LUT_MAX) return lut[TONE_CURVE_SQRT_LUT_MAX];
  const frac = pos - i0;
  return lut[i0] + (lut[i0 + 1] - lut[i0]) * frac;
}

/**
 * Applies a 1D monotone curve `fn` to RGB using Adobe DNG / ACR Hue-Preserving `max/mid/min` evaluation:
 *   c'_max = fn(c_max),  c'_min = fn(c_min),  c'_mid = c'_min + ((c_mid - c_min)/(c_max - c_min)) * (c'_max - c'_min).
 * Guarantees 0.000 deg HSV/HSL hue shift across highlight recovery and S-curves.
 */
function applyHuePreservingToneCurveLut(
  r: number,
  g: number,
  b: number,
  lut: Float32Array
): [number, number, number] {
  if (r >= g) {
    if (g >= b) {
      // r >= g >= b
      const span = r - b;
      const rOut = sampleToneCurveLut(lut, r);
      if (span <= 1e-7) return [rOut, rOut, rOut];
      const bOut = sampleToneCurveLut(lut, b);
      const gOut = bOut + ((g - b) / span) * (rOut - bOut);
      return [rOut, gOut, bOut];
    }
    if (r >= b) {
      // r >= b > g
      const span = r - g;
      const rOut = sampleToneCurveLut(lut, r);
      const gOut = sampleToneCurveLut(lut, g);
      const bOut = gOut + ((b - g) / span) * (rOut - gOut);
      return [rOut, gOut, bOut];
    }
    // b > r >= g
    const span = b - g;
    const bOut = sampleToneCurveLut(lut, b);
    const gOut = sampleToneCurveLut(lut, g);
    const rOut = gOut + ((r - g) / span) * (bOut - gOut);
    return [rOut, gOut, bOut];
  }

  // g > r
  if (r >= b) {
    // g > r >= b
    const span = g - b;
    const gOut = sampleToneCurveLut(lut, g);
    const bOut = sampleToneCurveLut(lut, b);
    const rOut = bOut + ((r - b) / span) * (gOut - bOut);
    return [rOut, gOut, bOut];
  }
  if (g >= b) {
    // g >= b > r
    const span = g - r;
    const gOut = sampleToneCurveLut(lut, g);
    const rOut = sampleToneCurveLut(lut, r);
    const bOut = rOut + ((b - r) / span) * (gOut - rOut);
    return [rOut, gOut, bOut];
  }
  // b > g > r
  const span = b - r;
  const bOut = sampleToneCurveLut(lut, b);
  const rOut = sampleToneCurveLut(lut, r);
  const gOut = rOut + ((g - r) / span) * (bOut - rOut);
  return [rOut, gOut, bOut];
}

/**
 * C^1-smooth, strictly monotone (`f'(x) > 0` for all `x >= 0`) scene-linear highlight curve:
 * - For `hiAmt < 0` (`r = -hiAmt in (0, 1]`, knee `k = 0.25`, `c = 1.15 * r`):
 *     `f(x) = k + (x - k) / (1 + c * (x - k))` for `x > k`, and `f(x) = x` for `x <= k`.
 *   At `Highlights = -100`, `+1 EV` (`2.0`) recovers to `0.831` and `+2 EV` (`4.0`) recovers to `0.956 < 1.0`,
 *   with `f(k) = k` and `f'(k+) = 1.0 = f'(k-)` (zero Mach-band discontinuity at the knee!).
 * - For `hiAmt > 0`: C^1-smooth highlight lift above `k = 0.25`.
 */
export function mapLinearHighlightScalar(xIn: number, hiAmt: number): number {
  const x = xIn > 0 ? xIn : 0;
  const k = 0.25;
  if (x <= k || Math.abs(hiAmt) < 1e-4) return x;

  const d = x - k;
  if (hiAmt < 0) {
    const c = -1.15 * hiAmt;
    return k + d / (1 + c * d);
  }

  // hiAmt > 0: smooth quadratic lift above knee (f(k)=k, f'(k+)=1, strictly increasing)
  const norm = d / (1 - k);
  if (norm <= 1) {
    return x + hiAmt * 0.28 * norm * norm;
  }
  const yAt1 = 1 + hiAmt * 0.28;
  const slopeAt1 = 1 + (hiAmt * 0.56) / (1 - k);
  return yAt1 + slopeAt1 * (x - 1);
}

function applyHuePreservingHighlightRecovery(
  r: number,
  g: number,
  b: number,
  hiAmt: number
): [number, number, number] {
  if (Math.abs(hiAmt) < 1e-4) return [r, g, b];
  const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
  if (maxC <= 0.25) return [r, g, b];

  if (r >= g) {
    if (g >= b) {
      const span = r - b;
      const rOut = mapLinearHighlightScalar(r, hiAmt);
      if (span <= 1e-7) return [rOut, rOut, rOut];
      const bOut = mapLinearHighlightScalar(b, hiAmt);
      return [rOut, bOut + ((g - b) / span) * (rOut - bOut), bOut];
    }
    if (r >= b) {
      const span = r - g;
      const rOut = mapLinearHighlightScalar(r, hiAmt);
      const gOut = mapLinearHighlightScalar(g, hiAmt);
      return [rOut, gOut, gOut + ((b - g) / span) * (rOut - gOut)];
    }
    const span = b - g;
    const bOut = mapLinearHighlightScalar(b, hiAmt);
    const gOut = mapLinearHighlightScalar(g, hiAmt);
    return [gOut + ((r - g) / span) * (bOut - gOut), gOut, bOut];
  }

  if (r >= b) {
    const span = g - b;
    const gOut = mapLinearHighlightScalar(g, hiAmt);
    const bOut = mapLinearHighlightScalar(b, hiAmt);
    return [bOut + ((r - b) / span) * (gOut - bOut), gOut, bOut];
  }
  if (g >= b) {
    const span = g - r;
    const gOut = mapLinearHighlightScalar(g, hiAmt);
    const rOut = mapLinearHighlightScalar(r, hiAmt);
    return [rOut, gOut, rOut + ((b - r) / span) * (gOut - rOut)];
  }
  const span = b - r;
  const bOut = mapLinearHighlightScalar(b, hiAmt);
  const rOut = mapLinearHighlightScalar(r, hiAmt);
  return [rOut, rOut + ((g - r) / span) * (bOut - rOut), bOut];
}

interface ExtractedLinearAndPostDevelop {
  tempNorm: number;
  tintNorm: number;
  evStops: number;
  hiNorm: number;
  hasLinearDelta: boolean;
  postResolved: ResolvedPresetDevelopSettings;
  hasPostDisplay: boolean;
}

function splitLinearAndPostDevelop(
  rawDevelop?: Partial<ColorAdjustments> | null
): ExtractedLinearAndPostDevelop {
  const normalized = normalizeColorAdjustments(rawDevelop);
  const resolved = resolvePresetEffectiveSettings(normalized);
  const s = resolved.settings;

  const tempNorm = s.temperature / 100;
  const tintNorm = s.tint / 100;
  const evStops = s.exposure + s.brightness / 100;
  const hiNorm = Math.max(-1, Math.min(1, s.highlights / 100));

  const hasLinearDelta =
    Math.abs(s.temperature) >= 0.5 ||
    Math.abs(s.tint) >= 0.5 ||
    Math.abs(s.exposure) >= 0.005 ||
    Math.abs(s.brightness) >= 0.5 ||
    Math.abs(s.highlights) >= 0.5;

  // Zero out the 5 scene-linear controls so post-OETF creative grading never double-applies them
  const postSettings: ColorAdjustments = {
    ...s,
    preset: 'none',
    temperature: 0,
    tint: 0,
    exposure: 0,
    brightness: 0,
    highlights: 0,
  };
  const postResolved: ResolvedPresetDevelopSettings = {
    settings: postSettings,
    sepiaAmount: resolved.sepiaAmount,
    forceGrayscale: resolved.forceGrayscale,
  };

  return {
    tempNorm,
    tintNorm,
    evStops,
    hiNorm,
    hasLinearDelta,
    postResolved,
    hasPostDisplay: !isNeutralPostLinearDisplaySettings(postResolved),
  };
}

/**
 * Develops only the tight fragment ROI `[offsetX, offsetY, scale, targetW, targetH]` from an upright
 * 16-bit half-float (`Float16`) scene-linear RGB buffer into an 8-bit `RGBA` buffer (`rgbaOut`).
 *
 * Key invariants:
 * 1. Pixel-center coordinate invariance across `512px` drag, `1536px` Smart Preview, and `4096px` 4K export:
 *      `u = (offsetX + (bx + 0.5) / scale) * (linearWidth / docWidth) - 0.5`
 * 2. Scene-linear White Balance, Exposure, and `C^1` unclipped `> 1.0` Highlight Headroom Recovery
 *    evaluate directly on `Float16` sensor values (for both Global Develop and Local Adjustment Masks!).
 * 3. Hue-preserving DNG reference tone curve (`max/mid/min`) + exact sRGB OETF chain into RavenScrap's
 *    shared Tone Curves, 8-band HSL, 3-way Color Grading, Spatial Details, and Film Grain stages.
 */
export function developLinearRawRoiToRgba8(params: {
  f16Rgb: Uint16Array;
  linearWidth: number;
  linearHeight: number;
  docWidth: number;
  docHeight: number;
  toneHint?: RawToneHint | null;
  offsetX: number;
  offsetY: number;
  scale: number;
  targetW: number;
  targetH: number;
  develop?: Partial<ColorAdjustments> | null;
  localMasks?: LinearLocalMaskSpec[];
  seed?: number;
  rgbaOut?: Uint8ClampedArray;
}): Uint8ClampedArray {
  const {
    f16Rgb,
    toneHint = null,
    offsetX,
    offsetY,
    targetW,
    targetH,
    develop,
    localMasks = [],
    seed = 1337,
  } = params;

  const linW = Math.max(1, Math.floor(params.linearWidth));
  const linH = Math.max(1, Math.floor(params.linearHeight));
  const docW = Math.max(1, params.docWidth);
  const docH = Math.max(1, params.docHeight);
  const safeScale = Math.max(1e-6, params.scale);
  const outW = Math.max(1, Math.floor(targetW));
  const outH = Math.max(1, Math.floor(targetH));
  const numPixels = outW * outH;

  const rgba =
    params.rgbaOut && params.rgbaOut.length === numPixels * 4
      ? params.rgbaOut
      : new Uint8ClampedArray(numPixels * 4);

  const globalSplit = splitLinearAndPostDevelop(develop);

  const activeLocalMasks: Array<{
    spec: LinearLocalMaskSpec;
    split: ExtractedLinearAndPostDevelop;
  }> = [];
  for (let i = 0; i < localMasks.length; i++) {
    const lm = localMasks[i];
    if (!lm || lm.opacity <= 0.002 || isNeutralDevelopSettings(lm.develop)) continue;
    const split = splitLinearAndPostDevelop(lm.develop);
    if (!split.hasLinearDelta && !split.hasPostDisplay) continue;
    activeLocalMasks.push({ spec: lm, split });
  }

  const hasAnyMaskLinear = activeLocalMasks.some((m) => m.split.hasLinearDelta);
  const needsPostFloatPass =
    globalSplit.hasPostDisplay || activeLocalMasks.some((m) => m.split.hasPostDisplay);

  const baseExposureStops = Number.isFinite(toneHint?.exposure) ? toneHint!.exposure : 0;
  const toneCurveLut = bakeRawToneCurveLut(toneHint?.curve);

  // Precompute constant global linear RGB multipliers when no local mask modifies linear channels
  const gTemp = globalSplit.tempNorm;
  const gTint = globalSplit.tintNorm;
  const gEv = baseExposureStops + globalSplit.evStops;
  const constGainR = Math.pow(2, gEv + 0.55 * gTemp + 0.18 * gTint);
  const constGainG = Math.pow(2, gEv - 0.22 * gTint);
  const constGainB = Math.pow(2, gEv - 0.55 * gTemp + 0.18 * gTint);
  const constHi = globalSplit.hiNorm;

  const floatSrgb = needsPostFloatPass ? new Float32Array(numPixels * 3) : null;

  // Precompute horizontal bilinear coordinates & weights across outW
  const xValid = new Uint8Array(outW);
  const xIdx0 = new Int32Array(outW);
  const xIdx1 = new Int32Array(outW);
  const xFrac = new Float32Array(outW);
  const invScale = 1 / safeScale;
  const ratioX = linW / docW;
  const ratioY = linH / docH;
  const maxLinX = linW - 1;
  const maxLinY = linH - 1;

  for (let bx = 0; bx < outW; bx++) {
    const xDoc = offsetX + (bx + 0.5) * invScale;
    if (xDoc < 0 || xDoc > docW) {
      xValid[bx] = 0;
      continue;
    }
    xValid[bx] = 1;
    let u = xDoc * ratioX - 0.5;
    if (u <= 0) {
      xIdx0[bx] = 0;
      xIdx1[bx] = 0;
      xFrac[bx] = 0;
    } else if (u >= maxLinX) {
      xIdx0[bx] = maxLinX;
      xIdx1[bx] = maxLinX;
      xFrac[bx] = 0;
    } else {
      const u0 = u | 0;
      xIdx0[bx] = u0;
      xIdx1[bx] = u0 + 1;
      xFrac[bx] = u - u0;
    }
  }

  const f16Lut = F16_TO_F32;

  for (let by = 0; by < outH; by++) {
    const yDoc = offsetY + (by + 0.5) * invScale;
    const rowPixelOffset = by * outW;

    if (yDoc < 0 || yDoc > docH) {
      // Outside canonical photo bounds: transparent so craft paper borders stay clean
      const byteStart = rowPixelOffset * 4;
      const byteEnd = byteStart + outW * 4;
      rgba.fill(0, byteStart, byteEnd);
      continue;
    }

    let v = yDoc * ratioY - 0.5;
    let v0: number;
    let v1: number;
    let fy: number;
    if (v <= 0) {
      v0 = 0;
      v1 = 0;
      fy = 0;
    } else if (v >= maxLinY) {
      v0 = maxLinY;
      v1 = maxLinY;
      fy = 0;
    } else {
      v0 = v | 0;
      v1 = v0 + 1;
      fy = v - v0;
    }

    const row0Base = v0 * linW * 3;
    const row1Base = v1 * linW * 3;
    const wy0 = 1 - fy;

    for (let bx = 0; bx < outW; bx++) {
      const p = rowPixelOffset + bx;
      const rgbaIdx = p * 4;

      if (xValid[bx] === 0) {
        rgba[rgbaIdx] = 0;
        rgba[rgbaIdx + 1] = 0;
        rgba[rgbaIdx + 2] = 0;
        rgba[rgbaIdx + 3] = 0;
        continue;
      }

      // Bilinear Float16 -> Float32 sample in scene-linear sRGB primaries
      const c0 = xIdx0[bx] * 3;
      const c1 = xIdx1[bx] * 3;
      const fx = xFrac[bx];
      const wx0 = 1 - fx;

      const i00 = row0Base + c0;
      const i10 = row0Base + c1;
      const i01 = row1Base + c0;
      const i11 = row1Base + c1;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      let r =
        f16Lut[f16Rgb[i00]] * w00 +
        f16Lut[f16Rgb[i10]] * w10 +
        f16Lut[f16Rgb[i01]] * w01 +
        f16Lut[f16Rgb[i11]] * w11;
      let g =
        f16Lut[f16Rgb[i00 + 1]] * w00 +
        f16Lut[f16Rgb[i10 + 1]] * w10 +
        f16Lut[f16Rgb[i01 + 1]] * w01 +
        f16Lut[f16Rgb[i11 + 1]] * w11;
      let b =
        f16Lut[f16Rgb[i00 + 2]] * w00 +
        f16Lut[f16Rgb[i10 + 2]] * w10 +
        f16Lut[f16Rgb[i01 + 2]] * w01 +
        f16Lut[f16Rgb[i11 + 2]] * w11;

      // Scene-linear White Balance + Exposure + C^1 Highlight Headroom Recovery
      let hiEff = constHi;
      if (!hasAnyMaskLinear) {
        r *= constGainR;
        g *= constGainG;
        b *= constGainB;
      } else {
        let tempEff = gTemp;
        let tintEff = gTint;
        let evEff = gEv;

        for (let m = 0; m < activeLocalMasks.length; m++) {
          const entry = activeLocalMasks[m];
          if (!entry.split.hasLinearDelta) continue;
          const mAlpha = entry.spec.maskAlpha;
          let wMask = entry.spec.opacity;
          if (mAlpha) {
            const rawA = entry.spec.inverted ? 255 - mAlpha[p] : mAlpha[p];
            if (rawA === 0) continue;
            wMask *= rawA / 255;
          }
          if (wMask <= 1e-4) continue;

          tempEff += wMask * entry.split.tempNorm;
          tintEff += wMask * entry.split.tintNorm;
          evEff += wMask * entry.split.evStops;
          hiEff += wMask * entry.split.hiNorm;
        }

        if (hiEff < -1) hiEff = -1;
        else if (hiEff > 1) hiEff = 1;

        r *= Math.pow(2, evEff + 0.55 * tempEff + 0.18 * tintEff);
        g *= Math.pow(2, evEff - 0.22 * tintEff);
        b *= Math.pow(2, evEff - 0.55 * tempEff + 0.18 * tintEff);
      }

      if (Math.abs(hiEff) >= 1e-4) {
        [r, g, b] = applyHuePreservingHighlightRecovery(r, g, b, hiEff);
      }

      r = clamp01(r);
      g = clamp01(g);
      b = clamp01(b);

      // Hue-preserving DNG reference tone curve
      if (toneCurveLut) {
        [r, g, b] = applyHuePreservingToneCurveLut(r, g, b, toneCurveLut);
      }

      // Exact sRGB OETF
      const sr = linearToSrgbFast(r);
      const sg = linearToSrgbFast(g);
      const sb = linearToSrgbFast(b);

      if (floatSrgb) {
        const j = p * 3;
        floatSrgb[j] = sr;
        floatSrgb[j + 1] = sg;
        floatSrgb[j + 2] = sb;
      }

      rgba[rgbaIdx] = clampByte(sr * 255);
      rgba[rgbaIdx + 1] = clampByte(sg * 255);
      rgba[rgbaIdx + 2] = clampByte(sb * 255);
      rgba[rgbaIdx + 3] = 255;
    }
  }

  // Chain into RavenScrap's shared creative & spatial Develop pipeline (Shadows/Whites/Blacks/Contrast,
  // Curves, 8-band HSL, 3-Way Color Grading, Vibrance/Saturation, Dehaze, Texture/Clarity/Sharpening, Film Grain)
  if (globalSplit.hasPostDisplay) {
    applyResolvedDevelopStages({
      rgba,
      width: outW,
      height: outH,
      resolved: globalSplit.postResolved,
      floatRgbInput: floatSrgb,
      pixelScale: safeScale,
      seed,
    });
  }

  for (let m = 0; m < activeLocalMasks.length; m++) {
    const entry = activeLocalMasks[m];
    if (!entry.split.hasPostDisplay) continue;
    applyResolvedDevelopStages({
      rgba,
      width: outW,
      height: outH,
      resolved: entry.split.postResolved,
      // Use unquantized floatSrgb directly when Global didn't mutate post-linear pixels!
      floatRgbInput: !globalSplit.hasPostDisplay && m === 0 ? floatSrgb : null,
      pixelScale: safeScale,
      seed: (seed + (entry.spec.seedOffset ?? (m + 1) * 997)) >>> 0,
      maskAlpha: entry.spec.maskAlpha ?? null,
      maskOpacity: entry.spec.opacity,
      maskInverted: Boolean(entry.spec.inverted),
    });
  }

  return rgba;
}

/**
 * Fast 1:1 neutral render of a `Float16` linear RGB Smart Preview into an 8-bit `RGBA` buffer
 * (applying `toneHint.exposure`, `toneHint.curve`, and exact sRGB OETF), used to create `neutralBlob`
 * for `asset.image` (thumbnails, histogram, Auto Enhance, crop backdrop, magic wand).
 */
export function renderNeutralLinearRawToRgba8(params: {
  f16Rgb: Uint16Array;
  width: number;
  height: number;
  toneHint?: RawToneHint | null;
}): Uint8ClampedArray {
  const w = Math.max(1, Math.floor(params.width));
  const h = Math.max(1, Math.floor(params.height));
  return developLinearRawRoiToRgba8({
    f16Rgb: params.f16Rgb,
    linearWidth: w,
    linearHeight: h,
    docWidth: w,
    docHeight: h,
    toneHint: params.toneHint ?? null,
    offsetX: 0,
    offsetY: 0,
    scale: 1,
    targetW: w,
    targetH: h,
    develop: null,
  });
}
