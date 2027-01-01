import {
  createDefaultColorAdjustments,
  type FragmentLayer,
  type Point2D,
  type ProjectDocument,
  type Transform2D,
} from '@core/document/types';
import {
  getGroupById,
  isLayerEffectivelyLocked,
  isLayerEffectivelyVisible,
} from '@core/document/groups';
import type { CropHandleId } from '@core/geometry/crop';
import {
  computeSelectionOBB,
  type SelectionOBB,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import {
  canvasToSource,
  distance,
  getPolygonBounds,
  pointInPolygon,
  sourceToCanvas,
} from '@core/geometry/polygon';
import {
  backgroundRegistry,
  toolRegistry,
  type ActiveCropGizmoOverlay,
  type ActiveCutoutStampGizmoOverlay,
  type ActiveGradientGizmoOverlay,
  type WandLiveFeedbackOverlay,
} from '@core/registries/registry';
import {
  evaluateVideoFrameAtTick,
  sampleClipMotionPath,
  type EvaluatedMaskTransform,
  type EvaluatedTimelineFrame,
  type EvaluatedVideoClip,
} from '@core/timeline/evaluator';
import {
  linearRawCache,
  type LinearRawCacheInput,
} from '@engine/media/linearRawCache';
import { decodeRawLinearExportBuffer } from '@engine/media/rawDecoder';
import { VideoMediaPool } from '@engine/media/videoDecoderRuntime';
import {
  ensureRawAssetLinearLoaded,
  getStoredOrRuntimeOriginalBlob,
} from '@engine/storage/indexedDbStore';
import type { MaskRuntime } from '@engine/storage/maskStorage';
import {
  FragmentBitmapCache,
  LiveBrushPreviewSession,
  VideoEdgeStyleCache,
  rasterizeFragmentToCanvas,
  type LoadedAssetRuntime,
  type RenderedFragmentBitmap,
} from './fragmentCache';

export interface ViewportCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export type GizmoHandleType = 'nw' | 'ne' | 'se' | 'sw' | 'rotate';

export interface GizmoHandles {
  corners: Record<'nw' | 'ne' | 'se' | 'sw', Point2D>;
  rotateHandle: Point2D;
  topCenter: Point2D;
}

export function getOBBGizmoHandles(
  obb: SelectionOBB,
  viewportZoom: number
): GizmoHandles {
  const { nw, ne, se, sw } = obb.corners;
  const topCenter: Point2D = [(nw[0] + ne[0]) * 0.5, (nw[1] + ne[1]) * 0.5];
  const bottomCenter: Point2D = [(sw[0] + se[0]) * 0.5, (sw[1] + se[1]) * 0.5];

  let upX = topCenter[0] - bottomCenter[0];
  let upY = topCenter[1] - bottomCenter[1];
  const len = Math.hypot(upX, upY);
  if (len > 1e-4) {
    upX /= len;
    upY /= len;
  } else {
    upX = Math.sin(obb.angle);
    upY = -Math.cos(obb.angle);
  }

  const stemLen = 30 / Math.max(0.05, viewportZoom);
  const rotateHandle: Point2D = [
    topCenter[0] + upX * stemLen,
    topCenter[1] + upY * stemLen,
  ];

  return {
    corners: { nw, ne, se, sw },
    rotateHandle,
    topCenter,
  };
}

export function hitTestOBBGizmoHandles(
  obb: SelectionOBB,
  canvasPt: Point2D,
  viewportZoom: number,
  isTouch: boolean
): GizmoHandleType | null {
  const handles = getOBBGizmoHandles(obb, viewportZoom);
  const hitRadius = (isTouch ? 23 : 11) / Math.max(0.05, viewportZoom);

  if (distance(canvasPt, handles.rotateHandle) <= hitRadius) {
    return 'rotate';
  }

  const order: ('nw' | 'ne' | 'se' | 'sw')[] = ['nw', 'ne', 'se', 'sw'];
  for (const key of order) {
    if (distance(canvasPt, handles.corners[key]) <= hitRadius) {
      return key;
    }
  }
  return null;
}

export function getLayerGizmoHandles(
  layer: FragmentLayer,
  viewportZoom: number,
  transformOverride?: Transform2D
): GizmoHandles {
  const t = transformOverride ?? layer.transform;
  const b = getPolygonBounds(layer.mask);
  const nw = sourceToCanvas([b.minX, b.minY], t);
  const ne = sourceToCanvas([b.maxX, b.minY], t);
  const se = sourceToCanvas([b.maxX, b.maxY], t);
  const sw = sourceToCanvas([b.minX, b.maxY], t);

  const topCenter: Point2D = [(nw[0] + ne[0]) * 0.5, (nw[1] + ne[1]) * 0.5];
  const bottomCenter: Point2D = [(sw[0] + se[0]) * 0.5, (sw[1] + se[1]) * 0.5];

  let upX = topCenter[0] - bottomCenter[0];
  let upY = topCenter[1] - bottomCenter[1];
  const len = Math.hypot(upX, upY);
  if (len > 1e-4) {
    upX /= len;
    upY /= len;
  } else {
    upX = 0;
    upY = -1;
  }

  const stemLen = 30 / Math.max(0.05, viewportZoom);
  const rotateHandle: Point2D = [
    topCenter[0] + upX * stemLen,
    topCenter[1] + upY * stemLen,
  ];

  return {
    corners: { nw, ne, se, sw },
    rotateHandle,
    topCenter,
  };
}

export function hitTestGizmoHandles(
  layer: FragmentLayer,
  canvasPt: Point2D,
  viewportZoom: number,
  isTouch: boolean,
  transformOverride?: Transform2D,
  ignorePhotoVisibility = false
): GizmoHandleType | null {
  if (layer.locked || (!ignorePhotoVisibility && !layer.visible)) return null;
  const handles = getLayerGizmoHandles(layer, viewportZoom, transformOverride);
  const hitRadius = (isTouch ? 23 : 11) / Math.max(0.05, viewportZoom);

  if (distance(canvasPt, handles.rotateHandle) <= hitRadius) {
    return 'rotate';
  }

  const order: ('nw' | 'ne' | 'se' | 'sw')[] = ['nw', 'ne', 'se', 'sw'];
  for (const key of order) {
    if (distance(canvasPt, handles.corners[key]) <= hitRadius) {
      return key;
    }
  }
  return null;
}

export function hitTestLayers(
  doc: ProjectDocument,
  canvasPt: Point2D,
  includeLocked = false
): FragmentLayer | null {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const layer = doc.layers[i];
    if (!isLayerEffectivelyVisible(doc, layer, 'photo')) continue;
    if (!includeLocked && isLayerEffectivelyLocked(doc, layer)) continue;
    const srcPt = canvasToSource(canvasPt, layer.transform);
    if (pointInPolygon(srcPt, layer.mask)) {
      return layer;
    }
  }
  return null;
}

export function hitTestVideoClips(
  frame: EvaluatedTimelineFrame,
  canvasPt: Point2D,
  includeLocked = false,
  doc?: Pick<ProjectDocument, 'groups'>
): EvaluatedVideoClip | null {
  for (let i = frame.videoClips.length - 1; i >= 0; i--) {
    const ev = frame.videoClips[i];
    const layerLocked = doc ? isLayerEffectivelyLocked(doc, ev.layer) : ev.layer.locked;
    if (!includeLocked && (layerLocked || ev.track.locked)) continue;
    const srcPt = canvasToSource(canvasPt, ev.transform);
    if (pointInPolygon(srcPt, ev.layer.mask)) {
      return ev;
    }
  }
  return null;
}

function drawLayerBitmap(
  ctx: CanvasRenderingContext2D,
  layer: FragmentLayer,
  rendered: RenderedFragmentBitmap,
  physicalShadowScale: number,
  overrides?: {
    transform?: Transform2D;
    opacity?: number;
    shadowBlur?: number;
    shadowOffsetX?: number;
    shadowOffsetY?: number;
  }
): void {
  const t = overrides?.transform ?? layer.transform;
  const app = layer.appearance;
  const opacity = overrides?.opacity ?? app.opacity;
  const shadowBlur = overrides?.shadowBlur ?? app.shadow.blur;
  const shadowOffsetX = overrides?.shadowOffsetX ?? app.shadow.offsetX;
  const shadowOffsetY = overrides?.shadowOffsetY ?? app.shadow.offsetY;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
  ctx.globalCompositeOperation = app.blendMode;

  if (app.shadow.enabled && shadowBlur >= 0) {
    ctx.shadowColor = app.shadow.color;
    ctx.shadowBlur = shadowBlur * physicalShadowScale;
    ctx.shadowOffsetX = shadowOffsetX * physicalShadowScale;
    ctx.shadowOffsetY = shadowOffsetY * physicalShadowScale;
  }

  ctx.translate(t.x, t.y);
  ctx.rotate(t.rotation);
  ctx.scale(
    (t.flipX ? -1 : 1) * t.scaleX,
    (t.flipY ? -1 : 1) * t.scaleY
  );

  const drawX = rendered.offsetX - t.anchorX;
  const drawY = rendered.offsetY - t.anchorY;
  const drawW = rendered.canvas.width / rendered.scale;
  const drawH = rendered.canvas.height / rendered.scale;

  ctx.drawImage(rendered.canvas, drawX, drawY, drawW, drawH);
  ctx.restore();
}

let rubyOverlayScratch: HTMLCanvasElement | null = null;

/**
 * Renders Lightroom/Photoshop-style translucent Ruby Red Mask Overlay over the active fragment.
 */
function drawRubyMaskOverlay(
  ctx: CanvasRenderingContext2D,
  layer: FragmentLayer,
  maskRuntime: MaskRuntime,
  inverted: boolean,
  maskTransform?: EvaluatedMaskTransform
): void {
  if (typeof document === 'undefined') return;
  if (!rubyOverlayScratch) {
    rubyOverlayScratch = document.createElement('canvas');
  }
  const w = maskRuntime.width;
  const h = maskRuntime.height;
  rubyOverlayScratch.width = w;
  rubyOverlayScratch.height = h;
  const rctx = rubyOverlayScratch.getContext('2d');
  if (!rctx) return;

  const hasMaskTransform = Boolean(maskTransform && !maskTransform.isIdentity);
  const overlayAlpha = maskTransform
    ? 0.52 * Math.max(0.15, Math.min(1, maskTransform.opacity))
    : 0.52;
  const rubyFill = `rgba(239, 68, 68, ${overlayAlpha.toFixed(3)})`;

  const drawMaskIntoScratch = () => {
    if (!hasMaskTransform || !maskTransform) {
      rctx.drawImage(maskRuntime.canvas, 0, 0, w, h);
      return;
    }
    const sx = w / Math.max(1, maskRuntime.sourceWidth);
    const sy = h / Math.max(1, maskRuntime.sourceHeight);
    rctx.save();
    rctx.translate(w * 0.5 + maskTransform.x * sx, h * 0.5 + maskTransform.y * sy);
    rctx.rotate(maskTransform.rotation);
    rctx.scale(maskTransform.scaleX, maskTransform.scaleY);
    rctx.drawImage(maskRuntime.canvas, -w * 0.5, -h * 0.5, w, h);
    rctx.restore();
  };

  rctx.save();
  rctx.clearRect(0, 0, w, h);
  if (inverted) {
    rctx.fillStyle = rubyFill;
    rctx.fillRect(0, 0, w, h);
    rctx.globalCompositeOperation = 'destination-out';
    drawMaskIntoScratch();
  } else {
    drawMaskIntoScratch();
    rctx.globalCompositeOperation = 'source-in';
    rctx.fillStyle = rubyFill;
    rctx.fillRect(0, 0, w, h);
  }
  rctx.restore();

  const t = layer.transform;
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.rotate(t.rotation);
  ctx.scale((t.flipX ? -1 : 1) * t.scaleX, (t.flipY ? -1 : 1) * t.scaleY);

  // Clip strictly to the fragment's polygon (including holes) in anchor-relative source space
  ctx.beginPath();
  const outer = layer.mask.outer;
  if (outer.length >= 3) {
    ctx.moveTo(outer[0][0] - t.anchorX, outer[0][1] - t.anchorY);
    for (let i = 1; i < outer.length; i++) {
      ctx.lineTo(outer[i][0] - t.anchorX, outer[i][1] - t.anchorY);
    }
    ctx.closePath();
  }
  for (const hole of layer.mask.holes) {
    if (hole.length >= 3) {
      ctx.moveTo(hole[0][0] - t.anchorX, hole[0][1] - t.anchorY);
      for (let i = 1; i < hole.length; i++) {
        ctx.lineTo(hole[i][0] - t.anchorX, hole[i][1] - t.anchorY);
      }
      ctx.closePath();
    }
  }
  ctx.clip('evenodd');

  ctx.drawImage(
    rubyOverlayScratch,
    -t.anchorX,
    -t.anchorY,
    maskRuntime.sourceWidth,
    maskRuntime.sourceHeight
  );
  ctx.restore();
}

function drawSelectionGizmo(
  ctx: CanvasRenderingContext2D,
  layer: FragmentLayer,
  viewportZoom: number,
  showHandles: boolean
): void {
  const inv = 1 / Math.max(0.05, viewportZoom);
  const handles = getLayerGizmoHandles(layer, viewportZoom);
  const { nw, ne, se, sw } = handles.corners;

  ctx.save();

  const outerCanvas = layer.mask.outer.map((p) => sourceToCanvas(p, layer.transform));
  if (outerCanvas.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(outerCanvas[0][0], outerCanvas[0][1]);
    for (let i = 1; i < outerCanvas.length; i++) {
      ctx.lineTo(outerCanvas[i][0], outerCanvas[i][1]);
    }
    ctx.closePath();
    ctx.lineWidth = 1.5 * inv;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
    ctx.stroke();
  }

  if (showHandles && !layer.locked) {
    ctx.beginPath();
    ctx.moveTo(nw[0], nw[1]);
    ctx.lineTo(ne[0], ne[1]);
    ctx.lineTo(se[0], se[1]);
    ctx.lineTo(sw[0], sw[1]);
    ctx.closePath();
    ctx.lineWidth = 1.4 * inv;
    ctx.strokeStyle = '#f59e0b';
    ctx.setLineDash([5 * inv, 4 * inv]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.moveTo(handles.topCenter[0], handles.topCenter[1]);
    ctx.lineTo(handles.rotateHandle[0], handles.rotateHandle[1]);
    ctx.lineWidth = 1.6 * inv;
    ctx.strokeStyle = '#f59e0b';
    ctx.stroke();

    const handleRadius = 5.5 * inv;
    for (const pt of [nw, ne, se, sw]) {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], handleRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2 * inv;
      ctx.strokeStyle = '#d97706';
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(handles.rotateHandle[0], handles.rotateHandle[1], 6.5 * inv, 0, Math.PI * 2);
    ctx.fillStyle = '#f59e0b';
    ctx.fill();
    ctx.lineWidth = 2 * inv;
    ctx.strokeStyle = '#18181b';
    ctx.stroke();
  }

  ctx.restore();
}

function drawGroupSelectionGizmo(
  ctx: CanvasRenderingContext2D,
  obb: SelectionOBB,
  viewportZoom: number,
  groupLabel?: string
): void {
  const inv = 1 / Math.max(0.05, viewportZoom);
  const handles = getOBBGizmoHandles(obb, viewportZoom);
  const { nw, ne, se, sw } = handles.corners;

  ctx.save();

  // Outer soft contrast stroke + crisp dashed amber OBB frame
  ctx.beginPath();
  ctx.moveTo(nw[0], nw[1]);
  ctx.lineTo(ne[0], ne[1]);
  ctx.lineTo(se[0], se[1]);
  ctx.lineTo(sw[0], sw[1]);
  ctx.closePath();
  ctx.lineWidth = 3 * inv;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.stroke();

  ctx.lineWidth = 1.6 * inv;
  ctx.strokeStyle = '#f59e0b';
  ctx.setLineDash([6 * inv, 4 * inv]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Rotation stem & knob
  ctx.beginPath();
  ctx.moveTo(handles.topCenter[0], handles.topCenter[1]);
  ctx.lineTo(handles.rotateHandle[0], handles.rotateHandle[1]);
  ctx.lineWidth = 1.8 * inv;
  ctx.strokeStyle = '#f59e0b';
  ctx.stroke();

  const handleRadius = 5.8 * inv;
  for (const pt of [nw, ne, se, sw]) {
    ctx.beginPath();
    ctx.arc(pt[0], pt[1], handleRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2 * inv;
    ctx.strokeStyle = '#d97706';
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(handles.rotateHandle[0], handles.rotateHandle[1], 6.8 * inv, 0, Math.PI * 2);
  ctx.fillStyle = '#f59e0b';
  ctx.fill();
  ctx.lineWidth = 2 * inv;
  ctx.strokeStyle = '#18181b';
  ctx.stroke();

  // Subtle group name pill near top-left corner when transforming a named Group
  if (groupLabel) {
    const minY = Math.min(nw[1], ne[1], se[1], sw[1]);
    const minX = Math.min(nw[0], ne[0], se[0], sw[0]);
    const fontSize = Math.max(9, Math.round(10.5 * inv));
    ctx.font = `600 ${fontSize}px Inter, -apple-system, sans-serif`;
    const textW = ctx.measureText(groupLabel).width;
    const padX = 7 * inv;
    const pillH = 18 * inv;
    const pillW = textW + padX * 2;
    const pillX = minX;
    const pillY = minY - pillH - 8 * inv;

    ctx.fillStyle = 'rgba(24, 24, 30, 0.9)';
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
    ctx.lineWidth = 1.1 * inv;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 5 * inv);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(groupLabel, pillX + padX, pillY + pillH * 0.5);
  }

  ctx.restore();
}

function drawCutoutStampGizmo(
  ctx: CanvasRenderingContext2D,
  stampGizmo: ActiveCutoutStampGizmoOverlay,
  viewportZoom: number
): void {
  const inv = 1 / Math.max(0.05, viewportZoom);
  const proxyLayer: FragmentLayer = {
    ...stampGizmo.sourceLayer,
    locked: false,
    visible: true,
    transform: stampGizmo.stampTransform,
  };
  const handles = getLayerGizmoHandles(proxyLayer, viewportZoom);
  const { nw, ne, se, sw } = handles.corners;

  ctx.save();

  // 1. Exact cutout polygon contour in bright studio cyan #38bdf8
  const outerCanvas = proxyLayer.mask.outer.map((p) =>
    sourceToCanvas(p, proxyLayer.transform)
  );
  if (outerCanvas.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(outerCanvas[0][0], outerCanvas[0][1]);
    for (let i = 1; i < outerCanvas.length; i++) {
      ctx.lineTo(outerCanvas[i][0], outerCanvas[i][1]);
    }
    ctx.closePath();
    ctx.lineWidth = 3 * inv;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.stroke();

    ctx.lineWidth = 1.7 * inv;
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();
  }

  // 2. Dashed transform bounding box + rotation stem + 4 corner handles
  ctx.beginPath();
  ctx.moveTo(nw[0], nw[1]);
  ctx.lineTo(ne[0], ne[1]);
  ctx.lineTo(se[0], se[1]);
  ctx.lineTo(sw[0], sw[1]);
  ctx.closePath();
  ctx.lineWidth = 1.4 * inv;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.88)';
  ctx.setLineDash([5 * inv, 4 * inv]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.moveTo(handles.topCenter[0], handles.topCenter[1]);
  ctx.lineTo(handles.rotateHandle[0], handles.rotateHandle[1]);
  ctx.lineWidth = 1.6 * inv;
  ctx.strokeStyle = '#38bdf8';
  ctx.stroke();

  const handleRadius = 5.5 * inv;
  for (const pt of [nw, ne, se, sw]) {
    ctx.beginPath();
    ctx.arc(pt[0], pt[1], handleRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2 * inv;
    ctx.strokeStyle = '#0284c7';
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(
    handles.rotateHandle[0],
    handles.rotateHandle[1],
    6.5 * inv,
    0,
    Math.PI * 2
  );
  ctx.fillStyle = '#38bdf8';
  ctx.fill();
  ctx.lineWidth = 2 * inv;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  ctx.restore();
}

function drawMotionPathOverlay(
  ctx: CanvasRenderingContext2D,
  doc: ProjectDocument,
  ev: EvaluatedVideoClip,
  viewportZoom: number
): void {
  const { points, keyframePoints } = sampleClipMotionPath(doc, ev.clip, ev.layer, 72);
  if (points.length < 2) return;

  const inv = 1 / Math.max(0.05, viewportZoom);
  ctx.save();

  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i][0], points[i][1]);
  }
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.7)';
  ctx.lineWidth = 3.2 * inv;
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.6 * inv;
  ctx.setLineDash([6 * inv, 4 * inv]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Keyframe diamonds along the motion path
  const r = 4.8 * inv;
  for (const kp of keyframePoints) {
    const [x, y] = kp.point;
    const isCurrent = Math.abs(kp.tick - ev.evaluatedTick) <= 10;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = isCurrent ? '#f59e0b' : '#38bdf8';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.4 * inv;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.strokeRect(-r, -r, r * 2, r * 2);
    ctx.restore();
  }

  ctx.restore();
}

export function buildVideoPoolSlotKey(ev: EvaluatedVideoClip): string {
  // Fragments ripped from the same playing video share one hardware decoder slot and stay 100% frame-locked!
  return `${ev.layer.assetId}:${ev.clip.inTick}:${Math.round(ev.clip.sourceInTick)}:${ev.clip.speed.toFixed(2)}`;
}

/**
 * Hit-tests the 8 crop handles (`nw, ne, se, sw, n, s, e, w`) and interior `'move'` area
 * accurately across arbitrary layer rotations, flips, and non-uniform scales.
 */
export function hitTestCropHandles(
  crop: ActiveCropGizmoOverlay,
  canvasPt: Point2D,
  viewportZoom: number,
  isTouch: boolean
): CropHandleId | null {
  const { rect, liveTransform } = crop;
  const hitRadius = (isTouch ? 24 : 13) / Math.max(0.05, viewportZoom);

  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;

  const handles: Array<{ id: CropHandleId; src: Point2D }> = [
    { id: 'nw', src: [x0, y0] },
    { id: 'ne', src: [x1, y0] },
    { id: 'se', src: [x1, y1] },
    { id: 'sw', src: [x0, y1] },
    { id: 'n', src: [mx, y0] },
    { id: 'e', src: [x1, my] },
    { id: 's', src: [mx, y1] },
    { id: 'w', src: [x0, my] },
  ];

  let bestId: CropHandleId | null = null;
  let bestDist = hitRadius;
  for (const h of handles) {
    const pt = sourceToCanvas(h.src, liveTransform);
    const d = distance(canvasPt, pt);
    if (d <= bestDist) {
      bestDist = d;
      bestId = h.id;
    }
  }
  if (bestId) return bestId;

  const srcPt = canvasToSource(canvasPt, liveTransform);
  if (srcPt[0] >= x0 && srcPt[0] <= x1 && srcPt[1] >= y0 && srcPt[1] <= y1) {
    return 'move';
  }
  return null;
}

function drawActiveCropOverlay(
  ctx: CanvasRenderingContext2D,
  crop: ActiveCropGizmoOverlay,
  assets: Map<string, LoadedAssetRuntime>,
  viewportZoom: number
): void {
  const { rect, liveTransform: t, assetId, assetWidth, assetHeight, straightenDeg, activeHandle } = crop;
  const inv = 1 / Math.max(0.05, viewportZoom);
  const asset = assets.get(assetId);
  const srcEl =
    asset?.posterCanvas ??
    (asset && asset.image.naturalWidth > 0 ? asset.image : null);

  // 1. Render full uncropped original image with dimmed outside scrim so user can crop or expand non-destructively
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.rotate(t.rotation);
  ctx.scale((t.flipX ? -1 : 1) * t.scaleX, (t.flipY ? -1 : 1) * t.scaleY);
  ctx.translate(-t.anchorX, -t.anchorY);

  if (srcEl) {
    ctx.drawImage(srcEl, 0, 0, assetWidth, assetHeight);
  }

  // Dark scrim strictly outside crop rect inside full photo bounds
  ctx.beginPath();
  ctx.rect(0, 0, assetWidth, assetHeight);
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.fillStyle = 'rgba(8, 10, 14, 0.64)';
  ctx.fill('evenodd');

  // Subtle dashed boundary of the full uncropped photo
  const avgScale = Math.max(0.05, (t.scaleX + t.scaleY) * 0.5);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = (1 * inv) / avgScale;
  ctx.setLineDash([(5 * inv) / avgScale, (4 * inv) / avgScale]);
  ctx.strokeRect(0, 0, assetWidth, assetHeight);
  ctx.setLineDash([]);
  ctx.restore();

  // 2. Crisp screen-space crop frame, Rule-of-Thirds (or 6x6 Straighten) grid, and 8 tactile handles
  const nw = sourceToCanvas([rect.x, rect.y], t);
  const ne = sourceToCanvas([rect.x + rect.width, rect.y], t);
  const se = sourceToCanvas([rect.x + rect.width, rect.y + rect.height], t);
  const sw = sourceToCanvas([rect.x, rect.y + rect.height], t);

  const lerpPt = (a: Point2D, b: Point2D, u: number): Point2D => [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
  ];

  ctx.save();

  // Rule of thirds (3x3) or fine horizon grid (6x6 while straightening)
  const divs = Math.abs(straightenDeg) > 0.05 ? 6 : 3;
  ctx.strokeStyle =
    divs === 6 ? 'rgba(250, 204, 21, 0.48)' : 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 1 * inv;
  ctx.beginPath();
  for (let i = 1; i < divs; i++) {
    const u = i / divs;
    const tPt = lerpPt(nw, ne, u);
    const bPt = lerpPt(sw, se, u);
    ctx.moveTo(tPt[0], tPt[1]);
    ctx.lineTo(bPt[0], bPt[1]);

    const lPt = lerpPt(nw, sw, u);
    const rPt = lerpPt(ne, se, u);
    ctx.moveTo(lPt[0], lPt[1]);
    ctx.lineTo(rPt[0], rPt[1]);
  }
  ctx.stroke();

  // Outer contrast border + crisp white frame
  const strokeQuad = () => {
    ctx.beginPath();
    ctx.moveTo(nw[0], nw[1]);
    ctx.lineTo(ne[0], ne[1]);
    ctx.lineTo(se[0], se[1]);
    ctx.lineTo(sw[0], sw[1]);
    ctx.closePath();
    ctx.stroke();
  };
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.lineWidth = 3.2 * inv;
  strokeQuad();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6 * inv;
  strokeQuad();

  const unitDir = (from: Point2D, to: Point2D): Point2D => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = Math.hypot(dx, dy);
    return len > 1e-4 ? [dx / len, dy / len] : [1, 0];
  };

  const armLen = 14 * inv;
  const edgeLen = 16 * inv;

  // 4 L-bracket corners
  const corners: Array<{ id: CropHandleId; p: Point2D; a: Point2D; b: Point2D }> = [
    { id: 'nw', p: nw, a: ne, b: sw },
    { id: 'ne', p: ne, a: nw, b: se },
    { id: 'se', p: se, a: sw, b: ne },
    { id: 'sw', p: sw, a: se, b: nw },
  ];

  for (const c of corners) {
    const uA = unitDir(c.p, c.a);
    const uB = unitDir(c.p, c.b);
    const isAct = activeHandle === c.id;
    ctx.beginPath();
    ctx.moveTo(c.p[0] + uA[0] * armLen, c.p[1] + uA[1] * armLen);
    ctx.lineTo(c.p[0], c.p[1]);
    ctx.lineTo(c.p[0] + uB[0] * armLen, c.p[1] + uB[1] * armLen);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.lineWidth = 6 * inv;
    ctx.stroke();
    ctx.strokeStyle = isAct ? '#f59e0b' : '#ffffff';
    ctx.lineWidth = 3.4 * inv;
    ctx.stroke();
  }

  // 4 Edge grip bars
  const edges: Array<{ id: CropHandleId; a: Point2D; b: Point2D }> = [
    { id: 'n', a: nw, b: ne },
    { id: 'e', a: ne, b: se },
    { id: 's', a: se, b: sw },
    { id: 'w', a: sw, b: nw },
  ];
  for (const edge of edges) {
    const mid = lerpPt(edge.a, edge.b, 0.5);
    const dir = unitDir(edge.a, edge.b);
    const isAct = activeHandle === edge.id;
    ctx.beginPath();
    ctx.moveTo(mid[0] - dir[0] * edgeLen * 0.5, mid[1] - dir[1] * edgeLen * 0.5);
    ctx.lineTo(mid[0] + dir[0] * edgeLen * 0.5, mid[1] + dir[1] * edgeLen * 0.5);
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.lineWidth = 5.6 * inv;
    ctx.stroke();
    ctx.strokeStyle = isAct ? '#f59e0b' : '#ffffff';
    ctx.lineWidth = 3 * inv;
    ctx.stroke();
  }

  // Live pixel dimensions pill badge
  const topY = Math.min(nw[1], ne[1], se[1], sw[1]);
  const centerX = (nw[0] + ne[0] + se[0] + sw[0]) * 0.25;
  const label =
    Math.abs(straightenDeg) >= 0.05
      ? `${Math.round(rect.width)} × ${Math.round(rect.height)} px · ${straightenDeg > 0 ? '+' : ''}${straightenDeg.toFixed(1)}°`
      : `${Math.round(rect.width)} × ${Math.round(rect.height)} px`;
  const fontSize = Math.max(9, Math.round(11 * inv));
  ctx.font = `600 ${fontSize}px Inter, -apple-system, sans-serif`;
  const textW = ctx.measureText(label).width;
  const padX = 8 * inv;
  const pillH = 20 * inv;
  const pillW = textW + padX * 2;
  const pillX = centerX - pillW * 0.5;
  const pillY = topY - pillH - 10 * inv;

  ctx.fillStyle = 'rgba(18, 18, 24, 0.9)';
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
  ctx.lineWidth = 1.2 * inv;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 6 * inv);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fef3c7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, centerX, pillY + pillH * 0.5);

  ctx.restore();
}

export interface ViewportRenderParams {
  ctx: CanvasRenderingContext2D;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  document: ProjectDocument;
  camera: ViewportCamera;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  cache: FragmentBitmapCache;
  liveBrushSession: LiveBrushPreviewSession | null;
  showMaskOverlay: boolean;
  activeMaskTarget: { kind: 'global' } | { kind: 'layer-mask' } | { kind: 'adjustment-mask'; id: string };
  selectedLayerIds: string[];
  selectedGroupIds?: string[];
  activeToolId: string;
  toolParams: Record<string, unknown>;
  activeStroke: Point2D[];
  queuedStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;
  hoverCanvasPt: Point2D | null;
  altPressed: boolean;
  activeGradientGizmo?: ActiveGradientGizmoOverlay | null;
  activeCutoutStampGizmo?: ActiveCutoutStampGizmoOverlay | null;
  activeCropGizmo?: ActiveCropGizmoOverlay | null;
  wandFeedback?: WandLiveFeedbackOverlay | null;
  /** When set, renders this layer with neutral Develop adjustments for instant Before/After inspection. */
  compareOriginalLayerId?: string | null;
  // Video Motion Mode fields
  workspaceMode?: 'photo' | 'video';
  evaluatedVideoFrame?: EvaluatedTimelineFrame | null;
  videoPool?: VideoMediaPool | null;
  videoEdgeCache?: VideoEdgeStyleCache | null;
  isPlaying?: boolean;
  selectedClipIds?: string[];
}

export function renderViewportFrame(params: ViewportRenderParams): void {
  const {
    ctx,
    cssWidth,
    cssHeight,
    dpr,
    document: doc,
    camera,
    assets,
    masks,
    cache,
    liveBrushSession,
    showMaskOverlay,
    activeMaskTarget,
    selectedLayerIds,
    selectedGroupIds = [],
    activeToolId,
    toolParams,
    activeStroke,
    queuedStrokes,
    dragStart,
    dragCurrent,
    hoverCanvasPt,
    altPressed,
    activeGradientGizmo,
    activeCutoutStampGizmo,
    activeCropGizmo,
    wandFeedback,
    compareOriginalLayerId = null,
    workspaceMode = 'photo',
    evaluatedVideoFrame,
    videoPool,
    videoEdgeCache,
    isPlaying = false,
    selectedClipIds = [],
  } = params;

  const isVideoMode = workspaceMode === 'video' && Boolean(evaluatedVideoFrame);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Studio dark craft-mat backdrop
  ctx.fillStyle = isVideoMode ? '#111115' : '#17171a';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  ctx.translate(camera.panX, camera.panY);
  ctx.scale(camera.zoom, camera.zoom);

  const cw = isVideoMode ? evaluatedVideoFrame!.timeline.width : doc.canvas.width;
  const ch = isVideoMode ? evaluatedVideoFrame!.timeline.height : doc.canvas.height;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#222226';
  ctx.fillRect(0, 0, cw, ch);
  ctx.restore();

  const physicalShadowScale = camera.zoom * dpr;
  const selectedSet = new Set(selectedLayerIds);
  let selectedLayersForOverlay: FragmentLayer[] = [];

  if (isVideoMode && evaluatedVideoFrame) {
    // Background strictly inside Video Frame
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.clip();
    const bgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
    bgPlugin.renderBackground(ctx, cw, ch, doc.canvas.background.params, false);
    ctx.restore();

    // Draw active video & photo craft clips (unclipped so off-frame pasteboard scraps stay visible!)
    for (const ev of evaluatedVideoFrame.videoClips) {
      if (activeCropGizmo && activeCropGizmo.layerId === ev.layer.id) continue;
      const asset = assets.get(ev.layer.assetId);
      if (!asset) continue;

      const isCompareOrig = compareOriginalLayerId === ev.layer.id;
      const renderLayer: FragmentLayer = isCompareOrig
        ? {
            ...ev.layer,
            id: `${ev.layer.id}__before`,
            appearance: { ...ev.layer.appearance, color: createDefaultColorAdjustments() },
            adjustmentMasks: [],
          }
        : ev.layer;
      const renderGpuColor = isCompareOrig
        ? { exposure: 0, contrast: 0, saturation: 0, temperature: 0, blur: 0, developMix: 0, isNeutral: true }
        : ev.gpuColor;

      const scaleOverride =
        Math.max(ev.transform.scaleX, ev.transform.scaleY) * camera.zoom * dpr;

      let bitmap: RenderedFragmentBitmap | null = null;
      if (liveBrushSession && liveBrushSession.layerId === ev.layer.id) {
        bitmap = liveBrushSession.compositeFrame(ev.layer, masks);
      } else if (ev.layer.mediaKind === 'video' && videoPool && videoEdgeCache) {
        const frameSource = videoPool.getLiveFrameSource({
          slotKey: buildVideoPoolSlotKey(ev),
          asset,
          sourceSeconds: ev.sourceSeconds,
          speed: ev.clip.speed,
          isPlaying,
        });
        bitmap = videoEdgeCache.renderLiveVideoFragment({
          layer: renderLayer,
          source: frameSource,
          sourceWidth: asset.width,
          sourceHeight: asset.height,
          masks,
          desiredScale: scaleOverride,
          gpuColor: renderGpuColor,
          layerMaskTransform: ev.layerMaskTransform,
          adjustmentMaskTransforms: isCompareOrig ? {} : ev.adjustmentMaskTransforms,
          dipToBlack: ev.dipToBlack,
        });
      } else {
        bitmap = cache.getOrRenderAnimatedPhoto({
          layer: renderLayer,
          asset,
          masks,
          viewportZoom: camera.zoom,
          dpr,
          scaleOverride,
          gpuColor: renderGpuColor,
          layerMaskTransform: ev.layerMaskTransform,
          adjustmentMaskTransforms: isCompareOrig ? {} : ev.adjustmentMaskTransforms,
          dipToBlack: ev.dipToBlack,
        });
      }

      if (!bitmap) continue;
      drawLayerBitmap(ctx, renderLayer, bitmap, physicalShadowScale, {
        transform: ev.transform,
        opacity: ev.opacity,
        shadowBlur: ev.shadowBlur,
        shadowOffsetX: ev.shadowOffsetX,
        shadowOffsetY: ev.shadowOffsetY,
      });
    }

    // Dimmed off-frame pasteboard matte (Premiere / AE style) outside [0..cw, 0..ch]
    const viewMinX = -camera.panX / Math.max(0.05, camera.zoom) - 200;
    const viewMinY = -camera.panY / Math.max(0.05, camera.zoom) - 200;
    const viewW = cssWidth / Math.max(0.05, camera.zoom) + 400;
    const viewH = cssHeight / Math.max(0.05, camera.zoom) + 400;

    ctx.save();
    ctx.beginPath();
    ctx.rect(viewMinX, viewMinY, viewW, viewH);
    ctx.rect(0, 0, cw, ch);
    ctx.fillStyle = 'rgba(10, 10, 14, 0.62)';
    ctx.fill('evenodd');
    ctx.restore();

    // Optional Ruby Red Mask Overlay in Video Mode (using evaluated Video transform!)
    if (showMaskOverlay && selectedLayerIds.length > 0 && activeMaskTarget.kind !== 'global') {
      const primaryId = selectedLayerIds[selectedLayerIds.length - 1];
      const evPrimary = evaluatedVideoFrame.videoClips.find((v) => v.layer.id === primaryId);
      if (evPrimary) {
        const proxy: FragmentLayer = { ...evPrimary.layer, transform: evPrimary.transform };
        if (activeMaskTarget.kind === 'layer-mask' && proxy.layerMask) {
          const mr = masks.get(proxy.layerMask.maskId);
          if (mr) {
            drawRubyMaskOverlay(
              ctx,
              proxy,
              mr,
              proxy.layerMask.inverted,
              evPrimary.layerMaskTransform
            );
          }
        } else if (activeMaskTarget.kind === 'adjustment-mask') {
          const am = (proxy.adjustmentMasks ?? []).find((m) => m.id === activeMaskTarget.id);
          if (am) {
            const mr = masks.get(am.maskId);
            if (mr) {
              drawRubyMaskOverlay(
                ctx,
                proxy,
                mr,
                am.inverted,
                evPrimary.adjustmentMaskTransforms[am.id]
              );
            }
          }
        }
      }
    }

    // Sequence frame border + resolution/FPS badge
    const inv = 1 / Math.max(0.05, camera.zoom);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.42)';
    ctx.lineWidth = 1.5 * inv;
    ctx.strokeRect(0, 0, cw, ch);

    ctx.save();
    ctx.font = `${Math.round(11 * inv)}px Inter, -apple-system, sans-serif`;
    ctx.fillStyle = 'rgba(245, 158, 11, 0.75)';
    const linkedSuffix = evaluatedVideoFrame.timeline.matchCanvasDimensions ? ' · MATCH PHOTO' : '';
    ctx.fillText(
      `SEQUENCE ${cw}×${ch} · ${evaluatedVideoFrame.timeline.fps} FPS${linkedSuffix}`,
      0,
      -8 * inv
    );
    ctx.restore();

    // Motion Path overlay for selected clip
    const selectedClipSet = new Set(selectedClipIds);
    const activeSelectedClips = evaluatedVideoFrame.videoClips.filter(
      (ev) => selectedSet.has(ev.layer.id) || selectedClipSet.has(ev.clip.id)
    );
    if (!isPlaying && !activeCropGizmo) {
      for (const ev of activeSelectedClips) {
        drawMotionPathOverlay(ctx, doc, ev, camera.zoom);
      }
    }

    selectedLayersForOverlay = activeSelectedClips.map((ev) => ({
      ...ev.layer,
      transform: ev.transform,
    }));
  } else {
    // 2. Photo Mode Artboard clipped region (always shows ALL visual layers regardless of In/Out!)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.clip();

    const bgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
    bgPlugin.renderBackground(ctx, cw, ch, doc.canvas.background.params, false);

    for (const layer of doc.layers) {
      if (!isLayerEffectivelyVisible(doc, layer, 'photo')) continue;
      if (activeCropGizmo && activeCropGizmo.layerId === layer.id) continue;
      const asset = assets.get(layer.assetId);
      if (!asset) continue;

      const isCompareOrig = compareOriginalLayerId === layer.id;
      const renderLayer: FragmentLayer = isCompareOrig
        ? {
            ...layer,
            id: `${layer.id}__before`,
            appearance: { ...layer.appearance, color: createDefaultColorAdjustments() },
            adjustmentMasks: [],
          }
        : layer;

      const bitmap =
        liveBrushSession && liveBrushSession.layerId === layer.id
          ? liveBrushSession.compositeFrame(layer, masks)
          : cache.getOrRender(renderLayer, asset, masks, camera.zoom, dpr);

      if (!bitmap) continue;
      drawLayerBitmap(ctx, renderLayer, bitmap, physicalShadowScale);
    }

    if (showMaskOverlay && selectedLayerIds.length > 0 && activeMaskTarget.kind !== 'global') {
      const primary = doc.layers.find(
        (l) =>
          l.id === selectedLayerIds[selectedLayerIds.length - 1] &&
          isLayerEffectivelyVisible(doc, l, 'photo')
      );
      if (primary) {
        if (activeMaskTarget.kind === 'layer-mask' && primary.layerMask) {
          const mr = masks.get(primary.layerMask.maskId);
          if (mr) drawRubyMaskOverlay(ctx, primary, mr, primary.layerMask.inverted);
        } else if (activeMaskTarget.kind === 'adjustment-mask') {
          const am = (primary.adjustmentMasks ?? []).find((m) => m.id === activeMaskTarget.id);
          if (am) {
            const mr = masks.get(am.maskId);
            if (mr) drawRubyMaskOverlay(ctx, primary, mr, am.inverted);
          }
        }
      }
    }

    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1 / Math.max(0.05, camera.zoom);
    ctx.strokeRect(0, 0, cw, ch);

    selectedLayersForOverlay = doc.layers.filter(
      (l) => selectedSet.has(l.id) && isLayerEffectivelyVisible(doc, l, 'photo')
    );
  }

  // 3. Selection outlines & transform handles (hidden while playing video or actively cropping)
  if (!isPlaying && !activeCropGizmo && selectedLayersForOverlay.length > 0) {
    const activeSelectedGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const useGroupGizmo =
      Boolean(activeSelectedGroup) || selectedLayersForOverlay.length > 1;

    if (useGroupGizmo) {
      for (const layer of selectedLayersForOverlay) {
        drawSelectionGizmo(ctx, layer, camera.zoom, false);
      }
      if (activeToolId === 'select-transform') {
        const lockedVideoLayerIds =
          isVideoMode && evaluatedVideoFrame
            ? new Set(
                evaluatedVideoFrame.videoClips
                  .filter((ev) => ev.track.locked)
                  .map((ev) => ev.layer.id)
              )
            : null;
        const unlockedEntries: TransformTargetEntry[] = selectedLayersForOverlay
          .filter(
            (l) =>
              !isLayerEffectivelyLocked(doc, l) &&
              !(lockedVideoLayerIds && lockedVideoLayerIds.has(l.id))
          )
          .map((l) => ({
            id: l.id,
            mask: l.mask,
            transform: l.transform,
          }));
        const obb = computeSelectionOBB(
          unlockedEntries,
          activeSelectedGroup?.rotation ?? 0
        );
        if (obb) {
          drawGroupSelectionGizmo(
            ctx,
            obb,
            camera.zoom,
            activeSelectedGroup?.name
          );
        }
      }
    } else {
      const onlyLayer = selectedLayersForOverlay[0];
      const showTransformHandles =
        activeToolId === 'select-transform' && !isLayerEffectivelyLocked(doc, onlyLayer);
      drawSelectionGizmo(ctx, onlyLayer, camera.zoom, showTransformHandles);
    }
  }

  // 4. Active tool overlay (brush ring, gradient gizmo, object wand, rip lines, cutout lasso)
  const activeTool = toolRegistry.get(activeToolId);
  if (activeTool?.renderOverlay) {
    activeTool.renderOverlay({
      ctx,
      viewportZoom: camera.zoom,
      toolParams,
      activeStroke,
      queuedStrokes,
      dragStart,
      dragCurrent,
      hoverCanvasPt,
      altPressed,
      selectedLayers: selectedLayersForOverlay,
      activeGradientGizmo,
      activeCutoutStampGizmo,
      activeCropGizmo,
      wandFeedback,
    });
  }

  // 5. Live Cutout Mask Stamp Transform Gizmo
  if (activeCutoutStampGizmo) {
    drawCutoutStampGizmo(ctx, activeCutoutStampGizmo, camera.zoom);
  }

  // 6. Interactive Non-Destructive Crop & Straighten Overlay
  if (activeCropGizmo) {
    drawActiveCropOverlay(ctx, activeCropGizmo, assets, camera.zoom);
  }

  ctx.restore();
}

/**
 * Deterministic single-frame Video renderer for offline WebCodecs MP4/WebM export.
 * Seeks every active video clip asynchronously to exact sourceSeconds and renders onto `targetCanvas`.
 */
export async function renderVideoFrameToCanvas(params: {
  targetCanvas: HTMLCanvasElement;
  document: ProjectDocument;
  tick: number;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  photoCache: FragmentBitmapCache;
  videoPool: VideoMediaPool;
  videoEdgeCache: VideoEdgeStyleCache;
  allowTransparency?: boolean;
  includeBackground?: boolean;
}): Promise<void> {
  const {
    targetCanvas,
    document: doc,
    tick,
    assets,
    masks,
    photoCache,
    videoPool,
    videoEdgeCache,
    allowTransparency = false,
    includeBackground = true,
  } = params;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire export 2D context');

  const evaluated = evaluateVideoFrameAtTick(doc, tick);
  const seqW = evaluated.timeline.width;
  const seqH = evaluated.timeline.height;
  const outW = targetCanvas.width;
  const outH = targetCanvas.height;
  const scaleX = outW / Math.max(1, seqW);
  const scaleY = outH / Math.max(1, seqH);
  const exportScale = Math.max(scaleX, scaleY);

  // Seek all active video clip sources and wake any sleeping RAW Smart Previews deterministically
  const videoSources = new Map<string, CanvasImageSource>();
  for (const ev of evaluated.videoClips) {
    const asset = assets.get(ev.layer.assetId);
    if (!asset) continue;
    if (ev.layer.mediaKind === 'video') {
      const src = await videoPool.seekAndGetFrameSource(
        ev.clip.id,
        asset,
        ev.sourceSeconds
      );
      videoSources.set(ev.clip.id, src);
    } else if (asset.isRaw && asset.hash && !linearRawCache.has(asset.hash)) {
      await ensureRawAssetLinearLoaded(asset.hash);
    }
  }

  ctx.save();
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  ctx.clearRect(0, 0, seqW, seqH);

  if (includeBackground) {
    const bgId = doc.canvas.background.pluginId;
    if (bgId === 'transparent') {
      if (!allowTransparency) {
        ctx.fillStyle = '#0e0e11';
        ctx.fillRect(0, 0, seqW, seqH);
      }
    } else {
      const bgPlugin = backgroundRegistry.getOrFirst(bgId);
      bgPlugin.renderBackground(ctx, seqW, seqH, doc.canvas.background.params, true);
    }
  }

  for (const ev of evaluated.videoClips) {
    const asset = assets.get(ev.layer.assetId);
    if (!asset) continue;

    const desiredScale =
      Math.max(ev.transform.scaleX, ev.transform.scaleY) * exportScale;
    let bitmap: RenderedFragmentBitmap | null = null;

    if (ev.layer.mediaKind === 'video') {
      const frameSrc = videoSources.get(ev.clip.id) ?? asset.posterCanvas ?? asset.image;
      bitmap = videoEdgeCache.renderLiveVideoFragment({
        layer: ev.layer,
        source: frameSrc,
        sourceWidth: asset.width,
        sourceHeight: asset.height,
        masks,
        desiredScale,
        maxSideOverride: Math.min(4096, Math.max(outW, outH)),
        gpuColor: ev.gpuColor,
        layerMaskTransform: ev.layerMaskTransform,
        adjustmentMaskTransforms: ev.adjustmentMaskTransforms,
        dipToBlack: ev.dipToBlack,
      });
    } else {
      bitmap = photoCache.getOrRenderAnimatedPhoto({
        layer: ev.layer,
        asset,
        masks,
        viewportZoom: exportScale,
        dpr: 1,
        scaleOverride: desiredScale,
        gpuColor: ev.gpuColor,
        layerMaskTransform: ev.layerMaskTransform,
        adjustmentMaskTransforms: ev.adjustmentMaskTransforms,
        dipToBlack: ev.dipToBlack,
      });
    }

    if (!bitmap) continue;
    drawLayerBitmap(ctx, ev.layer, bitmap, exportScale, {
      transform: ev.transform,
      opacity: ev.opacity,
      shadowBlur: ev.shadowBlur,
      shadowOffsetX: ev.shadowOffsetX,
      shadowOffsetY: ev.shadowOffsetY,
    });
  }

  ctx.restore();
}

/**
 * Composites visible Photo layers in exact bottom-to-top Painter's Z-order while streaming
 * transient 4K `Float16` RAW export buffers **one unique RAW asset at a time** (`<= 64 MiB` peak,
 * freed immediately after compositing that asset's layers, falling back to Smart Preview if offline).
 */
async function compositePhotoLayersStreaming4kRaw(params: {
  ctx: CanvasRenderingContext2D;
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  renderScale: number;
}): Promise<void> {
  const { ctx, document: doc, assets, masks, renderScale } = params;
  const visibleLayers = doc.layers.filter(
    (layer) => isLayerEffectivelyVisible(doc, layer, 'photo') && assets.has(layer.assetId)
  );
  if (visibleLayers.length === 0) return;

  // Wake any sleeping RAW Smart Previews (~5ms from IndexedDB) and measure peak needed pixel side per asset
  const maxRequiredSideByAsset = new Map<string, number>();
  for (const layer of visibleLayers) {
    const asset = assets.get(layer.assetId)!;
    const hash = asset.hash ?? doc.assets[layer.assetId]?.hash;
    if (asset.isRaw && hash && !linearRawCache.has(hash)) {
      await ensureRawAssetLinearLoaded(hash);
    }
    const desiredScale =
      Math.max(layer.transform.scaleX, layer.transform.scaleY) * renderScale;
    const reqSide = Math.min(
      4096,
      Math.ceil(Math.max(asset.width, asset.height) * desiredScale)
    );
    const prevMax = maxRequiredSideByAsset.get(layer.assetId) ?? 0;
    if (reqSide > prevMax) {
      maxRequiredSideByAsset.set(layer.assetId, reqSide);
    }
  }

  const scratchCanvas = document.createElement('canvas');
  const deferredBitmaps = new Map<string, RenderedFragmentBitmap>();
  const attempted4kAssets = new Set<string>();

  try {
    for (let i = 0; i < visibleLayers.length; i++) {
      const layer = visibleLayers[i];

      const deferred = deferredBitmaps.get(layer.id);
      if (deferred) {
        deferredBitmaps.delete(layer.id);
        drawLayerBitmap(ctx, layer, deferred, renderScale);
        deferred.canvas.width = 0;
        deferred.canvas.height = 0;
        continue;
      }

      const asset = assets.get(layer.assetId)!;
      const meta = doc.assets[layer.assetId];
      const hash = asset.hash ?? meta?.hash;
      const smart = asset.isRaw && hash ? linearRawCache.getIfLoaded(hash) : undefined;
      const smartMaxSide = smart ? Math.max(smart.width, smart.height) : 0;
      const maxReqSide = maxRequiredSideByAsset.get(layer.assetId) ?? 0;

      const shouldStream4k =
        Boolean(asset.isRaw) &&
        maxReqSide > smartMaxSide * 1.05 &&
        !attempted4kAssets.has(layer.assetId);

      if (shouldStream4k) {
        attempted4kAssets.add(layer.assetId);
        const coldRawBlob = await getStoredOrRuntimeOriginalBlob(
          layer.assetId,
          meta,
          asset
        );

        if (coldRawBlob) {
          let transient4k: LinearRawCacheInput | null = null;
          try {
            const decoded4k = await decodeRawLinearExportBuffer(
              coldRawBlob,
              Math.min(4096, Math.max(1536, maxReqSide))
            );
            transient4k = {
              width: decoded4k.width,
              height: decoded4k.height,
              f16Rgb: decoded4k.f16Rgb,
              toneHint: decoded4k.toneHint,
              cameraName: decoded4k.cameraName,
            };
          } catch {
            // Fall back cleanly to Smart Preview if cold RAW decode fails
            transient4k = null;
          }

          if (transient4k) {
            try {
              // 1. Composite current layer + any immediately contiguous layers of the same RAW asset directly!
              while (i < visibleLayers.length) {
                const curLayer = visibleLayers[i];
                const curScale =
                  Math.max(curLayer.transform.scaleX, curLayer.transform.scaleY) *
                  renderScale;
                const rendered = rasterizeFragmentToCanvas(
                  curLayer,
                  asset,
                  masks,
                  curScale,
                  4096,
                  scratchCanvas,
                  { linearRawOverride: transient4k }
                );
                if (rendered) {
                  drawLayerBitmap(ctx, curLayer, rendered, renderScale);
                }
                if (
                  i + 1 < visibleLayers.length &&
                  visibleLayers[i + 1].assetId === layer.assetId
                ) {
                  i++;
                } else {
                  break;
                }
              }

              // 2. If any later non-contiguous scraps share this RAW asset, pre-rasterize just their tight crops
              // so we can free the 64 MiB 4K Float16 buffer immediately before decoding any other RAW asset!
              for (let k = i + 1; k < visibleLayers.length; k++) {
                const laterLayer = visibleLayers[k];
                if (laterLayer.assetId !== layer.assetId) continue;
                const laterScale =
                  Math.max(laterLayer.transform.scaleX, laterLayer.transform.scaleY) *
                  renderScale;
                const preRendered = rasterizeFragmentToCanvas(
                  laterLayer,
                  asset,
                  masks,
                  laterScale,
                  4096,
                  undefined,
                  { linearRawOverride: transient4k }
                );
                if (preRendered) {
                  deferredBitmaps.set(laterLayer.id, preRendered);
                }
              }
            } finally {
              // Immediate release of transient 4K Float16 buffer!
              transient4k = null;
            }
            continue;
          }
        }
      }

      const desiredScale =
        Math.max(layer.transform.scaleX, layer.transform.scaleY) * renderScale;
      const rendered = rasterizeFragmentToCanvas(
        layer,
        asset,
        masks,
        desiredScale,
        4096,
        scratchCanvas
      );
      if (!rendered) continue;

      drawLayerBitmap(ctx, layer, rendered, renderScale);
    }
  } finally {
    scratchCanvas.width = 0;
    scratchCanvas.height = 0;
    for (const bmp of deferredBitmaps.values()) {
      bmp.canvas.width = 0;
      bmp.canvas.height = 0;
    }
    deferredBitmaps.clear();
  }
}

export async function renderFullResolutionExport(params: {
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  maxDimension: number;
  allowTransparency: boolean;
}): Promise<HTMLCanvasElement> {
  const { document: doc, assets, masks, maxDimension, allowTransparency } = params;
  const cw = doc.canvas.width;
  const ch = doc.canvas.height;
  const safeMax = Math.min(4096, Math.max(256, maxDimension));
  const exportScale = Math.min(safeMax / Math.max(1, cw, ch), 4096 / Math.max(1, cw, ch));

  const outW = Math.max(1, Math.round(cw * exportScale));
  const outH = Math.max(1, Math.round(ch * exportScale));

  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = outW;
  exportCanvas.height = outH;
  const ctx = exportCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not allocate export canvas context');
  }

  ctx.save();
  ctx.scale(exportScale, exportScale);

  const bgId = doc.canvas.background.pluginId;
  if (bgId === 'transparent' && !allowTransparency) {
    ctx.fillStyle = '#f5f2eb';
    ctx.fillRect(0, 0, cw, ch);
  } else {
    const bgPlugin = backgroundRegistry.getOrFirst(bgId);
    bgPlugin.renderBackground(ctx, cw, ch, doc.canvas.background.params, true);
  }

  await compositePhotoLayersStreaming4kRaw({
    ctx,
    document: doc,
    assets,
    masks,
    renderScale: exportScale,
  });

  ctx.restore();
  return exportCanvas;
}

/**
 * Renders the current Photo Studio Artboard at exact 1:1 native resolution (capped at `maxDimension`,
 * never upscaled), preserving true PNG alpha transparency when `includeBackground === false` or when
 * the canvas backdrop is `'transparent'`.
 */
export async function renderPhotoArtboardSnapshot(params: {
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  includeBackground?: boolean;
  maxDimension?: number;
}): Promise<HTMLCanvasElement> {
  const {
    document: doc,
    assets,
    masks,
    includeBackground = true,
    maxDimension = 4096,
  } = params;

  const cw = Math.max(1, doc.canvas.width);
  const ch = Math.max(1, doc.canvas.height);
  const maxCap = Math.min(4096, Math.max(64, maxDimension));
  const snapScale = Math.min(1, maxCap / Math.max(1, cw, ch));

  const outW = Math.max(1, Math.round(cw * snapScale));
  const outH = Math.max(1, Math.round(ch * snapScale));

  const snapshotCanvas = document.createElement('canvas');
  snapshotCanvas.width = outW;
  snapshotCanvas.height = outH;
  const ctx = snapshotCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not allocate snapshot canvas context');
  }

  ctx.clearRect(0, 0, outW, outH);
  ctx.save();
  ctx.scale(snapScale, snapScale);

  if (includeBackground) {
    const bgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
    bgPlugin.renderBackground(ctx, cw, ch, doc.canvas.background.params, true);
  }

  await compositePhotoLayersStreaming4kRaw({
    ctx,
    document: doc,
    assets,
    masks,
    renderScale: snapScale,
  });

  ctx.restore();
  return snapshotCanvas;
}

/**
 * Deterministically renders the evaluated Video Motion Sequence frame at `tick` at exact 1:1 native
 * sequence resolution (capped at `maxDimension`, never upscaled), preserving true PNG alpha
 * transparency when `includeBackground === false` or the backdrop is `'transparent'`.
 */
export async function renderVideoArtboardSnapshot(params: {
  document: ProjectDocument;
  tick: number;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  includeBackground?: boolean;
  maxDimension?: number;
  videoPool?: VideoMediaPool;
}): Promise<HTMLCanvasElement> {
  const {
    document: doc,
    tick,
    assets,
    masks,
    includeBackground = true,
    maxDimension = 4096,
  } = params;

  const evaluated = evaluateVideoFrameAtTick(doc, tick);
  const seqW = Math.max(1, evaluated.timeline.width);
  const seqH = Math.max(1, evaluated.timeline.height);
  const maxCap = Math.min(4096, Math.max(64, maxDimension));
  const snapScale = Math.min(1, maxCap / Math.max(1, seqW, seqH));

  const outW = Math.max(1, Math.round(seqW * snapScale));
  const outH = Math.max(1, Math.round(seqH * snapScale));

  const snapshotCanvas = document.createElement('canvas');
  snapshotCanvas.width = outW;
  snapshotCanvas.height = outH;

  const photoCache = new FragmentBitmapCache(12);
  const videoEdgeCache = new VideoEdgeStyleCache(12);
  const ownsPool = !params.videoPool;
  const videoPool = params.videoPool ?? new VideoMediaPool(8);

  try {
    await renderVideoFrameToCanvas({
      targetCanvas: snapshotCanvas,
      document: doc,
      tick,
      assets,
      masks,
      photoCache,
      videoPool,
      videoEdgeCache,
      allowTransparency: true,
      includeBackground,
    });
    return snapshotCanvas;
  } catch (err) {
    snapshotCanvas.width = 0;
    snapshotCanvas.height = 0;
    throw err;
  } finally {
    photoCache.clear();
    videoEdgeCache.clear();
    if (ownsPool) {
      videoPool.dispose();
    }
  }
}

