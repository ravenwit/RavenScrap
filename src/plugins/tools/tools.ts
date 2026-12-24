import type { ToolOverlayContext, ToolPlugin } from '@core/registries/registry';
import { buildPresetShapeLoop, type PresetShapeKind } from '@core/geometry/cutAndRip';
import type { Point2D } from '@core/document/types';

function strokeDashedPolyline(
  ctx: CanvasRenderingContext2D,
  points: Point2D[],
  zoom: number,
  closed: boolean,
  primaryColor: string
): void {
  if (points.length < 2) return;
  const inv = 1 / Math.max(0.05, zoom);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i][0], points[i][1]);
  }
  if (closed) ctx.closePath();

  // Dark contrast halo underneath so stroke is visible on both bright white & dark photos
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 4 * inv;
  ctx.strokeStyle = 'rgba(15, 14, 13, 0.72)';
  ctx.setLineDash([]);
  ctx.stroke();

  if (closed) {
    ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
    ctx.fill();
  }

  // Crisp bright craft guide line on top
  ctx.lineWidth = 2 * inv;
  ctx.strokeStyle = primaryColor;
  ctx.setLineDash([7 * inv, 5 * inv]);
  ctx.stroke();

  // Start / end markers
  const r = 4.5 * inv;
  ctx.setLineDash([]);
  ctx.fillStyle = primaryColor;
  ctx.beginPath();
  ctx.arc(points[0][0], points[0][1], r, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export const selectTransformTool: ToolPlugin = {
  id: 'select-transform',
  name: 'Move & Transform',
  shortLabel: 'Select',
  description: 'Select, drag, resize, rotate, and flip torn photo fragments.',
  iconName: 'MousePointer2',
  shortcut: 'V',
  cursor: 'default',
  paramsSchema: [
    {
      key: 'lockAspect',
      label: 'Lock Aspect Ratio',
      type: 'boolean',
      defaultValue: true,
    },
  ],
};

export const ripLineTool: ToolPlugin = {
  id: 'rip-line',
  name: 'Paper Rip Line',
  shortLabel: 'Rip',
  description:
    'Draw a tear line across a photo piece to rip it into independent fragments—or switch to Multi-Rip to shatter along several lines at once.',
  iconName: 'Scissors',
  shortcut: 'R',
  cursor: 'crosshair',
  paramsSchema: [
    {
      key: 'ripMode',
      label: 'Rip Mode',
      type: 'select',
      defaultValue: 'single',
      options: [
        { label: 'Instant Single Rip', value: 'single' },
        { label: 'Multi-Rip (Shatter Lines)', value: 'multi' },
      ],
    },
    {
      key: 'targetScope',
      label: 'Target Layers',
      type: 'select',
      defaultValue: 'selected-or-top',
      options: [
        { label: 'Selected / Top Hit Piece', value: 'selected-or-top' },
        { label: 'All Unlocked Hit Pieces', value: 'all-hit' },
      ],
    },
    {
      key: 'nudgeDistance',
      label: 'Tear Separation Nudge',
      type: 'number',
      defaultValue: 8,
      min: 0,
      max: 30,
      step: 1,
      unit: 'px',
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    for (const queued of overlay.queuedStrokes) {
      strokeDashedPolyline(overlay.ctx, queued, overlay.viewportZoom, false, '#fb923c');
    }
    if (overlay.activeStroke.length >= 2) {
      strokeDashedPolyline(
        overlay.ctx,
        overlay.activeStroke,
        overlay.viewportZoom,
        false,
        '#facc15'
      );
    }
  },
};

export const freehandCutTool: ToolPlugin = {
  id: 'freehand-cut',
  name: 'Freehand Tear Cutout',
  shortLabel: 'Freehand',
  description:
    'Draw any freehand closed shape around part of a photo to cut or punch it out with your chosen edge style.',
  iconName: 'Lasso',
  shortcut: 'L',
  cursor: 'crosshair',
  paramsSchema: [
    {
      key: 'cutMode',
      label: 'Cutout Action',
      type: 'select',
      defaultValue: 'punch-and-split',
      options: [
        { label: 'Punch Out & Keep Remainder', value: 'punch-and-split' },
        { label: 'Keep Inside Only (Trim)', value: 'keep-inside' },
        { label: 'Extract Copy (Keep Whole Source)', value: 'extract-copy' },
      ],
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    if (overlay.activeStroke.length >= 2) {
      strokeDashedPolyline(
        overlay.ctx,
        overlay.activeStroke,
        overlay.viewportZoom,
        true,
        '#38bdf8'
      );
    }
  },
};

export const shapeCutTool: ToolPlugin = {
  id: 'shape-cut',
  name: 'Shape Tear Cutout',
  shortLabel: 'Shape Cut',
  description:
    'Drag a geometric or craft shape (circle, rectangle, heart, star, triangle) to punch out a styled fragment.',
  iconName: 'Shapes',
  shortcut: 'S',
  cursor: 'crosshair',
  paramsSchema: [
    {
      key: 'shapeKind',
      label: 'Shape',
      type: 'select',
      defaultValue: 'ellipse',
      options: [
        { label: 'Ellipse', value: 'ellipse' },
        { label: 'Circle', value: 'circle' },
        { label: 'Rectangle', value: 'rectangle' },
        { label: 'Heart', value: 'heart' },
        { label: '5-Point Star', value: 'star' },
        { label: 'Triangle', value: 'triangle' },
      ],
    },
    {
      key: 'cutMode',
      label: 'Cutout Action',
      type: 'select',
      defaultValue: 'punch-and-split',
      options: [
        { label: 'Punch Out & Keep Remainder', value: 'punch-and-split' },
        { label: 'Keep Inside Only (Trim)', value: 'keep-inside' },
        { label: 'Extract Copy (Keep Whole Source)', value: 'extract-copy' },
      ],
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    if (!overlay.dragStart || !overlay.dragCurrent) return;
    const kind = String(overlay.toolParams.shapeKind ?? 'ellipse') as PresetShapeKind;
    const loop = buildPresetShapeLoop(kind, overlay.dragStart, overlay.dragCurrent);
    if (loop.length >= 3) {
      strokeDashedPolyline(overlay.ctx, loop, overlay.viewportZoom, true, '#a78bfa');
    }
  },
};

export const panHandTool: ToolPlugin = {
  id: 'pan-hand',
  name: 'Pan Canvas',
  shortLabel: 'Pan',
  description: 'Drag to pan around the craft table (or hold Spacebar / two-finger touch anytime).',
  iconName: 'Hand',
  shortcut: 'H',
  cursor: 'grab',
  paramsSchema: [],
};
