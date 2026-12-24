import type { EdgeStylePlugin } from '@core/registries/registry';
import type { PolygonWithHoles, Ring2D } from '@core/document/types';
import { fbm1D } from '@core/prng/noise';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { drawAlignedSourceImage, tracePolygonOnContext } from './edgePathHelpers';

function buildTornRingPair(
  ring: Ring2D,
  seed: number,
  roughness: number,
  fiberWidth: number,
  octaves: number,
  isHole: boolean
): { outerPulp: Ring2D; innerPhoto: Ring2D } {
  const stepPx = 4.5;
  // For holes, outward from the solid fragment material points INTO the hole (outwardSign = -1)
  const verts = subdivideRingWithNormals(ring, stepPx, isHole ? -1 : 1);
  if (verts.length < 3) {
    return { outerPulp: ring, innerPhoto: ring };
  }

  const outerPulp: Ring2D = [];
  const innerPhoto: Ring2D = [];
  const freq = 0.042;

  for (let i = 0; i < verts.length; i++) {
    const { point, normal, arcLength } = verts[i];
    const baseWave = fbm1D(seed, arcLength * freq, octaves, 2.15, 0.52);
    const fiberJitter = fbm1D((seed + 4919) >>> 0, arcLength * 0.22, 2, 2.3, 0.55);
    // Asymmetric variation so exposed white paper bevel widens & narrows organically like real torn photo paper
    const bevelMod = 0.55 + 0.75 * Math.max(0, fbm1D((seed + 9973) >>> 0, arcLength * 0.025, 2));

    const innerDisp = baseWave * roughness * 0.8;
    const outerDisp = innerDisp + fiberWidth * bevelMod + Math.abs(fiberJitter) * (fiberWidth * 0.42 + roughness * 0.18);

    innerPhoto.push([
      point[0] + normal[0] * innerDisp,
      point[1] + normal[1] * innerDisp,
    ]);
    outerPulp.push([
      point[0] + normal[0] * outerDisp,
      point[1] + normal[1] * outerDisp,
    ]);
  }

  return { outerPulp, innerPhoto };
}

export const tornPaperEdgeStyle: EdgeStylePlugin = {
  id: 'torn-paper',
  name: 'Torn Paper',
  description: 'Organic hand-torn photo edge with fibrous exposed paper pulp bevel.',
  paramsSchema: [
    {
      key: 'roughness',
      label: 'Tear Roughness',
      type: 'number',
      defaultValue: 7,
      min: 0,
      max: 26,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'fiberWidth',
      label: 'Paper Pulp Rim',
      type: 'number',
      defaultValue: 5,
      min: 0,
      max: 22,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'paperColor',
      label: 'Paper Core Color',
      type: 'color',
      defaultValue: '#f7f3ea',
    },
    {
      key: 'detail',
      label: 'Fiber Detail',
      type: 'number',
      defaultValue: 3,
      min: 1,
      max: 5,
      step: 1,
    },
  ],
  getPadding(params) {
    const roughness = Number(params.roughness ?? 7);
    const fiberWidth = Number(params.fiberWidth ?? 5);
    return Math.ceil(roughness * 1.4 + fiberWidth * 2.1 + 6);
  },
  renderFragment(ctx, input) {
    const roughness = Number(input.params.roughness ?? 7);
    const fiberWidth = Number(input.params.fiberWidth ?? 5);
    const paperColor = String(input.params.paperColor ?? '#f7f3ea');
    const detail = Math.min(5, Math.max(1, Math.round(Number(input.params.detail ?? 3))));

    const outerPair = buildTornRingPair(
      input.mask.outer,
      input.seed,
      roughness,
      fiberWidth,
      detail,
      false
    );
    const holePairs = input.mask.holes.map((h, idx) =>
      buildTornRingPair(h, (input.seed + (idx + 1) * 3571) >>> 0, roughness, fiberWidth, detail, true)
    );

    const pulpPoly: PolygonWithHoles = {
      outer: outerPair.outerPulp,
      holes: holePairs.map((p) => p.outerPulp),
    };
    const photoPoly: PolygonWithHoles = {
      outer: outerPair.innerPhoto,
      holes: holePairs.map((p) => p.innerPhoto),
    };

    // Pass 1: Exposed fibrous paper core
    if (fiberWidth > 0.1 || roughness > 0.1) {
      ctx.save();
      tracePolygonOnContext(ctx, pulpPoly, input.offsetX, input.offsetY, input.scale);
      ctx.fillStyle = paperColor;
      ctx.fill('evenodd');

      // Subtle inner pulp fiber texture hairline
      ctx.lineWidth = Math.max(0.75, 1.1 * input.scale);
      ctx.strokeStyle = 'rgba(120, 108, 90, 0.16)';
      ctx.stroke();
      ctx.restore();
    }

    // Pass 2: Clipped photo emulsion layer
    ctx.save();
    tracePolygonOnContext(ctx, photoPoly, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');
    drawAlignedSourceImage(ctx, input);

    // Subtle emulsion tear highlight along inner boundary
    if (fiberWidth > 0.5) {
      tracePolygonOnContext(ctx, photoPoly, input.offsetX, input.offsetY, input.scale);
      ctx.lineWidth = Math.max(0.8, 1.4 * input.scale);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.stroke();
    }
    ctx.restore();
  },
};
