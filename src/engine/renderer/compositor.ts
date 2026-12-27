import type {
  FragmentLayer,
  Point2D,
  ProjectDocument,
  Transform2D,
} from '@core/document/types';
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
import type { VideoMediaPool } from '@engine/media/videoDecoderRuntime';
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
    if (!layer.visible) continue;
    if (layer.locked && !includeLocked) continue;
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
  includeLocked = false
): EvaluatedVideoClip | null {
  for (let i = frame.videoClips.length - 1; i >= 0; i--) {
    const ev = frame.videoClips[i];
    if (!includeLocked && (ev.layer.locked || ev.track.locked)) continue;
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
  wandFeedback?: WandLiveFeedbackOverlay | null;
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
    wandFeedback,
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
      const asset = assets.get(ev.layer.assetId);
      if (!asset) continue;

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
          layer: ev.layer,
          source: frameSource,
          sourceWidth: asset.width,
          sourceHeight: asset.height,
          masks,
          desiredScale: scaleOverride,
          gpuColor: ev.gpuColor,
          layerMaskTransform: ev.layerMaskTransform,
          adjustmentMaskTransforms: ev.adjustmentMaskTransforms,
          dipToBlack: ev.dipToBlack,
        });
      } else {
        bitmap = cache.getOrRenderAnimatedPhoto({
          layer: ev.layer,
          asset,
          masks,
          viewportZoom: camera.zoom,
          dpr,
          scaleOverride,
          gpuColor: ev.gpuColor,
          layerMaskTransform: ev.layerMaskTransform,
          adjustmentMaskTransforms: ev.adjustmentMaskTransforms,
          dipToBlack: ev.dipToBlack,
        });
      }

      if (!bitmap) continue;
      drawLayerBitmap(ctx, ev.layer, bitmap, physicalShadowScale, {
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
    ctx.fillText(
      `SEQUENCE ${cw}×${ch} · ${evaluatedVideoFrame.timeline.fps} FPS`,
      0,
      -8 * inv
    );
    ctx.restore();

    // Motion Path overlay for selected clip
    const selectedClipSet = new Set(selectedClipIds);
    const activeSelectedClips = evaluatedVideoFrame.videoClips.filter(
      (ev) => selectedSet.has(ev.layer.id) || selectedClipSet.has(ev.clip.id)
    );
    if (!isPlaying) {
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
      if (!layer.visible) continue;
      const asset = assets.get(layer.assetId);
      if (!asset) continue;

      const bitmap =
        liveBrushSession && liveBrushSession.layerId === layer.id
          ? liveBrushSession.compositeFrame(layer, masks)
          : cache.getOrRender(layer, asset, masks, camera.zoom, dpr);

      if (!bitmap) continue;
      drawLayerBitmap(ctx, layer, bitmap, physicalShadowScale);
    }

    if (showMaskOverlay && selectedLayerIds.length > 0 && activeMaskTarget.kind !== 'global') {
      const primary = doc.layers.find(
        (l) => l.id === selectedLayerIds[selectedLayerIds.length - 1] && l.visible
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

    selectedLayersForOverlay = doc.layers.filter((l) => selectedSet.has(l.id) && l.visible);
  }

  // 3. Selection outlines & transform handles (hidden while playing video for clean Program Monitor preview)
  if (!isPlaying) {
    const showTransformHandles =
      activeToolId === 'select-transform' && selectedLayersForOverlay.length === 1;
    for (const layer of selectedLayersForOverlay) {
      drawSelectionGizmo(ctx, layer, camera.zoom, showTransformHandles);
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
      wandFeedback,
    });
  }

  // 5. Live Cutout Mask Stamp Transform Gizmo
  if (activeCutoutStampGizmo) {
    drawCutoutStampGizmo(ctx, activeCutoutStampGizmo, camera.zoom);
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

  // Seek all active video clip sources deterministically before drawing the frame
  const videoSources = new Map<string, CanvasImageSource>();
  for (const ev of evaluated.videoClips) {
    if (ev.layer.mediaKind !== 'video') continue;
    const asset = assets.get(ev.layer.assetId);
    if (!asset) continue;
    const src = await videoPool.seekAndGetFrameSource(
      ev.clip.id,
      asset,
      ev.sourceSeconds
    );
    videoSources.set(ev.clip.id, src);
  }

  ctx.save();
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  ctx.clearRect(0, 0, seqW, seqH);

  const bgId = doc.canvas.background.pluginId;
  if (bgId === 'transparent') {
    ctx.fillStyle = '#0e0e11';
    ctx.fillRect(0, 0, seqW, seqH);
  } else {
    const bgPlugin = backgroundRegistry.getOrFirst(bgId);
    bgPlugin.renderBackground(ctx, seqW, seqH, doc.canvas.background.params, true);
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

  const scratchCanvas = document.createElement('canvas');
  try {
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      const asset = assets.get(layer.assetId);
      if (!asset) continue;

      const desiredScale =
        Math.max(layer.transform.scaleX, layer.transform.scaleY) * exportScale;
      const rendered = rasterizeFragmentToCanvas(
        layer,
        asset,
        masks,
        desiredScale,
        4096,
        scratchCanvas
      );
      if (!rendered) continue;

      drawLayerBitmap(ctx, layer, rendered, exportScale);
    }
  } finally {
    scratchCanvas.width = 0;
    scratchCanvas.height = 0;
  }

  ctx.restore();
  return exportCanvas;
}
