import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDefaultAppearance,
  createDefaultColorAdjustments,
  type FragmentLayer,
} from '@core/document/types';
import { float32ToFloat16 } from '@core/imaging/float16';
import { linearRawCache } from '@engine/media/linearRawCache';
import {
  FragmentBitmapCache,
  VideoEdgeStyleCache,
  type LoadedAssetRuntime,
} from '@engine/renderer/fragmentCache';
import type { MaskRuntime } from '@engine/storage/maskStorage';
import { registerDefaultPlugins } from '@plugins/index';

interface Pt {
  x: number;
  y: number;
}

interface CtxState {
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  fillStyle: string;
  strokeStyle: string;
  filter: string;
  matrix: [number, number, number, number, number, number]; // a, b, c, d, e, f
  clipPolys: Pt[][] | null;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function parseCssColor(color: string): [number, number, number, number] {
  const c = color.trim();
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    c
  );
  if (rgba) {
    return [
      Number(rgba[1]),
      Number(rgba[2]),
      Number(rgba[3]),
      rgba[4] !== undefined ? Math.max(0, Math.min(1, Number(rgba[4]))) : 1,
    ];
  }
  if (c.startsWith('#')) {
    const hex = c.slice(1);
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        1,
      ];
    }
  }
  return [255, 255, 255, 1];
}

function pointInPolysEvenOdd(x: number, y: number, polys: Pt[][]): boolean {
  let inside = false;
  for (const ring of polys) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x;
      const yi = ring[i].y;
      const xj = ring[j].x;
      const yj = ring[j].y;
      const intersect =
        yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
      if (intersect) inside = !inside;
    }
  }
  return inside;
}

function mulMat(
  m1: [number, number, number, number, number, number],
  m2: [number, number, number, number, number, number]
): [number, number, number, number, number, number] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function invertMat(
  m: [number, number, number, number, number, number]
): [number, number, number, number, number, number] | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv,
  ];
}

function applyCssFilterToRgb(
  r: number,
  g: number,
  b: number,
  filter: string
): [number, number, number] {
  if (!filter || filter === 'none') return [r, g, b];
  let rn = r / 255;
  let gn = g / 255;
  let bn = b / 255;

  const brightMatch = /brightness\(([\d.]+)\)/.exec(filter);
  if (brightMatch) {
    const k = Number(brightMatch[1]);
    rn *= k;
    gn *= k;
    bn *= k;
  }
  const contMatch = /contrast\(([\d.]+)\)/.exec(filter);
  if (contMatch) {
    const k = Number(contMatch[1]);
    rn = (rn - 0.5) * k + 0.5;
    gn = (gn - 0.5) * k + 0.5;
    bn = (bn - 0.5) * k + 0.5;
  }
  const satMatch = /saturate\(([\d.]+)\)/.exec(filter);
  if (satMatch) {
    const s = Number(satMatch[1]);
    const l = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
    rn = l + (rn - l) * s;
    gn = l + (gn - l) * s;
    bn = l + (bn - l) * s;
  }
  return [
    Math.max(0, Math.min(1, rn)) * 255,
    Math.max(0, Math.min(1, gn)) * 255,
    Math.max(0, Math.min(1, bn)) * 255,
  ];
}

/**
 * Exact W3C Canvas 2D premultiplied-alpha Porter-Duff compositor for deterministic pixel tests in Node.
 */
function blendPixel(
  dst: Uint8ClampedArray,
  idx: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
  op: GlobalCompositeOperation
): void {
  const da = dst[idx + 3] / 255;
  const dpr = (dst[idx] / 255) * da;
  const dpg = (dst[idx + 1] / 255) * da;
  const dpb = (dst[idx + 2] / 255) * da;

  const spr = (sr / 255) * sa;
  const spg = (sg / 255) * sa;
  const spb = (sb / 255) * sa;

  let opr = 0;
  let opg = 0;
  let opb = 0;
  let oa = 0;

  switch (op) {
    case 'copy':
      opr = spr;
      opg = spg;
      opb = spb;
      oa = sa;
      break;
    case 'lighter':
      opr = Math.min(1, spr + dpr);
      opg = Math.min(1, spg + dpg);
      opb = Math.min(1, spb + dpb);
      oa = Math.min(1, sa + da);
      break;
    case 'destination-in':
      opr = dpr * sa;
      opg = dpg * sa;
      opb = dpb * sa;
      oa = da * sa;
      break;
    case 'destination-out':
      opr = dpr * (1 - sa);
      opg = dpg * (1 - sa);
      opb = dpb * (1 - sa);
      oa = da * (1 - sa);
      break;
    case 'source-out':
      opr = spr * (1 - da);
      opg = spg * (1 - da);
      opb = spb * (1 - da);
      oa = sa * (1 - da);
      break;
    case 'source-in':
      opr = spr * da;
      opg = spg * da;
      opb = spb * da;
      oa = sa * da;
      break;
    case 'source-atop':
      opr = spr * da + dpr * (1 - sa);
      opg = spg * da + dpg * (1 - sa);
      opb = spb * da + dpb * (1 - sa);
      oa = da;
      break;
    case 'source-over':
    default:
      opr = spr + dpr * (1 - sa);
      opg = spg + dpg * (1 - sa);
      opb = spb + dpb * (1 - sa);
      oa = sa + da * (1 - sa);
      break;
  }

  if (oa <= 1e-6) {
    dst[idx] = 0;
    dst[idx + 1] = 0;
    dst[idx + 2] = 0;
    dst[idx + 3] = 0;
    return;
  }

  dst[idx] = clampByte((opr / oa) * 255);
  dst[idx + 1] = clampByte((opg / oa) * 255);
  dst[idx + 2] = clampByte((opb / oa) * 255);
  dst[idx + 3] = clampByte(oa * 255);
}

let totalGetImageDataCalls = 0;

class SoftwareCanvas2DContext {
  readonly canvas: SoftwareCanvas;
  private state: CtxState = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    filter: 'none',
    matrix: [1, 0, 0, 1, 0, 0],
    clipPolys: null,
  };
  private stack: CtxState[] = [];
  private pathPolys: Pt[][] = [];
  private curRing: Pt[] = [];
  imageSmoothingEnabled = true;
  imageSmoothingQuality: ImageSmoothingQuality = 'high';
  lineJoin: CanvasLineJoin = 'miter';
  lineCap: CanvasLineCap = 'butt';
  lineWidth = 1;

  constructor(canvas: SoftwareCanvas) {
    this.canvas = canvas;
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(v: number) {
    if (Number.isFinite(v) && v >= 0 && v <= 1) this.state.globalAlpha = v;
  }
  get globalCompositeOperation(): GlobalCompositeOperation {
    return this.state.globalCompositeOperation;
  }
  set globalCompositeOperation(v: GlobalCompositeOperation) {
    this.state.globalCompositeOperation = v;
  }
  get fillStyle(): string {
    return this.state.fillStyle;
  }
  set fillStyle(v: string) {
    this.state.fillStyle = v;
  }
  get strokeStyle(): string {
    return this.state.strokeStyle;
  }
  set strokeStyle(v: string) {
    this.state.strokeStyle = v;
  }
  get filter(): string {
    return this.state.filter;
  }
  set filter(v: string) {
    this.state.filter = v || 'none';
  }

  save(): void {
    this.stack.push({
      ...this.state,
      matrix: [...this.state.matrix],
      clipPolys: this.state.clipPolys
        ? this.state.clipPolys.map((r) => r.map((p) => ({ ...p })))
        : null,
    });
  }

  restore(): void {
    const prev = this.stack.pop();
    if (prev) this.state = prev;
  }

  translate(x: number, y: number): void {
    this.state.matrix = mulMat(this.state.matrix, [1, 0, 0, 1, x, y]);
  }

  scale(sx: number, sy: number): void {
    this.state.matrix = mulMat(this.state.matrix, [sx, 0, 0, sy, 0, 0]);
  }

  rotate(rad: number): void {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    this.state.matrix = mulMat(this.state.matrix, [c, s, -s, c, 0, 0]);
  }

  private transformPt(x: number, y: number): Pt {
    const m = this.state.matrix;
    return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
  }

  beginPath(): void {
    this.pathPolys = [];
    this.curRing = [];
  }

  moveTo(x: number, y: number): void {
    if (this.curRing.length >= 3) this.pathPolys.push(this.curRing);
    this.curRing = [this.transformPt(x, y)];
  }

  lineTo(x: number, y: number): void {
    this.curRing.push(this.transformPt(x, y));
  }

  closePath(): void {
    if (this.curRing.length >= 3) {
      this.pathPolys.push(this.curRing);
      this.curRing = [];
    }
  }

  clip(): void {
    const polys =
      this.curRing.length >= 3 ? [...this.pathPolys, this.curRing] : this.pathPolys;
    this.state.clipPolys = polys.map((r) => r.map((p) => ({ ...p })));
  }

  fill(): void {
    const polys =
      this.curRing.length >= 3 ? [...this.pathPolys, this.curRing] : this.pathPolys;
    const [r, g, b, ca] = parseCssColor(this.state.fillStyle);
    const sa = ca * this.state.globalAlpha;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const data = this.canvas.pixels;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (this.state.clipPolys && !pointInPolysEvenOdd(x + 0.5, y + 0.5, this.state.clipPolys)) {
          continue;
        }
        if (!pointInPolysEvenOdd(x + 0.5, y + 0.5, polys)) continue;
        blendPixel(data, (y * w + x) * 4, r, g, b, sa, this.state.globalCompositeOperation);
      }
    }
  }

  stroke(): void {
    // Not exercised for clean borderWidth=0 tests
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w));
    const y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * this.canvas.width + px) * 4;
        this.canvas.pixels[idx] = 0;
        this.canvas.pixels[idx + 1] = 0;
        this.canvas.pixels[idx + 2] = 0;
        this.canvas.pixels[idx + 3] = 0;
      }
    }
  }

  fillRect(x: number, y: number, rw: number, rh: number): void {
    const [r, g, b, ca] = parseCssColor(this.state.fillStyle);
    const sa = ca * this.state.globalAlpha;
    const inv = invertMat(this.state.matrix);
    if (!inv) return;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const data = this.canvas.pixels;
    const op = this.state.globalCompositeOperation;
    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        if (this.state.clipPolys && !pointInPolysEvenOdd(px + 0.5, py + 0.5, this.state.clipPolys)) {
          continue;
        }
        const lx = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const ly = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        const inside = lx >= x && lx <= x + rw && ly >= y && ly <= y + rh;
        if (inside) {
          blendPixel(data, (py * cw + px) * 4, r, g, b, sa, op);
        } else if (op === 'destination-in' || op === 'copy' || op === 'source-in') {
          blendPixel(data, (py * cw + px) * 4, 0, 0, 0, 0, op);
        }
      }
    }
  }

  drawImage(image: SoftwareCanvas, ...args: number[]): void {
    let sx = 0;
    let sy = 0;
    let sw = image.width;
    let sh = image.height;
    let dx = 0;
    let dy = 0;
    let dw = image.width;
    let dh = image.height;

    if (args.length === 2) {
      [dx, dy] = args;
    } else if (args.length === 4) {
      [dx, dy, dw, dh] = args;
    } else if (args.length === 8) {
      [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    }

    if (sw <= 0 || sh <= 0 || dw === 0 || dh === 0) return;
    const inv = invertMat(this.state.matrix);
    if (!inv) return;

    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const dst = this.canvas.pixels;
    const src = image.pixels;
    const op = this.state.globalCompositeOperation;
    const gAlpha = this.state.globalAlpha;
    const filter = this.state.filter;

    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        if (this.state.clipPolys && !pointInPolysEvenOdd(px + 0.5, py + 0.5, this.state.clipPolys)) {
          continue;
        }
        const lx = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const ly = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        const u = (lx - dx) / dw;
        const v = (ly - dy) / dh;

        if (u < 0 || u >= 1 || v < 0 || v >= 1) {
          if (op === 'destination-in' || op === 'copy' || op === 'source-in') {
            blendPixel(dst, (py * cw + px) * 4, 0, 0, 0, 0, op);
          }
          continue;
        }

        const spx = Math.max(0, Math.min(image.width - 1, Math.floor(sx + u * sw)));
        const spy = Math.max(0, Math.min(image.height - 1, Math.floor(sy + v * sh)));
        const sIdx = (spy * image.width + spx) * 4;
        const [fr, fg, fb] = applyCssFilterToRgb(
          src[sIdx],
          src[sIdx + 1],
          src[sIdx + 2],
          filter
        );
        const sa = (src[sIdx + 3] / 255) * gAlpha;
        blendPixel(dst, (py * cw + px) * 4, fr, fg, fb, sa, op);
      }
    }
  }

  getImageData(x: number, y: number, w: number, h: number): ImageData {
    totalGetImageDataCalls++;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= this.canvas.height) continue;
      for (let col = 0; col < w; col++) {
        const sx = x + col;
        if (sx < 0 || sx >= this.canvas.width) continue;
        const si = (sy * this.canvas.width + sx) * 4;
        const di = (row * w + col) * 4;
        out[di] = this.canvas.pixels[si];
        out[di + 1] = this.canvas.pixels[si + 1];
        out[di + 2] = this.canvas.pixels[si + 2];
        out[di + 3] = this.canvas.pixels[si + 3];
      }
    }
    return { data: out, width: w, height: h, colorSpace: 'srgb' };
  }

  putImageData(imgData: ImageData, dx: number, dy: number): void {
    for (let row = 0; row < imgData.height; row++) {
      const ty = dy + row;
      if (ty < 0 || ty >= this.canvas.height) continue;
      for (let col = 0; col < imgData.width; col++) {
        const tx = dx + col;
        if (tx < 0 || tx >= this.canvas.width) continue;
        const si = (row * imgData.width + col) * 4;
        const di = (ty * this.canvas.width + tx) * 4;
        this.canvas.pixels[di] = imgData.data[si];
        this.canvas.pixels[di + 1] = imgData.data[si + 1];
        this.canvas.pixels[di + 2] = imgData.data[si + 2];
        this.canvas.pixels[di + 3] = imgData.data[si + 3];
      }
    }
  }
}

class SoftwareCanvas {
  private _w = 0;
  private _h = 0;
  pixels = new Uint8ClampedArray(0);
  private ctx: SoftwareCanvas2DContext | null = null;

  get width(): number {
    return this._w;
  }
  set width(v: number) {
    this._w = Math.max(0, Math.floor(v));
    this.pixels = new Uint8ClampedArray(this._w * this._h * 4);
  }
  get height(): number {
    return this._h;
  }
  set height(v: number) {
    this._h = Math.max(0, Math.floor(v));
    this.pixels = new Uint8ClampedArray(this._w * this._h * 4);
  }

  getContext(type: string): SoftwareCanvas2DContext | null {
    if (type !== '2d') return null;
    if (!this.ctx) this.ctx = new SoftwareCanvas2DContext(this);
    return this.ctx;
  }
}

function fillSolidCanvas(
  w: number,
  h: number,
  rgba: [number, number, number, number]
): SoftwareCanvas {
  const c = new SoftwareCanvas();
  c.width = w;
  c.height = h;
  for (let i = 0; i < c.pixels.length; i += 4) {
    c.pixels[i] = rgba[0];
    c.pixels[i + 1] = rgba[1];
    c.pixels[i + 2] = rgba[2];
    c.pixels[i + 3] = rgba[3];
  }
  return c;
}

function readPixel(
  canvas: HTMLCanvasElement,
  x: number,
  y: number
): [number, number, number, number] {
  const sw = canvas as unknown as SoftwareCanvas;
  const idx = (y * sw.width + x) * 4;
  return [sw.pixels[idx], sw.pixels[idx + 1], sw.pixels[idx + 2], sw.pixels[idx + 3]];
}

function makeRectMaskRuntime(
  id: string,
  w: number,
  h: number,
  rect: { x0: number; y0: number; x1: number; y1: number },
  alphaByte = 255
): MaskRuntime {
  const c = new SoftwareCanvas();
  c.width = w;
  c.height = h;
  for (let y = rect.y0; y < rect.y1; y++) {
    for (let x = rect.x0; x < rect.x1; x++) {
      const idx = (y * w + x) * 4;
      c.pixels[idx] = 255;
      c.pixels[idx + 1] = 255;
      c.pixels[idx + 2] = 255;
      c.pixels[idx + 3] = alphaByte;
    }
  }
  return {
    id,
    canvas: c as unknown as HTMLCanvasElement,
    width: w,
    height: h,
    sourceWidth: w,
    sourceHeight: h,
    version: 1,
    thumbUrl: '',
  };
}

function makeTestAsset(w: number, h: number, rgba: [number, number, number, number]): LoadedAssetRuntime {
  const srcCanvas = fillSolidCanvas(w, h, rgba);
  return {
    id: 'asset_test',
    kind: 'image',
    blob: new Blob([]),
    objectUrl: '',
    image: srcCanvas as unknown as HTMLImageElement,
    posterCanvas: srcCanvas as unknown as HTMLCanvasElement,
    width: w,
    height: h,
    thumbUrl: '',
  };
}

function makeTestLayer(w: number, h: number, overrides?: Partial<FragmentLayer>): FragmentLayer {
  return {
    id: 'layer_comp',
    name: 'Comp Test',
    assetId: 'asset_test',
    mediaKind: 'image',
    visible: true,
    visibleInVideo: true,
    locked: false,
    mask: {
      outer: [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ],
      holes: [],
    },
    transform: {
      x: w / 2,
      y: h / 2,
      anchorX: w / 2,
      anchorY: h / 2,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      flipX: false,
      flipY: false,
    },
    edgeStyle: {
      styleId: 'clean',
      seed: 1,
      params: { borderWidth: 0 },
    },
    appearance: {
      ...createDefaultAppearance(),
      paperGrain: 0,
      color: createDefaultColorAdjustments(),
    },
    ...overrides,
  };
}

const IDENTITY_MASK_TRANSFORM = {
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  opacity: 1,
  isIdentity: true,
};

const NEUTRAL_GPU_COLOR = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  blur: 0,
  developMix: 1,
  isNeutral: true,
};

describe('Pixel-Level Canvas 2D Compositing (developMix, Animated Adjustment & Layer Masks)', () => {
  const origDocument = globalThis.document;

  beforeEach(() => {
    registerDefaultPlugins();
    (globalThis as unknown as { document: unknown }).document = {
      createElement(tag: string) {
        if (tag === 'canvas') return new SoftwareCanvas();
        throw new Error(`Unexpected element tag: ${tag}`);
      },
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = origDocument;
  });

  it('preserves semi-transparent edge alpha linearly when blending developMix = 0.5 (zero source-over alpha thickening)', () => {
    const w = 64;
    const h = 64;
    // Semi-transparent feathered pixel: RGB=(80, 100, 120), alpha=128 (~50% opacity)
    const asset = makeTestAsset(w, h, [80, 100, 120, 128]);
    const layer = makeTestLayer(w, h, {
      appearance: {
        ...createDefaultAppearance(),
        paperGrain: 0,
        color: { ...createDefaultColorAdjustments(), exposure: 1.5 },
      },
    });
    const cache = new FragmentBitmapCache();
    const masks = new Map<string, MaskRuntime>();

    const rawRes = cache.getOrRenderAnimatedPhoto({
      layer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: { ...NEUTRAL_GPU_COLOR, developMix: 0, isNeutral: false },
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      dipToBlack: 0,
    })!;
    const rawPx = readPixel(rawRes.canvas, 32, 32);

    const devRes = cache.getOrRenderAnimatedPhoto({
      layer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      dipToBlack: 0,
    })!;
    const devPx = readPixel(devRes.canvas, 32, 32);
    expect(devPx[0]).toBeGreaterThan(rawPx[0] + 40);

    const mixRes = cache.getOrRenderAnimatedPhoto({
      layer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: { ...NEUTRAL_GPU_COLOR, developMix: 0.5, isNeutral: false },
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      dipToBlack: 0,
    })!;
    const mixPx = readPixel(mixRes.canvas, 32, 32);

    // Alpha MUST remain ~128 (NOT ~160 as buggy source-over would double-accumulate!)
    expect(Math.abs(mixPx[3] - 128)).toBeLessThanOrEqual(2);
    // RGB MUST be the exact 50/50 linear blend between raw and developed
    expect(Math.abs(mixPx[0] - (rawPx[0] + devPx[0]) * 0.5)).toBeLessThanOrEqual(3);
    expect(Math.abs(mixPx[1] - (rawPx[1] + devPx[1]) * 0.5)).toBeLessThanOrEqual(3);
    expect(Math.abs(mixPx[2] - (rawPx[2] + devPx[2]) * 0.5)).toBeLessThanOrEqual(3);
  });

  it('composites animated Adjustment Mask transforms (non-inverted & inverted) with linear edge alpha preservation', () => {
    const w = 64;
    const h = 64;
    const asset = makeTestAsset(w, h, [60, 70, 80, 128]);
    // Mask covers left rectangle x in [4..24], y in [4..60]
    const adjMaskRuntime = makeRectMaskRuntime('mask_adj', w, h, {
      x0: 4,
      y0: 4,
      x1: 24,
      y1: 60,
    });
    const masks = new Map<string, MaskRuntime>([['mask_adj', adjMaskRuntime]]);
    const baseLayer = makeTestLayer(w, h, {
      adjustmentMasks: [
        {
          id: 'adj_1',
          name: 'Spotlight',
          maskId: 'mask_adj',
          enabled: true,
          inverted: false,
          opacity: 1,
          feather: 0,
          develop: { ...createDefaultColorAdjustments(), exposure: 2.0 },
        },
      ],
    });
    const cache = new FragmentBitmapCache();

    // Shift mask right by +30px so it now covers x in [34..54], at 50% opacity
    const nonInv = cache.getOrRenderAnimatedPhoto({
      layer: baseLayer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      adjustmentMaskTransforms: {
        adj_1: {
          x: 30,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 0.5,
          isIdentity: false,
        },
      },
      dipToBlack: 0,
    })!;

    // Clean style padding = 2px -> source x=14 is bitmap x=16, source x=44 is bitmap x=46
    const origUnshiftedPx = readPixel(nonInv.canvas, 16, 32);
    const shiftedInsidePx = readPixel(nonInv.canvas, 46, 32);
    expect(origUnshiftedPx[0]).toBeCloseTo(60, -1);
    expect(shiftedInsidePx[0]).toBeGreaterThan(origUnshiftedPx[0] + 35);
    // Feathered/semi-transparent alpha (128) preserved linearly inside AND outside mask
    expect(Math.abs(origUnshiftedPx[3] - 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(shiftedInsidePx[3] - 128)).toBeLessThanOrEqual(2);

    // Frame 2: moving the same animated Adjustment Mask to maskX=+10 MUST reuse cached
    // full-adjusted buffer on GPU with ZERO additional CPU getImageData pixel readbacks!
    const cpuCallsBeforeFrame2 = totalGetImageDataCalls;
    const frame2 = cache.getOrRenderAnimatedPhoto({
      layer: baseLayer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      adjustmentMaskTransforms: {
        adj_1: {
          x: 10,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          isIdentity: false,
        },
      },
      dipToBlack: 0,
    })!;
    expect(totalGetImageDataCalls).toBe(cpuCallsBeforeFrame2);
    expect(readPixel(frame2.canvas, 26, 32)[0]).toBeGreaterThan(120);

    // Inverted adjustment mask shifted +30px: outside [34..54] is brightened, inside [34..54] stays base!
    const invLayer: FragmentLayer = {
      ...baseLayer,
      adjustmentMasks: [{ ...baseLayer.adjustmentMasks![0], inverted: true }],
    };
    const invRes = cache.getOrRenderAnimatedPhoto({
      layer: invLayer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      adjustmentMaskTransforms: {
        adj_1: {
          x: 30,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          isIdentity: false,
        },
      },
      dipToBlack: 0,
    })!;
    const invOutsidePx = readPixel(invRes.canvas, 16, 32);
    const invInsidePx = readPixel(invRes.canvas, 46, 32);
    expect(invOutsidePx[0]).toBeGreaterThan(invInsidePx[0] + 60);
    expect(Math.abs(invInsidePx[0] - 60)).toBeLessThanOrEqual(2);
    expect(Math.abs(invOutsidePx[3] - 128)).toBeLessThanOrEqual(2);
  });

  it('clears outside scaled Layer Mask and handles 0% Layer Mask opacity accurately (non-inverted & inverted)', () => {
    const w = 64;
    const h = 64;
    const asset = makeTestAsset(w, h, [180, 90, 40, 255]);
    const fullWhiteMask = makeRectMaskRuntime('mask_lm', w, h, { x0: 0, y0: 0, x1: w, y1: h });
    const masks = new Map<string, MaskRuntime>([['mask_lm', fullWhiteMask]]);
    const layer = makeTestLayer(w, h, {
      layerMask: { maskId: 'mask_lm', enabled: true, inverted: false, feather: 0 },
    });
    const cache = new FragmentBitmapCache();

    // Scale layer mask down to 50% -> center pixel stays opaque, corner pixel outside scaled mask is cleared!
    const scaled = cache.getOrRenderAnimatedPhoto({
      layer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: {
        x: 0,
        y: 0,
        scaleX: 0.5,
        scaleY: 0.5,
        rotation: 0,
        opacity: 1,
        isIdentity: false,
      },
      dipToBlack: 0,
    })!;
    expect(readPixel(scaled.canvas, 34, 34)[3]).toBe(255);
    expect(readPixel(scaled.canvas, 4, 4)[3]).toBe(0);

    // Non-inverted layer mask with opacity = 0 -> entire layer becomes transparent
    const zeroNonInv = cache.getOrRenderAnimatedPhoto({
      layer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: { ...IDENTITY_MASK_TRANSFORM, opacity: 0, isIdentity: false },
      dipToBlack: 0,
    })!;
    expect(readPixel(zeroNonInv.canvas, 34, 34)[3]).toBe(0);

    // Inverted layer mask with opacity = 0 -> subtracts nothing, entire layer stays opaque!
    const invLayer: FragmentLayer = {
      ...layer,
      layerMask: { ...layer.layerMask!, inverted: true },
    };
    const zeroInv = cache.getOrRenderAnimatedPhoto({
      layer: invLayer,
      asset,
      masks,
      viewportZoom: 1,
      dpr: 1,
      scaleOverride: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: { ...IDENTITY_MASK_TRANSFORM, opacity: 0, isIdentity: false },
      dipToBlack: 0,
    })!;
    expect(readPixel(zeroInv.canvas, 34, 34)[3]).toBe(255);
  });

  it('composites animated Adjustment Masks onto live video clips in VideoEdgeStyleCache', () => {
    const w = 64;
    const h = 64;
    const videoSource = fillSolidCanvas(w, h, [80, 80, 80, 255]);
    const adjMaskRuntime = makeRectMaskRuntime('mask_vadj', w, h, {
      x0: 4,
      y0: 4,
      x1: 24,
      y1: 60,
    });
    const masks = new Map<string, MaskRuntime>([['mask_vadj', adjMaskRuntime]]);
    const layer = makeTestLayer(w, h, {
      mediaKind: 'video',
      adjustmentMasks: [
        {
          id: 'vadj_1',
          name: 'Lift Highlights',
          maskId: 'mask_vadj',
          enabled: true,
          inverted: false,
          opacity: 1,
          feather: 0,
          develop: { ...createDefaultColorAdjustments(), exposure: 1.0 },
        },
      ],
    });
    const videoEdgeCache = new VideoEdgeStyleCache();
    const res = videoEdgeCache.renderLiveVideoFragment({
      layer,
      source: videoSource as unknown as CanvasImageSource,
      sourceWidth: w,
      sourceHeight: h,
      masks,
      desiredScale: 1,
      gpuColor: NEUTRAL_GPU_COLOR,
      layerMaskTransform: IDENTITY_MASK_TRANSFORM,
      adjustmentMaskTransforms: {
        vadj_1: {
          x: 28,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          isIdentity: false,
        },
      },
      dipToBlack: 0,
    })!;

    // Shifted right +28px -> x=16 is outside (stays ~80), x=44 is inside (brightened ~160 via 2^1.0!)
    const outsidePx = readPixel(res.canvas, 16, 32);
    const insidePx = readPixel(res.canvas, 44, 32);
    expect(Math.abs(outsidePx[0] - 80)).toBeLessThanOrEqual(2);
    expect(insidePx[0]).toBeGreaterThan(145);
    expect(insidePx[3]).toBe(255);
  });

  it('upgrades proxy8 to 16-bit Float16 linear RAW on wake, retains lin16 across sleepAll(), and scopes 512px drag gear per layer', () => {
    linearRawCache.sleepAll();
    const w = 800;
    const h = 600;
    const hash = 'raw_comp_hash';

    // Fallback 8-bit proxy is completely blown-out white [255, 255, 255, 255] (zero chroma left in 8-bit)
    const rawAsset: LoadedAssetRuntime = {
      ...makeTestAsset(w, h, [255, 255, 255, 255]),
      id: 'asset_raw',
      hash,
      isRaw: true,
      rawVersion: 1,
    };

    const layer = makeTestLayer(w, h, {
      id: 'layer_raw_1',
      assetId: 'asset_raw',
      appearance: {
        ...createDefaultAppearance(),
        paperGrain: 0,
        color: {
          ...createDefaultColorAdjustments(),
          exposure: -1.5,
          highlights: -100,
        },
      },
    });
    const bgLayer = makeTestLayer(w, h, {
      id: 'layer_bg_2',
      assetId: 'asset_raw',
    });

    const masks = new Map<string, MaskRuntime>();
    const cache = new FragmentBitmapCache(120 * 1024 * 1024, 1024);

    // 1. While linearRawCache is empty (sleeping), fallback proxy8 renders neutral gray (R == G == B)
    const proxyRender = cache.getOrRender(layer, rawAsset, masks, 1, 1)!;
    const proxyMid = readPixel(proxyRender.canvas, 200, 150);
    expect(Math.abs(proxyMid[0] - proxyMid[2])).toBeLessThanOrEqual(1);

    // 2. Wake 16-bit Float16 Smart Preview with colorful overexposed highlight [R=2.4, G=1.1, B=0.25]
    const linW = 64;
    const linH = 48;
    const f16Rgb = new Uint16Array(linW * linH * 3);
    for (let i = 0; i < f16Rgb.length; i += 3) {
      f16Rgb[i] = float32ToFloat16(2.4);
      f16Rgb[i + 1] = float32ToFloat16(1.1);
      f16Rgb[i + 2] = float32ToFloat16(0.25);
    }
    linearRawCache.put(hash, { width: linW, height: linH, f16Rgb, toneHint: null });

    // Cache automatically detects proxy8 -> lin16 upgrade even without bumping rawVersion!
    const linRender = cache.getOrRender(layer, rawAsset, masks, 1, 1)!;
    const fullSettledWidth = linRender.canvas.width;
    expect(fullSettledWidth).toBe(804);
    const linMid = readPixel(linRender.canvas, 200, 150);
    expect(linMid[0]).toBeGreaterThan(linMid[1] + 25);
    expect(linMid[1]).toBeGreaterThan(linMid[2] + 25);

    // 3. Video Play / LRU eviction calls sleepAll() -> cache MUST retain the lin16 bitmap instead of regressing to gray proxy8!
    linearRawCache.sleepAll();
    expect(linearRawCache.totalBytes).toBe(0);
    const afterSleepRender = cache.getOrRender(layer, rawAsset, masks, 1, 1)!;
    const afterSleepMid = readPixel(afterSleepRender.canvas, 200, 150);
    expect(afterSleepMid[0]).toBe(linMid[0]);
    expect(afterSleepMid[1]).toBe(linMid[1]);
    expect(afterSleepMid[2]).toBe(linMid[2]);

    // 4. Layer-scoped 512px interactive drag gear caps ONLY the active dragging layer!
    linearRawCache.put(hash, { width: linW, height: linH, f16Rgb, toneHint: null });
    cache.setInteractiveColorDrag(true, 'layer_raw_1');
    const draggedLayer = {
      ...layer,
      appearance: {
        ...layer.appearance,
        color: { ...layer.appearance.color, exposure: -1.2 },
      },
    };
    const dragBmp = cache.getOrRender(draggedLayer, rawAsset, masks, 1, 1)!;
    const bgBmp = cache.getOrRender(bgLayer, rawAsset, masks, 1, 1)!;
    expect(dragBmp.canvas.width).toBeLessThanOrEqual(512);
    expect(bgBmp.canvas.width).toBe(fullSettledWidth);

    cache.setInteractiveColorDrag(false);
    const settledBmp = cache.getOrRender(draggedLayer, rawAsset, masks, 1, 1)!;
    expect(settledBmp.canvas.width).toBe(fullSettledWidth);
    linearRawCache.sleepAll();
  });
});
