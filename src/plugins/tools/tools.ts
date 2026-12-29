import type { ToolOverlayContext, ToolPlugin } from '@core/registries/registry';
import { buildPresetShapeLoop, type PresetShapeKind } from '@core/geometry/cutAndRip';
import type { Point2D } from '@core/document/types';
import { getGradientMidpointHandle } from '@engine/mask/maskGradientEngine';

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

export const photoCropTool: ToolPlugin = {
  id: 'photo-crop',
  name: 'Crop & Straighten',
  shortLabel: 'Crop',
  description:
    'Non-destructively crop and straighten photos or video clips with aspect ratio presets, rule-of-thirds grid, and pixel precision (Enter to Apply, Esc to Cancel).',
  iconName: 'Crop',
  shortcut: 'K',
  cursor: 'crosshair',
  paramsSchema: [],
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
  group: 'cut',
  groupLabel: 'Cut',
  groupShortcut: 'C',
  groupOrder: 0,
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
  group: 'cut',
  groupLabel: 'Cut',
  groupShortcut: 'C',
  groupOrder: 1,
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
  shortLabel: 'Shape',
  description:
    'Drag a geometric or craft shape (circle, rectangle, heart, star, triangle) to punch out a styled fragment.',
  iconName: 'Shapes',
  shortcut: 'S',
  cursor: 'crosshair',
  group: 'cut',
  groupLabel: 'Cut',
  groupShortcut: 'C',
  groupOrder: 2,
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
  group: 'mask',
  groupLabel: 'Mask',
  groupShortcut: 'M',
  groupOrder: 0,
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

export const maskGradientTool: ToolPlugin = {
  id: 'mask-gradient',
  name: 'Mask Gradient',
  shortLabel: 'Gradient',
  description:
    'Drag Photoshop-style Linear, Radial, or Reflected gradients onto any mask. Drag endpoints or midpoint diamond live; hold Shift to snap 15°; press X to reverse.',
  iconName: 'Blend',
  shortcut: 'G',
  cursor: 'crosshair',
  group: 'mask',
  groupLabel: 'Mask',
  groupShortcut: 'M',
  groupOrder: 1,
  paramsSchema: [
    {
      key: 'gradientKind',
      label: 'Gradient Style',
      type: 'select',
      defaultValue: 'linear',
      options: [
        { label: 'Linear Fade', value: 'linear' },
        { label: 'Radial Spotlight / Vignette', value: 'radial' },
        { label: 'Reflected / Horizon Band', value: 'reflected' },
      ],
    },
    {
      key: 'gradientMode',
      label: 'Mask Blend Mode',
      type: 'select',
      defaultValue: 'add',
      options: [
        { label: '+ Reveal (White → Transparent)', value: 'add' },
        { label: '− Fade Out (Keep → Transparent)', value: 'subtract' },
        { label: 'Replace Mask (White → Black)', value: 'replace' },
      ],
    },
    {
      key: 'midpoint',
      label: 'Midpoint Balance',
      type: 'number',
      defaultValue: 50,
      min: 10,
      max: 90,
      step: 2,
      unit: '%',
    },
    {
      key: 'smoothness',
      label: 'Smooth S-Curve Falloff',
      type: 'number',
      defaultValue: 100,
      min: 0,
      max: 100,
      step: 5,
      unit: '%',
    },
    {
      key: 'opacity',
      label: 'Gradient Strength',
      type: 'number',
      defaultValue: 100,
      min: 5,
      max: 100,
      step: 5,
      unit: '%',
    },
    {
      key: 'reversed',
      label: 'Reverse Direction (X)',
      type: 'boolean',
      defaultValue: false,
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    const gizmo = overlay.activeGradientGizmo;
    if (!gizmo) return;

    const { ctx, viewportZoom } = overlay;
    const inv = 1 / Math.max(0.05, viewportZoom);
    const { startCanvas: p0, endCanvas: p1, midpoint, kind, reversed } = gizmo;
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return;

    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const midPt = getGradientMidpointHandle(p0, p1, midpoint);

    ctx.save();

    // 1. Auxiliary geometric guides (Radial outer/midpoint rings, or Linear/Reflected perpendicular planes)
    if (kind === 'radial') {
      ctx.beginPath();
      ctx.arc(p0[0], p0[1], len, 0, Math.PI * 2);
      ctx.lineWidth = 2.6 * inv;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.58)';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p0[0], p0[1], len, 0, Math.PI * 2);
      ctx.lineWidth = 1.4 * inv;
      ctx.setLineDash([6 * inv, 5 * inv]);
      ctx.strokeStyle = '#f59e0b';
      ctx.stroke();

      // 50% falloff inner ring
      ctx.beginPath();
      ctx.arc(p0[0], p0[1], len * midpoint, 0, Math.PI * 2);
      ctx.lineWidth = 1 * inv;
      ctx.setLineDash([3 * inv, 4 * inv]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      const wing = Math.min(90 * inv, Math.max(28 * inv, len * 0.42));
      const drawPerpGuide = (anchor: Point2D, alpha: number, dashed: boolean) => {
        ctx.beginPath();
        ctx.moveTo(anchor[0] - nx * wing, anchor[1] - ny * wing);
        ctx.lineTo(anchor[0] + nx * wing, anchor[1] + ny * wing);
        ctx.lineWidth = 2.2 * inv;
        ctx.strokeStyle = `rgba(0, 0, 0, ${alpha * 0.7})`;
        ctx.setLineDash([]);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(anchor[0] - nx * wing, anchor[1] - ny * wing);
        ctx.lineTo(anchor[0] + nx * wing, anchor[1] + ny * wing);
        ctx.lineWidth = 1.2 * inv;
        if (dashed) ctx.setLineDash([4 * inv, 4 * inv]);
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawPerpGuide(p0, 0.78, false);
      drawPerpGuide(p1, 0.62, true);

      if (kind === 'reflected') {
        const mirrorEnd: Point2D = [p0[0] - dx, p0[1] - dy];
        drawPerpGuide(mirrorEnd, 0.62, true);

        // Mirrored half-axis stem
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(mirrorEnd[0], mirrorEnd[1]);
        ctx.lineWidth = 2.6 * inv;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.stroke();
        ctx.lineWidth = 1.3 * inv;
        ctx.setLineDash([4 * inv, 4 * inv]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 2. Primary gradient spine p0 -> p1
    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineWidth = 3.6 * inv;
    ctx.strokeStyle = 'rgba(15, 14, 13, 0.78)';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineWidth = 1.8 * inv;
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();

    // 3. Midpoint Diamond Handle (45° rotated square)
    const diamondR = 5.6 * inv;
    ctx.save();
    ctx.translate(midPt[0], midPt[1]);
    ctx.rotate(Math.atan2(dy, dx) + Math.PI / 4);
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#141417';
    ctx.lineWidth = 1.8 * inv;
    ctx.beginPath();
    ctx.rect(-diamondR * 0.75, -diamondR * 0.75, diamondR * 1.5, diamondR * 1.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 4. Start & End Endpoint Handles (White fill = 100% mask side, Dark fill = 0% fade side)
    const drawEndpoint = (pt: Point2D, isWhiteSide: boolean, isHighlighted: boolean) => {
      const r = (isHighlighted ? 7.4 : 6.4) * inv;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], r + 1.4 * inv, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(pt[0], pt[1], r, 0, Math.PI * 2);
      ctx.fillStyle = isWhiteSide ? '#ffffff' : '#18181b';
      ctx.fill();
      ctx.lineWidth = 2 * inv;
      ctx.strokeStyle = isHighlighted ? '#fbbf24' : '#f59e0b';
      ctx.stroke();
    };

    drawEndpoint(p0, !reversed, gizmo.activeHandle === 'start');
    drawEndpoint(p1, reversed, gizmo.activeHandle === 'end');

    ctx.restore();
  },
};

export const maskObjectTool: ToolPlugin = {
  id: 'mask-object',
  name: 'Object & Cutout Mask',
  shortLabel: 'Object',
  description:
    'Mask using any Cutout Object in your project (drag, resize & rotate live), Magic Object Wand (click & drag tolerance), Lasso, or Preset Shapes.',
  iconName: 'WandSparkles',
  shortcut: 'W',
  cursor: 'crosshair',
  group: 'mask',
  groupLabel: 'Mask',
  groupShortcut: 'M',
  groupOrder: 2,
  paramsSchema: [
    {
      key: 'objectMethod',
      label: 'Selection Method',
      type: 'select',
      defaultValue: 'cutout',
      options: [
        { label: 'Project Cutout / Layer Shape', value: 'cutout' },
        { label: 'Magic Object Wand (Click / Drag)', value: 'wand' },
        { label: 'Freehand Object Lasso', value: 'lasso' },
        { label: 'Preset Shape Stamp', value: 'shape' },
      ],
    },
    {
      key: 'booleanMode',
      label: 'Mask Action (Alt toggles +/-)',
      type: 'select',
      defaultValue: 'replace',
      options: [
        { label: 'Replace Whole Mask', value: 'replace' },
        { label: '+ Add / Combine Shape', value: 'add' },
        { label: '− Punch Out Hole', value: 'subtract' },
        { label: '∩ Clip Inside Shape', value: 'intersect' },
      ],
    },
    {
      key: 'tolerance',
      label: 'Color Tolerance ([ / ])',
      type: 'number',
      defaultValue: 24,
      min: 2,
      max: 100,
      step: 1,
      unit: '%',
    },
    {
      key: 'edgeAwareness',
      label: 'Object Edge Barrier',
      type: 'number',
      defaultValue: 60,
      min: 0,
      max: 100,
      step: 5,
      unit: '%',
    },
    {
      key: 'contiguous',
      label: 'Single Connected Object',
      type: 'boolean',
      defaultValue: true,
    },
    {
      key: 'shapeKind',
      label: 'Stamp Shape',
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
      key: 'feather',
      label: 'Edge Softness',
      type: 'number',
      defaultValue: 1,
      min: 0,
      max: 24,
      step: 1,
      unit: 'px',
    },
  ],
  renderOverlay(overlay: ToolOverlayContext) {
    const method = String(overlay.toolParams.objectMethod ?? 'cutout');
    if (method === 'cutout') {
      // Live Cutout Stamp Gizmo is rendered directly by compositor when activeCutoutStampGizmo is set
      return;
    }
    const rawBool = String(overlay.toolParams.booleanMode ?? 'add');
    const effectiveBool =
      overlay.altPressed && rawBool !== 'subtract'
        ? 'subtract'
        : overlay.altPressed && rawBool === 'subtract'
          ? 'add'
          : rawBool;
    const accentColor = effectiveBool === 'subtract' ? '#f87171' : '#34d399';

    if (method === 'lasso') {
      if (overlay.activeStroke.length >= 2) {
        strokeDashedPolyline(
          overlay.ctx,
          overlay.activeStroke,
          overlay.viewportZoom,
          true,
          accentColor
        );
      }
      return;
    }

    if (method === 'shape') {
      if (overlay.dragStart && overlay.dragCurrent) {
        const kind = String(overlay.toolParams.shapeKind ?? 'ellipse') as PresetShapeKind;
        const loop = buildPresetShapeLoop(kind, overlay.dragStart, overlay.dragCurrent);
        if (loop.length >= 3) {
          strokeDashedPolyline(overlay.ctx, loop, overlay.viewportZoom, true, accentColor);
        }
      }
      return;
    }

    // Magic Object Wand overlay: live tolerance scrub badge or hover +/- reticle
    const { ctx, viewportZoom, wandFeedback, hoverCanvasPt } = overlay;
    const inv = 1 / Math.max(0.05, viewportZoom);

    if (wandFeedback) {
      const { seedCanvas, currentCanvas, tolerance, mode } = wandFeedback;
      const badgeColor = mode === 'subtract' ? '#f87171' : '#fbbf24';
      ctx.save();

      // Tether line from seed click to current scrub position
      ctx.beginPath();
      ctx.moveTo(seedCanvas[0], seedCanvas[1]);
      ctx.lineTo(currentCanvas[0], currentCanvas[1]);
      ctx.lineWidth = 1.6 * inv;
      ctx.setLineDash([4 * inv, 3 * inv]);
      ctx.strokeStyle = badgeColor;
      ctx.stroke();
      ctx.setLineDash([]);

      // Seed target ring
      ctx.beginPath();
      ctx.arc(seedCanvas[0], seedCanvas[1], 6 * inv, 0, Math.PI * 2);
      ctx.lineWidth = 2 * inv;
      ctx.strokeStyle = '#141417';
      ctx.stroke();
      ctx.lineWidth = 1.4 * inv;
      ctx.strokeStyle = badgeColor;
      ctx.stroke();

      // Floating HUD readout pill above cursor
      const text = `${mode === 'subtract' ? '−' : '+'} Tolerance ${Math.round(tolerance)}%`;
      ctx.font = `600 ${Math.round(11.5 * inv)}px Inter, -apple-system, sans-serif`;
      const padX = 8 * inv;
      const boxH = 21 * inv;
      const textW = ctx.measureText(text).width;
      const boxW = textW + padX * 2;
      const bx = currentCanvas[0] - boxW * 0.5;
      const by = currentCanvas[1] - 28 * inv;

      ctx.fillStyle = 'rgba(20, 20, 24, 0.92)';
      ctx.strokeStyle = badgeColor;
      ctx.lineWidth = 1.2 * inv;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 6 * inv);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + padX, by + boxH * 0.5);

      ctx.restore();
      return;
    }

    if (hoverCanvasPt) {
      ctx.save();
      const r = 7 * inv;
      ctx.beginPath();
      ctx.arc(hoverCanvasPt[0], hoverCanvasPt[1], r, 0, Math.PI * 2);
      ctx.lineWidth = 2 * inv;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      ctx.stroke();
      ctx.lineWidth = 1.2 * inv;
      ctx.strokeStyle = accentColor;
      ctx.stroke();
      ctx.restore();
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
