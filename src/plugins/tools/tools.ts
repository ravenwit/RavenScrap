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

export const maskBrushTool: ToolPlugin = {
  id: 'mask-brush',
  name: 'Mask & Brush',
  shortLabel: 'Brush',
  description:
    'Paint Layer Transparency Masks or Local Adjustment Masks using 5 craft & studio brush styles. Hold Alt/Option to erase; [ and ] resize.',
  iconName: 'Paintbrush',
  shortcut: 'B',
  cursor: 'none',
  paramsSchema: [
    {
      key: 'brushMode',
      label: 'Stroke Mode (X to toggle)',
      type: 'select',
      defaultValue: 'paint',
      options: [
        { label: 'Paint / Reveal (+)', value: 'paint' },
        { label: 'Erase / Subtract (-)', value: 'erase' },
      ],
    },
    {
      key: 'brushStyle',
      label: 'Brush Tip Style',
      type: 'select',
      defaultValue: 'soft-round',
      options: [
        { label: 'Soft Airbrush', value: 'soft-round' },
        { label: 'Hard Studio Round', value: 'hard-round' },
        { label: 'Chalk / Charcoal Tooth', value: 'chalk' },
        { label: 'Watercolor Wash', value: 'watercolor' },
        { label: 'Stipple / Splatter', value: 'stipple' },
      ],
    },
    {
      key: 'size',
      label: 'Brush Size ([ / ])',
      type: 'number',
      defaultValue: 72,
      min: 6,
      max: 400,
      step: 2,
      unit: 'px',
    },
    {
      key: 'hardness',
      label: 'Hardness / Edge',
      type: 'number',
      defaultValue: 30,
      min: 0,
      max: 100,
      step: 5,
      unit: '%',
    },
    {
      key: 'flow',
      label: 'Flow / Strength',
      type: 'number',
      defaultValue: 75,
      min: 5,
      max: 100,
      step: 5,
      unit: '%',
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    const pt = overlay.hoverCanvasPt;
    if (!pt) return;
    const inv = 1 / Math.max(0.05, overlay.viewportZoom);
    const sizeCanvas = Number(overlay.toolParams.size ?? 72);
    const radius = Math.max(2 * inv, sizeCanvas * 0.5);
    const hardness = Number(overlay.toolParams.hardness ?? 30) / 100;
    const rawMode = String(overlay.toolParams.brushMode ?? 'paint');
    const isErase = overlay.altPressed ? rawMode === 'paint' : rawMode === 'erase';

    const { ctx } = overlay;
    ctx.save();

    // Outer contrast shadow ring
    ctx.beginPath();
    ctx.arc(pt[0], pt[1], radius, 0, Math.PI * 2);
    ctx.lineWidth = 2.4 * inv;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.stroke();

    // Main outer brush boundary
    ctx.beginPath();
    ctx.arc(pt[0], pt[1], radius, 0, Math.PI * 2);
    ctx.lineWidth = 1.3 * inv;
    ctx.strokeStyle = isErase ? '#f87171' : '#f8fafc';
    ctx.stroke();

    // Inner hardness feather ring
    if (hardness > 0.08 && hardness < 0.94) {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], radius * hardness, 0, Math.PI * 2);
      ctx.lineWidth = 1 * inv;
      ctx.setLineDash([3 * inv, 3 * inv]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Center + or - indicator
    const cross = Math.min(4.5 * inv, radius * 0.4);
    ctx.beginPath();
    ctx.moveTo(pt[0] - cross, pt[1]);
    ctx.lineTo(pt[0] + cross, pt[1]);
    if (!isErase) {
      ctx.moveTo(pt[0], pt[1] - cross);
      ctx.lineTo(pt[0], pt[1] + cross);
    }
    ctx.lineWidth = 1.5 * inv;
    ctx.strokeStyle = isErase ? '#fca5a5' : '#fbbf24';
    ctx.stroke();

    ctx.restore();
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
