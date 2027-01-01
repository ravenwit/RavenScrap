import {
  HSL_BAND_IDS,
  normalizeColorAdjustments,
  type ColorAdjustments,
  type ColorGradingSettings,
  type HslBandId,
  type HslMixerSettings,
} from '@core/document/types';
import { hash1D } from '@core/prng/noise';
import { bakeCurveLuts, isNeutralCurves } from './curves';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0;
}

export function isNeutralHslMixer(hsl?: HslMixerSettings): boolean {
  if (!hsl) return true;
  for (const band of HSL_BAND_IDS) {
    const b = hsl[band];
    if (!b) continue;
    if (
      Math.abs(b.hue) >= 0.5 ||
      Math.abs(b.saturation) >= 0.5 ||
      Math.abs(b.luminance) >= 0.5
    ) {
      return false;
    }
  }
  return true;
}

export function isNeutralColorGrading(grading?: ColorGradingSettings): boolean {
  if (!grading) return true;
  return (
    grading.shadows.saturation < 0.5 &&
    Math.abs(grading.shadows.luminance) < 0.5 &&
    grading.midtones.saturation < 0.5 &&
    Math.abs(grading.midtones.luminance) < 0.5 &&
    grading.highlights.saturation < 0.5 &&
    Math.abs(grading.highlights.luminance) < 0.5
  );
}

export function isNeutralDevelopSettings(raw?: Partial<ColorAdjustments> | null): boolean {
  if (!raw) return true;
  const c = normalizeColorAdjustments(raw);
  return (
    c.preset === 'none' &&
    Math.abs(c.temperature) < 0.5 &&
    Math.abs(c.tint) < 0.5 &&
    Math.abs(c.exposure) < 0.01 &&
    Math.abs(c.brightness) < 0.5 &&
    Math.abs(c.contrast) < 0.5 &&
    Math.abs(c.highlights) < 0.5 &&
    Math.abs(c.shadows) < 0.5 &&
    Math.abs(c.whites) < 0.5 &&
    Math.abs(c.blacks) < 0.5 &&
    Math.abs(c.vibrance) < 0.5 &&
    Math.abs(c.saturation) < 0.5 &&
    isNeutralCurves(c.curves) &&
    isNeutralHslMixer(c.hsl) &&
    isNeutralColorGrading(c.grading) &&
    Math.abs(c.details.texture) < 0.5 &&
    Math.abs(c.details.clarity) < 0.5 &&
    c.details.sharpening < 0.5 &&
    Math.abs(c.details.dehaze) < 0.5 &&
    c.details.grain.amount < 0.5
  );
}

export interface ResolvedPresetDevelopSettings {
  settings: ColorAdjustments;
  sepiaAmount: number;
  forceGrayscale: boolean;
}

/**
 * Applies creative preset baseline on top of user's explicit sliders.
 */
export function resolvePresetEffectiveSettings(
  raw: ColorAdjustments
): ResolvedPresetDevelopSettings {
  const s = normalizeColorAdjustments(raw);
  let sepiaAmount = 0;
  let forceGrayscale = false;

  switch (s.preset) {
    case 'bw':
      forceGrayscale = true;
      s.contrast += 14;
      break;
    case 'sepia':
      s.temperature += 18;
      s.contrast += 6;
      s.saturation -= 25;
      sepiaAmount = 0.72;
      break;
    case 'vintage':
      s.temperature += 14;
      s.contrast -= 8;
      s.blacks += 18;
      s.saturation -= 24;
      sepiaAmount = 0.26;
      break;
    case 'high-contrast':
      s.contrast += 36;
      s.details.clarity += 22;
      s.vibrance += 18;
      break;
    case 'matte-cinema':
      s.blacks += 24;
      s.highlights -= 18;
      s.contrast += 12;
      s.vibrance -= 10;
      break;
    case 'teal-amber':
      s.grading = {
        ...s.grading,
        shadows: { hue: 196, saturation: Math.min(100, s.grading.shadows.saturation + 28), luminance: s.grading.shadows.luminance - 4 },
        highlights: { hue: 36, saturation: Math.min(100, s.grading.highlights.saturation + 26), luminance: s.grading.highlights.luminance + 4 },
      };
      s.contrast += 10;
      break;
    case 'none':
    default:
      break;
  }

  return { settings: s, sepiaAmount, forceGrayscale };
}

/**
 * Checks whether all post-linear display & spatial stages (Shadows, Whites, Blacks, Contrast,
 * Curves, 8-Band HSL, 3-Way Color Grading, Vibrance/Saturation, Grayscale/Sepia, Dehaze,
 * Texture/Clarity/Sharpening, Film Grain) are neutral.
 */
export function isNeutralPostLinearDisplaySettings(
  resolved: ResolvedPresetDevelopSettings
): boolean {
  const c = resolved.settings;
  return (
    !resolved.forceGrayscale &&
    resolved.sepiaAmount < 1e-4 &&
    Math.abs(c.contrast) < 0.5 &&
    Math.abs(c.shadows) < 0.5 &&
    Math.abs(c.whites) < 0.5 &&
    Math.abs(c.blacks) < 0.5 &&
    Math.abs(c.vibrance) < 0.5 &&
    Math.abs(c.saturation) < 0.5 &&
    isNeutralCurves(c.curves) &&
    isNeutralHslMixer(c.hsl) &&
    isNeutralColorGrading(c.grading) &&
    Math.abs(c.details.texture) < 0.5 &&
    Math.abs(c.details.clarity) < 0.5 &&
    c.details.sharpening < 0.5 &&
    Math.abs(c.details.dehaze) < 0.5 &&
    c.details.grain.amount < 0.5
  );
}

// 8-band hue centers in degrees [0..360)
const BAND_CENTERS: { id: HslBandId; deg: number }[] = [
  { id: 'red', deg: 0 },
  { id: 'orange', deg: 30 },
  { id: 'yellow', deg: 60 },
  { id: 'green', deg: 120 },
  { id: 'aqua', deg: 180 },
  { id: 'blue', deg: 240 },
  { id: 'purple', deg: 280 },
  { id: 'magenta', deg: 325 },
];

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-6) return [0, 0, l];

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }
  return [h, s, l];
}

function hue2rgb(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  if (s <= 1e-6) return [l, l, l];
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

/**
 * Evaluates smooth C^1 cosine-interpolated [dHueDeg, dSat, dLum] for hue H in [0..360).
 * Forms an exact partition of unity across all 8 bands so uniform slider boosts never ripple.
 */
function sampleHslMixer(
  hDeg: number,
  hsl: HslMixerSettings
): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  let idxA = BAND_CENTERS.length - 1;
  let idxB = 0;
  let span = 360 - BAND_CENTERS[idxA].deg + BAND_CENTERS[0].deg;
  let offset = h >= BAND_CENTERS[idxA].deg ? h - BAND_CENTERS[idxA].deg : h + (360 - BAND_CENTERS[idxA].deg);

  for (let i = 0; i < BAND_CENTERS.length - 1; i++) {
    const c0 = BAND_CENTERS[i].deg;
    const c1 = BAND_CENTERS[i + 1].deg;
    if (h >= c0 && h < c1) {
      idxA = i;
      idxB = i + 1;
      span = c1 - c0;
      offset = h - c0;
      break;
    }
  }

  const t = span > 0 ? offset / span : 0;
  const wB = 0.5 * (1 - Math.cos(Math.PI * t));
  const wA = 1 - wB;

  const bandA = hsl[BAND_CENTERS[idxA].id];
  const bandB = hsl[BAND_CENTERS[idxB].id];

  // Max hue shift +-32 deg, sat/lum normalized [-1..1]
  const dHue = (bandA.hue * wA + bandB.hue * wB) * 0.32;
  const dSat = (bandA.saturation * wA + bandB.saturation * wB) * 0.01;
  const dLum = (bandA.luminance * wA + bandB.luminance * wB) * 0.01;

  return [dHue, dSat, dLum];
}

/**
 * Fast O(1)-per-pixel running-sum separable box blur on a single Float32 channel.
 */
export function boxBlurFloat32(
  src: Float32Array,
  width: number,
  height: number,
  radius: number
): Float32Array {
  const r = Math.max(1, Math.min(Math.floor(Math.min(width, height) / 2) - 1, Math.round(radius)));
  if (r < 1 || width < 3 || height < 3) {
    return src.slice();
  }

  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);
  const diam = r * 2 + 1;
  const invDiam = 1 / diam;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    let sum = src[rowOffset] * (r + 1);
    for (let x = 1; x <= r; x++) {
      sum += src[rowOffset + Math.min(width - 1, x)];
    }
    for (let x = 0; x < width; x++) {
      tmp[rowOffset + x] = sum * invDiam;
      const leftIdx = Math.max(0, x - r);
      const rightIdx = Math.min(width - 1, x + r + 1);
      sum += src[rowOffset + rightIdx] - src[rowOffset + leftIdx];
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = tmp[x] * (r + 1);
    for (let y = 1; y <= r; y++) {
      sum += tmp[Math.min(height - 1, y) * width + x];
    }
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum * invDiam;
      const topIdx = Math.max(0, y - r);
      const botIdx = Math.min(height - 1, y + r + 1);
      sum += tmp[botIdx * width + x] - tmp[topIdx * width + x];
    }
  }

  return dst;
}

function wheelTintRgb(hueDeg: number, sat0to100: number): [number, number, number] {
  if (sat0to100 < 0.5) return [0, 0, 0];
  const [tr, tg, tb] = hslToRgb(hueDeg, 1, 0.5);
  // Zero-mean chromatic offset around neutral 0.5
  const strength = (sat0to100 / 100) * 0.28;
  return [(tr - 0.5) * strength, (tg - 0.5) * strength, (tb - 0.5) * strength];
}

function sampleCurveLutFloat(lut: Uint8Array, val01: number): number {
  const scaled = clamp01(val01) * 255;
  const i0 = scaled >= 255 ? 255 : scaled | 0;
  const frac = scaled - i0;
  if (frac <= 1e-6 || i0 >= 255) {
    return lut[i0] / 255;
  }
  return (lut[i0] + (lut[i0 + 1] - lut[i0]) * frac) / 255;
}

/**
 * Shared Develop execution engine for both 8-bit `RGBA` buffers and 16-bit scene-linear RAW
 * post-tone-mapped `Float32Array` RGB buffers (`floatRgbInput` of length `width * height * 3` in `[0..1]`).
 * When `floatRgbInput` is supplied, deep shadow lifts, Dehaze, Tone Curves, HSL, and 3-Way Color Grading
 * evaluate directly on unquantized 32-bit floats before writing `rgba`.
 */
export function applyResolvedDevelopStages(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  resolved: ResolvedPresetDevelopSettings;
  floatRgbInput?: Float32Array | null;
  pixelScale?: number;
  seed?: number;
  maskAlpha?: Uint8Array | null;
  maskOpacity?: number;
  maskInverted?: boolean;
}): void {
  const {
    rgba,
    width,
    height,
    resolved,
    floatRgbInput = null,
    pixelScale = 1,
    seed = 1337,
    maskAlpha = null,
    maskOpacity = 1,
    maskInverted = false,
  } = params;

  if (width <= 0 || height <= 0 || maskOpacity <= 0.002) return;

  const { settings: dev, sepiaAmount, forceGrayscale } = resolved;
  const numPixels = width * height;
  // Snapshot original pixels if we are blending through a partial/local brush mask
  const baseCopy = maskAlpha || maskOpacity < 0.999 ? new Uint8ClampedArray(rgba) : null;

  // 1. Precompute spatial maps if Dehaze, Texture, Clarity, or Sharpening are active
  const hasDehaze = Math.abs(dev.details.dehaze) >= 0.5;
  const hasTexture = Math.abs(dev.details.texture) >= 0.5;
  const hasClarity = Math.abs(dev.details.clarity) >= 0.5;
  const hasSharpen = dev.details.sharpening >= 0.5;
  const hasSpatial = hasDehaze || hasTexture || hasClarity || hasSharpen;

  let darkChannelSmooth: Float32Array | null = null;
  if (hasDehaze) {
    const minRgb = new Float32Array(numPixels);
    if (floatRgbInput) {
      for (let p = 0, j = 0; p < numPixels; p++, j += 3) {
        minRgb[p] = Math.min(floatRgbInput[j], floatRgbInput[j + 1], floatRgbInput[j + 2]);
      }
    } else {
      for (let p = 0, i = 0; p < numPixels; p++, i += 4) {
        minRgb[p] = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) / 255;
      }
    }
    const rDehaze = Math.max(2, Math.round(10 * Math.max(0.35, pixelScale)));
    darkChannelSmooth = boxBlurFloat32(minRgb, width, height, rDehaze);
  }

  // Precompute WB & Basic Tone scalars
  const temp = dev.temperature / 100;
  const tint = dev.tint / 100;
  const wbR = 1 + 0.30 * temp + 0.10 * tint;
  const wbG = 1 - 0.15 * tint;
  const wbB = 1 - 0.30 * temp + 0.10 * tint;

  const hasLinearExposure = Math.abs(dev.exposure) >= 1e-4 || Math.abs(dev.brightness) >= 1e-4;
  const expGain = hasLinearExposure ? Math.pow(2, dev.exposure + dev.brightness / 100) : 1;
  const contrastAmt = dev.contrast / 100;
  const hiAmt = dev.highlights / 100;
  const shAmt = dev.shadows / 100;
  const whAmt = dev.whites / 100;
  const bkAmt = dev.blacks / 100;
  const vibAmt = dev.vibrance / 100;
  const satAmt = dev.saturation / 100;
  const dehazeAmt = dev.details.dehaze / 100;

  const hasCurves = !isNeutralCurves(dev.curves);
  const curveLuts = hasCurves ? bakeCurveLuts(dev.curves) : null;
  const hasHsl = !isNeutralHslMixer(dev.hsl);
  const hasGrading = !isNeutralColorGrading(dev.grading);

  const shTint = hasGrading ? wheelTintRgb(dev.grading.shadows.hue, dev.grading.shadows.saturation) : [0, 0, 0];
  const midTint = hasGrading ? wheelTintRgb(dev.grading.midtones.hue, dev.grading.midtones.saturation) : [0, 0, 0];
  const hiTint = hasGrading ? wheelTintRgb(dev.grading.highlights.hue, dev.grading.highlights.saturation) : [0, 0, 0];
  const gradePivot = 0.5 - 0.32 * (dev.grading.balance / 100);
  const gradeBlend = 0.5 + 0.8 * (dev.grading.blending / 100);

  // 2. Per-pixel point + dehaze loop
  for (let p = 0, i = 0, j = 0; p < numPixels; p++, i += 4, j += 3) {
    const alpha = rgba[i + 3];
    if (alpha === 0) continue;

    // Early skip if masked out completely
    if (maskAlpha) {
      const rawM = maskInverted ? 255 - maskAlpha[p] : maskAlpha[p];
      if (rawM === 0) continue;
    }

    let r = (floatRgbInput ? floatRgbInput[j] : rgba[i] / 255) * wbR;
    let g = (floatRgbInput ? floatRgbInput[j + 1] : rgba[i + 1] / 255) * wbG;
    let b = (floatRgbInput ? floatRgbInput[j + 2] : rgba[i + 2] / 255) * wbB;

    // Atmospheric Dehaze / Mist prior
    if (darkChannelSmooth) {
      const d = darkChannelSmooth[p];
      const atm = 0.92;
      const trans = Math.max(0.18, Math.min(1.85, 1 - 0.82 * dehazeAmt * d));
      r = (r - atm * (1 - trans)) / trans;
      g = (g - atm * (1 - trans)) / trans;
      b = (b - atm * (1 - trans)) / trans;
    }

    // Exposure
    if (hasLinearExposure) {
      r *= expGain;
      g *= expGain;
      b *= expGain;
    }

    // Soft highlight roll-off above 1.0 before tone recovery
    if (r > 1) r = 1 + Math.tanh(r - 1) * 0.15;
    if (g > 1) g = 1 + Math.tanh(g - 1) * 0.15;
    if (b > 1) b = 1 + Math.tanh(b - 1) * 0.15;
    r = clamp01(r);
    g = clamp01(g);
    b = clamp01(b);

    // Luminance-preserving Highlights / Shadows / Whites / Blacks / Contrast
    if (shAmt !== 0 || hiAmt !== 0 || bkAmt !== 0 || whAmt !== 0 || contrastAmt !== 0) {
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      let nextLum = lum;

      if (shAmt !== 0) {
        const wSh = Math.pow(1 - nextLum, 1.8) * (0.35 + 0.65 * Math.sin(Math.PI * Math.pow(nextLum, 0.6)));
        nextLum += shAmt * 0.36 * wSh;
      }
      if (hiAmt !== 0) {
        const wHi = Math.pow(nextLum, 1.8) * (0.35 + 0.65 * Math.sin(Math.PI * Math.pow(1 - nextLum, 0.6)));
        nextLum += hiAmt * 0.36 * wHi;
      }
      if (bkAmt !== 0) {
        nextLum += bkAmt * 0.22 * Math.pow(1 - clamp01(nextLum), 2.8);
      }
      if (whAmt !== 0) {
        nextLum += whAmt * 0.22 * Math.pow(clamp01(nextLum), 2.8);
      }
      if (contrastAmt !== 0) {
        const centered = clamp01(nextLum) - 0.5;
        nextLum = 0.5 + centered * (1 + contrastAmt * 0.85 * (1 - 1.2 * centered * centered));
      }

      nextLum = clamp01(nextLum);
      if (lum > 1e-4) {
        const ratio = nextLum / lum;
        // Blend toward pure ratio with soft highlight desaturation safety
        r = clamp01(r * ratio + (nextLum - r * ratio) * (nextLum > 0.92 ? (nextLum - 0.92) * 4 : 0));
        g = clamp01(g * ratio + (nextLum - g * ratio) * (nextLum > 0.92 ? (nextLum - 0.92) * 4 : 0));
        b = clamp01(b * ratio + (nextLum - b * ratio) * (nextLum > 0.92 ? (nextLum - 0.92) * 4 : 0));
      } else {
        r = nextLum;
        g = nextLum;
        b = nextLum;
      }
    }

    // Tone Curves (Master + R/G/B Point & Parametric LUT, sub-LSB float interpolated for RAW)
    if (curveLuts) {
      if (floatRgbInput) {
        r = sampleCurveLutFloat(curveLuts.combinedR, r);
        g = sampleCurveLutFloat(curveLuts.combinedG, g);
        b = sampleCurveLutFloat(curveLuts.combinedB, b);
      } else {
        r = curveLuts.combinedR[clampByte(r * 255)] / 255;
        g = curveLuts.combinedG[clampByte(g * 255)] / 255;
        b = curveLuts.combinedB[clampByte(b * 255)] / 255;
      }
    }

    // 8-Band HSL Color Mixer
    if (hasHsl) {
      const [hDeg, sVal, lVal] = rgbToHsl(r, g, b);
      if (sVal > 0.015) {
        const [dHue, dSat, dLum] = sampleHslMixer(hDeg, dev.hsl);
        const newS = clamp01(sVal * (1 + dSat) + (dSat > 0 ? dSat * 0.15 * (1 - sVal) : 0));
        const newL = clamp01(lVal + dLum * 0.34 * sVal * (1 - Math.abs(2 * lVal - 1) * 0.65));
        [r, g, b] = hslToRgb(hDeg + dHue, newS, newL);
      }
    }

    // 3-Way Color Grading (Shadows / Midtones / Highlights)
    if (hasGrading) {
      const lCur = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const wShadow = Math.pow(clamp01(1 - lCur / Math.max(0.12, gradePivot * 1.5)), gradeBlend);
      const wHigh = Math.pow(
        clamp01((lCur - gradePivot * 0.5) / Math.max(0.12, 1 - gradePivot * 0.5)),
        gradeBlend
      );
      const wMid = Math.max(0, 1 - Math.abs(lCur - gradePivot) * 2.1);
      // Toe/shoulder protection so pure 0 stays black and pure 1 doesn't clip weirdly
      const chromaEnvelope = 0.25 + 0.75 * Math.sin(Math.PI * clamp01(lCur));

      r += (shTint[0] * wShadow + midTint[0] * wMid + hiTint[0] * wHigh) * chromaEnvelope;
      g += (shTint[1] * wShadow + midTint[1] * wMid + hiTint[1] * wHigh) * chromaEnvelope;
      b += (shTint[2] * wShadow + midTint[2] * wMid + hiTint[2] * wHigh) * chromaEnvelope;

      const dZoneLum =
        (dev.grading.shadows.luminance * wShadow +
          dev.grading.midtones.luminance * wMid +
          dev.grading.highlights.luminance * wHigh) *
        0.0022;
      r = clamp01(r + dZoneLum);
      g = clamp01(g + dZoneLum);
      b = clamp01(b + dZoneLum);
    }

    // Vibrance, Saturation, Grayscale & Sepia
    if (forceGrayscale) {
      const gl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = gl;
      g = gl;
      b = gl;
    } else if (vibAmt !== 0 || satAmt !== 0) {
      const gl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const chroma = maxC - minC;
      // Skin-tone protection around warm orange-red (r > g > b)
      const isWarmSkin = r > g && g > b ? 0.42 : 0;
      const vibFactor = vibAmt * (1 - chroma) * (1 - isWarmSkin);
      const totalSat = Math.max(0, 1 + satAmt + vibFactor);
      r = clamp01(gl + (r - gl) * totalSat);
      g = clamp01(gl + (g - gl) * totalSat);
      b = clamp01(gl + (b - gl) * totalSat);
    }

    if (sepiaAmount > 0) {
      const sr = r * 0.393 + g * 0.769 + b * 0.189;
      const sg = r * 0.349 + g * 0.686 + b * 0.168;
      const sb = r * 0.272 + g * 0.534 + b * 0.131;
      r = clamp01(r + (sr - r) * sepiaAmount);
      g = clamp01(g + (sg - g) * sepiaAmount);
      b = clamp01(b + (sb - b) * sepiaAmount);
    }

    rgba[i] = clampByte(r * 255);
    rgba[i + 1] = clampByte(g * 255);
    rgba[i + 2] = clampByte(b * 255);
  }

  // 3. Multi-Scale Spatial Frequency Separation: Sharpening (Details), Texture, and Clarity
  if (hasTexture || hasClarity || hasSharpen) {
    const lumField = new Float32Array(numPixels);
    for (let p = 0, i = 0; p < numPixels; p++, i += 4) {
      lumField[p] = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    }

    const rFine = Math.max(1, Math.round(1.4 * Math.max(0.5, pixelScale)));
    const rMid = Math.max(2, Math.round(4.5 * Math.max(0.5, pixelScale)));
    const rBroad = Math.max(5, Math.round(14 * Math.max(0.4, pixelScale)));

    const blurFine = hasSharpen || hasTexture ? boxBlurFloat32(lumField, width, height, rFine) : lumField;
    const blurMid = hasTexture || hasClarity ? boxBlurFloat32(blurFine, width, height, rMid) : blurFine;
    const blurBroad = hasClarity ? boxBlurFloat32(blurMid, width, height, rBroad) : blurMid;

    const kSharp = (dev.details.sharpening / 100) * 1.35;
    const kTex = (dev.details.texture / 100) * 0.95;
    const kClar = (dev.details.clarity / 100) * 0.85;

    for (let p = 0, i = 0; p < numPixels; p++, i += 4) {
      if (rgba[i + 3] === 0) continue;
      const l = lumField[p];
      const dFine = l - blurFine[p];
      const dTex = blurFine[p] - blurMid[p];
      const midtoneMask = 0.25 + 3.0 * l * (1 - l);
      const dClar = (blurMid[p] - blurBroad[p]) * midtoneMask;

      const nextL = clamp01(l + kSharp * dFine + kTex * dTex + kClar * dClar);
      const gain = l > 0.004 ? nextL / l : 1;
      rgba[i] = clampByte(rgba[i] * gain);
      rgba[i + 1] = clampByte(rgba[i + 1] * gain);
      rgba[i + 2] = clampByte(rgba[i + 2] * gain);
    }
  }

  // 4. Silver-Halide Film Grain (Amount, Size, Roughness)
  if (dev.details.grain.amount >= 0.5) {
    const amount = (dev.details.grain.amount / 100) * 62;
    const grainCell = Math.max(0.85, (dev.details.grain.size / 35) * Math.max(0.55, pixelScale));
    const roughness = dev.details.grain.roughness / 100;

    for (let y = 0; y < height; y++) {
      const gy = y / grainCell;
      const yi = Math.floor(gy);
      const yf = gy - yi;
      const rowOffset = y * width;

      for (let x = 0; x < width; x++) {
        const p = rowOffset + x;
        const i = p * 4;
        if (rgba[i + 3] === 0) continue;

        const gx = x / grainCell;
        const xi = Math.floor(gx);
        const xf = gx - xi;

        // Bilinear coarse grain + fine octave roughness
        const n00 = hash1D(seed, xi + yi * 4999);
        const n10 = hash1D(seed, xi + 1 + yi * 4999);
        const n01 = hash1D(seed, xi + (yi + 1) * 4999);
        const n11 = hash1D(seed, xi + 1 + (yi + 1) * 4999);
        const nx0 = n00 + (n10 - n00) * xf;
        const nx1 = n01 + (n11 - n01) * xf;
        const coarse = nx0 + (nx1 - nx0) * yf;
        const fine = hash1D((seed + 7919) >>> 0, x + y * 8191);
        const noise = coarse * (1 - roughness * 0.55) + fine * (roughness * 0.55);

        const lum = (rgba[i] * 0.2126 + rgba[i + 1] * 0.7152 + rgba[i + 2] * 0.0722) / 255;
        const emulsionWeight = 0.28 + 2.5 * lum * (1 - lum);
        const delta = noise * amount * emulsionWeight;

        rgba[i] = clampByte(rgba[i] + delta);
        rgba[i + 1] = clampByte(rgba[i + 1] + delta);
        rgba[i + 2] = clampByte(rgba[i + 2] + delta);
      }
    }
  }

  // 5. Masked Alpha Blend (when evaluating a local AdjustmentMaskLayer or <100% mask opacity)
  if (baseCopy) {
    for (let p = 0, i = 0; p < numPixels; p++, i += 4) {
      const mVal = maskAlpha
        ? (maskInverted ? 255 - maskAlpha[p] : maskAlpha[p]) / 255
        : 1;
      const w = mVal * maskOpacity;
      if (w >= 0.999) continue;
      if (w <= 0.001) {
        rgba[i] = baseCopy[i];
        rgba[i + 1] = baseCopy[i + 1];
        rgba[i + 2] = baseCopy[i + 2];
        continue;
      }
      rgba[i] = clampByte(baseCopy[i] + (rgba[i] - baseCopy[i]) * w);
      rgba[i + 1] = clampByte(baseCopy[i + 1] + (rgba[i + 1] - baseCopy[i + 1]) * w);
      rgba[i + 2] = clampByte(baseCopy[i + 2] + (rgba[i + 2] - baseCopy[i + 2]) * w);
    }
  }

  void hasSpatial;
}

/**
 * Processes an RGBA Uint8ClampedArray in-place (or blended through an optional 8-bit `maskAlpha` buffer
 * with `maskOpacity` in [0..1]) using the full Lightroom-grade Develop pipeline.
 */
export function processDevelopBuffer(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  develop: Partial<ColorAdjustments>;
  /** Scale ratio of this bitmap relative to source pixels (so blur/grain radii scale consistently at preview & 4K!). */
  pixelScale?: number;
  seed?: number;
  /** Optional 1-byte-per-pixel mask alpha [0..255] matching width*height. */
  maskAlpha?: Uint8Array | null;
  maskOpacity?: number;
  maskInverted?: boolean;
}): void {
  const {
    rgba,
    width,
    height,
    develop: rawDevelop,
    pixelScale = 1,
    seed = 1337,
    maskAlpha = null,
    maskOpacity = 1,
    maskInverted = false,
  } = params;

  if (width <= 0 || height <= 0 || maskOpacity <= 0.002) return;
  if (isNeutralDevelopSettings(rawDevelop)) return;

  const resolved = resolvePresetEffectiveSettings(normalizeColorAdjustments(rawDevelop));
  applyResolvedDevelopStages({
    rgba,
    width,
    height,
    resolved,
    pixelScale,
    seed,
    maskAlpha,
    maskOpacity,
    maskInverted,
  });
}

export interface AutoEnhanceTonePatch {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  vibrance: number;
}

/**
 * Computes balanced, non-destructive 1-click Auto Enhance tone adjustments from an RGBA buffer
 * using luminance percentiles (2%, 15%, 50%, 98%) and mean saturation.
 */
export function computeAutoEnhanceAdjustments(
  rgba: Uint8ClampedArray
): AutoEnhanceTonePatch {
  const hist = new Uint32Array(256);
  let opaqueCount = 0;
  let satSum = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] <= 16) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const lum = Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
    hist[lum]++;
    opaqueCount++;

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    satSum += maxC > 0 ? (maxC - minC) / maxC : 0;
  }

  if (opaqueCount === 0) {
    return {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      whites: 0,
      blacks: 0,
      vibrance: 0,
    };
  }

  const percentile = (q: number): number => {
    const target = Math.max(1, Math.round(opaqueCount * q));
    let acc = 0;
    for (let bin = 0; bin < 256; bin++) {
      acc += hist[bin];
      if (acc >= target) return bin / 255;
    }
    return 1;
  };

  const p2 = percentile(0.02);
  const p15 = percentile(0.15);
  const p50 = percentile(0.5);
  const p98 = percentile(0.98);
  const meanSat = satSum / opaqueCount;

  const rawEv = Math.log2(0.48 / Math.max(0.08, p50)) * 0.45;
  const clampedEv = Math.max(-0.85, Math.min(0.85, rawEv));
  const exposure = Math.round(clampedEv * 20) / 20;

  const dynamicRange = Math.max(0, p98 - p2);
  const contrast =
    dynamicRange < 0.78
      ? Math.round(Math.max(4, Math.min(26, (0.82 - dynamicRange) * 45)))
      : 0;

  const highlights =
    p98 > 0.89 ? -Math.round(Math.max(0, Math.min(28, (p98 - 0.88) * 180))) : 0;
  const shadows =
    p15 < 0.16 ? Math.round(Math.max(0, Math.min(28, (0.18 - p15) * 160))) : 0;
  const whites =
    p98 < 0.88 ? Math.round(Math.max(0, Math.min(24, (0.92 - p98) * 70))) : 0;
  const blacks =
    p2 > 0.08 ? -Math.round(Math.max(0, Math.min(22, (p2 - 0.05) * 70))) : 0;
  const vibrance =
    meanSat < 0.42 ? Math.round(Math.max(4, Math.min(22, (0.45 - meanSat) * 55))) : 0;

  return {
    exposure: Math.abs(exposure) < 0.04 ? 0 : exposure,
    contrast,
    highlights,
    shadows,
    whites,
    blacks,
    vibrance,
  };
}

