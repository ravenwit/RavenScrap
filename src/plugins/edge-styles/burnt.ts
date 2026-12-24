import type { EdgeStylePlugin } from '@core/registries/registry';
import type { PolygonWithHoles, Ring2D } from '@core/document/types';
import { fbm1D } from '@core/prng/noise';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { drawAlignedSourceImage, tracePolygonOnContext } from './edgePathHelpers';

function buildWarpedRing(
  ring: Ring2D,
  seed: number,
  warpRoughness: number,
  isHole: boolean
): Ring2D {
  const verts = subdivideRingWithNormals(ring, 5, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal, arcLength }) => {
    const n = fbm1D(seed, arcLength * 0.036, 4, 2.2, 0.55);
    const disp = n * warpRoughness;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

export const burntEdgeStyle: EdgeStylePlugin = {
  id: 'burnt',
  name: 'Burnt / Charred',
  description: 'Singed, heat-warped photo border with dark char and warm amber scorch gradient.',
  paramsSchema: [
    {
      key: 'charWidth',
      label: 'Char Depth',
      type: 'number',
      defaultValue: 11,
      min: 2,
      max: 32,
      step: 1,
      unit: 'px',
    },
    {
      key: 'warpRoughness',
      label: 'Heat Warp',
      type: 'number',
      defaultValue: 8,
      min: 0,
      max: 24,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'emberGlow',
      label: 'Scorch Warmth',
      type: 'number',
      defaultValue: 0.7,
      min: 0,
      max: 1,
      step: 0.05,
    },
    {
      key: 'charColor',
      label: 'Char Color',
      type: 'color',
      defaultValue: '#1b1008',
    },
  ],
  getPadding(params) {
    const warp = Number(params.warpRoughness ?? 8);
    return Math.ceil(warp * 1.4 + 6);
  },
  renderFragment(ctx, input) {
    const charWidth = Number(input.params.charWidth ?? 11);
    const warp = Number(input.params.warpRoughness ?? 8);
    const emberGlow = Number(input.params.emberGlow ?? 0.7);
    const charColor = String(input.params.charColor ?? '#1b1008');

    const burntPoly: PolygonWithHoles = {
      outer: buildWarpedRing(input.mask.outer, input.seed, warp, false),
      holes: input.mask.holes.map((h, i) =>
        buildWarpedRing(h, (input.seed + (i + 1) * 4211) >>> 0, warp, true)
      ),
    };

    ctx.save();
    tracePolygonOnContext(ctx, burntPoly, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');

    // Draw photo
    drawAlignedSourceImage(ctx, input);

    // Inner scorch & char bands (clipped strictly inside burntPoly)
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (emberGlow > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      tracePolygonOnContext(ctx, burntPoly, input.offsetX, input.offsetY, input.scale);
      ctx.lineWidth = charWidth * 2.5 * input.scale;
      ctx.strokeStyle = `rgba(176, 94, 24, ${(0.42 * emberGlow).toFixed(3)})`;
      ctx.stroke();

      ctx.lineWidth = charWidth * 1.5 * input.scale;
      ctx.strokeStyle = `rgba(92, 42, 12, ${(0.62 * emberGlow).toFixed(3)})`;
      ctx.stroke();
      ctx.restore();
    }

    // Crisp outer char crust
    tracePolygonOnContext(ctx, burntPoly, input.offsetX, input.offsetY, input.scale);
    ctx.lineWidth = Math.max(2, charWidth * 0.72 * input.scale);
    ctx.strokeStyle = charColor;
    ctx.stroke();

    ctx.restore();
  },
};
