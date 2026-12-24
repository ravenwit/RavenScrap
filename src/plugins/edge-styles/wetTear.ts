import type { EdgeStylePlugin } from '@core/registries/registry';
import type { PolygonWithHoles, Ring2D } from '@core/document/types';
import { fbm1D } from '@core/prng/noise';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { drawAlignedSourceImage, tracePolygonOnContext } from './edgePathHelpers';

function buildWetFibrousRing(
  ring: Ring2D,
  seed: number,
  roughness: number,
  extraOffset: number,
  isHole: boolean
): Ring2D {
  const verts = subdivideRingWithNormals(ring, 4.5, isHole ? -1 : 1);
  if (verts.length < 3) return ring;

  return verts.map(({ point, normal, arcLength }) => {
    const wave = fbm1D(seed, arcLength * 0.032, 4, 2.05, 0.55);
    const fine = fbm1D((seed + 6151) >>> 0, arcLength * 0.16, 2);
    const disp = wave * roughness + fine * (roughness * 0.25) + extraOffset;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

export const wetTearEdgeStyle: EdgeStylePlugin = {
  id: 'wet-tear',
  name: 'Wet-Tear / Bleed',
  description: 'Soft feathered cotton-rag watercolor tear with organic moisture fade.',
  paramsSchema: [
    {
      key: 'featherWidth',
      label: 'Feather Bleed',
      type: 'number',
      defaultValue: 14,
      min: 3,
      max: 34,
      step: 1,
      unit: 'px',
    },
    {
      key: 'roughness',
      label: 'Deckle Wave',
      type: 'number',
      defaultValue: 9,
      min: 0,
      max: 24,
      step: 0.5,
      unit: 'px',
    },
  ],
  getPadding(params) {
    const feather = Number(params.featherWidth ?? 14);
    const roughness = Number(params.roughness ?? 9);
    return Math.ceil(roughness * 1.4 + feather * 0.8 + 6);
  },
  renderFragment(ctx, input) {
    const featherWidth = Number(input.params.featherWidth ?? 14);
    const roughness = Number(input.params.roughness ?? 9);

    const wetPoly: PolygonWithHoles = {
      outer: buildWetFibrousRing(input.mask.outer, input.seed, roughness, featherWidth * 0.25, false),
      holes: input.mask.holes.map((h, i) =>
        buildWetFibrousRing(h, (input.seed + (i + 1) * 5113) >>> 0, roughness, featherWidth * 0.25, true)
      ),
    };

    // Draw photo inside organic deckle contour
    ctx.save();
    tracePolygonOnContext(ctx, wetPoly, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');
    drawAlignedSourceImage(ctx, input);

    // Multi-pass soft destination-out feathering along the perimeter
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const frac = s / steps;
      tracePolygonOnContext(ctx, wetPoly, input.offsetX, input.offsetY, input.scale);
      ctx.lineWidth = featherWidth * 2 * frac * input.scale;
      // Progressive alpha erodes outer perimeter smoothly to 0 while leaving center 100% opaque
      ctx.strokeStyle = `rgba(0, 0, 0, ${(0.28 * (1 - frac * 0.55)).toFixed(3)})`;
      ctx.stroke();
    }

    ctx.restore();
  },
};
