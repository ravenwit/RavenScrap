import type { ColorAdjustments } from '@core/document/types';
import type { FilterPresetPlugin } from '@core/registries/registry';
import {
  isNeutralDevelopSettings,
  processDevelopBuffer,
} from '@core/imaging/developKernel';

export const filterPresets: FilterPresetPlugin[] = [
  { id: 'none', name: 'Natural' },
  { id: 'bw', name: 'Black & White' },
  { id: 'sepia', name: 'Warm Sepia' },
  { id: 'vintage', name: 'Vintage Print' },
  { id: 'high-contrast', name: 'Punchy Zine' },
  { id: 'matte-cinema', name: 'Matte Cinema' },
  { id: 'teal-amber', name: 'Teal & Amber' },
];

export function isNeutralColorAdjustments(c: Partial<ColorAdjustments>): boolean {
  return isNeutralDevelopSettings(c);
}

/**
 * Applies full Lightroom-grade global PhotoDevelopSettings (and optional local mask alpha)
 * onto an existing rendered offscreen fragment canvas.
 */
export function applyColorAdjustmentsToCanvas(
  canvas: HTMLCanvasElement,
  color: Partial<ColorAdjustments>,
  options?: {
    pixelScale?: number;
    seed?: number;
    maskAlpha?: Uint8Array | null;
    maskOpacity?: number;
    maskInverted?: boolean;
  }
): void {
  if (
    isNeutralDevelopSettings(color) ||
    canvas.width === 0 ||
    canvas.height === 0
  ) {
    return;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  processDevelopBuffer({
    rgba: imgData.data,
    width: canvas.width,
    height: canvas.height,
    develop: color,
    pixelScale: options?.pixelScale ?? 1,
    seed: options?.seed ?? 1337,
    maskAlpha: options?.maskAlpha ?? null,
    maskOpacity: options?.maskOpacity ?? 1,
    maskInverted: options?.maskInverted ?? false,
  });
  ctx.putImageData(imgData, 0, 0);
}
