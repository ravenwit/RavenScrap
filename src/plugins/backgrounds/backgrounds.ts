import type { BackgroundPlugin } from '@core/registries/registry';
import { createSeededRng } from '@core/prng/noise';

const patternTileCache = new Map<string, HTMLCanvasElement>();

function getProceduralNoiseTile(
  key: string,
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const existing = patternTileCache.get(key);
  if (existing) return existing;

  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext('2d');
  if (!ctx) return null;
  draw(ctx, size);
  patternTileCache.set(key, tile);
  return tile;
}

export function drawPaperFiberOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  intensity: number
): void {
  if (intensity <= 0.01) return;
  const tile = getProceduralNoiseTile('paper-fiber-tile-v1', 160, (tctx, size) => {
    const rng = createSeededRng(133742);
    const img = tctx.createImageData(size, size);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = rng() > 0.5 ? 255 : 30;
      d[i] = v;
      d[i + 1] = v - 4;
      d[i + 2] = v - 10;
      d[i + 3] = Math.floor(rng() * 55);
    }
    tctx.putImageData(img, 0, 0);

    // Fine organic cotton fibers
    tctx.strokeStyle = 'rgba(95, 82, 65, 0.14)';
    tctx.lineWidth = 0.7;
    for (let f = 0; f < 65; f++) {
      const x = rng() * size;
      const y = rng() * size;
      const angle = rng() * Math.PI * 2;
      const len = 4 + rng() * 14;
      tctx.beginPath();
      tctx.moveTo(x, y);
      tctx.quadraticCurveTo(
        x + Math.cos(angle + 0.4) * len * 0.5,
        y + Math.sin(angle + 0.4) * len * 0.5,
        x + Math.cos(angle) * len,
        y + Math.sin(angle) * len
      );
      tctx.stroke();
    }
  });

  if (!tile) return;
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, intensity);
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export const transparentBackground: BackgroundPlugin = {
  id: 'transparent',
  name: 'Transparent Alpha',
  paramsSchema: [],
  renderBackground(ctx, width, height, _params, isExport) {
    ctx.clearRect(0, 0, width, height);
    if (isExport) return;

    // Preview checkerboard
    const tile = getProceduralNoiseTile('checker-tile-24', 48, (tctx) => {
      tctx.fillStyle = '#26262a';
      tctx.fillRect(0, 0, 48, 48);
      tctx.fillStyle = '#313136';
      tctx.fillRect(0, 0, 24, 24);
      tctx.fillRect(24, 24, 24, 24);
    });
    if (tile) {
      const pat = ctx.createPattern(tile, 'repeat');
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, width, height);
      }
    }
  },
};

export const solidBackground: BackgroundPlugin = {
  id: 'solid',
  name: 'Solid Color',
  paramsSchema: [
    {
      key: 'color',
      label: 'Background Color',
      type: 'color',
      defaultValue: '#f2ede2',
    },
  ],
  renderBackground(ctx, width, height, params) {
    ctx.fillStyle = String(params.color ?? '#f2ede2');
    ctx.fillRect(0, 0, width, height);
  },
};

export const paperGrainBackground: BackgroundPlugin = {
  id: 'paper-grain',
  name: 'Cotton Art Paper',
  paramsSchema: [
    {
      key: 'baseColor',
      label: 'Paper Tone',
      type: 'color',
      defaultValue: '#ebe4d6',
    },
    {
      key: 'grainIntensity',
      label: 'Fiber Grain',
      type: 'number',
      defaultValue: 0.28,
      min: 0,
      max: 1,
      step: 0.05,
    },
  ],
  renderBackground(ctx, width, height, params) {
    ctx.fillStyle = String(params.baseColor ?? '#ebe4d6');
    ctx.fillRect(0, 0, width, height);
    drawPaperFiberOverlay(ctx, width, height, Number(params.grainIntensity ?? 0.28));
  },
};

export const cardboardBackground: BackgroundPlugin = {
  id: 'cardboard',
  name: 'Kraft Cardboard',
  paramsSchema: [
    {
      key: 'baseColor',
      label: 'Kraft Shade',
      type: 'color',
      defaultValue: '#b89469',
    },
    {
      key: 'ribStrength',
      label: 'Corrugation Ribs',
      type: 'number',
      defaultValue: 0.22,
      min: 0,
      max: 0.8,
      step: 0.05,
    },
  ],
  renderBackground(ctx, width, height, params) {
    const baseColor = String(params.baseColor ?? '#b89469');
    const ribStrength = Number(params.ribStrength ?? 0.22);

    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, width, height);

    const kraftTile = getProceduralNoiseTile('kraft-cardboard-v1', 120, (tctx, size) => {
      const rng = createSeededRng(88421);
      // Faint vertical corrugated flute shading
      for (let x = 0; x < size; x++) {
        const wave = Math.sin((x / 12) * Math.PI * 2);
        tctx.fillStyle =
          wave >= 0
            ? `rgba(255, 240, 215, ${(wave * 0.14).toFixed(3)})`
            : `rgba(60, 38, 16, ${(-wave * 0.18).toFixed(3)})`;
        tctx.fillRect(x, 0, 1, size);
      }
      // Recycled wood-pulp flecks
      for (let i = 0; i < 180; i++) {
        const x = rng() * size;
        const y = rng() * size;
        const r = 0.5 + rng() * 1.4;
        tctx.fillStyle = rng() > 0.35 ? 'rgba(72, 46, 22, 0.24)' : 'rgba(245, 232, 205, 0.2)';
        tctx.beginPath();
        tctx.arc(x, y, r, 0, Math.PI * 2);
        tctx.fill();
      }
    });

    if (kraftTile && ribStrength > 0.01) {
      const pat = ctx.createPattern(kraftTile, 'repeat');
      if (pat) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, ribStrength * 1.6);
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    }
    drawPaperFiberOverlay(ctx, width, height, 0.35);
  },
};
