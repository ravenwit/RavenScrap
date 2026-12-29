import type {
  FragmentLayer,
  Point2D,
  PolygonWithHoles,
  Ring2D,
  Transform2D,
} from '@core/document/types';
import {
  getFragmentCanvasBounds,
  getPolygonBounds,
  sourceToCanvas,
} from './polygon';

export type CropAspectPresetId =
  | 'free'
  | 'original'
  | '1:1'
  | '4:3'
  | '3:2'
  | '4:5'
  | '16:9'
  | '9:16';

export interface CropAspectPreset {
  id: CropAspectPresetId;
  label: string;
  ratio: number | null; // width / height; null for free/original (computed dynamically)
}

export const CROP_ASPECT_PRESETS: readonly CropAspectPreset[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

export type CropHandleId =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w'
  | 'move';

/** Axis-aligned crop rectangle in source-photo pixel coordinates [0..assetW, 0..assetH]. */
export interface CropRectSource {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AlignFrameAction =
  | 'left'
  | 'center-h'
  | 'right'
  | 'top'
  | 'center-v'
  | 'bottom';

export type FitFrameAction = 'fit' | 'fill' | 'actual-size' | 'reset';

const MIN_CROP_SIZE_PX = 16;

export function resolveCropAspectRatio(
  preset: CropAspectPresetId,
  assetWidth: number,
  assetHeight: number
): number | null {
  if (preset === 'free') return null;
  if (preset === 'original') {
    return Math.max(1, assetWidth) / Math.max(1, assetHeight);
  }
  const found = CROP_ASPECT_PRESETS.find((p) => p.id === preset);
  return found?.ratio ?? null;
}

export function clampCropRect(
  rect: CropRectSource,
  assetWidth: number,
  assetHeight: number,
  minSize = MIN_CROP_SIZE_PX
): CropRectSource {
  const aw = Math.max(1, assetWidth);
  const ah = Math.max(1, assetHeight);
  const minW = Math.min(minSize, aw);
  const minH = Math.min(minSize, ah);

  let width = Number.isFinite(rect.width) ? rect.width : aw;
  let height = Number.isFinite(rect.height) ? rect.height : ah;
  width = Math.max(minW, Math.min(aw, width));
  height = Math.max(minH, Math.min(ah, height));

  let x = Number.isFinite(rect.x) ? rect.x : 0;
  let y = Number.isFinite(rect.y) ? rect.y : 0;
  x = Math.max(0, Math.min(aw - width, x));
  y = Math.max(0, Math.min(ah - height, y));

  return { x, y, width, height };
}

/**
 * Fits a centered crop rectangle with exact `aspectRatio` inside `rect` (or clamped to asset bounds).
 */
export function fitCropRectToAspect(
  rect: CropRectSource,
  aspectRatio: number | null,
  assetWidth: number,
  assetHeight: number,
  minSize = MIN_CROP_SIZE_PX
): CropRectSource {
  const safe = clampCropRect(rect, assetWidth, assetHeight, minSize);
  if (!aspectRatio || !Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return safe;
  }

  const aw = Math.max(1, assetWidth);
  const ah = Math.max(1, assetHeight);
  const cx = safe.x + safe.width * 0.5;
  const cy = safe.y + safe.height * 0.5;

  let nextW = safe.width;
  let nextH = safe.height;
  if (nextW / Math.max(1e-6, nextH) > aspectRatio) {
    nextW = nextH * aspectRatio;
  } else {
    nextH = nextW / aspectRatio;
  }

  // Enforce minimum dimension while keeping aspect ratio intact (bounded by asset)
  const minBound = Math.min(minSize, aw, ah);
  if (nextW < minBound) {
    nextW = minBound;
    nextH = nextW / aspectRatio;
  }
  if (nextH < minBound) {
    nextH = minBound;
    nextW = nextH * aspectRatio;
  }

  // Fit strictly within [aw, ah] preserving exact ratio
  if (nextW > aw) {
    nextW = aw;
    nextH = nextW / aspectRatio;
  }
  if (nextH > ah) {
    nextH = ah;
    nextW = nextH * aspectRatio;
  }

  const x = Math.max(0, Math.min(aw - nextW, cx - nextW * 0.5));
  const y = Math.max(0, Math.min(ah - nextH, cy - nextH * 0.5));
  return { x, y, width: nextW, height: nextH };
}

/**
 * Resizes or pans `initialRect` in source-photo pixel space from any of the 8 handles or interior.
 * Guarantees strict bounds `[0..assetW, 0..assetH]` and exact `aspectRatio` when locked.
 */
export function resizeCropRectByHandle(params: {
  initialRect: CropRectSource;
  handle: CropHandleId;
  pointerSrc: Point2D;
  startSrc: Point2D;
  assetWidth: number;
  assetHeight: number;
  aspectRatio: number | null;
  minSize?: number;
}): CropRectSource {
  const {
    initialRect,
    handle,
    pointerSrc,
    startSrc,
    assetWidth,
    assetHeight,
    aspectRatio,
    minSize = MIN_CROP_SIZE_PX,
  } = params;

  const aw = Math.max(1, assetWidth);
  const ah = Math.max(1, assetHeight);
  const minW = Math.min(minSize, aw);
  const minH = Math.min(minSize, ah);
  const dx = pointerSrc[0] - startSrc[0];
  const dy = pointerSrc[1] - startSrc[1];

  if (handle === 'move') {
    const x = Math.max(0, Math.min(aw - initialRect.width, initialRect.x + dx));
    const y = Math.max(0, Math.min(ah - initialRect.height, initialRect.y + dy));
    return { x, y, width: initialRect.width, height: initialRect.height };
  }

  const left0 = initialRect.x;
  const top0 = initialRect.y;
  const right0 = initialRect.x + initialRect.width;
  const bottom0 = initialRect.y + initialRect.height;

  // Free aspect ratio: independent edge adjustments
  if (!aspectRatio || !Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    let left = left0;
    let top = top0;
    let right = right0;
    let bottom = bottom0;

    if (handle.includes('w')) {
      left = Math.max(0, Math.min(right0 - minW, left0 + dx));
    }
    if (handle.includes('e')) {
      right = Math.min(aw, Math.max(left0 + minW, right0 + dx));
    }
    if (handle.includes('n')) {
      top = Math.max(0, Math.min(bottom0 - minH, top0 + dy));
    }
    if (handle.includes('s')) {
      bottom = Math.min(ah, Math.max(top0 + minH, bottom0 + dy));
    }

    return {
      x: left,
      y: top,
      width: Math.max(minW, right - left),
      height: Math.max(minH, bottom - top),
    };
  }

  const r = aspectRatio;
  const minLockedW = Math.min(aw, Math.max(minW, minH * r));
  const minLockedH = minLockedW / r;

  // Corner handles: opposite corner stays strictly anchored
  if (handle === 'se' || handle === 'sw' || handle === 'ne' || handle === 'nw') {
    const anchorX = handle.includes('e') ? left0 : right0;
    const anchorY = handle.includes('s') ? top0 : bottom0;
    const signX = handle.includes('e') ? 1 : -1;
    const signY = handle.includes('s') ? 1 : -1;

    const maxAvailW = signX > 0 ? aw - anchorX : anchorX;
    const maxAvailH = signY > 0 ? ah - anchorY : anchorY;
    const maxW = Math.min(maxAvailW, maxAvailH * r);

    const rawW = signX * (pointerSrc[0] - anchorX);
    const rawH = signY * (pointerSrc[1] - anchorY);

    // Choose whichever drag axis dominates so diagonal/horizontal/vertical drags feel responsive
    const proposedW = Math.max(rawW, rawH * r);
    const effMinW = Math.min(minLockedW, maxW);
    const width = Math.max(effMinW, Math.min(maxW, proposedW));
    const height = width / r;

    const x = signX > 0 ? anchorX : anchorX - width;
    const y = signY > 0 ? anchorY : anchorY - height;
    return { x, y, width, height };
  }

  // Horizontal edge handles (e / w): anchor opposite vertical edge, expand vertically around midY
  if (handle === 'e' || handle === 'w') {
    const anchorX = handle === 'e' ? left0 : right0;
    const signX = handle === 'e' ? 1 : -1;
    const midY = (top0 + bottom0) * 0.5;
    const maxAvailW = signX > 0 ? aw - anchorX : anchorX;
    const maxW = Math.min(maxAvailW, ah * r);

    const rawW = signX * (pointerSrc[0] - anchorX);
    const effMinW = Math.min(minLockedW, maxW);
    const width = Math.max(effMinW, Math.min(maxW, rawW));
    const height = width / r;

    const x = signX > 0 ? anchorX : anchorX - width;
    const y = Math.max(0, Math.min(ah - height, midY - height * 0.5));
    return { x, y, width, height };
  }

  // Vertical edge handles (n / s): anchor opposite horizontal edge, expand horizontally around midX
  const anchorY = handle === 's' ? top0 : bottom0;
  const signY = handle === 's' ? 1 : -1;
  const midX = (left0 + right0) * 0.5;
  const maxAvailH = signY > 0 ? ah - anchorY : anchorY;
  const maxH = Math.min(maxAvailH, aw / r);

  const rawH = signY * (pointerSrc[1] - anchorY);
  const effMinH = Math.min(minLockedH, maxH);
  const height = Math.max(effMinH, Math.min(maxH, rawH));
  const width = height * r;

  const x = Math.max(0, Math.min(aw - width, midX - width * 0.5));
  const y = signY > 0 ? anchorY : anchorY - height;
  return { x, y, width, height };
}

export function buildCropPolygon(rect: CropRectSource): PolygonWithHoles {
  const outer: Ring2D = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height],
    [rect.x, rect.y + rect.height],
  ];
  return { outer, holes: [] };
}

export function getInitialCropRectFromLayer(
  layer: FragmentLayer,
  assetWidth: number,
  assetHeight: number
): CropRectSource {
  const b = getPolygonBounds(layer.mask);
  if (b.width < 2 || b.height < 2) {
    return { x: 0, y: 0, width: Math.max(1, assetWidth), height: Math.max(1, assetHeight) };
  }
  return clampCropRect(
    { x: b.minX, y: b.minY, width: b.width, height: b.height },
    assetWidth,
    assetHeight
  );
}

export function isLayerCropped(
  layer: FragmentLayer,
  assetWidth: number,
  assetHeight: number
): boolean {
  if (layer.mask.holes.length > 0) return true;
  if (layer.mask.outer.length !== 4) return true;
  const b = getPolygonBounds(layer.mask);
  return (
    Math.abs(b.minX) > 1 ||
    Math.abs(b.minY) > 1 ||
    Math.abs(b.maxX - assetWidth) > 1 ||
    Math.abs(b.maxY - assetHeight) > 1
  );
}

/**
 * Applies a non-destructive rectangular crop (plus optional straighten rotation delta) to `layer`.
 * Exact zero-jump re-anchoring guarantees every cropped pixel remains at the exact canvas coordinate
 * it occupied before cropping (when `straightenDeg === 0`).
 */
export function applyCropRectToLayer(
  layer: FragmentLayer,
  rect: CropRectSource,
  assetWidth: number,
  assetHeight: number,
  straightenDeg = 0,
  useCleanEdge = false
): FragmentLayer {
  const clamped = clampCropRect(rect, assetWidth, assetHeight);
  const newAnchorX = clamped.x + clamped.width * 0.5;
  const newAnchorY = clamped.y + clamped.height * 0.5;
  const newCanvasPos = sourceToCanvas([newAnchorX, newAnchorY], layer.transform);
  const straightenRad = (straightenDeg * Math.PI) / 180;

  return {
    ...layer,
    mask: buildCropPolygon(clamped),
    transform: {
      ...layer.transform,
      anchorX: newAnchorX,
      anchorY: newAnchorY,
      x: newCanvasPos[0],
      y: newCanvasPos[1],
      rotation: layer.transform.rotation + straightenRad,
    },
    edgeStyle: useCleanEdge
      ? {
          styleId: 'clean',
          seed: layer.edgeStyle.seed,
          params: { borderWidth: 0, borderColor: '#ffffff' },
        }
      : layer.edgeStyle,
  };
}

/**
 * Restores a layer's crop mask back to its full original `[0..assetW, 0..assetH]` bounds
 * with exact zero-jump re-anchoring around the full photo center.
 */
export function resetLayerCropGeometry(
  layer: FragmentLayer,
  assetWidth: number,
  assetHeight: number
): FragmentLayer {
  return applyCropRectToLayer(
    layer,
    { x: 0, y: 0, width: assetWidth, height: assetHeight },
    assetWidth,
    assetHeight,
    0,
    false
  );
}

/**
 * Aligns a layer cleanly against the active frame (`[0..frameW, 0..frameH]`)
 * using its true rotated canvas bounding box.
 */
export function computeAlignedTransform(
  mask: PolygonWithHoles,
  transform: Transform2D,
  frameWidth: number,
  frameHeight: number,
  action: AlignFrameAction
): Transform2D {
  const b = getFragmentCanvasBounds(mask, transform);
  if (b.width <= 0 || b.height <= 0) return transform;

  let dx = 0;
  let dy = 0;
  switch (action) {
    case 'left':
      dx = -b.minX;
      break;
    case 'center-h':
      dx = frameWidth * 0.5 - (b.minX + b.maxX) * 0.5;
      break;
    case 'right':
      dx = frameWidth - b.maxX;
      break;
    case 'top':
      dy = -b.minY;
      break;
    case 'center-v':
      dy = frameHeight * 0.5 - (b.minY + b.maxY) * 0.5;
      break;
    case 'bottom':
      dy = frameHeight - b.maxY;
      break;
  }

  return {
    ...transform,
    x: transform.x + dx,
    y: transform.y + dy,
  };
}

/**
 * Computes Fit (Contain), Fill (Cover), Actual Size (100%), or Reset Transform relative to active frame.
 */
export function computeFrameFitTransform(
  mask: PolygonWithHoles,
  transform: Transform2D,
  frameWidth: number,
  frameHeight: number,
  action: FitFrameAction
): Transform2D {
  const fw = Math.max(1, frameWidth);
  const fh = Math.max(1, frameHeight);

  if (action === 'actual-size') {
    return {
      ...transform,
      scaleX: 1,
      scaleY: 1,
    };
  }

  if (action === 'reset') {
    const polyB = getPolygonBounds(mask);
    const pw = Math.max(1, polyB.width);
    const ph = Math.max(1, polyB.height);
    const fitScale = Math.min(1, (fw * 0.65) / pw, (fh * 0.65) / ph);
    const anchorX = polyB.minX + pw * 0.5;
    const anchorY = polyB.minY + ph * 0.5;
    return {
      ...transform,
      anchorX,
      anchorY,
      x: fw * 0.5,
      y: fh * 0.5,
      scaleX: fitScale,
      scaleY: fitScale,
      rotation: 0,
      flipX: false,
      flipY: false,
    };
  }

  const b = getFragmentCanvasBounds(mask, transform);
  if (b.width <= 1e-4 || b.height <= 1e-4) return transform;

  const mult =
    action === 'fill'
      ? Math.max(fw / b.width, fh / b.height)
      : Math.min(fw / b.width, fh / b.height);

  const nextScaleX = Math.max(0.02, Math.min(20, transform.scaleX * mult));
  const nextScaleY = Math.max(0.02, Math.min(20, transform.scaleY * mult));
  const scaled: Transform2D = {
    ...transform,
    scaleX: nextScaleX,
    scaleY: nextScaleY,
  };
  const nextBounds = getFragmentCanvasBounds(mask, scaled);
  const dx = fw * 0.5 - (nextBounds.minX + nextBounds.maxX) * 0.5;
  const dy = fh * 0.5 - (nextBounds.minY + nextBounds.maxY) * 0.5;
  return {
    ...scaled,
    x: scaled.x + dx,
    y: scaled.y + dy,
  };
}

/**
 * Sets a layer's unrotated rendered pixel width or height accurately (optionally locking aspect ratio).
 */
export function computeTransformForTargetSize(
  mask: PolygonWithHoles,
  transform: Transform2D,
  axis: 'width' | 'height',
  targetPx: number,
  lockAspect: boolean
): Transform2D {
  const polyB = getPolygonBounds(mask);
  const baseW = Math.max(1, polyB.width);
  const baseH = Math.max(1, polyB.height);
  const safeTarget = Math.max(4, Math.min(16384, targetPx));

  if (axis === 'width') {
    const nextScaleX = Math.max(0.02, Math.min(20, safeTarget / baseW));
    const ratio = transform.scaleY / Math.max(1e-4, transform.scaleX);
    return {
      ...transform,
      scaleX: nextScaleX,
      scaleY: lockAspect ? Math.max(0.02, Math.min(20, nextScaleX * ratio)) : transform.scaleY,
    };
  }

  const nextScaleY = Math.max(0.02, Math.min(20, safeTarget / baseH));
  const ratio = transform.scaleX / Math.max(1e-4, transform.scaleY);
  return {
    ...transform,
    scaleX: lockAspect ? Math.max(0.02, Math.min(20, nextScaleY * ratio)) : transform.scaleX,
    scaleY: nextScaleY,
  };
}
