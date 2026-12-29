import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TICKS_PER_SECOND,
  createContainedSnapshotTransform,
  createDefaultAppearance,
  createDefaultColorAdjustments,
  createEmptyDocument,
  createSnapshotPhotoLayer,
  type FragmentLayer,
  type ProjectDocument,
} from '@core/document/types';
import {
  computeNextSnapshotLayerName,
  createAddSnapshotLayerCommand,
} from '@core/commands/commands';
import { applyCommandWithHistory, createHistoryState, redoCommand, undoCommand } from '@core/commands/history';
import { hydrateProjectDocument } from '@core/document/migrations';
import { sourceToCanvas } from '@core/geometry/polygon';
import { evaluateVideoFrameAtTick } from '@core/timeline/evaluator';
import {
  renderPhotoArtboardSnapshot,
  renderVideoArtboardSnapshot,
} from '@engine/renderer/compositor';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';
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
  matrix: [number, number, number, number, number, number];
  clipPolys: Pt[][] | null;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function parseCssColor(color: string): [number, number, number, number] {
  const c = color.trim();
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(c);
  if (rgba) {
    return [
      Number(rgba[1]),
      Number(rgba[2]),
      Number(rgba[3]),
      rgba[4] !== undefined ? Math.max(0, Math.min(1, Number(rgba[4]))) : 1,
    ];
  }
  if (c.startsWith('#') && c.length === 7) {
    return [
      parseInt(c.slice(1, 3), 16),
      parseInt(c.slice(3, 5), 16),
      parseInt(c.slice(5, 7), 16),
      1,
    ];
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

  let opr = spr + dpr * (1 - sa);
  let opg = spg + dpg * (1 - sa);
  let opb = spb + dpb * (1 - sa);
  let oa = sa + da * (1 - sa);

  if (op === 'copy') {
    opr = spr;
    opg = spg;
    opb = spb;
    oa = sa;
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
  shadowColor = 'transparent';
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;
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

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.matrix = [a, b, c, d, e, f];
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
    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        if (this.state.clipPolys && !pointInPolysEvenOdd(px + 0.5, py + 0.5, this.state.clipPolys)) {
          continue;
        }
        const lx = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const ly = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        if (lx >= x && lx <= x + rw && ly >= y && ly <= y + rh) {
          blendPixel(this.canvas.pixels, (py * cw + px) * 4, r, g, b, sa, this.state.globalCompositeOperation);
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

    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        if (this.state.clipPolys && !pointInPolysEvenOdd(px + 0.5, py + 0.5, this.state.clipPolys)) {
          continue;
        }
        const lx = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const ly = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        const u = (lx - dx) / dw;
        const v = (ly - dy) / dh;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;

        const spx = Math.max(0, Math.min(image.width - 1, Math.floor(sx + u * sw)));
        const spy = Math.max(0, Math.min(image.height - 1, Math.floor(sy + v * sh)));
        const sIdx = (spy * image.width + spx) * 4;
        const sa = (src[sIdx + 3] / 255) * gAlpha;
        blendPixel(dst, (py * cw + px) * 4, src[sIdx], src[sIdx + 1], src[sIdx + 2], sa, op);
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

function makeSolidAsset(
  id: string,
  w: number,
  h: number,
  rgba: [number, number, number, number]
): LoadedAssetRuntime {
  const c = new SoftwareCanvas();
  c.width = w;
  c.height = h;
  for (let i = 0; i < c.pixels.length; i += 4) {
    c.pixels[i] = rgba[0];
    c.pixels[i + 1] = rgba[1];
    c.pixels[i + 2] = rgba[2];
    c.pixels[i + 3] = rgba[3];
  }
  return {
    id,
    kind: 'image',
    blob: new Blob([]),
    objectUrl: '',
    image: c as unknown as HTMLImageElement,
    posterCanvas: c as unknown as HTMLCanvasElement,
    width: w,
    height: h,
    thumbUrl: '',
  };
}

function readPixel(canvas: HTMLCanvasElement, x: number, y: number): [number, number, number, number] {
  const sw = canvas as unknown as SoftwareCanvas;
  const idx = (y * sw.width + x) * 4;
  return [sw.pixels[idx], sw.pixels[idx + 1], sw.pixels[idx + 2], sw.pixels[idx + 3]];
}

function makeSquareLayer(params: {
  id: string;
  assetId: string;
  x: number;
  y: number;
  size: number;
  visible?: boolean;
  visibleInVideo?: boolean;
}): FragmentLayer {
  const { id, assetId, x, y, size, visible = true, visibleInVideo = true } = params;
  return {
    id,
    name: id,
    assetId,
    mediaKind: 'image',
    visible,
    visibleInVideo,
    locked: false,
    mask: {
      outer: [
        [0, 0],
        [size, 0],
        [size, size],
        [0, size],
      ],
      holes: [],
    },
    transform: {
      x,
      y,
      anchorX: size / 2,
      anchorY: size / 2,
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
      shadow: { enabled: false, blur: 0, offsetX: 0, offsetY: 0, color: 'transparent' },
      paperGrain: 0,
      color: createDefaultColorAdjustments(),
    },
    adjustmentMasks: [],
  };
}

describe('Artboard & Video Frame Snapshot Core Math, Commands & Pixel Compositing', () => {
  const origDocument = globalThis.document;

  beforeEach(() => {
    registerDefaultPlugins();
    (globalThis as unknown as { document: unknown }).document = {
      createElement(tag: string) {
        if (tag === 'canvas') return new SoftwareCanvas();
        throw new Error(`Unexpected tag: ${tag}`);
      },
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = origDocument;
  });

  it('constructs exact 1:1 sub-pixel registered snapshot layers and aspect-preserving contain transforms', () => {
    const assetMeta = {
      id: 'asset_snap_1',
      name: 'Snapshot 1',
      kind: 'image' as const,
      mimeType: 'image/png',
      width: 1920,
      height: 1440,
      hash: 'snap_hash_1',
    };

    const layer = createSnapshotPhotoLayer({
      id: 'layer_snap',
      name: 'Snapshot 1',
      asset: assetMeta,
      canvasWidth: 1920,
      canvasHeight: 1440,
      seed: 42,
    });

    // Exact 1:1 identity corner mapping: (0,0)->(0,0), (1920,1440)->(1920,1440)
    expect(layer.transform.scaleX).toBeCloseTo(1, 8);
    expect(layer.transform.scaleY).toBeCloseTo(1, 8);
    expect(sourceToCanvas([0, 0], layer.transform)).toEqual([0, 0]);
    expect(sourceToCanvas([1920, 1440], layer.transform)).toEqual([1920, 1440]);

    // Neutral craft defaults so shadows/grain/edges are not double-applied
    expect(layer.edgeStyle.styleId).toBe('clean');
    expect(layer.edgeStyle.params.borderWidth).toBe(0);
    expect(layer.appearance.shadow.enabled).toBe(false);
    expect(layer.appearance.paperGrain).toBe(0);
    expect(layer.appearance.color).toEqual(createDefaultColorAdjustments());

    // Mismatched 9:16 Video Snapshot (1080x1920) contained in 4:3 Photo Artboard (1920x1440)
    const contained = createContainedSnapshotTransform(1080, 1920, 1920, 1440);
    expect(contained.scaleX).toBeCloseTo(0.75, 8);
    expect(contained.scaleY).toBeCloseTo(0.75, 8);
    const tl = sourceToCanvas([0, 0], contained);
    const br = sourceToCanvas([1080, 1920], contained);
    expect(tl[0]).toBeCloseTo(555, 6);
    expect(tl[1]).toBeCloseTo(0, 6);
    expect(br[0]).toBeCloseTo(1365, 6);
    expect(br[1]).toBeCloseTo(1440, 6);
  });

  it('generates collision-free snapshot names for Photo and Video modes', () => {
    const existing = [
      { name: 'Snapshot 1' },
      { name: 'Snapshot 2' },
      { name: 'Frame 00:01:15' },
      { name: 'Still 00:01:15' },
    ] as FragmentLayer[];

    expect(
      computeNextSnapshotLayerName(existing, {
        sourceMode: 'photo',
        includeBackground: true,
      })
    ).toBe('Snapshot 3');

    expect(
      computeNextSnapshotLayerName(existing, {
        sourceMode: 'photo',
        includeBackground: false,
      })
    ).toBe('Layers Snap 1');

    expect(
      computeNextSnapshotLayerName(existing, {
        sourceMode: 'video',
        includeBackground: true,
        timecode: '00:01:15',
        videoPlacement: 'clip',
      })
    ).toBe('Frame 00:01:15 (2)');

    expect(
      computeNextSnapshotLayerName(existing, {
        sourceMode: 'video',
        includeBackground: false,
        timecode: '00:01:15',
        videoPlacement: 'still',
      })
    ).toBe('Still 00:01:15 (Layers)');
  });

  it('renders Photo Artboard snapshot at exact 1:1 native pixels (no upscaling), honors visibility & transparency', async () => {
    const doc = createEmptyDocument('Snap Pixel Test');
    doc.canvas.width = 120;
    doc.canvas.height = 80;
    doc.canvas.background = { pluginId: 'solid', params: { color: '#204060' } };

    const redAsset = makeSolidAsset('asset_red', 40, 40, [220, 30, 40, 255]);
    const blueAsset = makeSolidAsset('asset_blue', 40, 40, [30, 80, 230, 255]);
    const hiddenAsset = makeSolidAsset('asset_hidden', 120, 80, [0, 255, 0, 255]);

    doc.layers = [
      makeSquareLayer({ id: 'l_red', assetId: 'asset_red', x: 30, y: 40, size: 40 }),
      makeSquareLayer({ id: 'l_blue', assetId: 'asset_blue', x: 45, y: 40, size: 40 }),
      makeSquareLayer({ id: 'l_hidden', assetId: 'asset_hidden', x: 60, y: 40, size: 80, visible: false }),
    ];

    const assets = new Map<string, LoadedAssetRuntime>([
      ['asset_red', redAsset],
      ['asset_blue', blueAsset],
      ['asset_hidden', hiddenAsset],
    ]);
    const masks = new Map<string, MaskRuntime>();

    // 1. Full artboard snapshot (including solid backdrop) -> exact 120x80 (NO upscaling to 4096!)
    const fullCanvas = await renderPhotoArtboardSnapshot({
      document: doc,
      assets,
      masks,
      includeBackground: true,
      maxDimension: 4096,
    });
    expect(fullCanvas.width).toBe(120);
    expect(fullCanvas.height).toBe(80);
    // Uncovered area = backdrop #204060 = (32, 64, 96, 255)
    expect(readPixel(fullCanvas, 100, 40)).toEqual([32, 64, 96, 255]);
    // Red-only left strip (x=15)
    expect(readPixel(fullCanvas, 15, 40)).toEqual([220, 30, 40, 255]);
    // Blue overlaps red in middle (x=40) -> top layer blue wins; hidden green never appears!
    expect(readPixel(fullCanvas, 40, 40)).toEqual([30, 80, 230, 255]);

    // 2. Layers-only snapshot (`includeBackground: false`) -> uncovered pixel has true alpha = 0!
    const layersOnlyCanvas = await renderPhotoArtboardSnapshot({
      document: doc,
      assets,
      masks,
      includeBackground: false,
    });
    expect(layersOnlyCanvas.width).toBe(120);
    expect(layersOnlyCanvas.height).toBe(80);
    expect(readPixel(layersOnlyCanvas, 100, 40)).toEqual([0, 0, 0, 0]);
    expect(readPixel(layersOnlyCanvas, 40, 40)).toEqual([30, 80, 230, 255]);

    // 3. Canvas backdrop `'transparent'` with `includeBackground: true` also preserves pure alpha 0 (no checkerboard!)
    const transDoc: ProjectDocument = {
      ...doc,
      canvas: { ...doc.canvas, background: { pluginId: 'transparent', params: {} } },
    };
    const transCanvas = await renderPhotoArtboardSnapshot({
      document: transDoc,
      assets,
      masks,
      includeBackground: true,
    });
    expect(readPixel(transCanvas, 100, 40)).toEqual([0, 0, 0, 0]);
    expect(readPixel(transCanvas, 15, 40)).toEqual([220, 30, 40, 255]);
  });

  it('renders Video Frame snapshot at exact evaluated keyframed tick with true alpha transparency', async () => {
    const base = createEmptyDocument('Video Snap Pixel Test');
    base.canvas.width = 120;
    base.canvas.height = 80;
    base.canvas.background = { pluginId: 'transparent', params: {} };
    base.assets['asset_red'] = {
      id: 'asset_red',
      kind: 'image',
      name: 'Red',
      mimeType: 'image/png',
      width: 24,
      height: 24,
      hash: 'h_red',
    };
    base.layers = [
      makeSquareLayer({ id: 'l_red', assetId: 'asset_red', x: 20, y: 40, size: 24 }),
    ];

    const doc = hydrateProjectDocument(base);
    doc.timeline!.width = 120;
    doc.timeline!.height = 80;
    doc.timeline!.matchCanvasDimensions = true;
    // Animate l_red linearly from x=20 at tick 0 to x=100 at tick 600
    doc.timeline!.videoClips[0].syncTransformWithPhoto = false;
    doc.timeline!.videoClips[0].videoTransform = { ...doc.layers[0].transform };
    doc.timeline!.videoClips[0].keyframes.x = [
      { id: 'k1', tick: 0, value: 20, easing: 'linear' },
      { id: 'k2', tick: 600, value: 100, easing: 'linear' },
    ];

    const assets = new Map<string, LoadedAssetRuntime>([
      ['asset_red', makeSolidAsset('asset_red', 24, 24, [240, 40, 40, 255])],
    ]);
    const masks = new Map<string, MaskRuntime>();

    // Snapshot at tick 0 -> red is at x=20, transparent at x=100
    const snapT0 = await renderVideoArtboardSnapshot({
      document: doc,
      tick: 0,
      assets,
      masks,
      includeBackground: true,
    });
    expect(snapT0.width).toBe(120);
    expect(snapT0.height).toBe(80);
    expect(readPixel(snapT0, 20, 40)).toEqual([240, 40, 40, 255]);
    expect(readPixel(snapT0, 100, 40)).toEqual([0, 0, 0, 0]);

    // Snapshot at tick 600 -> red moved to x=100, transparent at x=20
    const snapT600 = await renderVideoArtboardSnapshot({
      document: doc,
      tick: 600,
      assets,
      masks,
      includeBackground: true,
    });
    expect(readPixel(snapT600, 100, 40)).toEqual([240, 40, 40, 255]);
    expect(readPixel(snapT600, 20, 40)).toEqual([0, 0, 0, 0]);
  });

  it('places snapshot VideoClip strictly above all active tracks (even when V1 is empty) and reverses in one Undo step', () => {
    const base = createEmptyDocument('Track Z-Order Test');
    base.assets['a1'] = {
      id: 'a1',
      kind: 'image',
      name: 'Base',
      mimeType: 'image/png',
      width: 200,
      height: 200,
      hash: 'h1',
    };
    const l1 = makeSquareLayer({ id: 'l1', assetId: 'a1', x: 500, y: 500, size: 200 });
    base.layers = [l1];
    const doc = hydrateProjectDocument(base);

    // Move l1's clip onto V2 and leave V1 empty!
    doc.timeline!.tracks.splice(1, 0, {
      id: 'track_v2',
      kind: 'video',
      name: 'V2',
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    });
    doc.timeline!.videoClips[0].trackId = 'track_v2';

    const snapAsset = {
      id: 'asset_snap',
      kind: 'image' as const,
      name: 'Frame 00:02:00',
      mimeType: 'image/png',
      width: 1920,
      height: 1440,
      hash: 'h_snap',
    };
    const snapLayer = createSnapshotPhotoLayer({
      id: 'l_snap',
      name: 'Frame 00:02:00',
      asset: snapAsset,
      canvasWidth: 1920,
      canvasHeight: 1440,
    });

    const { command, clipId } = createAddSnapshotLayerCommand({
      doc,
      asset: snapAsset,
      layer: snapLayer,
      clipRange: { inTick: 1200, outTick: 1200 + 3 * TICKS_PER_SECOND },
    });

    const hist0 = createHistoryState(20);
    const applied = applyCommandWithHistory(doc, hist0, command);

    // Must allocate V3 (NOT empty V1!) so snapshot renders strictly ABOVE V2 at tick 1500
    const evalFrame = evaluateVideoFrameAtTick(applied.doc, 1500);
    expect(evalFrame.videoClips.map((v) => v.layer.id)).toEqual(['l1', 'l_snap']);
    const snapClip = applied.doc.timeline!.videoClips.find((c) => c.id === clipId)!;
    const snapTrack = applied.doc.timeline!.tracks.find((t) => t.id === snapClip.trackId)!;
    expect(snapTrack.name).toBe('V3');
    expect(snapClip.inTick).toBe(1200);
    expect(snapClip.outTick).toBe(3000);

    // Single Undo removes layer, clip, AND V3 atomically!
    const undone = undoCommand(applied.doc, applied.history);
    expect(undone.undone).toBeTruthy();
    expect(undone.doc.layers.map((l) => l.id)).toEqual(['l1']);
    expect(undone.doc.timeline!.tracks.filter((t) => t.kind === 'video').map((t) => t.name)).toEqual([
      'V1',
      'V2',
    ]);

    // Single Redo restores it cleanly
    const redone = redoCommand(undone.doc, undone.history);
    expect(redone.redone).toBeTruthy();
    expect(redone.doc.layers.map((l) => l.id)).toEqual(['l1', 'l_snap']);
  });
});
