import type { EdgeStyleConfig, Point2D, PolygonWithHoles, Ring2D } from '@core/document/types';
import { getPolygonBounds } from '@core/geometry/polygon';
import { subdivideRingWithNormals } from '@core/geometry/simplify';
import { fbm1D } from '@core/prng/noise';
import { edgeStyleRegistry } from '@core/registries/registry';
import { toBitmapPoint, tracePolygonOnContext } from './edgePathHelpers';

export interface BakedVideoEdgeLayers {
  /** Static opaque/translucent border or paper core drawn BEHIND the clipped video frame. */
  backingCanvas: HTMLCanvasElement | null;
  /** Alpha mask defining exact visible video pixel region (includes wet-tear multi-pass feathering). */
  photoMaskCanvas: HTMLCanvasElement;
  /** Optional multiply-blended overlay drawn OVER the video (e.g., burnt scorch warmth). */
  multiplyOverlayCanvas: HTMLCanvasElement | null;
  /** Optional normal-blended overlay drawn OVER the video (e.g., torn highlight, char crust, stamp frame). */
  overlayCanvas: HTMLCanvasElement | null;
  offsetX: number;
  offsetY: number;
  scale: number;
  width: number;
  height: number;
  byteSize: number;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function fillPolygonMask(
  poly: PolygonWithHoles,
  w: number,
  h: number,
  offsetX: number,
  offsetY: number,
  scale: number
): HTMLCanvasElement {
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d')!;
  tracePolygonOnContext(ctx, poly, offsetX, offsetY, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fill('evenodd');
  return c;
}

function buildTornPair(
  ring: Ring2D,
  seed: number,
  roughness: number,
  fiberWidth: number,
  octaves: number,
  isHole: boolean
): { outerPulp: Ring2D; innerPhoto: Ring2D } {
  const verts = subdivideRingWithNormals(ring, 4.5, isHole ? -1 : 1);
  if (verts.length < 3) return { outerPulp: ring, innerPhoto: ring };
  const outerPulp: Ring2D = [];
  const innerPhoto: Ring2D = [];
  for (let i = 0; i < verts.length; i++) {
    const { point, normal, arcLength } = verts[i];
    const baseWave = fbm1D(seed, arcLength * 0.042, octaves, 2.15, 0.52);
    const fiberJitter = fbm1D((seed + 4919) >>> 0, arcLength * 0.22, 2, 2.3, 0.55);
    const bevelMod = 0.55 + 0.75 * Math.max(0, fbm1D((seed + 9973) >>> 0, arcLength * 0.025, 2));
    const innerDisp = baseWave * roughness * 0.8;
    const outerDisp =
      innerDisp +
      fiberWidth * bevelMod +
      Math.abs(fiberJitter) * (fiberWidth * 0.42 + roughness * 0.18);
    innerPhoto.push([point[0] + normal[0] * innerDisp, point[1] + normal[1] * innerDisp]);
    outerPulp.push([point[0] + normal[0] * outerDisp, point[1] + normal[1] * outerDisp]);
  }
  return { outerPulp, innerPhoto };
}

function buildWarpedRing(ring: Ring2D, seed: number, warp: number, isHole: boolean): Ring2D {
  const verts = subdivideRingWithNormals(ring, 5, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal, arcLength }) => {
    const n = fbm1D(seed, arcLength * 0.036, 4, 2.2, 0.55);
    const disp = n * warp;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

function buildWetRing(
  ring: Ring2D,
  seed: number,
  roughness: number,
  extraOffset: number,
  isHole: boolean
): Ring2D {
  const verts = subdivideRingWithNormals(ring, 4.5, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal, arcLength }) => {
    const wave = fbm1D(seed, arcLength * 0.032, 4, 2.05, 0.55);
    const fine = fbm1D((seed + 6151) >>> 0, arcLength * 0.16, 2);
    const disp = wave * roughness + fine * (roughness * 0.25) + extraOffset;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

function buildPinkingRing(
  ring: Ring2D,
  toothSize: number,
  toothDepth: number,
  pattern: string,
  extraOffset: number,
  isHole: boolean
): Ring2D {
  const period = Math.max(4, toothSize);
  const step = Math.max(1.8, period * 0.22);
  const verts = subdivideRingWithNormals(ring, step, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal, arcLength }) => {
    const t = (((arcLength / period) % 1) + 1) % 1;
    const wave =
      pattern === 'scallop'
        ? 2 * Math.abs(Math.sin(Math.PI * t)) - 1
        : 1 - 4 * Math.abs(t - 0.5);
    const disp = wave * (toothDepth * 0.5) + extraOffset;
    return [point[0] + normal[0] * disp, point[1] + normal[1] * disp];
  });
}

function buildOffsetRing(ring: Ring2D, offsetPx: number, isHole: boolean): Ring2D {
  const verts = subdivideRingWithNormals(ring, 8, isHole ? -1 : 1);
  if (verts.length < 3) return ring;
  return verts.map(({ point, normal }) => [
    point[0] + normal[0] * offsetPx,
    point[1] + normal[1] * offsetPx,
  ]);
}

function samplePerforations(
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

/**
 * Pre-bakes all static edge geometry/fiber/scorch/perforation layers ONCE per `(mask, edgeStyle, scale)`
 * so live playing video clips render through any of the 6 craft edge styles at locked 60 FPS
 * using only 3-5 GPU drawImage calls per frame!
 */
export function bakeVideoEdgeLayers(params: {
  mask: PolygonWithHoles;
  edgeStyle: EdgeStyleConfig;
  desiredScale: number;
  maxBitmapSide: number;
}): BakedVideoEdgeLayers | null {
  const { mask, edgeStyle, desiredScale, maxBitmapSide } = params;
  const bounds = getPolygonBounds(mask);
  if (bounds.width <= 0.5 || bounds.height <= 0.5) return null;

  const plugin = edgeStyleRegistry.getOrFirst(edgeStyle.styleId);
  const pad = plugin.getPadding(edgeStyle.params);
  const offsetX = bounds.minX - pad;
  const offsetY = bounds.minY - pad;
  const paddedSrcW = bounds.width + pad * 2;
  const paddedSrcH = bounds.height + pad * 2;

  const capScale = maxBitmapSide / Math.max(1, paddedSrcW, paddedSrcH);
  const scale = Math.max(0.02, Math.min(desiredScale, capScale));
  const w = Math.max(1, Math.ceil(paddedSrcW * scale));
  const h = Math.max(1, Math.ceil(paddedSrcH * scale));

  const styleId = edgeStyle.styleId;
  const p = edgeStyle.params;
  const seed = edgeStyle.seed;

  let backingCanvas: HTMLCanvasElement | null = null;
  let photoMaskCanvas: HTMLCanvasElement;
  let multiplyOverlayCanvas: HTMLCanvasElement | null = null;
  let overlayCanvas: HTMLCanvasElement | null = null;

  if (styleId === 'torn-paper') {
    const roughness = Number(p.roughness ?? 7);
    const fiberWidth = Number(p.fiberWidth ?? 5);
    const paperColor = String(p.paperColor ?? '#f7f3ea');
    const detail = Math.min(5, Math.max(1, Math.round(Number(p.detail ?? 3))));

    const outerPair = buildTornPair(mask.outer, seed, roughness, fiberWidth, detail, false);
    const holePairs = mask.holes.map((hl, idx) =>
      buildTornPair(hl, (seed + (idx + 1) * 3571) >>> 0, roughness, fiberWidth, detail, true)
    );
    const pulpPoly: PolygonWithHoles = {
      outer: outerPair.outerPulp,
      holes: holePairs.map((hp) => hp.outerPulp),
    };
    const photoPoly: PolygonWithHoles = {
      outer: outerPair.innerPhoto,
      holes: holePairs.map((hp) => hp.innerPhoto),
    };

    if (fiberWidth > 0.1 || roughness > 0.1) {
      backingCanvas = makeCanvas(w, h);
      const bctx = backingCanvas.getContext('2d')!;
      tracePolygonOnContext(bctx, pulpPoly, offsetX, offsetY, scale);
      bctx.fillStyle = paperColor;
      bctx.fill('evenodd');
      bctx.lineWidth = Math.max(0.75, 1.1 * scale);
      bctx.strokeStyle = 'rgba(120, 108, 90, 0.16)';
      bctx.stroke();
    }

    photoMaskCanvas = fillPolygonMask(photoPoly, w, h, offsetX, offsetY, scale);

    if (fiberWidth > 0.5) {
      overlayCanvas = makeCanvas(w, h);
      const octx = overlayCanvas.getContext('2d')!;
      tracePolygonOnContext(octx, photoPoly, offsetX, offsetY, scale);
      octx.clip('evenodd');
      tracePolygonOnContext(octx, photoPoly, offsetX, offsetY, scale);
      octx.lineWidth = Math.max(0.8, 1.4 * scale);
      octx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      octx.stroke();
    }
  } else if (styleId === 'burnt') {
    const charWidth = Number(p.charWidth ?? 11);
    const warp = Number(p.warpRoughness ?? 8);
    const emberGlow = Number(p.emberGlow ?? 0.7);
    const charColor = String(p.charColor ?? '#1b1008');

    const burntPoly: PolygonWithHoles = {
      outer: buildWarpedRing(mask.outer, seed, warp, false),
      holes: mask.holes.map((hl, i) =>
        buildWarpedRing(hl, (seed + (i + 1) * 4211) >>> 0, warp, true)
      ),
    };

    photoMaskCanvas = fillPolygonMask(burntPoly, w, h, offsetX, offsetY, scale);

    if (emberGlow > 0.01) {
      multiplyOverlayCanvas = makeCanvas(w, h);
      const mctx = multiplyOverlayCanvas.getContext('2d')!;
      tracePolygonOnContext(mctx, burntPoly, offsetX, offsetY, scale);
      mctx.clip('evenodd');
      mctx.lineJoin = 'round';
      mctx.lineCap = 'round';
      tracePolygonOnContext(mctx, burntPoly, offsetX, offsetY, scale);
      mctx.lineWidth = charWidth * 2.5 * scale;
      mctx.strokeStyle = `rgba(176, 94, 24, ${(0.42 * emberGlow).toFixed(3)})`;
      mctx.stroke();
      mctx.lineWidth = charWidth * 1.5 * scale;
      mctx.strokeStyle = `rgba(92, 42, 12, ${(0.62 * emberGlow).toFixed(3)})`;
      mctx.stroke();
    }

    overlayCanvas = makeCanvas(w, h);
    const octx = overlayCanvas.getContext('2d')!;
    tracePolygonOnContext(octx, burntPoly, offsetX, offsetY, scale);
    octx.clip('evenodd');
    octx.lineJoin = 'round';
    octx.lineCap = 'round';
    tracePolygonOnContext(octx, burntPoly, offsetX, offsetY, scale);
    octx.lineWidth = Math.max(2, charWidth * 0.72 * scale);
    octx.strokeStyle = charColor;
    octx.stroke();
  } else if (styleId === 'wet-tear') {
    const featherWidth = Number(p.featherWidth ?? 14);
    const roughness = Number(p.roughness ?? 9);
    const wetPoly: PolygonWithHoles = {
      outer: buildWetRing(mask.outer, seed, roughness, featherWidth * 0.25, false),
      holes: mask.holes.map((hl, i) =>
        buildWetRing(hl, (seed + (i + 1) * 5113) >>> 0, roughness, featherWidth * 0.25, true)
      ),
    };
    photoMaskCanvas = fillPolygonMask(wetPoly, w, h, offsetX, offsetY, scale);
    const mctx = photoMaskCanvas.getContext('2d')!;
    mctx.save();
    mctx.globalCompositeOperation = 'destination-out';
    mctx.lineJoin = 'round';
    mctx.lineCap = 'round';
    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const frac = s / steps;
      tracePolygonOnContext(mctx, wetPoly, offsetX, offsetY, scale);
      mctx.lineWidth = featherWidth * 2 * frac * scale;
      mctx.strokeStyle = `rgba(0, 0, 0, ${(0.28 * (1 - frac * 0.55)).toFixed(3)})`;
      mctx.stroke();
    }
    mctx.restore();
  } else if (styleId === 'postage-stamp') {
    const marginWidth = Number(p.marginWidth ?? 16);
    const holeRadius = Number(p.holeRadius ?? 4.5);
    const holeSpacing = Number(p.holeSpacing ?? 15);
    const paperColor = String(p.paperColor ?? '#faf6ec');

    const stampOuterPoly: PolygonWithHoles = {
      outer: buildOffsetRing(mask.outer, marginWidth, false),
      holes: mask.holes.map((hl) => buildOffsetRing(hl, marginWidth, true)),
    };

    backingCanvas = makeCanvas(w, h);
    const bctx = backingCanvas.getContext('2d')!;
    tracePolygonOnContext(bctx, stampOuterPoly, offsetX, offsetY, scale);
    bctx.fillStyle = paperColor;
    bctx.fill('evenodd');

    const holeCenters: Point2D[] = [
      ...samplePerforations(mask.outer, marginWidth, holeSpacing, false),
      ...mask.holes.flatMap((hl) => samplePerforations(hl, marginWidth, holeSpacing, true)),
    ];
    if (holeCenters.length > 0) {
      bctx.save();
      bctx.globalCompositeOperation = 'destination-out';
      bctx.beginPath();
      const rScaled = holeRadius * scale;
      for (const center of holeCenters) {
        const [bx, by] = toBitmapPoint(center, offsetX, offsetY, scale);
        bctx.moveTo(bx + rScaled, by);
        bctx.arc(bx, by, rScaled, 0, Math.PI * 2);
      }
      bctx.fill();
      bctx.restore();
    }

    photoMaskCanvas = fillPolygonMask(mask, w, h, offsetX, offsetY, scale);

    overlayCanvas = makeCanvas(w, h);
    const octx = overlayCanvas.getContext('2d')!;
    tracePolygonOnContext(octx, mask, offsetX, offsetY, scale);
    octx.lineWidth = Math.max(1, 1.2 * scale);
    octx.strokeStyle = 'rgba(80, 68, 52, 0.28)';
    octx.stroke();
  } else if (styleId === 'pinking-shears') {
    const pattern = String(p.pattern ?? 'zigzag');
    const toothSize = Number(p.toothSize ?? 14);
    const toothDepth = Number(p.toothDepth ?? 8);
    const borderWidth = Number(p.borderWidth ?? 3);
    const borderColor = String(p.borderColor ?? '#fbf8f1');

    if (borderWidth > 0.1) {
      const outerPoly: PolygonWithHoles = {
        outer: buildPinkingRing(mask.outer, toothSize, toothDepth, pattern, borderWidth, false),
        holes: mask.holes.map((hl) =>
          buildPinkingRing(hl, toothSize, toothDepth, pattern, borderWidth, true)
        ),
      };
      backingCanvas = makeCanvas(w, h);
      const bctx = backingCanvas.getContext('2d')!;
      tracePolygonOnContext(bctx, outerPoly, offsetX, offsetY, scale);
      bctx.fillStyle = borderColor;
      bctx.fill('evenodd');
    }

    const photoPoly: PolygonWithHoles = {
      outer: buildPinkingRing(mask.outer, toothSize, toothDepth, pattern, 0, false),
      holes: mask.holes.map((hl) =>
        buildPinkingRing(hl, toothSize, toothDepth, pattern, 0, true)
      ),
    };
    photoMaskCanvas = fillPolygonMask(photoPoly, w, h, offsetX, offsetY, scale);
  } else {
    // 'clean' or fallback
    const bw = Number(p.borderWidth ?? 0);
    const borderColor = String(p.borderColor ?? '#ffffff');
    if (bw > 0) {
      backingCanvas = makeCanvas(w, h);
      const bctx = backingCanvas.getContext('2d')!;
      tracePolygonOnContext(bctx, mask, offsetX, offsetY, scale);
      bctx.lineJoin = 'round';
      bctx.lineCap = 'round';
      bctx.lineWidth = bw * 2 * scale;
      bctx.strokeStyle = borderColor;
      bctx.stroke();
    }
    photoMaskCanvas = fillPolygonMask(mask, w, h, offsetX, offsetY, scale);
  }

  let canvasCount = 1;
  if (backingCanvas) canvasCount++;
  if (multiplyOverlayCanvas) canvasCount++;
  if (overlayCanvas) canvasCount++;

  return {
    backingCanvas,
    photoMaskCanvas,
    multiplyOverlayCanvas,
    overlayCanvas,
    offsetX,
    offsetY,
    scale,
    width: w,
    height: h,
    byteSize: w * h * 4 * canvasCount,
  };
}
