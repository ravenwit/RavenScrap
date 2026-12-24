import {
  cloneColorAdjustments,
  type FragmentLayer,
  type Point2D,
  type PolygonWithHoles,
} from '@core/document/types';
import {
  intersectPolygons,
  MIN_FRAGMENT_AREA_PX2,
  normalizeLoopToPolygons,
  polylineToSlitPolygons,
  subtractPolygons,
} from './boolean';
import { canvasToSource, polygonCentroid, sourceToCanvas } from './polygon';
import { simplifyPolyline } from './simplify';

export type CutoutMode = 'keep-inside' | 'extract-copy' | 'punch-and-split';

function cloneLayerWithNewMask(
  parent: FragmentLayer,
  mask: PolygonWithHoles,
  options: {
    id: string;
    name: string;
    seedOffset: number;
    nudgeCanvasVec?: Point2D;
  }
): FragmentLayer {
  const newAnchor = polygonCentroid(mask);
  // Exact affine anchor re-centering: T_child(p) === T_parent(p) for all p when child (x, y) = T_parent(newAnchor)
  const exactCanvasPos = sourceToCanvas(newAnchor, parent.transform);
  const nudge = options.nudgeCanvasVec ?? [0, 0];

  return {
    ...parent,
    id: options.id,
    name: options.name,
    mask,
    transform: {
      ...parent.transform,
      anchorX: newAnchor[0],
      anchorY: newAnchor[1],
      x: exactCanvasPos[0] + nudge[0],
      y: exactCanvasPos[1] + nudge[1],
    },
    edgeStyle: {
      ...parent.edgeStyle,
      seed: ((parent.edgeStyle.seed + options.seedOffset * 7919) >>> 0) || 1,
      params: { ...parent.edgeStyle.params },
    },
    appearance: {
      ...parent.appearance,
      shadow: { ...parent.appearance.shadow },
      color: cloneColorAdjustments(parent.appearance.color),
    },
    layerMask: parent.layerMask ? { ...parent.layerMask } : undefined,
    adjustmentMasks: parent.adjustmentMasks
      ? parent.adjustmentMasks.map((am, idx) => ({
          ...am,
          id: `${am.id}_${options.id}_${idx}`,
          develop: cloneColorAdjustments(am.develop),
        }))
      : [],
  };
}

export interface CutoutResult {
  /** Whether the selection actually overlapped the target fragment. */
  didCut: boolean;
  /** Replacement layers for the target fragment (can be 1 trimmed layer, original + extracted copy, or hole + extracted piece). */
  replacementLayers: FragmentLayer[];
  /** IDs of newly extracted foreground piece(s) to select. */
  selectedIds: string[];
}

/**
 * Performs a closed-loop cutout (given loop points in CANVAS coordinates) on a target FragmentLayer.
 */
export function performClosedLoopCutout(params: {
  layer: FragmentLayer;
  canvasLoop: Point2D[];
  mode: CutoutMode;
  simplifyEpsilonCanvas?: number;
  idGenerator?: (index: number) => string;
}): CutoutResult {
  const {
    layer,
    canvasLoop,
    mode,
    simplifyEpsilonCanvas = 1.5,
    idGenerator = (idx) => `${layer.id}_cut_${Date.now().toString(36)}_${idx}`,
  } = params;

  const simplifiedCanvas =
    simplifyEpsilonCanvas > 0 ? simplifyPolyline(canvasLoop, simplifyEpsilonCanvas) : canvasLoop;
  if (simplifiedCanvas.length < 3) {
    return { didCut: false, replacementLayers: [layer], selectedIds: [layer.id] };
  }

  const sourceLoop = simplifiedCanvas.map((pt) => canvasToSource(pt, layer.transform));
  const clipPolys = normalizeLoopToPolygons(sourceLoop, MIN_FRAGMENT_AREA_PX2);
  if (clipPolys.length === 0) {
    return { didCut: false, replacementLayers: [layer], selectedIds: [layer.id] };
  }

  const insideMasks = intersectPolygons(layer.mask, clipPolys, MIN_FRAGMENT_AREA_PX2);
  if (insideMasks.length === 0) {
    return { didCut: false, replacementLayers: [layer], selectedIds: [layer.id] };
  }

  if (mode === 'keep-inside') {
    const pieces = insideMasks.map((mask, i) =>
      cloneLayerWithNewMask(layer, mask, {
        id: i === 0 ? layer.id : idGenerator(i),
        name: insideMasks.length === 1 ? layer.name : `${layer.name} (Cut ${i + 1})`,
        seedOffset: i + 1,
      })
    );
    return {
      didCut: true,
      replacementLayers: pieces,
      selectedIds: pieces.map((p) => p.id),
    };
  }

  if (mode === 'extract-copy') {
    const extracted = insideMasks.map((mask, i) =>
      cloneLayerWithNewMask(layer, mask, {
        id: idGenerator(i),
        name: `${layer.name} (Cutout${insideMasks.length > 1 ? ` ${i + 1}` : ''})`,
        seedOffset: i + 11,
        nudgeCanvasVec: [12, -12],
      })
    );
    return {
      didCut: true,
      replacementLayers: [layer, ...extracted],
      selectedIds: extracted.map((p) => p.id),
    };
  }

  // mode === 'punch-and-split': subtract clip from remainder AND extract cutout pieces
  const outsideMasks = subtractPolygons(layer.mask, clipPolys, MIN_FRAGMENT_AREA_PX2);
  const outsideLayers = outsideMasks.map((mask, i) =>
    cloneLayerWithNewMask(layer, mask, {
      id: i === 0 ? layer.id : idGenerator(100 + i),
      name: outsideMasks.length === 1 ? layer.name : `${layer.name} (Rem ${i + 1})`,
      seedOffset: i + 3,
    })
  );
  const insideLayers = insideMasks.map((mask, i) =>
    cloneLayerWithNewMask(layer, mask, {
      id: idGenerator(i),
      name: `${layer.name} (Cutout${insideMasks.length > 1 ? ` ${i + 1}` : ''})`,
      seedOffset: i + 19,
      nudgeCanvasVec: [8, -8],
    })
  );

  return {
    didCut: true,
    replacementLayers: [...outsideLayers, ...insideLayers],
    selectedIds: insideLayers.map((p) => p.id),
  };
}

export interface RipResult {
  /** True only when at least 1 tear line split the fragment into >= 2 distinct pieces. */
  didSplit: boolean;
  fragments: FragmentLayer[];
}

/**
 * Splits a FragmentLayer along one or more tear polylines (in CANVAS coordinates),
 * producing 2..N independent tearable FragmentLayers with subtle outward tactile separation.
 */
export function performRipSplit(params: {
  layer: FragmentLayer;
  canvasTearLines: Point2D[][];
  nudgeDistanceCanvas?: number;
  simplifyEpsilonCanvas?: number;
  idGenerator?: (index: number) => string;
}): RipResult {
  const {
    layer,
    canvasTearLines,
    nudgeDistanceCanvas = 7,
    simplifyEpsilonCanvas = 1.5,
    idGenerator = (idx) => `${layer.id}_rip_${Date.now().toString(36)}_${idx}`,
  } = params;

  const allSlits: PolygonWithHoles[] = [];
  for (const line of canvasTearLines) {
    const simplified =
      simplifyEpsilonCanvas > 0 ? simplifyPolyline(line, simplifyEpsilonCanvas) : line;
    if (simplified.length < 2) continue;
    const sourceLine = simplified.map((pt) => canvasToSource(pt, layer.transform));
    const slits = polylineToSlitPolygons(sourceLine, 0.05, 18);
    allSlits.push(...slits);
  }

  if (allSlits.length === 0) {
    return { didSplit: false, fragments: [layer] };
  }

  const splitMasks = subtractPolygons(layer.mask, allSlits, MIN_FRAGMENT_AREA_PX2);
  if (splitMasks.length < 2) {
    return { didSplit: false, fragments: [layer] };
  }

  // Compute group center in canvas space so each piece nudges gently outward from the tear center
  const canvasCentroids = splitMasks.map((m) =>
    sourceToCanvas(polygonCentroid(m), layer.transform)
  );
  const groupCenterX =
    canvasCentroids.reduce((sum, c) => sum + c[0], 0) / canvasCentroids.length;
  const groupCenterY =
    canvasCentroids.reduce((sum, c) => sum + c[1], 0) / canvasCentroids.length;

  const fragments = splitMasks.map((mask, i) => {
    const [cx, cy] = canvasCentroids[i];
    const dx = cx - groupCenterX;
    const dy = cy - groupCenterY;
    const dist = Math.hypot(dx, dy);
    const nudgeVec: Point2D =
      dist > 1e-3 && nudgeDistanceCanvas > 0
        ? [(dx / dist) * nudgeDistanceCanvas, (dy / dist) * nudgeDistanceCanvas]
        : [0, 0];

    return cloneLayerWithNewMask(layer, mask, {
      id: idGenerator(i),
      name: `${layer.name} · Piece ${i + 1}`,
      seedOffset: i + 1,
      nudgeCanvasVec: nudgeVec,
    });
  });

  return {
    didSplit: true,
    fragments,
  };
}

/**
 * Generates preset shape closed-loop vertices in CANVAS coordinates inside a drag box [start, end].
 */
export type PresetShapeKind = 'rectangle' | 'ellipse' | 'circle' | 'heart' | 'star' | 'triangle';

export function buildPresetShapeLoop(
  kind: PresetShapeKind,
  start: Point2D,
  end: Point2D
): Point2D[] {
  const minX = Math.min(start[0], end[0]);
  const maxX = Math.max(start[0], end[0]);
  const minY = Math.min(start[1], end[1]);
  const maxY = Math.max(start[1], end[1]);
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 4 || h < 4) return [];

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  if (kind === 'rectangle') {
    return [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
    ];
  }

  if (kind === 'triangle') {
    return [
      [cx, minY],
      [maxX, maxY],
      [minX, maxY],
    ];
  }

  if (kind === 'ellipse' || kind === 'circle') {
    const rx = kind === 'circle' ? Math.min(w, h) * 0.5 : w * 0.5;
    const ry = kind === 'circle' ? rx : h * 0.5;
    const steps = 48;
    const pts: Point2D[] = [];
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    return pts;
  }

  if (kind === 'star') {
    const spikes = 5;
    const outerRx = w * 0.5;
    const outerRy = h * 0.5;
    const innerRx = outerRx * 0.42;
    const innerRy = outerRy * 0.42;
    const pts: Point2D[] = [];
    for (let i = 0; i < spikes * 2; i++) {
      const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
      const rx = i % 2 === 0 ? outerRx : innerRx;
      const ry = i % 2 === 0 ? outerRy : innerRy;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    return pts;
  }

  // Heart curve normalized to bounding box
  const steps = 56;
  const raw: Point2D[] = [];
  let rMinX = Infinity;
  let rMaxX = -Infinity;
  let rMinY = Infinity;
  let rMaxY = -Infinity;
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const hx = 16 * Math.pow(Math.sin(t), 3);
    const hy = -(
      13 * Math.cos(t) -
      5 * Math.cos(2 * t) -
      2 * Math.cos(3 * t) -
      Math.cos(4 * t)
    );
    raw.push([hx, hy]);
    if (hx < rMinX) rMinX = hx;
    if (hx > rMaxX) rMaxX = hx;
    if (hy < rMinY) rMinY = hy;
    if (hy > rMaxY) rMaxY = hy;
  }
  const rw = Math.max(1e-6, rMaxX - rMinX);
  const rh = Math.max(1e-6, rMaxY - rMinY);
  return raw.map(([hx, hy]) => [
    minX + ((hx - rMinX) / rw) * w,
    minY + ((hy - rMinY) / rh) * h,
  ]);
}
