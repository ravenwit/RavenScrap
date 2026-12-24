import type { Point2D } from '@core/document/types';
import { createSeededRng, hash1D } from '@core/prng/noise';
import type { MaskRuntime } from '@engine/storage/maskStorage';

export type BrushStyleId =
  | 'soft-round'
  | 'hard-round'
  | 'chalk'
  | 'watercolor'
  | 'stipple';

export interface BrushStrokeConfig {
  style: BrushStyleId;
  /** Brush radius in SOURCE-PHOTO pixels. */
  radiusSourcePx: number;
  /** 0 to 100 (0 = maximally feathered, 100 = crisp edge). */
  hardness: number;
  /** 0.02 to 1.0 dab opacity/flow. */
  flow: number;
  /** 'paint' adds white alpha to mask; 'erase' removes alpha via destination-out. */
  mode: 'paint' | 'erase';
}

const tipCache = new Map<string, HTMLCanvasElement>();

function getBrushTipStamp(
  style: BrushStyleId,
  hardness0to100: number,
  variantIndex = 0
): HTMLCanvasElement {
  const quantHardness = Math.round(hardness0to100 / 5) * 5;
  const key = `${style}|${quantHardness}|${variantIndex}`;
  const cached = tipCache.get(key);
  if (cached) return cached;

  const size = 96;
  const half = size * 0.5;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const hFrac =
    style === 'hard-round'
      ? Math.max(0.84, quantHardness / 100)
      : Math.min(0.96, Math.max(0.05, quantHardness / 100));

  if (style === 'soft-round' || style === 'hard-round') {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dist = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
        let a = 0;
        if (dist <= hFrac) {
          a = 1;
        } else if (dist < 1) {
          const t = (dist - hFrac) / Math.max(1e-4, 1 - hFrac);
          a = 0.5 * (1 + Math.cos(Math.PI * t));
        }
        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  } else if (style === 'chalk') {
    // Dry-media charcoal/chalk toothy paper grain nib
    const seed = 7103 + variantIndex * 977;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5 - half) / half;
        const dy = (y + 0.5 - half) / half;
        const dist = Math.hypot(dx, dy);
        if (dist >= 1) continue;

        const grainCoarse = 0.5 + 0.5 * hash1D(seed, Math.floor(x / 2) + Math.floor(y / 2) * 197);
        const grainFine = 0.5 + 0.5 * hash1D(seed + 31, x + y * 313);
        const tooth = grainCoarse * 0.65 + grainFine * 0.35;
        const radialEnvelope = Math.pow(1 - dist, 0.55);
        const threshold = 0.32 + (1 - radialEnvelope) * 0.48;
        const a = tooth > threshold ? Math.min(1, (tooth - threshold) * 2.8 * radialEnvelope) : 0;

        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  } else if (style === 'watercolor') {
    // Wet organic wash dab with subtle capillary pigment rim
    const seed = 4219 + variantIndex * 613;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5 - half) / half;
        const dy = (y + 0.5 - half) / half;
        const angle = Math.atan2(dy, dx);
        const lobe =
          1 +
          0.11 * Math.sin(angle * 3 + variantIndex) +
          0.07 * Math.cos(angle * 5 - variantIndex * 1.7);
        const dist = Math.hypot(dx, dy) / lobe;
        if (dist >= 1) continue;

        // Soft interior + slight wet capillary rim near dist ~ 0.82
        const centerWash = 0.62 * (1 - Math.pow(dist, 2.4));
        const rimRing = 0.38 * Math.exp(-Math.pow((dist - 0.8) / 0.14, 2));
        const paperTex = 0.85 + 0.15 * hash1D(seed, Math.floor(x / 3) + Math.floor(y / 3) * 131);
        const fadeEdge = dist > 0.88 ? (1 - dist) / 0.12 : 1;
        const a = Math.min(1, (centerWash + rimRing) * paperTex * fadeEdge);

        const idx = (y * size + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  } else {
    // Stipple / artistic bristle & splatter cluster
    const rng = createSeededRng(9187 + variantIndex * 1237);
    ctx.fillStyle = '#ffffff';
    const dotCount = 58;
    for (let i = 0; i < dotCount; i++) {
      const rNorm = Math.pow(rng(), 0.62);
      const theta = rng() * Math.PI * 2;
      const cx = half + Math.cos(theta) * rNorm * (half * 0.88);
      const cy = half + Math.sin(theta) * rNorm * (half * 0.88);
      const dotR = (1.1 + rng() * 3.2) * (1 - rNorm * 0.35);
      ctx.globalAlpha = 0.45 + rng() * 0.55;
      ctx.beginPath();
      ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (tipCache.size > 80) {
    const oldest = tipCache.keys().next().value;
    if (oldest) tipCache.delete(oldest);
  }
  tipCache.set(key, c);
  return c;
}

/**
 * Stamps a single brush dab in SOURCE-PHOTO coordinates onto `mask`.
 */
export function stampBrushDabOnMask(
  mask: MaskRuntime,
  sourcePt: Point2D,
  config: BrushStrokeConfig,
  dabIndex = 0
): void {
  const ctx = mask.canvas.getContext('2d');
  if (!ctx) return;

  const scaleX = mask.width / Math.max(1, mask.sourceWidth);
  const scaleY = mask.height / Math.max(1, mask.sourceHeight);
  const scaleAvg = (scaleX + scaleY) * 0.5;

  const mx = sourcePt[0] * scaleX;
  const my = sourcePt[1] * scaleY;
  const rMask = Math.max(1, config.radiusSourcePx * scaleAvg);

  const variant =
    config.style === 'soft-round' || config.style === 'hard-round'
      ? 0
      : dabIndex % 6;
  const stamp = getBrushTipStamp(config.style, config.hardness, variant);

  ctx.save();
  ctx.globalCompositeOperation =
    config.mode === 'erase' ? 'destination-out' : 'source-over';
  ctx.globalAlpha = Math.max(0.02, Math.min(1, config.flow));

  ctx.translate(mx, my);
  if (variant > 0 || config.style === 'stipple' || config.style === 'chalk') {
    ctx.rotate((dabIndex * 1.6180339) % (Math.PI * 2));
  }
  ctx.drawImage(stamp, -rMask, -rMask, rMask * 2, rMask * 2);
  ctx.restore();

  mask.version++;
}

/**
 * Interpolates evenly spaced dabs along `[fromSourcePt -> toSourcePt]`, returning the leftover
 * carry distance so multi-segment pointermove streams maintain uniform spacing!
 */
export function stampBrushSegmentOnMask(
  mask: MaskRuntime,
  fromSourcePt: Point2D,
  toSourcePt: Point2D,
  config: BrushStrokeConfig,
  state: { carryDist: number; dabCount: number }
): void {
  const spacingRatio =
    config.style === 'watercolor'
      ? 0.28
      : config.style === 'stipple'
        ? 0.35
        : config.style === 'chalk'
          ? 0.2
          : 0.16;
  const step = Math.max(1.2, config.radiusSourcePx * spacingRatio);

  const dx = toSourcePt[0] - fromSourcePt[0];
  const dy = toSourcePt[1] - fromSourcePt[1];
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-4) return;

  let distAlong = step - state.carryDist;
  while (distAlong <= segLen) {
    const t = distAlong / segLen;
    const pt: Point2D = [fromSourcePt[0] + dx * t, fromSourcePt[1] + dy * t];
    stampBrushDabOnMask(mask, pt, config, ++state.dabCount);
    distAlong += step;
  }

  state.carryDist = segLen - (distAlong - step);
}
