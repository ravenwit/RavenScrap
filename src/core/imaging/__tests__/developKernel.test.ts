import { describe, expect, it } from 'vitest';
import { createDefaultColorAdjustments } from '@core/document/types';
import {
  computeAutoEnhanceAdjustments,
  processDevelopBuffer,
} from '@core/imaging/developKernel';

function makeSolidImage(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const arr = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < arr.length; i += 4) {
    arr[i] = r;
    arr[i + 1] = g;
    arr[i + 2] = b;
    arr[i + 3] = 255;
  }
  return arr;
}

describe('Lightroom-Grade Develop Kernel & Masked Local Blending', () => {
  it('leaves pixel buffer bit-identical when all Develop settings are neutral', () => {
    const img = makeSolidImage(8, 8, 92, 140, 205);
    const before = new Uint8ClampedArray(img);

    processDevelopBuffer({
      rgba: img,
      width: 8,
      height: 8,
      develop: createDefaultColorAdjustments(),
    });

    expect(Array.from(img)).toEqual(Array.from(before));
  });

  it('shifts Red HSL band saturation/luminance while leaving pure Blue pixels untouched', () => {
    const dev = createDefaultColorAdjustments();
    dev.hsl.red = { hue: 0, saturation: -100, luminance: -40 };

    const redImg = makeSolidImage(2, 2, 220, 30, 30);
    const blueImg = makeSolidImage(2, 2, 30, 60, 225);
    const blueBefore = new Uint8ClampedArray(blueImg);

    processDevelopBuffer({ rgba: redImg, width: 2, height: 2, develop: dev });
    processDevelopBuffer({ rgba: blueImg, width: 2, height: 2, develop: dev });

    // Red pixel becomes desaturated gray (R == G == B)
    expect(Math.abs(redImg[0] - redImg[1])).toBeLessThanOrEqual(2);
    expect(Math.abs(redImg[1] - redImg[2])).toBeLessThanOrEqual(2);

    // Blue pixel is completely unaffected by Red HSL band
    expect(Array.from(blueImg)).toEqual(Array.from(blueBefore));
  });

  it('applies 3-Way Color Grading shadow tint primarily to dark tones', () => {
    const dev = createDefaultColorAdjustments();
    // Cool cyan-blue tint in Shadows (hue 200, sat 80)
    dev.grading.shadows = { hue: 200, saturation: 80, luminance: 0 };

    const darkNeutral = makeSolidImage(2, 2, 48, 48, 48);
    const brightNeutral = makeSolidImage(2, 2, 238, 238, 238);

    processDevelopBuffer({ rgba: darkNeutral, width: 2, height: 2, develop: dev });
    processDevelopBuffer({ rgba: brightNeutral, width: 2, height: 2, develop: dev });

    // Dark pixel gains significantly more blue than red
    expect(darkNeutral[2] - darkNeutral[0]).toBeGreaterThan(18);
    // Bright highlight pixel stays almost completely neutral
    expect(Math.abs(brightNeutral[2] - brightNeutral[0])).toBeLessThanOrEqual(3);
  });

  it('executes spatial Dehaze, Texture, Clarity, Sharpening, and Film Grain within [0..255]', () => {
    const w = 16;
    const h = 16;
    const img = new Uint8ClampedArray(w * h * 4);
    // Checker/gradient pattern with haze
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const base = 110 + ((x + y) % 2 === 0 ? 35 : -20);
        img[i] = base;
        img[i + 1] = base + 10;
        img[i + 2] = base + 25;
        img[i + 3] = 255;
      }
    }
    const origContrast = Math.abs(img[0] - img[4]);

    const dev = createDefaultColorAdjustments();
    dev.details.dehaze = 55;
    dev.details.texture = 45;
    dev.details.clarity = 35;
    dev.details.sharpening = 40;
    dev.details.grain = { amount: 25, size: 35, roughness: 50 };

    processDevelopBuffer({ rgba: img, width: w, height: h, develop: dev, seed: 42 });

    // Local micro-contrast across adjacent checker pixels increases with Texture/Sharpening/Dehaze
    const newContrast = Math.abs(img[0] - img[4]);
    expect(newContrast).toBeGreaterThan(origContrast);
    for (let i = 0; i < img.length; i++) {
      expect(img[i]).toBeGreaterThanOrEqual(0);
      expect(img[i]).toBeLessThanOrEqual(255);
    }
  });

  it('blends Local Adjustment Masks proportionally to 8-bit maskAlpha and maskInverted', () => {
    const w = 3;
    const h = 1;
    // 3 identical mid-gray pixels (100, 100, 100)
    const img = makeSolidImage(w, h, 100, 100, 100);
    // Mask alphas: pixel 0 = 0 (unmasked), pixel 1 = 128 (~50%), pixel 2 = 255 (100% masked)
    const maskAlpha = new Uint8Array([0, 128, 255]);

    const dev = createDefaultColorAdjustments();
    dev.exposure = 1.0; // +1 EV doubles brightness (~200)

    processDevelopBuffer({
      rgba: img,
      width: w,
      height: h,
      develop: dev,
      maskAlpha,
      maskOpacity: 1,
      maskInverted: false,
    });

    // Pixel 0 (alpha 0) stays 100
    expect(img[0]).toBe(100);
    // Pixel 2 (alpha 255) gets full +1 EV (~200)
    expect(img[8]).toBeGreaterThan(190);
    // Pixel 1 (alpha 128) is halfway (~150)
    expect(img[4]).toBeGreaterThan(142);
    expect(img[4]).toBeLessThan(158);
  });

  it('computes bounded, adaptive Auto Enhance tone adjustments for dark, bright, and transparent images', () => {
    // Fully transparent buffer produces zero adjustments
    const empty = new Uint8ClampedArray(16);
    expect(computeAutoEnhanceAdjustments(empty)).toEqual({
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      whites: 0,
      blacks: 0,
      vibrance: 0,
    });

    // Underexposed dark image lifts exposure & shadows without extreme clipping
    const darkImg = makeSolidImage(4, 4, 32, 34, 38);
    const darkPatch = computeAutoEnhanceAdjustments(darkImg);
    expect(darkPatch.exposure).toBeGreaterThan(0.3);
    expect(darkPatch.exposure).toBeLessThanOrEqual(0.85);
    expect(darkPatch.shadows).toBeGreaterThan(0);
    expect(darkPatch.whites).toBeGreaterThan(0);
    expect(darkPatch.vibrance).toBeGreaterThan(0);

    // Overexposed bright image lowers exposure and recovers highlights
    const brightImg = makeSolidImage(4, 4, 245, 242, 240);
    const brightPatch = computeAutoEnhanceAdjustments(brightImg);
    expect(brightPatch.exposure).toBeLessThan(-0.3);
    expect(brightPatch.exposure).toBeGreaterThanOrEqual(-0.85);
    expect(brightPatch.highlights).toBeLessThan(0);
    expect(brightPatch.blacks).toBeLessThan(0);
  });
});
