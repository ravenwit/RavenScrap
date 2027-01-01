/**
 * IEEE 754 Half-Precision (`Float16`) lookup tables, round-to-nearest-even encoder,
 * EXIF orientation (1..8) transforms, and scene-linear box-filter area downsampler.
 *
 * Memory invariant:
 * - `F16_TO_F32` allocates 65,536 * 4 B = 256 KiB once globally.
 * - Each `Float16` RGB pixel uses 3 * 2 B = 6 B/px while preserving [-65504, +65504]
 *   with 1,024 steps per EV stop (+16 EV highlight headroom above 1.0).
 */

export const MAX_FLOAT16_FINITE = 65504;

/** Global 65,536-entry (`256 KiB`) bit-exact IEEE 754 binary16 -> binary32 lookup table. */
export const F16_TO_F32: Float32Array = (() => {
  const lut = new Float32Array(65536);
  const TWO_POW_MINUS_24 = Math.pow(2, -24);

  for (let h = 0; h < 65536; h++) {
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >>> 10) & 0x1f;
    const mant = h & 0x03ff;

    if (exp === 0) {
      lut[h] = mant === 0 ? (sign < 0 ? -0 : 0) : sign * mant * TWO_POW_MINUS_24;
    } else if (exp === 31) {
      lut[h] = mant === 0 ? sign * Infinity : NaN;
    } else {
      lut[h] = sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
    }
  }
  return lut;
})();

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

export function float16ToFloat32(bits: number): number {
  return F16_TO_F32[bits & 0xffff];
}

/**
 * Encodes a JS number into IEEE 754 binary16 (`uint16` bits) using round-to-nearest-even,
 * saturating finite values beyond +-65504 to `0x7bff`/`0xfbff` so extreme highlights never turn into `Infinity`.
 */
export function float32ToFloat16(val: number): number {
  f32Scratch[0] = val;
  const bits = u32Scratch[0];

  const sign = (bits >>> 16) & 0x8000;
  const exp32 = (bits >>> 23) & 0xff;
  const mant32 = bits & 0x7fffff;

  if (exp32 === 0xff) {
    // Preserve explicit +-Infinity and NaN
    return mant32 !== 0 ? sign | 0x7e00 : sign | 0x7c00;
  }

  const exp = exp32 - 112; // -127 + 15
  if (exp >= 31) {
    return sign | 0x7bff;
  }

  if (exp <= 0) {
    if (exp < -10) {
      return sign;
    }
    const sig = mant32 | 0x800000;
    const shift = 14 - exp;
    const half = 1 << (shift - 1);
    const rem = sig & ((1 << shift) - 1);
    const base = sig >>> shift;
    const round = rem > half || (rem === half && (base & 1) === 1) ? 1 : 0;
    return sign | (base + round);
  }

  const baseMant = mant32 >>> 13;
  const rem = mant32 & 0x1fff;
  const round = rem > 0x1000 || (rem === 0x1000 && (baseMant & 1) === 1) ? 1 : 0;
  const combined = (exp << 10) + baseMant + round;
  if (combined >= 0x7c00) {
    return sign | 0x7bff;
  }
  return sign | combined;
}

export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export function normalizeExifOrientation(orientation?: number | null): ExifOrientation {
  const n = Math.round(Number(orientation ?? 1));
  if (n >= 1 && n <= 8) return n as ExifOrientation;
  return 1;
}

export function isTransposedOrientation(orientation?: number | null): boolean {
  const o = normalizeExifOrientation(orientation);
  return o >= 5 && o <= 8;
}

export function getOrientedDimensions(
  width: number,
  height: number,
  orientation?: number | null
): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return isTransposedOrientation(orientation)
    ? { width: h, height: w }
    : { width: w, height: h };
}

/**
 * Maps an upright pixel `(ux, uy)` in `[0..uprightW-1] x [0..uprightH-1]` back to its raw
 * sensor linear pixel index `sy * srcW + sx` for EXIF orientations 1..8.
 */
export function mapUprightToSensorPixelIndex(
  ux: number,
  uy: number,
  srcW: number,
  srcH: number,
  orientation: ExifOrientation
): number {
  switch (orientation) {
    case 1:
      return uy * srcW + ux;
    case 2:
      return uy * srcW + (srcW - 1 - ux);
    case 3:
      return (srcH - 1 - uy) * srcW + (srcW - 1 - ux);
    case 4:
      return (srcH - 1 - uy) * srcW + ux;
    case 5:
      // Transpose: uprightW = srcH, uprightH = srcW
      return ux * srcW + uy;
    case 6:
      // 90 deg CW: uprightW = srcH, uprightH = srcW
      return (srcH - 1 - ux) * srcW + uy;
    case 7:
      // Transverse (anti-transpose): uprightW = srcH, uprightH = srcW
      return (srcH - 1 - ux) * srcW + (srcW - 1 - uy);
    case 8:
      // 270 deg CW (90 deg CCW): uprightW = srcH, uprightH = srcW
      return ux * srcW + (srcW - 1 - uy);
  }
}

export interface OrientAndResizeF16Result {
  width: number;
  height: number;
  uprightFullWidth: number;
  uprightFullHeight: number;
  data: Uint16Array;
}

/**
 * Sanitizes raw binary16 bits into non-negative finite `[0.0 .. +65504.0]` (`0x0000 .. 0x7bff`):
 * - `0x0000 .. 0x7bff` -> finite `>= 0`, preserved bit-identically
 * - `0x7c00` (`+Infinity`) -> clamped to `0x7bff` (`+65504.0`)
 * - `0x7c01 .. 0xffff` (`NaN`, `-0.0`, negative values, `-Infinity`) -> clamped to `0x0000` (`0.0`)
 */
function sanitizeNonNegativeFiniteF16Bits(h: number): number {
  const bits = h & 0xffff;
  return bits <= 0x7bff ? bits : bits === 0x7c00 ? 0x7bff : 0;
}

function clampNonNegativeFiniteF32(v: number): number {
  return v > 0 ? (v <= MAX_FLOAT16_FINITE ? v : MAX_FLOAT16_FINITE) : 0;
}

/**
 * Applies EXIF orientation `1..8` and fractional-area box downsampling in scene-linear light
 * to produce an upright `Uint16Array` `Float16` RGB buffer (`width * height * 3`).
 */
export function orientAndResizeLinearF16Rgb(params: {
  src: Uint16Array | Float32Array;
  srcWidth: number;
  srcHeight: number;
  orientation?: number | null;
  maxSide?: number;
  /** When true, always returns a standalone Uint16Array even when orientation === 1 and no resize occurs. */
  forceCopy?: boolean;
}): OrientAndResizeF16Result {
  const { src, forceCopy = false } = params;
  const srcW = Math.max(1, Math.floor(params.srcWidth));
  const srcH = Math.max(1, Math.floor(params.srcHeight));
  const orient = normalizeExifOrientation(params.orientation);
  const isF32 = src instanceof Float32Array;

  const { width: uprightW, height: uprightH } = getOrientedDimensions(srcW, srcH, orient);
  const maxSide =
    params.maxSide !== undefined && params.maxSide > 0
      ? Math.max(1, Math.floor(params.maxSide))
      : Math.max(uprightW, uprightH);

  const scale = Math.min(1, maxSide / Math.max(1, uprightW, uprightH));
  const dstW = Math.max(1, Math.round(uprightW * scale));
  const dstH = Math.max(1, Math.round(uprightH * scale));

  // Fast path 1: Already upright 1:1
  if (dstW === uprightW && dstH === uprightH && orient === 1) {
    if (!isF32) {
      const f16Src = src as Uint16Array;
      const expectedLen = dstW * dstH * 3;
      let needsSanitizeCopy = false;
      if (!forceCopy && f16Src.byteOffset === 0 && f16Src.length === expectedLen) {
        for (let i = 0; i < expectedLen; i++) {
          if (f16Src[i] > 0x7bff) {
            needsSanitizeCopy = true;
            break;
          }
        }
      } else {
        needsSanitizeCopy = true;
      }

      if (!needsSanitizeCopy) {
        return {
          width: dstW,
          height: dstH,
          uprightFullWidth: uprightW,
          uprightFullHeight: uprightH,
          data: f16Src,
        };
      }

      const out = new Uint16Array(expectedLen);
      const copyLen = Math.min(expectedLen, f16Src.length);
      for (let i = 0; i < copyLen; i++) {
        out[i] = sanitizeNonNegativeFiniteF16Bits(f16Src[i]);
      }
      return {
        width: dstW,
        height: dstH,
        uprightFullWidth: uprightW,
        uprightFullHeight: uprightH,
        data: out,
      };
    }
    const out = new Uint16Array(dstW * dstH * 3);
    const len = out.length;
    for (let i = 0; i < len; i++) {
      out[i] = float32ToFloat16(clampNonNegativeFiniteF32(src[i]));
    }
    return {
      width: dstW,
      height: dstH,
      uprightFullWidth: uprightW,
      uprightFullHeight: uprightH,
      data: out,
    };
  }

  // Fast path 2: Exact 1:1 orientation permutation (bit-exact on finite Uint16Array, zero float rounding!)
  if (dstW === uprightW && dstH === uprightH) {
    const out = new Uint16Array(dstW * dstH * 3);
    let dstIdx = 0;
    if (!isF32) {
      const f16Src = src as Uint16Array;
      for (let uy = 0; uy < dstH; uy++) {
        for (let ux = 0; ux < dstW; ux++) {
          const sOff = mapUprightToSensorPixelIndex(ux, uy, srcW, srcH, orient) * 3;
          out[dstIdx] = sanitizeNonNegativeFiniteF16Bits(f16Src[sOff]);
          out[dstIdx + 1] = sanitizeNonNegativeFiniteF16Bits(f16Src[sOff + 1]);
          out[dstIdx + 2] = sanitizeNonNegativeFiniteF16Bits(f16Src[sOff + 2]);
          dstIdx += 3;
        }
      }
    } else {
      for (let uy = 0; uy < dstH; uy++) {
        for (let ux = 0; ux < dstW; ux++) {
          const sOff = mapUprightToSensorPixelIndex(ux, uy, srcW, srcH, orient) * 3;
          out[dstIdx] = float32ToFloat16(clampNonNegativeFiniteF32(src[sOff]));
          out[dstIdx + 1] = float32ToFloat16(clampNonNegativeFiniteF32(src[sOff + 1]));
          out[dstIdx + 2] = float32ToFloat16(clampNonNegativeFiniteF32(src[sOff + 2]));
          dstIdx += 3;
        }
      }
    }
    return {
      width: dstW,
      height: dstH,
      uprightFullWidth: uprightW,
      uprightFullHeight: uprightH,
      data: out,
    };
  }

  // General path: Single-pass orientation + exact fractional-coverage box filter in linear light
  const out = new Uint16Array(dstW * dstH * 3);
  const rx = uprightW / dstW;
  const ry = uprightH / dstH;
  const lut = F16_TO_F32;

  // Precompute horizontal footprint spans & weights once for all rows
  const xStarts = new Int32Array(dstW);
  const xCounts = new Int32Array(dstW);
  const maxSpanX = Math.ceil(rx) + 2;
  const xWeights = new Float32Array(dstW * maxSpanX);

  for (let dx = 0; dx < dstW; dx++) {
    const u0 = dx * rx;
    const u1 = (dx + 1) * rx;
    const iu0 = Math.max(0, Math.floor(u0));
    const iu1 = Math.min(uprightW - 1, Math.ceil(u1) - 1);
    const count = Math.max(1, iu1 - iu0 + 1);
    xStarts[dx] = iu0;
    xCounts[dx] = count;
    const base = dx * maxSpanX;
    for (let k = 0; k < count; k++) {
      const ux = iu0 + k;
      const w = Math.max(0, Math.min(ux + 1, u1) - Math.max(ux, u0));
      xWeights[base + k] = w > 0 ? w : 1;
    }
  }

  let dstIdx = 0;
  for (let dy = 0; dy < dstH; dy++) {
    const v0 = dy * ry;
    const v1 = (dy + 1) * ry;
    const iv0 = Math.max(0, Math.floor(v0));
    const iv1 = Math.min(uprightH - 1, Math.ceil(v1) - 1);

    for (let dx = 0; dx < dstW; dx++) {
      const iu0 = xStarts[dx];
      const xCount = xCounts[dx];
      const xWBase = dx * maxSpanX;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;

      for (let uy = iv0; uy <= iv1; uy++) {
        const wy = Math.max(0, Math.min(uy + 1, v1) - Math.max(uy, v0));
        if (wy <= 0) continue;

        if (!isF32) {
          const f16Src = src as Uint16Array;
          for (let k = 0; k < xCount; k++) {
            const w = wy * xWeights[xWBase + k];
            const sOff = mapUprightToSensorPixelIndex(iu0 + k, uy, srcW, srcH, orient) * 3;
            sumR += lut[sanitizeNonNegativeFiniteF16Bits(f16Src[sOff])] * w;
            sumG += lut[sanitizeNonNegativeFiniteF16Bits(f16Src[sOff + 1])] * w;
            sumB += lut[sanitizeNonNegativeFiniteF16Bits(f16Src[sOff + 2])] * w;
            sumW += w;
          }
        } else {
          for (let k = 0; k < xCount; k++) {
            const w = wy * xWeights[xWBase + k];
            const sOff = mapUprightToSensorPixelIndex(iu0 + k, uy, srcW, srcH, orient) * 3;
            sumR += clampNonNegativeFiniteF32(src[sOff]) * w;
            sumG += clampNonNegativeFiniteF32(src[sOff + 1]) * w;
            sumB += clampNonNegativeFiniteF32(src[sOff + 2]) * w;
            sumW += w;
          }
        }
      }

      if (sumW > 0) {
        const invW = 1 / sumW;
        out[dstIdx] = float32ToFloat16(clampNonNegativeFiniteF32(sumR * invW));
        out[dstIdx + 1] = float32ToFloat16(clampNonNegativeFiniteF32(sumG * invW));
        out[dstIdx + 2] = float32ToFloat16(clampNonNegativeFiniteF32(sumB * invW));
      }
      dstIdx += 3;
    }
  }

  return {
    width: dstW,
    height: dstH,
    uprightFullWidth: uprightW,
    uprightFullHeight: uprightH,
    data: out,
  };
}
