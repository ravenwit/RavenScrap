import type {
  FragmentLayer,
  Point2D,
  ProjectDocument,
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
} from '@core/registries/registry';
import {
  FragmentBitmapCache,
  rasterizeFragmentToCanvas,
  type LoadedAssetRuntime,
  type RenderedFragmentBitmap,
} from './fragmentCache';

export interface ViewportCamera {
  /** Screen X translation (in CSS pixels) of canvas origin (0,0). */
  panX: number;
  /** Screen Y translation (in CSS pixels) of canvas origin (0,0). */
  panY: number;
  /** Canvas-to-CSS-pixel zoom multiplier. */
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
  viewportZoom: number
): GizmoHandles {
  const b = getPolygonBounds(layer.mask);
  const nw = sourceToCanvas([b.minX, b.minY], layer.transform);
  const ne = sourceToCanvas([b.maxX, b.minY], layer.transform);
  const se = sourceToCanvas([b.maxX, b.maxY], layer.transform);
  const sw = sourceToCanvas([b.minX, b.maxY], layer.transform);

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
  isTouch: boolean
): GizmoHandleType | null {
  if (layer.locked || !layer.visible) return null;
  const handles = getLayerGizmoHandles(layer, viewportZoom);
  // >= 44px diameter touch hit target in CSS pixels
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

/**
 * Hit-tests visible layers top-to-bottom against exact polygon-with-holes geometry.
 */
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

function drawLayerBitmap(
  ctx: CanvasRenderingContext2D,
  layer: FragmentLayer,
  rendered: RenderedFragmentBitmap,
  physicalShadowScale: number
): void {
  const t = layer.transform;
  const app = layer.appearance;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, app.opacity));
  ctx.globalCompositeOperation = app.blendMode;

  if (app.shadow.enabled && app.shadow.blur >= 0) {
    ctx.shadowColor = app.shadow.color;
    ctx.shadowBlur = app.shadow.blur * physicalShadowScale;
    ctx.shadowOffsetX = app.shadow.offsetX * physicalShadowScale;
    ctx.shadowOffsetY = app.shadow.offsetY * physicalShadowScale;
  }

  ctx.translate(t.x, t.y);
  ctx.rotate(t.rotation);
  ctx.scale(
    (t.flipX ? -1 : 1) * t.scaleX,
    (t.flipY ? -1 : 1) * t.scaleY
  );

  // Exact anchor-relative source coordinates (zero rounding drift)
  const drawX = rendered.offsetX - t.anchorX;
  const drawY = rendered.offsetY - t.anchorY;
  const drawW = rendered.canvas.width / rendered.scale;
  const drawH = rendered.canvas.height / rendered.scale;

  ctx.drawImage(rendered.canvas, drawX, drawY, drawW, drawH);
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

  // Subtle polygon contour highlight so user sees exact irregular torn piece selected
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
    // Oriented bounding frame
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

    // Rotation stem
    ctx.beginPath();
    ctx.moveTo(handles.topCenter[0], handles.topCenter[1]);
    ctx.lineTo(handles.rotateHandle[0], handles.rotateHandle[1]);
    ctx.lineWidth = 1.6 * inv;
    ctx.strokeStyle = '#f59e0b';
    ctx.stroke();

    // Corner resize handles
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

    // Rotation knob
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

export interface ViewportRenderParams {
  ctx: CanvasRenderingContext2D;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  document: ProjectDocument;
  camera: ViewportCamera;
  assets: Map<string, LoadedAssetRuntime>;
  cache: FragmentBitmapCache;
  selectedLayerIds: string[];
  activeToolId: string;
  toolParams: Record<string, unknown>;
  activeStroke: Point2D[];
  queuedStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;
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
    cache,
    selectedLayerIds,
    activeToolId,
    toolParams,
    activeStroke,
    queuedStrokes,
    dragStart,
    dragCurrent,
  } = params;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Studio dark craft-mat workspace backdrop
  ctx.fillStyle = '#17171a';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  // Subtle workspace dot grid
  ctx.translate(camera.panX, camera.panY);
  ctx.scale(camera.zoom, camera.zoom);

  const cw = doc.canvas.width;
  const ch = doc.canvas.height;

  // Artboard elevation shadow on the craft table
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#222226';
  ctx.fillRect(0, 0, cw, ch);
  ctx.restore();

  // 2. Artboard clipped region (background + layers)
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, cw, ch);
  ctx.clip();

  const bgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
  bgPlugin.renderBackground(ctx, cw, ch, doc.canvas.background.params, false);

  const physicalShadowScale = camera.zoom * dpr;
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    const asset = assets.get(layer.assetId);
    if (!asset) continue;
    const bitmap = cache.getOrRender(layer, asset, camera.zoom, dpr);
    if (!bitmap) continue;
    drawLayerBitmap(ctx, layer, bitmap, physicalShadowScale);
  }
  ctx.restore();

  // Crisp artboard frame hairline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1 / Math.max(0.05, camera.zoom);
  ctx.strokeRect(0, 0, cw, ch);

  // 3. Selection outlines & transform handles (drawn unclipped so handles near edges remain reachable)
  const selectedSet = new Set(selectedLayerIds);
  const selectedLayers = doc.layers.filter((l) => selectedSet.has(l.id) && l.visible);
  const showTransformHandles = activeToolId === 'select-transform' && selectedLayers.length === 1;

  for (const layer of selectedLayers) {
    drawSelectionGizmo(ctx, layer, camera.zoom, showTransformHandles);
  }

  // 4. Active tool interactive stroke overlay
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
      selectedLayers,
    });
  }

  ctx.restore();
}

/**
 * Full-resolution offscreen export renderer (up to 4K 4096x4096).
 * Sequential single-scratch-canvas architecture keeps peak RAM <= ~128 MiB regardless of layer count.
 */
export async function renderFullResolutionExport(params: {
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  maxDimension: number;
  allowTransparency: boolean;
}): Promise<HTMLCanvasElement> {
  const { document: doc, assets, maxDimension, allowTransparency } = params;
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
    // JPG does not support alpha; fill warm paper white behind transparent collages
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
