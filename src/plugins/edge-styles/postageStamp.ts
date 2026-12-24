import type { EdgeStylePlugin } from '@core/registries/registry';
import type { Point2D, PolygonWithHoles, Ring2D } from '@core/document/types';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { drawAlignedSourceImage, toBitmapPoint, tracePolygonOnContext } from './edgePathHelpers';

function buildOffsetRing(ring: Ring2D, offsetPx: number, isHole: boolean): Ring2D {
  const verts = subdivideRingWithNormals(ring, 8, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal }) => [
    point[0] + normal[0] * offsetPx,
    point[1] + normal[1] * offsetPx,
  ]);
}

function samplePerforationCenters(
  ring: Ring2D,
  offsetPx: number,
  spacingPx: number,
  isHole: boolean
): Point2D[] {
  const safeSpacing = Math.max(8, spacingPx);
  const verts = subdivideRingWithNormals(ring, 3, isHole ? -1 : 1);
  if (verts.length < 3) return [];

  const centers: Point2D[] = [];
  let nextArc = safeSpacing * 0.5;
  for (const v of verts) {
    if (v.arcLength >= nextArc) {
      centers.push([
        v.point[0] + v.normal[0] * offsetPx,
        v.point[1] + v.normal[1] * offsetPx,
      ]);
      nextArc += safeSpacing;
    }
  }
  return centers;
}

export const postageStampEdgeStyle: EdgeStylePlugin = {
  id: 'postage-stamp',
  name: 'Postage Stamp',
  description: 'Classic perforated stamp margin with punched circular teeth.',
  paramsSchema: [
    {
      key: 'marginWidth',
      label: 'Stamp Margin',
      type: 'number',
      defaultValue: 16,
      min: 6,
      max: 38,
      step: 1,
      unit: 'px',
    },
    {
      key: 'holeRadius',
      label: 'Punch Radius',
      type: 'number',
      defaultValue: 4.5,
      min: 2,
      max: 14,
      step: 0.5,
      unit: 'px',
    },
    {
      key: 'holeSpacing',
      label: 'Punch Spacing',
      type: 'number',
      defaultValue: 15,
      min: 8,
      max: 40,
      step: 1,
      unit: 'px',
    },
    {
      key: 'paperColor',
      label: 'Stamp Paper',
      type: 'color',
      defaultValue: '#faf6ec',
    },
  ],
  getPadding(params) {
    const margin = Number(params.marginWidth ?? 16);
    const radius = Number(params.holeRadius ?? 4.5);
    return Math.ceil(margin + radius + 4);
  },
  renderFragment(ctx, input) {
    const marginWidth = Number(input.params.marginWidth ?? 16);
    const holeRadius = Number(input.params.holeRadius ?? 4.5);
    const holeSpacing = Number(input.params.holeSpacing ?? 15);
    const paperColor = String(input.params.paperColor ?? '#faf6ec');

    const stampOuterPoly: PolygonWithHoles = {
      outer: buildOffsetRing(input.mask.outer, marginWidth, false),
      holes: input.mask.holes.map((h) => buildOffsetRing(h, marginWidth, true)),
    };

    // Pass 1: Stamp paper backing
    ctx.save();
    tracePolygonOnContext(ctx, stampOuterPoly, input.offsetX, input.offsetY, input.scale);
    ctx.fillStyle = paperColor;
    ctx.fill('evenodd');
    ctx.restore();

    // Pass 2: Punch out circular perforations along outer stamp boundary
    const holeCenters: Point2D[] = [
      ...samplePerforationCenters(input.mask.outer, marginWidth, holeSpacing, false),
      ...input.mask.holes.flatMap((h) =>
        samplePerforationCenters(h, marginWidth, holeSpacing, true)
      ),
    ];

    if (holeCenters.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      const rScaled = holeRadius * input.scale;
      for (const center of holeCenters) {
        const [bx, by] = toBitmapPoint(center, input.offsetX, input.offsetY, input.scale);
        ctx.moveTo(bx + rScaled, by);
        ctx.arc(bx, by, rScaled, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
    }

    // Pass 3: Inner photo artwork + subtle vintage frame rule
    ctx.save();
    tracePolygonOnContext(ctx, input.mask, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');
    drawAlignedSourceImage(ctx, input);
    ctx.restore();

    ctx.save();
    tracePolygonOnContext(ctx, input.mask, input.offsetX, input.offsetY, input.scale);
    ctx.lineWidth = Math.max(1, 1.2 * input.scale);
    ctx.strokeStyle = 'rgba(80, 68, 52, 0.28)';
    ctx.stroke();
    ctx.restore();
  },
};
