import type { EdgeStylePlugin } from '@core/registries/registry';
import { drawAlignedSourceImage, tracePolygonOnContext } from './edgePathHelpers';

export const cleanEdgeStyle: EdgeStylePlugin = {
  id: 'clean',
  name: 'Clean Cut',
  description: 'Crisp razor-blade or precision craft-knife cutout with optional border.',
  paramsSchema: [
    {
      key: 'borderWidth',
      label: 'Border Width',
      type: 'number',
      defaultValue: 0,
      min: 0,
      max: 24,
      step: 1,
      unit: 'px',
    },
    {
      key: 'borderColor',
      label: 'Border Color',
      type: 'color',
      defaultValue: '#ffffff',
    },
  ],
  getPadding(params) {
    const bw = Number(params.borderWidth ?? 0);
    return Math.ceil(bw + 2);
  },
  renderFragment(ctx, input) {
    const bw = Number(input.params.borderWidth ?? 0);
    const borderColor = String(input.params.borderColor ?? '#ffffff');

    if (bw > 0) {
      ctx.save();
      tracePolygonOnContext(ctx, input.mask, input.offsetX, input.offsetY, input.scale);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = bw * 2 * input.scale;
      ctx.strokeStyle = borderColor;
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    tracePolygonOnContext(ctx, input.mask, input.offsetX, input.offsetY, input.scale);
    ctx.clip('evenodd');
    drawAlignedSourceImage(ctx, input);
    ctx.restore();
  },
};
