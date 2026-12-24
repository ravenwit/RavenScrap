import type { ColorAdjustments } from '@core/document/types';
import type { FilterPresetPlugin } from '@core/registries/registry';

export const filterPresets: FilterPresetPlugin[] = [
  {
    id: 'none',
    name: 'Natural',
    transformAdjustments: (base) => ({
      brightness: base.brightness,
      contrast: base.contrast,
      saturation: base.saturation,
      sepia: 0,
      grayscale: 0,
      warmTint: 0,
    }),
  },
  {
    id: 'bw',
    name: 'Black & White',
    transformAdjustments: (base) => ({
      brightness: base.brightness,
      contrast: base.contrast + 12,
      saturation: -100,
      sepia: 0,
      grayscale: 1,
      warmTint: 0,
    }),
  },
  {
    id: 'sepia',
    name: 'Warm Sepia',
    transformAdjustments: (base) => ({
      brightness: base.brightness + 3,
      contrast: base.contrast + 6,
      saturation: base.saturation - 25,
      sepia: 0.78,
      grayscale: 0,
      warmTint: 0.12,
    }),
  },
  {
    id: 'vintage',
    name: 'Vintage Print',
    transformAdjustments: (base) => ({
      brightness: base.brightness + 5,
      contrast: base.contrast - 8,
      saturation: base.saturation - 28,
      sepia: 0.34,
      grayscale: 0,
      warmTint: 0.18,
    }),
  },
  {
    id: 'high-contrast',
    name: 'Punchy Zine',
    transformAdjustments: (base) => ({
      brightness: base.brightness,
      contrast: base.contrast + 36,
      saturation: base.saturation + 18,
      sepia: 0,
      grayscale: 0,
      warmTint: 0,
    }),
  },
];

export function isNeutralColorAdjustments(c: ColorAdjustments): boolean {
  return (
    c.preset === 'none' &&
    Math.abs(c.brightness) < 0.5 &&
    Math.abs(c.contrast) < 0.5 &&
    Math.abs(c.saturation) < 0.5
  );
}

let cachedCanvasFilterSupport: boolean | null = null;

export function supportsCanvas2DFilter(): boolean {
  if (cachedCanvasFilterSupport !== null) return cachedCanvasFilterSupport;
  if (typeof document === 'undefined') return false;
  const testCanvas = document.createElement('canvas');
  testCanvas.width = 1;
  testCanvas.height = 1;
  const ctx = testCanvas.getContext('2d');
  if (!ctx || !('filter' in ctx)) {
    cachedCanvasFilterSupport = false;
    return false;
  }
  ctx.filter = 'brightness(0%)';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1, 1);
  const pixel = ctx.getImageData(0, 0, 1, 1).data;
  cachedCanvasFilterSupport = pixel[0] < 10;
  return cachedCanvasFilterSupport;
}

/**
 * Applies color adjustments & preset onto an existing rendered offscreen fragment canvas,
 * using GPU-accelerated Canvas 2D `ctx.filter` when available and falling back seamlessly
 * to direct ImageData pixel math on older Safari/iPadOS browsers.
 */
export function applyColorAdjustmentsToCanvas(
  canvas: HTMLCanvasElement,
  color: ColorAdjustments
): void {
  if (isNeutralColorAdjustments(color) || canvas.width === 0 || canvas.height === 0) {
    return;
  }

  const preset =
    filterPresets.find((p) => p.id === color.preset) ?? filterPresets[0];
  const eff = preset.transformAdjustments(color);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (supportsCanvas2DFilter()) {
    const bPct = Math.max(10, 100 + eff.brightness);
    const cPct = Math.max(10, 100 + eff.contrast);
    const sPct = Math.max(0, 100 + eff.saturation);
    const parts = [
      `brightness(${bPct}%)`,
      `contrast(${cPct}%)`,
      `saturate(${sPct}%)`,
    ];
    if (eff.grayscale > 0) parts.push(`grayscale(${Math.round(eff.grayscale * 100)}%)`);
    if (eff.sepia > 0) parts.push(`sepia(${Math.round(eff.sepia * 100)}%)`);

    const temp = document.createElement('canvas');
    temp.width = canvas.width;
    temp.height = canvas.height;
    const tctx = temp.getContext('2d');
    if (tctx) {
      tctx.drawImage(canvas, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.filter = parts.join(' ');
      ctx.drawImage(temp, 0, 0);
      ctx.restore();
    }
    temp.width = 0;
    temp.height = 0;
    return;
  }

  // Fallback ImageData pixel manipulation for browsers without ctx.filter
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;
  const bFactor = 1 + eff.brightness / 100;
  const cVal = (eff.contrast / 100) * 255;
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
  const satFactor = Math.max(0, 1 + eff.saturation / 100);
  const sepiaAmt = eff.sepia;
  const grayAmt = eff.grayscale;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    let r = data[i] * bFactor;
    let g = data[i + 1] * bFactor;
    let b = data[i + 2] * bFactor;

    // Contrast
    r = cFactor * (r - 128) + 128;
    g = cFactor * (g - 128) + 128;
    b = cFactor * (b - 128) + 128;

    // Saturation / Grayscale
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const effSat = grayAmt >= 1 ? 0 : satFactor * (1 - grayAmt);
    r = lum + (r - lum) * effSat;
    g = lum + (g - lum) * effSat;
    b = lum + (b - lum) * effSat;

    // Sepia matrix
    if (sepiaAmt > 0) {
      const sr = r * 0.393 + g * 0.769 + b * 0.189;
      const sg = r * 0.349 + g * 0.686 + b * 0.168;
      const sb = r * 0.272 + g * 0.534 + b * 0.131;
      r = r + (sr - r) * sepiaAmt;
      g = g + (sg - g) * sepiaAmt;
      b = b + (sb - b) * sepiaAmt;
    }

    data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }

  ctx.putImageData(imgData, 0, 0);
}
