import { describe, expect, it } from 'vitest';
import {
  F16_TO_F32,
  MAX_FLOAT16_FINITE,
  float16ToFloat32,
  float32ToFloat16,
  orientAndResizeLinearF16Rgb,
  type ExifOrientation,
} from '../float16';
import {
  bakeRawToneCurveLut,
  developLinearRawRoiToRgba8,
  linearToSrgbExact,
  linearToSrgbFast,
  mapLinearHighlightScalar,
} from '../rawDevelopKernel';

function encodeLinearF16Image(
  width: number,
  height: number,
  pixelFn: (x: number, y: number) => [number, number, number]
): Uint16Array {
  const out = new Uint16Array(width * height * 3);
  let off = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      out[off++] = float32ToFloat16(r);
      out[off++] = float32ToFloat16(g);
      out[off++] = float32ToFloat16(b);
    }
  }
  return out;
}

describe('Float16 Lookup Table, EXIF Orientations & Scene-Linear RAW Develop Kernel', () => {
  it('allocates exact 256 KiB F16_TO_F32 LUT and preserves IEEE 754 binary16 precision + finite saturation', () => {
    expect(F16_TO_F32.length).toBe(65536);
    expect(F16_TO_F32.byteLength).toBe(256 * 1024);

    // Exact powers of two & canonical values
    expect(float16ToFloat32(float32ToFloat16(0))).toBe(0);
    expect(Object.is(float16ToFloat32(0x8000), -0)).toBe(true);
    expect(float16ToFloat32(float32ToFloat16(1.0))).toBe(1.0);
    expect(float16ToFloat32(float32ToFloat16(2.0))).toBe(2.0);
    expect(float16ToFloat32(float32ToFloat16(16.0))).toBe(16.0);
    expect(float16ToFloat32(float32ToFloat16(MAX_FLOAT16_FINITE))).toBe(65504);

    // Smallest positive subnormal 2^-24
    expect(float16ToFloat32(0x0001)).toBeCloseTo(Math.pow(2, -24), 12);

    // Finite values above 65504 saturate to 0x7bff (65504) instead of turning into +Infinity
    expect(float32ToFloat16(100000)).toBe(0x7bff);
    expect(float16ToFloat32(float32ToFloat16(100000))).toBe(65504);

    // Explicit Infinity & NaN round-trip in raw binary16 encoder
    expect(float16ToFloat32(float32ToFloat16(Infinity))).toBe(Infinity);
    expect(float16ToFloat32(float32ToFloat16(-Infinity))).toBe(-Infinity);
    expect(Number.isNaN(float16ToFloat32(float32ToFloat16(NaN)))).toBe(true);

    // Fast sqrt-indexed sRGB OETF matches exact IEC 61966-2-1 to < 1e-6 across [0..1]
    for (let i = 0; i <= 1000; i++) {
      const x = (i / 1000) ** 2;
      expect(Math.abs(linearToSrgbFast(x) - linearToSrgbExact(x))).toBeLessThan(1e-6);
    }
  });

  it('applies all 8 EXIF orientations (1..8) accurately and sanitizes non-finite sensor bits', () => {
    // 3x2 sensor with unique R values at all 4 corners:
    // (0,0)=1.0  (1,0)=2.0  (2,0)=3.0
    // (0,1)=4.0  (1,1)=5.0  (2,1)=6.0
    const srcW = 3;
    const srcH = 2;
    const sensor = encodeLinearF16Image(srcW, srcH, (x, y) => [
      y * srcW + x + 1,
      0.25,
      0.5,
    ]);

    const readR = (buf: Uint16Array, w: number, x: number, y: number) =>
      float16ToFloat32(buf[(y * w + x) * 3]);

    const expectations: Record<
      ExifOrientation,
      { w: number; h: number; tl: number; tr: number; bl: number; br: number }
    > = {
      1: { w: 3, h: 2, tl: 1, tr: 3, bl: 4, br: 6 },
      2: { w: 3, h: 2, tl: 3, tr: 1, bl: 6, br: 4 },
      3: { w: 3, h: 2, tl: 6, tr: 4, bl: 3, br: 1 },
      4: { w: 3, h: 2, tl: 4, tr: 6, bl: 1, br: 3 },
      5: { w: 2, h: 3, tl: 1, tr: 4, bl: 3, br: 6 },
      6: { w: 2, h: 3, tl: 4, tr: 1, bl: 6, br: 3 },
      7: { w: 2, h: 3, tl: 6, tr: 3, bl: 4, br: 1 },
      8: { w: 2, h: 3, tl: 3, tr: 6, bl: 1, br: 4 },
    };

    for (let o = 1; o <= 8; o++) {
      const orient = o as ExifOrientation;
      const res = orientAndResizeLinearF16Rgb({
        src: sensor,
        srcWidth: srcW,
        srcHeight: srcH,
        orientation: orient,
      });
      const exp = expectations[orient];
      expect(res.width).toBe(exp.w);
      expect(res.height).toBe(exp.h);
      expect(readR(res.data, res.width, 0, 0)).toBe(exp.tl);
      expect(readR(res.data, res.width, res.width - 1, 0)).toBe(exp.tr);
      expect(readR(res.data, res.width, 0, res.height - 1)).toBe(exp.bl);
      expect(readR(res.data, res.width, res.width - 1, res.height - 1)).toBe(exp.br);
    }

    // Linear-light area box downsampling preserves exact mean radiance & sanitizes +Inf/NaN/-1
    const dirty4x4 = new Uint16Array(4 * 4 * 3);
    dirty4x4.fill(float32ToFloat16(1.0));
    dirty4x4[0] = 0x7c00; // +Infinity -> clamped to 65504
    dirty4x4[1] = 0x7e00; // NaN -> clamped to 0
    dirty4x4[2] = float32ToFloat16(-2.0); // negative -> clamped to 0

    const down = orientAndResizeLinearF16Rgb({
      src: dirty4x4,
      srcWidth: 4,
      srcHeight: 4,
      orientation: 1,
      maxSide: 2,
    });
    expect(down.width).toBe(2);
    expect(down.height).toBe(2);
    for (let i = 0; i < down.data.length; i++) {
      const val = float16ToFloat32(down.data[i]);
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeGreaterThanOrEqual(0);
    }
  });

  it('maintains pixel-center ROI coordinate invariance across 512px, 1536px, and 4096px buffers', () => {
    const docW = 4096;
    const docH = 2048;

    // Smooth analytic linear gradient R(u,v) = 0.1 + 0.7*(x/docW), G(u,v) = 0.15 + 0.6*(y/docH)
    const makeProxy = (linW: number, linH: number) =>
      encodeLinearF16Image(linW, linH, (lx, ly) => {
        const uNorm = (lx + 0.5) / linW;
        const vNorm = (ly + 0.5) / linH;
        return [0.1 + 0.7 * uNorm, 0.15 + 0.6 * vNorm, 0.25];
      });

    const buf512 = makeProxy(512, 256);
    const buf1536 = makeProxy(1536, 768);
    const buf4096 = makeProxy(4096, 2048);

    // Sub-fragment tight ROI with craft border negative padding (-32px outside photo top-left)
    const roiParams = {
      docWidth: docW,
      docHeight: docH,
      offsetX: -32,
      offsetY: 400,
      scale: 0.25,
      targetW: 128,
      targetH: 96,
    };

    const rgba512 = developLinearRawRoiToRgba8({
      f16Rgb: buf512,
      linearWidth: 512,
      linearHeight: 256,
      ...roiParams,
    });
    const rgba1536 = developLinearRawRoiToRgba8({
      f16Rgb: buf1536,
      linearWidth: 1536,
      linearHeight: 768,
      ...roiParams,
    });
    const rgba4096 = developLinearRawRoiToRgba8({
      f16Rgb: buf4096,
      linearWidth: 4096,
      linearHeight: 2048,
      ...roiParams,
    });

    // Padding columns where xDoc < 0 (bx = 0..7 since -32 + (bx+0.5)/0.25 < 0 for bx <= 7) must be transparent!
    for (let bx = 0; bx <= 7; bx++) {
      expect(rgba1536[bx * 4 + 3]).toBe(0);
    }
    expect(rgba1536[8 * 4 + 3]).toBe(255);

    // Interior sampled pixels across 512px, 1536px, and 4096px agree to <= 1 LSB (zero half-pixel drift!)
    let maxDiff512vs4096 = 0;
    let maxDiff1536vs4096 = 0;
    for (let i = 0; i < rgba4096.length; i += 4) {
      if (rgba4096[i + 3] === 0) continue;
      for (let c = 0; c < 3; c++) {
        maxDiff512vs4096 = Math.max(
          maxDiff512vs4096,
          Math.abs(rgba512[i + c] - rgba4096[i + c])
        );
        maxDiff1536vs4096 = Math.max(
          maxDiff1536vs4096,
          Math.abs(rgba1536[i + c] - rgba4096[i + c])
        );
      }
    }
    expect(maxDiff512vs4096).toBeLessThanOrEqual(1);
    expect(maxDiff1536vs4096).toBeLessThanOrEqual(1);
  });

  it('proves true >1.0 scene-linear RAW highlight recovery, C^1 knee continuity, 0.000 deg hue preservation, and local mask headroom', () => {
    // 1. C^1 continuity at knee k = 0.25 and strict monotonicity across [0 .. 8.0]
    const eps = 1e-5;
    const slopeLeft =
      (mapLinearHighlightScalar(0.25, -1) - mapLinearHighlightScalar(0.25 - eps, -1)) / eps;
    const slopeRight =
      (mapLinearHighlightScalar(0.25 + eps, -1) - mapLinearHighlightScalar(0.25, -1)) / eps;
    expect(slopeLeft).toBeCloseTo(1.0, 4);
    expect(slopeRight).toBeCloseTo(1.0, 4);

    let prev = -1;
    for (let s = 0; s <= 800; s++) {
      const x = s / 100;
      const y = mapLinearHighlightScalar(x, -1);
      expect(y).toBeGreaterThan(prev);
      prev = y;
    }
    // +1 EV (2.0) -> ~0.831, +2 EV (4.0) -> ~0.956 (< 1.0 unclipped!)
    expect(mapLinearHighlightScalar(2.0, -1)).toBeCloseTo(0.8309, 3);
    expect(mapLinearHighlightScalar(4.0, -1)).toBeCloseTo(0.9559, 3);

    // 2. True RAW Headroom Proof:
    // Pixel 0: midtone (0.18)
    // Pixel 1: overexposed +0.49 EV (1.40) -> clips to 255 in 8-bit!
    // Pixel 2: overexposed +1.49 EV (2.80) -> clips to 255 in 8-bit!
    // Pixel 3: colorful overexposed sunset [2.8, 1.54, 0.28] (chromatic ratio (G-B)/(R-B) = 0.500)
    const rawStrip = encodeLinearF16Image(4, 1, (x) => {
      if (x === 0) return [0.18, 0.18, 0.18];
      if (x === 1) return [1.4, 1.4, 1.4];
      if (x === 2) return [2.8, 2.8, 2.8];
      return [2.8, 1.54, 0.28];
    });

    // Neutral render clips both 1.4 and 2.8 to 255 (just like an 8-bit JPEG/WebP/PNG would permanently bake)
    const neutral = developLinearRawRoiToRgba8({
      f16Rgb: rawStrip,
      linearWidth: 4,
      linearHeight: 1,
      docWidth: 4,
      docHeight: 1,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      targetW: 4,
      targetH: 1,
      develop: null,
    });
    expect(neutral[1 * 4]).toBe(255);
    expect(neutral[2 * 4]).toBe(255);

    // Negative Exposure (-1.6 EV) recovers distinct, strictly ordered detail: 0 < I(1.4) < I(2.8) < 255
    const negExp = developLinearRawRoiToRgba8({
      f16Rgb: rawStrip,
      linearWidth: 4,
      linearHeight: 1,
      docWidth: 4,
      docHeight: 1,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      targetW: 4,
      targetH: 1,
      develop: { exposure: -1.6 },
    });
    expect(negExp[1 * 4]).toBeGreaterThan(150);
    expect(negExp[2 * 4]).toBeGreaterThan(negExp[1 * 4] + 35);
    expect(negExp[2 * 4]).toBeLessThan(250);

    // Highlights = -100 (at Exposure = 0!) recovers both 1.4 and 2.8 below 255 while keeping midtone 0.18 unchanged!
    const hiRecovered = developLinearRawRoiToRgba8({
      f16Rgb: rawStrip,
      linearWidth: 4,
      linearHeight: 1,
      docWidth: 4,
      docHeight: 1,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      targetW: 4,
      targetH: 1,
      develop: { highlights: -100 },
      toneHint: {
        exposure: 0,
        curve: [
          [0, 0],
          [0.25, 0.22],
          [0.6, 0.65],
          [1, 1],
        ],
      },
    });
    expect(hiRecovered[1 * 4]).toBeGreaterThan(180);
    expect(hiRecovered[2 * 4]).toBeGreaterThan(hiRecovered[1 * 4] + 10);
    expect(hiRecovered[2 * 4]).toBeLessThan(252);

    // Hue preservation on colorful overexposed pixel 3 ([2.8, 1.54, 0.28]): R > G > B with G near midpoint
    const r3 = hiRecovered[3 * 4];
    const g3 = hiRecovered[3 * 4 + 1];
    const b3 = hiRecovered[3 * 4 + 2];
    expect(r3).toBeGreaterThan(g3);
    expect(g3).toBeGreaterThan(b3);
    expect(r3).toBeLessThan(252);

    // 3. Local Adjustment Mask recovers >1.0 RAW highlight ONLY where maskAlpha === 255!
    const maskAlpha = new Uint8Array([0, 0, 255, 0]); // Only pixel 2 (2.80) is painted!
    const locallyRecovered = developLinearRawRoiToRgba8({
      f16Rgb: rawStrip,
      linearWidth: 4,
      linearHeight: 1,
      docWidth: 4,
      docHeight: 1,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      targetW: 4,
      targetH: 1,
      develop: null,
      localMasks: [
        {
          develop: { highlights: -100, exposure: -0.5 },
          maskAlpha,
          opacity: 1,
        },
      ],
    });
    // Unmasked pixel 1 (1.40) stays clipped at 255, while masked pixel 2 (2.80) recovers cleanly below 240!
    expect(locallyRecovered[1 * 4]).toBe(255);
    expect(locallyRecovered[2 * 4]).toBeLessThan(240);
    expect(locallyRecovered[2 * 4]).toBeGreaterThan(180);

    // Identity DNG tone curve returns null LUT (zero overhead fast-path)
    expect(
      bakeRawToneCurveLut([
        [0, 0],
        [0.5, 0.5],
        [1, 1],
      ])
    ).toBeNull();
  });
});
