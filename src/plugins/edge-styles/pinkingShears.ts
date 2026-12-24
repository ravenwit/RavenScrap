import type { EdgeStylePlugin } from '@core/registries/registry';
import type { PolygonWithHoles, Ring2D } from '@core/document/types';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { drawAlignedSourceImage, tracePolygonOnContext } from './edgePathHelpers';

function buildCraftScissorRing(
  ring: Ring2D,
  toothSize: number,
  toothDepth: number,
  pattern: string,
  extraOffset: number,
  isHole: boolean
): Ring2D {
  const period = Math.max(4, toothSize);
  const step = Math.max(1.8, period * 0.22);
  const verts = subdivideRingWithNormals(ring, step, isHole ? -1 : 1);
  if (verts.length < 3) return ring;

  return verts.map(({ point, normal, arcLength }) => {
    const t = ((arcLength / period) % 1 + 1) % 1;
    const wave =
      pattern === 'scallop'
        ? 2 * Math.abs(Math.sin(Math.PI * t)) - 1
        : 1 - 4 * Math.abs(t - 0.5);
    const disp = wave * (toothDepth * 0.5) + extraOffset;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

export const pinkingShearsEdgeStyle: EdgeStylePlugin = {
  id: 'pinking-shears',
  name: 'Pinking Shears',
  description: 'Rhythmic zig-zag or scalloped craft-scissor teeth along the border.',
  paramsSchema: [
    {
      key: 'pattern',
      label: 'Blade Pattern',
      type: 'select',
      defaultValue: 'zigzag',
      options: [
        { label: 'Zig-Zag Teeth', value: 'zigzag' },
        { label: 'Scallop Wave', value: 'scallop' },
      ],
    },
    {
      key: 'toothSize',
      label: 'Tooth Spacing',
      type: 'number',
      defaultValue: 14,
      min: 6,
      max: 36,
      step: 1,
      unit: 'px',
    },
    {
      key: 'toothDepth',
      label: 'Tooth Depth',
      type: 'number',
      defaultValue: 8,
      min: 2,
      max: 22,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'borderWidth',
      label: 'Paper Trim',
      type: 'number',
      defaultValue: 3,
      min: 0,
      max: 16,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'borderColor',
      label: 'Trim Color',
      type: 'color',
      defaultValue: '#fbf8f1',
    },
  ],
  getPadding(params) {
    const depth = Number(params.toothDepth ?? 8);
    const border = Number(params.borderWidth ?? 3);
    return Math.ceil(depth + border + 5);
  },
  renderFragment(ctx, input) {
    const pattern = String(input.params.pattern ?? 'zigzag');
    const toothSize = Number(input.params.toothSize ?? 14);
    const toothDepth = Number(input.params.toothDepth ?? 8);
    const borderWidth = Number(input.params.borderWidth ?? 3);
    const borderColor = String(input.params.borderColor ?? '#fbf8f1');

    if (borderWidth > 0.1) {
      const outerPoly: PolygonWithHoles = {
        outer: buildCraftScissorRing(
          input.mask.outer,
          toothSize,
          toothDepth,
          pattern,
          borderWidth,
          false
        ),
        holes: input.mask.holes.map((h) =>
          buildCraftScissorRing(h, toothSize, toothDepth, pattern, borderWidth, true)
        ),
      };
      ctx.save();
      tracePolygonOnContext(ctx, outerPoly, input.offsetX, input.offsetY, input.scale);
      ctx.fillStyle = borderColor;
      ctx.fill('evenodd');
      ctx.restore();
    }

    const photoPoly: PolygonWithHoles = {
      outer: buildCraftScissorRing(input.mask.outer, toothSize, toothDepth, pattern, 0, false),
      holes: input.mask.holes.map((h) =>
        buildCraftScissorRing(h, toothSize, toothDepth, pattern, 0, true)
      ),
    };

    ctx.save();
    tracePolygonOnContext(ctx, photoPoly, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');
    drawAlignedSourceImage(ctx, input);
    ctx.restore();
  },
};
