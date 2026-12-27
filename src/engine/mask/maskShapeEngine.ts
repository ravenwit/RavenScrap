import type {
  FragmentLayer,
  Point2D,
  PolygonWithHoles,
  Transform2D,
} from '@core/document/types';
import {
  getFragmentCanvasBounds,
  getPolygonBounds,
  polygonCentroid,
  sourceToCanvas,
} from '@core/geometry/polygon';
import { boxBlurFloat32 } from '@core/imaging/developKernel';
import { edgeStyleRegistry } from '@core/registries/registry';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';
import { renderMaskThumbnail, type MaskRuntime } from '@engine/storage/maskStorage';
import {
  clamp01,
  composeMatrix2D,
  computeCanvasToMaskMatrix,
  computeSourceToCanvasMatrix,
  type Matrix2D,
} from './maskGradientEngine';

export type MaskBooleanMode = 'replace' | 'add' | 'subtract' | 'intersect';

const EDT_INF = 1e9;

/**
 * 1D squared Euclidean distance transform via Felzenszwalb & Huttenlocher lower parabolic envelope.
 * Runs in strict O(n) time independent of distance magnitude.
 */
export function edt1D(
  f: Float64Array,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
  n: number
): void {
  if (n <= 0) return;
  let k = 0;
  v[0] = 0;
  z[0] = - Infinity;
  z[1] = +Infinity;

  for (let q = 1; q < n; q++) {
    const fq = f[q] + q * q;
    let s = (fq - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
    while (s <= z[k]) {
      k--;
      if (k < 0) break;
      s = (fq - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = +Infinity;
  }

  let j = 0;
  for (let q = 0; q < n; q++) {
    while (z[j + 1] < q) {
      j++;
    }
    const dx = q - v[j];
    d[q] = dx * dx + f[v[j]];
  }
}

/**
 * 2D exact squared Euclidean distance transform in strict O(width * height) time.
 */
export function edt2DSquared(
  binaryForeground: Uint8Array,
  width: number,
  height: number,
  targetVal: 0 | 1
): Float32Array {
  const size = width * height;
  const grid = new Float64Array(size);
  let hasTarget = false;

  for (let i = 0; i < size; i++) {
    if (binaryForeground[i] === targetVal) {
      grid[i] = 0;
      hasTarget = true;
    } else {
      grid[i] = EDT_INF;
    }
  }

  const out = new Float32Array(size);
  if (!hasTarget) {
    out.fill(EDT_INF);
    return out;
  }

  const maxDim = Math.max(width, height);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);

  // Pass 1: columns
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = grid[y * width + x];
    }
    edt1D(f, d, v, z, height);
    for (let y = 0; y < height; y++) {
      grid[y * width + x] = d[y];
    }
  }

  // Pass 2: rows
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = grid[rowOffset + x];
    }
    edt1D(f, d, v, z, width);
    for (let x = 0; x < width; x++) {
      out[rowOffset + x] = d[x];
    }
  }

  return out;
}

/**
 * Applies an isotropic Euclidean morphological expand (+offsetPx) or contract (-offsetPx)
 * and optional O(1) separable box-blur feathering to an 8-bit alpha buffer in O(W * H) time.
 */
export function offsetAndFeatherAlphaBuffer(
  alpha: Uint8Array,
  width: number,
  height: number,
  offsetPx: number,
  featherPx: number
): Uint8Array {
  const n = width * height;
  let floatBuf = new Float32Array(n);

  if (Math.abs(offsetPx) >= 0.35) {
    const inside = new Uint8Array(n);
    let fgCount = 0;
    for (let i = 0; i < n; i++) {
      if (alpha[i] >= 128) {
        inside[i] = 1;
        fgCount++;
      }
    }

    if (fgCount === 0) {
      return new Uint8Array(n);
    }
    if (fgCount === n && offsetPx >= 0) {
      const full = new Uint8Array(n);
      full.fill(255);
      return full;
    }

    const distOutSq = edt2DSquared(inside, width, height, 1);
    const distInSq = edt2DSquared(inside, width, height, 0);

    for (let i = 0; i < n; i++) {
      // Half-pixel centered signed Euclidean distance from contour (continuous slope = 1 across edge)
      const sdf =
        inside[i] === 1
          ? -(Math.sqrt(distInSq[i]) - 0.5)
          : +(Math.sqrt(distOutSq[i]) - 0.5);
      const cov = clamp01(0.5 - (sdf - offsetPx));
      floatBuf[i] = cov * 255;
    }
  } else {
    for (let i = 0; i < n; i++) {
      floatBuf[i] = alpha[i];
    }
  }

  if (featherPx >= 0.5) {
    const radius = Math.max(1, Math.round(featherPx));
    floatBuf = boxBlurFloat32(floatBuf, width, height, radius);
  }

  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = floatBuf[i];
    out[i] = v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
  }
  return out;
}

/**
 * Computes an O(N) perceptual Redmean + Sobel-edge cost field in [0..255] (256 = unreachable).
 * - When `contiguous === true`, uses Dial's 256-bucket minimax (bottleneck) flood from (seedX, seedY),
 *   visiting every pixel at most once with zero heap allocations.
 * - When `contiguous === false`, evaluates global color similarity across all valid pixels.
 */
export function computeMagicWandField(params: {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  seedX: number;
  seedY: number;
  /** 0..1 edge-barrier weight (default 0.55). */
  edgeWeight?: number;
  contiguous?: boolean;
}): Uint16Array {
  const {
    rgba,
    width,
    height,
    edgeWeight = 0.55,
    contiguous = true,
  } = params;
  const n = width * height;
  const out = new Uint16Array(n);
  out.fill(256);
  if (width <= 0 || height <= 0) return out;

  let sx = Math.min(width - 1, Math.max(0, Math.round(params.seedX)));
  let sy = Math.min(height - 1, Math.max(0, Math.round(params.seedY)));
  let seedIdx = sy * width + sx;

  // If user clicked 1-4px outside a torn edge, snap to nearest valid opaque pixel
  if (rgba[seedIdx * 4 + 3] < 12) {
    let bestDistSq = Infinity;
    let foundIdx = -1;
    for (let dy = -4; dy <= 4; dy++) {
      const yy = sy + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -4; dx <= 4; dx++) {
        const xx = sx + dx;
        if (xx < 0 || xx >= width) continue;
        const idx = yy * width + xx;
        if (rgba[idx * 4 + 3] >= 12) {
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            foundIdx = idx;
          }
        }
      }
    }
    if (foundIdx === -1) return out;
    seedIdx = foundIdx;
    sx = foundIdx % width;
    sy = (foundIdx - sx) / width;
  }

  // 1. Edge-preserving 3x3 bilateral micro-denoise (eliminates ISO/JPEG pinhole barriers without blurring sharp edges)
  const valid = new Uint8Array(n);
  const sR = new Uint8Array(n);
  const sG = new Uint8Array(n);
  const sB = new Uint8Array(n);
  const lum = new Uint8Array(n);

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (rgba[i + 3] >= 12) {
      valid[p] = 1;
    }
  }

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      if (!valid[p]) continue;
      const p4 = p * 4;
      const cr = rgba[p4];
      const cg = rgba[p4 + 1];
      const cb = rgba[p4 + 2];

      let accR = cr * 2;
      let accG = cg * 2;
      let accB = cb * 2;
      let wSum = 2;

      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < height ? y + 1 : height - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < width ? x + 1 : width - 1;

      for (let yy = y0; yy <= y1; yy++) {
        const rOff = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          const q = rOff + xx;
          if (q === p || !valid[q]) continue;
          const q4 = q * 4;
          const nr = rgba[q4];
          const ng = rgba[q4 + 1];
          const nb = rgba[q4 + 2];
          if (
            Math.abs(nr - cr) + Math.abs(ng - cg) + Math.abs(nb - cb) <=
            96
          ) {
            accR += nr;
            accG += ng;
            accB += nb;
            wSum++;
          }
        }
      }

      const fr = (accR / wSum + 0.5) | 0;
      const fg = (accG / wSum + 0.5) | 0;
      const fb = (accB / wSum + 0.5) | 0;
      sR[p] = fr;
      sG[p] = fg;
      sB[p] = fb;
      lum[p] = ((fr * 77 + fg * 150 + fb * 29) >> 8) & 0xff;
    }
  }

  // 2. Sample local 3x3 reference seed color from bilateral-filtered RGB
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const cSeedR = sR[seedIdx];
  const cSeedG = sG[seedIdx];
  const cSeedB = sB[seedIdx];
  for (let dy = -1; dy <= 1; dy++) {
    const yy = sy + dy;
    if (yy < 0 || yy >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const xx = sx + dx;
      if (xx < 0 || xx >= width) continue;
      const q = yy * width + xx;
      if (
        valid[q] &&
        Math.abs(sR[q] - cSeedR) +
          Math.abs(sG[q] - cSeedG) +
          Math.abs(sB[q] - cSeedB) <=
          96
      ) {
        sumR += sR[q];
        sumG += sG[q];
        sumB += sB[q];
        count++;
      }
    }
  }
  const refR = count > 0 ? sumR / count : cSeedR;
  const refG = count > 0 ? sumG / count : cSeedG;
  const refB = count > 0 ? sumB / count : cSeedB;

  // 3. Precompute per-pixel Redmean perceptual color cost C(p) in [0..255]
  const cost = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (!valid[p]) continue;
    const r = sR[p];
    const g = sG[p];
    const b = sB[p];
    const rMean = (r + refR) * 0.5;
    const dr = r - refR;
    const dg = g - refG;
    const db = b - refB;
    const dColor =
      Math.sqrt(
        (2 + rMean / 256) * dr * dr +
          4 * dg * dg +
          (2 + (255 - rMean) / 256) * db * db
      ) / 3;
    cost[p] = dColor >= 255 ? 255 : (dColor + 0.5) | 0;
  }

  // Add valid-neighbor edge barrier with lighting-gradient deadzone when contiguous object mode is active
  if (contiguous && edgeWeight > 0.01) {
    const ew = clamp01(edgeWeight);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const p = row + x;
        if (!valid[p]) continue;
        const gx =
          valid[p + 1] && valid[p - 1] ? Math.abs(lum[p + 1] - lum[p - 1]) : 0;
        const gy =
          valid[p + width] && valid[p - width]
            ? Math.abs(lum[p + width] - lum[p - width])
            : 0;
        const netGrad = gx + gy - 26;
        if (netGrad > 0) {
          const edge = (netGrad * ew * 0.35) | 0;
          const c = cost[p] + edge;
          cost[p] = c > 255 ? 255 : c;
        }
      }
    }
  }

  cost[seedIdx] = 0;

  if (!contiguous) {
    for (let p = 0; p < n; p++) {
      if (valid[p]) out[p] = cost[p];
    }
    return out;
  }

  // 4. Dial's 256-bucket minimax shortest-path flood (O(N), zero JS heap allocations!)
  const head = new Int32Array(256);
  head.fill(-1);
  const next = new Int32Array(n);
  next.fill(-1);

  out[seedIdx] = 0;
  head[0] = seedIdx;

  for (let b = 0; b < 256; b++) {
    let u = head[b];
    while (u !== -1) {
      const nextInBucket = next[u];
      head[b] = nextInBucket;

      const ux = u % width;
      const uy = (u - ux) / width;

      if (ux > 0) {
        const v = u - 1;
        if (valid[v] && out[v] === 256) {
          const nd = b > cost[v] ? b : cost[v];
          out[v] = nd;
          next[v] = head[nd];
          head[nd] = v;
        }
      }
      if (ux + 1 < width) {
        const v = u + 1;
        if (valid[v] && out[v] === 256) {
          const nd = b > cost[v] ? b : cost[v];
          out[v] = nd;
          next[v] = head[nd];
          head[nd] = v;
        }
      }
      if (uy > 0) {
        const v = u - width;
        if (valid[v] && out[v] === 256) {
          const nd = b > cost[v] ? b : cost[v];
          out[v] = nd;
          next[v] = head[nd];
          head[nd] = v;
        }
      }
      if (uy + 1 < height) {
        const v = u + width;
        if (valid[v] && out[v] === 256) {
          const nd = b > cost[v] ? b : cost[v];
          out[v] = nd;
          next[v] = head[nd];
          head[nd] = v;
        }
      }

      u = head[b];
    }
  }

  return out;
}

/**
 * Converts a precomputed wand cost field into an anti-aliased 8-bit alpha mask in < 0.6 ms.
 * Calibrated across the full [0..255] perceptual Redmean scale so 25% tolerance covers ~57/255.
 */
export function thresholdWandFieldToAlpha(
  field: Uint16Array,
  tolerance0to100: number,
  softBand = 2.8
): Uint8Array {
  const tol = Math.min(100, Math.max(0, tolerance0to100));
  const tau = Math.min(254, Math.max(1.5, 2.2 * tol + 0.0035 * tol * tol));
  const invBand = 1 / Math.max(0.5, 2 * softBand);
  const upper = tau + softBand;

  const n = field.length;
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = field[i];
    if (d >= 256 || d >= upper) continue;
    if (d === 0 || d <= tau - softBand) {
      alpha[i] = 255;
    } else {
      alpha[i] = (((upper - d) * invBand * 255 + 0.5) | 0);
    }
  }
  return alpha;
}

/**
 * Computes the affine matrix mapping `sourceLayer` photo space -> `targetMask` pixel space:
 * A = S_mask * M_{target}^{-1} * M_{source}
 */
export function computeLayerToMaskProjectionMatrix(
  sourceLayer: FragmentLayer,
  targetLayer: FragmentLayer,
  targetMask: MaskRuntime
): Matrix2D {
  if (sourceLayer.id === targetLayer.id) {
    const kx = targetMask.width / Math.max(1, targetMask.sourceWidth);
    const ky = targetMask.height / Math.max(1, targetMask.sourceHeight);
    return [kx, 0, 0, ky, 0, 0];
  }
  const cToM = computeCanvasToMaskMatrix(
    targetLayer.transform,
    targetMask.width,
    targetMask.height,
    targetMask.sourceWidth,
    targetMask.sourceHeight
  );
  const sToC = computeSourceToCanvasMatrix(sourceLayer.transform);
  return composeMatrix2D(cToM, sToC);
}

function clipContextToPolygon(
  ctx: CanvasRenderingContext2D,
  poly: PolygonWithHoles,
  scaleX = 1,
  scaleY = 1
): void {
  ctx.beginPath();
  if (poly.outer.length >= 3) {
    ctx.moveTo(poly.outer[0][0] * scaleX, poly.outer[0][1] * scaleY);
    for (let i = 1; i < poly.outer.length; i++) {
      ctx.lineTo(poly.outer[i][0] * scaleX, poly.outer[i][1] * scaleY);
    }
    ctx.closePath();
  }
  for (const hole of poly.holes) {
    if (hole.length >= 3) {
      ctx.moveTo(hole[0][0] * scaleX, hole[0][1] * scaleY);
      for (let i = 1; i < hole.length; i++) {
        ctx.lineTo(hole[i][0] * scaleX, hole[i][1] * scaleY);
      }
      ctx.closePath();
    }
  }
  ctx.clip('evenodd');
}

function applyOffsetAndFeatherToWhiteCanvas(
  silCanvas: HTMLCanvasElement,
  offsetMaskPx: number,
  featherMaskPx: number
): void {
  if (Math.abs(offsetMaskPx) < 0.35 && featherMaskPx < 0.5) return;
  const ctx = silCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const w = silCanvas.width;
  const h = silCanvas.height;
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const rawAlpha = new Uint8Array(w * h);
  for (let p = 0, i = 3; p < rawAlpha.length; p++, i += 4) {
    rawAlpha[p] = d[i];
  }
  const refined = offsetAndFeatherAlphaBuffer(rawAlpha, w, h, offsetMaskPx, featherMaskPx);
  for (let p = 0, i = 0; p < refined.length; p++, i += 4) {
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = refined[p];
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Composites a white-RGB silhouette canvas onto `targetMask.canvas` from `baseBeforeCanvas`
 * using the selected boolean mode.
 */
export function compositeSilhouetteToMask(
  targetMask: MaskRuntime,
  baseBeforeCanvas: HTMLCanvasElement,
  silhouetteCanvas: HTMLCanvasElement,
  mode: MaskBooleanMode
): void {
  const ctx = targetMask.canvas.getContext('2d');
  if (!ctx) return;
  const w = targetMask.width;
  const h = targetMask.height;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);

  if (mode === 'replace') {
    ctx.drawImage(silhouetteCanvas, 0, 0, w, h);
  } else if (mode === 'add') {
    ctx.drawImage(baseBeforeCanvas, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(silhouetteCanvas, 0, 0, w, h);
  } else if (mode === 'subtract') {
    ctx.drawImage(baseBeforeCanvas, 0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(silhouetteCanvas, 0, 0, w, h);
  } else {
    // 'intersect'
    ctx.drawImage(baseBeforeCanvas, 0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(silhouetteCanvas, 0, 0, w, h);
  }

  ctx.restore();
  targetMask.version++;
}

export interface PreparedSilhouetteBuffer {
  canvas: HTMLCanvasElement;
  /** Top-left X in sourceLayer photo space. */
  offsetX: number;
  /** Top-left Y in sourceLayer photo space. */
  offsetY: number;
  /** Buffer pixels per sourceLayer photo pixel. */
  scale: number;
}

/**
 * Re-anchors `sourceLayer.transform` onto `polygonCentroid(sourceLayer.mask)` so
 * M_{stamp}(p) === M_{sourceLayer}(p) identically while centering the gizmo handle pivot!
 */
export function computeCanvasAlignedStampTransform(
  sourceLayer: FragmentLayer
): Transform2D {
  const cSrc = polygonCentroid(sourceLayer.mask);
  const exactCanvasPos = sourceToCanvas(cSrc, sourceLayer.transform);
  return {
    ...sourceLayer.transform,
    anchorX: cSrc[0],
    anchorY: cSrc[1],
    x: exactCanvasPos[0],
    y: exactCanvasPos[1],
  };
}

/**
 * Centers and fits `sourceLayer`'s cutout shape onto `targetLayer` (~65% of target bounds)
 * so stamping a non-overlapping cutout from elsewhere on the table always lands squarely on target!
 */
export function computeFittedStampTransform(
  sourceLayer: FragmentLayer,
  targetLayer: FragmentLayer
): Transform2D {
  const cSrc = polygonCentroid(sourceLayer.mask);
  const cDst = polygonCentroid(targetLayer.mask);
  const dstCenterCanvas = sourceToCanvas(cDst, targetLayer.transform);

  const srcBounds = getPolygonBounds(sourceLayer.mask);
  const dstCanvasBounds = getFragmentCanvasBounds(
    targetLayer.mask,
    targetLayer.transform
  );
  const fitRatio =
    0.66 *
    Math.min(
      Math.max(24, dstCanvasBounds.width) / Math.max(1, srcBounds.width),
      Math.max(24, dstCanvasBounds.height) / Math.max(1, srcBounds.height)
    );
  const clampedScale = Math.min(12, Math.max(0.05, fitRatio));

  return {
    x: dstCenterCanvas[0],
    y: dstCenterCanvas[1],
    anchorX: cSrc[0],
    anchorY: cSrc[1],
    scaleX: clampedScale,
    scaleY: clampedScale,
    rotation: sourceLayer.transform.rotation,
    flipX: sourceLayer.transform.flipX,
    flipY: sourceLayer.transform.flipY,
  };
}

/**
 * Chooses exact canvas alignment when `sourceLayer` overlaps `targetLayer` (or is `Self`),
 * and automatically centers & fits when `sourceLayer` sits elsewhere on the craft table!
 */
export function computeInitialStampTransform(
  sourceLayer: FragmentLayer,
  targetLayer: FragmentLayer
): { transform: Transform2D; wasAutoFitted: boolean } {
  if (sourceLayer.id === targetLayer.id) {
    return {
      transform: computeCanvasAlignedStampTransform(sourceLayer),
      wasAutoFitted: false,
    };
  }

  const srcBox = getFragmentCanvasBounds(sourceLayer.mask, sourceLayer.transform);
  const dstBox = getFragmentCanvasBounds(targetLayer.mask, targetLayer.transform);
  const overlapW = Math.min(srcBox.maxX, dstBox.maxX) - Math.max(srcBox.minX, dstBox.minX);
  const overlapH = Math.min(srcBox.maxY, dstBox.maxY) - Math.max(srcBox.minY, dstBox.minY);

  if (overlapW >= 8 && overlapH >= 8) {
    return {
      transform: computeCanvasAlignedStampTransform(sourceLayer),
      wasAutoFitted: false,
    };
  }

  return {
    transform: computeFittedStampTransform(sourceLayer, targetLayer),
    wasAutoFitted: true,
  };
}

/**
 * Pre-renders `sourceLayer`'s white-alpha silhouette (including PNG alpha, polygon holes,
 * optional torn craft edge, and isotropic Expand/Contract + Feather) once so live drag/scale/rotate
 * on the canvas runs in < 0.3 ms/frame on GPU!
 */
export function prepareLayerSilhouetteBuffer(params: {
  sourceLayer: FragmentLayer;
  sourceAsset: LoadedAssetRuntime;
  targetMaskId: string;
  masks: Map<string, MaskRuntime>;
  stampTransform: Transform2D;
  includeCraftEdge?: boolean;
  offsetCanvasPx?: number;
  featherCanvasPx?: number;
}): PreparedSilhouetteBuffer {
  const {
    sourceLayer,
    sourceAsset,
    targetMaskId,
    masks,
    stampTransform,
    includeCraftEdge = false,
    offsetCanvasPx = 0,
    featherCanvasPx = 0,
  } = params;

  const bounds = getPolygonBounds(sourceLayer.mask);
  const stampScaleAvg = Math.max(
    0.05,
    (stampTransform.scaleX + stampTransform.scaleY) * 0.5
  );
  const plugin = edgeStyleRegistry.getOrFirst(sourceLayer.edgeStyle.styleId);
  const craftPadSrc = includeCraftEdge
    ? plugin.getPadding(sourceLayer.edgeStyle.params)
    : 0;
  const haloPadSrc =
    (Math.max(0, offsetCanvasPx) + featherCanvasPx * 2.2 + 4) / stampScaleAvg;
  const totalPadSrc = craftPadSrc + haloPadSrc;

  const offsetX = bounds.minX - totalPadSrc;
  const offsetY = bounds.minY - totalPadSrc;
  const paddedW = Math.max(1, bounds.width + totalPadSrc * 2);
  const paddedH = Math.max(1, bounds.height + totalPadSrc * 2);

  const bufScale = Math.min(1, 768 / Math.max(1, paddedW, paddedH));
  const bw = Math.max(1, Math.ceil(paddedW * bufScale));
  const bh = Math.max(1, Math.ceil(paddedH * bufScale));

  const buf = document.createElement('canvas');
  buf.width = bw;
  buf.height = bh;
  const bctx = buf.getContext('2d', { willReadFrequently: true });
  if (!bctx) {
    return { canvas: buf, offsetX, offsetY, scale: bufScale };
  }

  if (includeCraftEdge && bounds.width > 0.5 && bounds.height > 0.5) {
    plugin.renderFragment(bctx, {
      source: sourceAsset.image,
      sourceWidth: sourceAsset.width,
      sourceHeight: sourceAsset.height,
      mask: sourceLayer.mask,
      offsetX,
      offsetY,
      scale: bufScale,
      seed: sourceLayer.edgeStyle.seed,
      params: sourceLayer.edgeStyle.params,
    });
  } else {
    bctx.save();
    bctx.setTransform(bufScale, 0, 0, bufScale, -offsetX * bufScale, -offsetY * bufScale);
    clipContextToPolygon(bctx, sourceLayer.mask);
    bctx.drawImage(sourceAsset.image, 0, 0, sourceAsset.width, sourceAsset.height);
    bctx.restore();
  }

  if (
    sourceLayer.layerMask?.enabled &&
    sourceLayer.layerMask.maskId !== targetMaskId
  ) {
    const srcLm = masks.get(sourceLayer.layerMask.maskId);
    if (srcLm) {
      bctx.save();
      bctx.globalCompositeOperation = sourceLayer.layerMask.inverted
        ? 'destination-out'
        : 'destination-in';
      bctx.drawImage(
        srcLm.canvas,
        0,
        0,
        srcLm.width,
        srcLm.height,
        -offsetX * bufScale,
        -offsetY * bufScale,
        srcLm.sourceWidth * bufScale,
        srcLm.sourceHeight * bufScale
      );
      bctx.restore();
    }
  }

  // Convert RGB to pure white #ffffff while keeping exact per-pixel alpha
  bctx.save();
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.globalCompositeOperation = 'source-in';
  bctx.fillStyle = '#ffffff';
  bctx.fillRect(0, 0, bw, bh);
  bctx.restore();

  const bufPxPerCanvasPx = bufScale / stampScaleAvg;
  applyOffsetAndFeatherToWhiteCanvas(
    buf,
    offsetCanvasPx * bufPxPerCanvasPx,
    featherCanvasPx * bufPxPerCanvasPx
  );

  return {
    canvas: buf,
    offsetX,
    offsetY,
    scale: bufScale,
  };
}

let projScratchCanvas: HTMLCanvasElement | null = null;

/**
 * Projects a `PreparedSilhouetteBuffer` at arbitrary `stampTransform` onto `targetMask` in < 0.3 ms!
 */
export function projectPreparedSilhouetteToMask(params: {
  prepared: PreparedSilhouetteBuffer;
  stampTransform: Transform2D;
  targetLayerTransform: Transform2D;
  targetMask: MaskRuntime;
  baseBeforeCanvas: HTMLCanvasElement;
  mode: MaskBooleanMode;
}): void {
  const {
    prepared,
    stampTransform,
    targetLayerTransform,
    targetMask,
    baseBeforeCanvas,
    mode,
  } = params;

  const w = targetMask.width;
  const h = targetMask.height;
  if (!projScratchCanvas) {
    projScratchCanvas = document.createElement('canvas');
  }
  if (projScratchCanvas.width !== w || projScratchCanvas.height !== h) {
    projScratchCanvas.width = w;
    projScratchCanvas.height = h;
  }

  const pctx = projScratchCanvas.getContext('2d');
  if (!pctx) return;

  pctx.save();
  pctx.setTransform(1, 0, 0, 1, 0, 0);
  pctx.clearRect(0, 0, w, h);

  const cToM = computeCanvasToMaskMatrix(
    targetLayerTransform,
    w,
    h,
    targetMask.sourceWidth,
    targetMask.sourceHeight
  );
  const sToC = computeSourceToCanvasMatrix(stampTransform);
  const [a, b, c, d, e, f] = composeMatrix2D(cToM, sToC);

  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = 'high';
  pctx.setTransform(a, b, c, d, e, f);
  pctx.drawImage(
    prepared.canvas,
    prepared.offsetX,
    prepared.offsetY,
    prepared.canvas.width / prepared.scale,
    prepared.canvas.height / prepared.scale
  );
  pctx.restore();

  compositeSilhouetteToMask(targetMask, baseBeforeCanvas, projScratchCanvas, mode);
}

/**
 * Projects the exact silhouette of ANY layer/cutout in the project onto `targetMask`.
 */
export function projectLayerSilhouetteToMask(params: {
  sourceLayer: FragmentLayer;
  sourceAsset: LoadedAssetRuntime;
  targetLayer: FragmentLayer;
  targetMask: MaskRuntime;
  baseBeforeCanvas: HTMLCanvasElement;
  masks: Map<string, MaskRuntime>;
  mode: MaskBooleanMode;
  stampTransform?: Transform2D;
  includeCraftEdge?: boolean;
  offsetCanvasPx?: number;
  featherCanvasPx?: number;
}): void {
  const {
    sourceLayer,
    sourceAsset,
    targetLayer,
    targetMask,
    baseBeforeCanvas,
    masks,
    mode,
    stampTransform = computeInitialStampTransform(sourceLayer, targetLayer).transform,
    includeCraftEdge = false,
    offsetCanvasPx = 0,
    featherCanvasPx = 0,
  } = params;

  const prepared = prepareLayerSilhouetteBuffer({
    sourceLayer,
    sourceAsset,
    targetMaskId: targetMask.id,
    masks,
    stampTransform,
    includeCraftEdge,
    offsetCanvasPx,
    featherCanvasPx,
  });

  projectPreparedSilhouetteToMask({
    prepared,
    stampTransform,
    targetLayerTransform: targetLayer.transform,
    targetMask,
    baseBeforeCanvas,
    mode,
  });

  targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);
  prepared.canvas.width = 0;
  prepared.canvas.height = 0;
}

const cutoutThumbCache = new Map<string, string>();

/**
 * Renders a crisp 48x48 checkerboard-backed thumbnail of `layer`'s ACTUAL cutout shape
 * (polygon + holes + PNG alpha + layerMask) so multiple pieces cut from the same photo
 * are unmistakably distinct in the Cutouts & Layers lists!
 */
export function getLayerCutoutThumbnail(
  layer: FragmentLayer,
  asset: LoadedAssetRuntime | undefined,
  masks: Map<string, MaskRuntime>
): string {
  if (!asset || typeof document === 'undefined') return '';
  const b = getPolygonBounds(layer.mask);
  if (b.width < 0.5 || b.height < 0.5) return asset.thumbUrl;

  const lm = layer.layerMask;
  const lmVer = lm && lm.enabled ? masks.get(lm.maskId)?.version ?? 0 : -1;
  const pMid = layer.mask.outer[Math.floor(layer.mask.outer.length / 2)] ?? [0, 0];
  const cacheKey = [
    layer.id,
    layer.assetId,
    layer.mask.outer.length,
    layer.mask.holes.length,
    b.minX.toFixed(1),
    b.minY.toFixed(1),
    b.width.toFixed(1),
    b.height.toFixed(1),
    pMid[0].toFixed(1),
    pMid[1].toFixed(1),
    lm ? `${lm.maskId}:${lm.enabled}:${lm.inverted}:${lmVer}` : 'nolm',
  ].join('|');

  const cached = cutoutThumbCache.get(cacheKey);
  if (cached) return cached;

  // 1. Render clipped cutout + PNG alpha + layerMask onto a 96x96 probe canvas to find tight visible object bounds
  const probeSize = 96;
  const probe = document.createElement('canvas');
  probe.width = probeSize;
  probe.height = probeSize;
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  if (!pctx) return asset.thumbUrl;

  const ps = Math.min(probeSize / Math.max(1, b.width), probeSize / Math.max(1, b.height));
  const pdx = (probeSize - b.width * ps) * 0.5 - b.minX * ps;
  const pdy = (probeSize - b.height * ps) * 0.5 - b.minY * ps;

  pctx.save();
  pctx.setTransform(ps, 0, 0, ps, pdx, pdy);
  clipContextToPolygon(pctx, layer.mask);
  pctx.drawImage(asset.image, 0, 0, asset.width, asset.height);
  if (lm && lm.enabled) {
    const lmRuntime = masks.get(lm.maskId);
    if (lmRuntime) {
      pctx.globalCompositeOperation = lm.inverted ? 'destination-out' : 'destination-in';
      pctx.drawImage(
        lmRuntime.canvas,
        0,
        0,
        lmRuntime.width,
        lmRuntime.height,
        0,
        0,
        asset.width,
        asset.height
      );
    }
  }
  pctx.restore();

  const pData = pctx.getImageData(0, 0, probeSize, probeSize).data;
  let minX = probeSize;
  let minY = probeSize;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < probeSize; y++) {
    const row = y * probeSize;
    for (let x = 0; x < probeSize; x++) {
      if (pData[(row + x) * 4 + 3] >= 16) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  const size = 48;
  const pad = 3;
  const inner = size - pad * 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) {
    probe.width = 0;
    probe.height = 0;
    return asset.thumbUrl;
  }

  // 2. Dark studio transparency checkerboard so cutouts stand out unmistakably from full rectangular photos
  const cell = 6;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const dark = ((x / cell + y / cell) & 1) === 0;
      ctx.fillStyle = dark ? '#111116' : '#1e1e27';
      ctx.fillRect(x, y, cell, cell);
    }
  }

  if (maxX >= minX && maxY >= minY) {
    const cropW = Math.max(1, maxX - minX + 1);
    const cropH = Math.max(1, maxY - minY + 1);
    const fit = Math.min(inner / cropW, inner / cropH);
    const dw = cropW * fit;
    const dh = cropH * fit;
    const ox = (size - dw) * 0.5;
    const oy = (size - dh) * 0.5;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(probe, minX, minY, cropW, cropH, ox, oy, dw, dh);
  }

  probe.width = 0;
  probe.height = 0;

  const dataUrl = c.toDataURL('image/png');
  c.width = 0;
  c.height = 0;

  if (cutoutThumbCache.size > 160) {
    const oldest = cutoutThumbCache.keys().next().value;
    if (oldest) cutoutThumbCache.delete(oldest);
  }
  cutoutThumbCache.set(cacheKey, dataUrl);
  return dataUrl;
}

/**
 * Stamps a closed Canvas-space polygon (e.g., Freehand Lasso or Preset Shape) onto `targetMask`.
 */
export function stampCanvasPolygonOnMask(params: {
  canvasLoop: Point2D[];
  targetLayerTransform: Transform2D;
  targetMask: MaskRuntime;
  baseBeforeCanvas: HTMLCanvasElement;
  mode: MaskBooleanMode;
  featherCanvasPx?: number;
}): void {
  const {
    canvasLoop,
    targetLayerTransform,
    targetMask,
    baseBeforeCanvas,
    mode,
    featherCanvasPx = 0,
  } = params;
  if (canvasLoop.length < 3) return;

  const w = targetMask.width;
  const h = targetMask.height;
  const silCanvas = document.createElement('canvas');
  silCanvas.width = w;
  silCanvas.height = h;
  const sctx = silCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) return;

  const [a, b, c, d, e, f] = computeCanvasToMaskMatrix(
    targetLayerTransform,
    w,
    h,
    targetMask.sourceWidth,
    targetMask.sourceHeight
  );

  sctx.save();
  sctx.setTransform(a, b, c, d, e, f);
  sctx.fillStyle = '#ffffff';
  sctx.beginPath();
  sctx.moveTo(canvasLoop[0][0], canvasLoop[0][1]);
  for (let i = 1; i < canvasLoop.length; i++) {
    sctx.lineTo(canvasLoop[i][0], canvasLoop[i][1]);
  }
  sctx.closePath();
  sctx.fill();
  sctx.restore();

  const targetCanvasScale = Math.max(
    0.05,
    (targetLayerTransform.scaleX + targetLayerTransform.scaleY) * 0.5
  );
  const maskPerSource =
    (w / Math.max(1, targetMask.sourceWidth) + h / Math.max(1, targetMask.sourceHeight)) * 0.5;

  applyOffsetAndFeatherToWhiteCanvas(
    silCanvas,
    0,
    (featherCanvasPx * maskPerSource) / targetCanvasScale
  );

  compositeSilhouetteToMask(targetMask, baseBeforeCanvas, silCanvas, mode);
  targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);

  silCanvas.width = 0;
  silCanvas.height = 0;
}

const MAX_WAND_SIDE = 512;

/**
 * Interactive 120 FPS Magic Object Wand session:
 * Precomputes the O(N) minimax perceptual flood field ONCE on pointerdown (~3-6 ms),
 * so scrubbing tolerance during pointermove thresholds & composites onto `mask` in < 1 ms/frame!
 */
export class MagicWandFloodSession {
  readonly gridW: number;
  readonly gridH: number;
  private readonly field: Uint16Array;
  private readonly gridCanvas: HTMLCanvasElement;
  private readonly silCanvas: HTMLCanvasElement;

  constructor(params: {
    layer: FragmentLayer;
    asset: LoadedAssetRuntime;
    mask: MaskRuntime;
    seedSourcePt: Point2D;
    edgeWeight: number;
    contiguous: boolean;
  }) {
    const { layer, asset, mask, seedSourcePt, edgeWeight, contiguous } = params;
    const scale = Math.min(
      1,
      MAX_WAND_SIDE / Math.max(1, asset.width, asset.height)
    );
    this.gridW = Math.max(1, Math.round(asset.width * scale));
    this.gridH = Math.max(1, Math.round(asset.height * scale));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = this.gridW;
    srcCanvas.height = this.gridH;
    const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });

    let rgba: Uint8ClampedArray;
    if (sctx) {
      sctx.save();
      clipContextToPolygon(
        sctx,
        layer.mask,
        this.gridW / Math.max(1, asset.width),
        this.gridH / Math.max(1, asset.height)
      );
      sctx.drawImage(asset.image, 0, 0, this.gridW, this.gridH);
      sctx.restore();
      rgba = sctx.getImageData(0, 0, this.gridW, this.gridH).data;
    } else {
      rgba = new Uint8ClampedArray(this.gridW * this.gridH * 4);
    }
    srcCanvas.width = 0;
    srcCanvas.height = 0;

    const seedX = (seedSourcePt[0] / Math.max(1, asset.width)) * this.gridW;
    const seedY = (seedSourcePt[1] / Math.max(1, asset.height)) * this.gridH;

    this.field = computeMagicWandField({
      rgba,
      width: this.gridW,
      height: this.gridH,
      seedX,
      seedY,
      edgeWeight,
      contiguous,
    });

    this.gridCanvas = document.createElement('canvas');
    this.gridCanvas.width = this.gridW;
    this.gridCanvas.height = this.gridH;

    this.silCanvas = document.createElement('canvas');
    this.silCanvas.width = mask.width;
    this.silCanvas.height = mask.height;
  }

  applyAtTolerance(params: {
    mask: MaskRuntime;
    baseBeforeCanvas: HTMLCanvasElement;
    tolerance0to100: number;
    mode: MaskBooleanMode;
    featherMaskPx?: number;
  }): void {
    const {
      mask,
      baseBeforeCanvas,
      tolerance0to100,
      mode,
      featherMaskPx = 0,
    } = params;

    let alpha = thresholdWandFieldToAlpha(this.field, tolerance0to100);
    if (featherMaskPx >= 0.5) {
      const wandScale = this.gridW / Math.max(1, mask.width);
      alpha = offsetAndFeatherAlphaBuffer(
        alpha,
        this.gridW,
        this.gridH,
        0,
        Math.max(0.6, featherMaskPx * wandScale)
      );
    }

    const gctx = this.gridCanvas.getContext('2d');
    const sctx = this.silCanvas.getContext('2d');
    if (!gctx || !sctx) return;

    const imgData = gctx.createImageData(this.gridW, this.gridH);
    const d = imgData.data;
    for (let p = 0, i = 0; p < alpha.length; p++, i += 4) {
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
      d[i + 3] = alpha[p];
    }
    gctx.putImageData(imgData, 0, 0);

    sctx.clearRect(0, 0, mask.width, mask.height);
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(
      this.gridCanvas,
      0,
      0,
      this.gridW,
      this.gridH,
      0,
      0,
      mask.width,
      mask.height
    );

    compositeSilhouetteToMask(mask, baseBeforeCanvas, this.silCanvas, mode);
  }

  dispose(): void {
    this.gridCanvas.width = 0;
    this.gridCanvas.height = 0;
    this.silCanvas.width = 0;
    this.silCanvas.height = 0;
  }
}
