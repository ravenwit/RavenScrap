import {
  getOrientedDimensions,
  mapUprightToSensorPixelIndex,
  normalizeExifOrientation,
  orientAndResizeLinearF16Rgb,
  type ExifOrientation,
} from '@core/imaging/float16';
import {
  renderNeutralLinearRawToRgba8,
  type RawToneHint,
} from '@core/imaging/rawDevelopKernel';
import { planRawDecodeStrategy } from '@core/media/rawFormats';
import type { RawInput, RawMetadata } from 'flashraw';
import type { WorkerPool } from 'flashraw/worker';

export const DESKTOP_RAW_SMART_PREVIEW_SIDE = 1536;
export const TABLET_RAW_SMART_PREVIEW_SIDE = 1280;
export const MAX_RAW_CANONICAL_SIDE = 4096;

export type RawBinaryInput = Blob | ArrayBuffer | Uint8Array;

export interface RawQuickPreviewResult {
  previewBlob: Blob | null;
  /** EXIF orientation still required on `previewBlob` (`1` when already upright). */
  previewOrientation: ExifOrientation;
  docWidth: number;
  docHeight: number;
  originalWidth: number;
  originalHeight: number;
  cameraName: string;
  format: string;
}

export interface DecodedRawSmartPreview {
  /** Upright linear Smart Preview width (`<= 1536` desktop / `<= 1280` tablet). */
  width: number;
  /** Upright linear Smart Preview height. */
  height: number;
  /** Canonical upright document coordinate width (`<= 4096`). */
  docWidth: number;
  /** Canonical upright document coordinate height (`<= 4096`). */
  docHeight: number;
  /** Full upright sensor default-crop width. */
  originalWidth: number;
  /** Full upright sensor default-crop height. */
  originalHeight: number;
  /** Interleaved 3-channel IEEE 754 `Float16` scene-linear sRGB buffer (`width * height * 3`). */
  f16Rgb: Uint16Array;
  toneHint: RawToneHint | null;
  /** Neutral-toned 8-bit WebP/PNG Blob for `asset.image` (thumbnails, histogram, Auto Enhance, crop, wand). */
  neutralBlob: Blob;
  cameraName: string;
  format: string;
  usedPreviewFallback: boolean;
}

export interface DecodedRawExportBuffer {
  width: number;
  height: number;
  f16Rgb: Uint16Array;
  toneHint: RawToneHint | null;
  cameraName: string;
  usedPreviewFallback: boolean;
}

let workerPoolPromise: Promise<WorkerPool> | null = null;
let activeWorkerPool: WorkerPool | null = null;

export function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

export function getRecommendedSmartPreviewSide(): number {
  return isCoarsePointerDevice()
    ? TABLET_RAW_SMART_PREVIEW_SIDE
    : DESKTOP_RAW_SMART_PREVIEW_SIDE;
}

export function computeCanonicalRawDimensions(
  uprightWidth: number,
  uprightHeight: number,
  maxCanonicalSide = MAX_RAW_CANONICAL_SIDE
): {
  docWidth: number;
  docHeight: number;
  originalWidth: number;
  originalHeight: number;
} {
  const origW = Math.max(1, Math.round(uprightWidth));
  const origH = Math.max(1, Math.round(uprightHeight));
  const scale = Math.min(1, maxCanonicalSide / Math.max(1, origW, origH));
  return {
    docWidth: Math.max(1, Math.round(origW * scale)),
    docHeight: Math.max(1, Math.round(origH * scale)),
    originalWidth: origW,
    originalHeight: origH,
  };
}

function formatCameraName(meta: RawMetadata): string {
  const friendly = (meta.camera?.name ?? '').trim();
  if (friendly) return friendly;
  const parts = [meta.camera?.make, meta.camera?.model]
    .map((s) => (s ?? '').trim())
    .filter(Boolean);
  return parts.join(' ');
}

async function normalizeWorkerInput(input: RawBinaryInput): Promise<RawInput> {
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    return input;
  }
  // In browsers, Blob/File is structured-cloneable to Web Workers with zero copy.
  // In Node.js worker_threads, `File` instances on some Node versions reject structured clone,
  // so convert Blob/File in Node to Uint8Array once.
  if (typeof window === 'undefined') {
    const ab = await input.arrayBuffer();
    return new Uint8Array(ab);
  }
  return input;
}

async function getRawWorkerPool(): Promise<WorkerPool> {
  if (!workerPoolPromise) {
    workerPoolPromise = (async () => {
      const mod = await import('flashraw/worker');
      const size = isCoarsePointerDevice() ? 1 : 2;
      const pool = mod.createWorkerPool({
        size,
        init: {
          // Single-threaded WASM SIMD128 inside Worker pool works on GitHub Pages without COOP/COEP headers!
          threads: false,
          jpegxl: 'auto',
        },
      });
      activeWorkerPool = pool;
      return pool;
    })().catch((err) => {
      workerPoolPromise = null;
      activeWorkerPool = null;
      throw err;
    });
  }
  return workerPoolPromise;
}

export function terminateRawWorkerPool(): void {
  if (activeWorkerPool) {
    try {
      activeWorkerPool.terminate();
    } catch {
      // Ignore worker shutdown error
    }
  }
  activeWorkerPool = null;
  workerPoolPromise = null;
}

function orientRgba8Buffer(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  orientation?: number | null
): { width: number; height: number; rgba: Uint8ClampedArray } {
  const orient = normalizeExifOrientation(orientation);
  if (orient === 1) {
    return { width: srcW, height: srcH, rgba: src };
  }
  const { width: dstW, height: dstH } = getOrientedDimensions(srcW, srcH, orient);
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  let dstOff = 0;
  for (let uy = 0; uy < dstH; uy++) {
    for (let ux = 0; ux < dstW; ux++) {
      const sOff = mapUprightToSensorPixelIndex(ux, uy, srcW, srcH, orient) * 4;
      dst[dstOff] = src[sOff];
      dst[dstOff + 1] = src[sOff + 1];
      dst[dstOff + 2] = src[sOff + 2];
      dst[dstOff + 3] = src[sOff + 3];
      dstOff += 4;
    }
  }
  return { width: dstW, height: dstH, rgba: dst };
}

// Precomputed CRC32 table for headless Node/Vitest fallback PNG encoding
let crc32Table: Uint32Array | null = null;

function computeCrc32(bytes: Uint8Array): number {
  if (!crc32Table) {
    crc32Table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crc32Table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crc32Table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeUncompressedPngBlob(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Blob {
  const rowBytes = width * 4 + 1;
  const rawLen = rowBytes * height;
  const rawScanlines = new Uint8Array(rawLen);
  for (let y = 0; y < height; y++) {
    const dstRow = y * rowBytes;
    rawScanlines[dstRow] = 0; // Filter type 0 (None)
    const srcRow = y * width * 4;
    rawScanlines.set(rgba.subarray(srcRow, srcRow + width * 4), dstRow + 1);
  }

  // Adler-32 checksum over rawScanlines
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < rawLen; ) {
    const end = Math.min(rawLen, i + 5552);
    while (i < end) {
      s1 += rawScanlines[i++];
      s2 += s1;
    }
    s1 %= 65521;
    s2 %= 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;

  // Stored zlib blocks (max 65,535 bytes per block)
  const blockCount = Math.max(1, Math.ceil(rawLen / 65535));
  const zlibLen = 2 + blockCount * 5 + rawLen + 4;
  const zlib = new Uint8Array(zlibLen);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let zOff = 2;
  let rOff = 0;
  for (let b = 0; b < blockCount; b++) {
    const isLast = b === blockCount - 1;
    const chunkLen = isLast ? rawLen - rOff : 65535;
    const nlen = ~chunkLen & 0xffff;
    zlib[zOff] = isLast ? 1 : 0;
    zlib[zOff + 1] = chunkLen & 0xff;
    zlib[zOff + 2] = (chunkLen >>> 8) & 0xff;
    zlib[zOff + 3] = nlen & 0xff;
    zlib[zOff + 4] = (nlen >>> 8) & 0xff;
    zOff += 5;
    if (chunkLen > 0) {
      zlib.set(rawScanlines.subarray(rOff, rOff + chunkLen), zOff);
      zOff += chunkLen;
      rOff += chunkLen;
    }
  }
  const zView = new DataView(zlib.buffer);
  zView.setUint32(zOff, adler, false);

  const makeChunk = (typeAscii: string, payload: Uint8Array): Uint8Array => {
    const chunk = new Uint8Array(12 + payload.length);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, payload.length, false);
    for (let i = 0; i < 4; i++) chunk[4 + i] = typeAscii.charCodeAt(i);
    chunk.set(payload, 8);
    const crc = computeCrc32(chunk.subarray(4, 8 + payload.length));
    dv.setUint32(8 + payload.length, crc, false);
    return chunk;
  };

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makeChunk('IHDR', ihdr);
  const cIdat = makeChunk('IDAT', zlib);
  const cIend = makeChunk('IEND', new Uint8Array(0));

  return new Blob([sig, cIhdr, cIdat, cIend], { type: 'image/png' });
}

/**
 * Encodes an 8-bit RGBA buffer into a compact `image/webp` Blob in browsers
 * (falling back to lossless `image/png` in headless Node/Vitest or non-WebP runtimes).
 */
export async function encodeRgba8ToNeutralBlob(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<Blob> {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const safeRgba =
        rgba.buffer instanceof ArrayBuffer
          ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
          : new Uint8ClampedArray(rgba);
      const imgData = new ImageData(safeRgba, width, height);
      ctx.putImageData(imgData, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(
          (b) => {
            if (b) resolve(b);
            else canvas.toBlob((p) => resolve(p), 'image/png');
          },
          'image/webp',
          0.90
        );
      });
      canvas.width = 0;
      canvas.height = 0;
      if (blob) return blob;
    }
  }
  return encodeUncompressedPngBlob(rgba, width, height);
}

function normalizeToneHint(
  rawHint?: { exposure: number; curve?: Array<[number, number]> | null } | null
): RawToneHint | null {
  if (!rawHint) return null;
  return {
    exposure: Number.isFinite(rawHint.exposure) ? rawHint.exposure : 0,
    curve: Array.isArray(rawHint.curve)
      ? rawHint.curve.map(([x, y]): [number, number] => [Number(x), Number(y)])
      : undefined,
  };
}

function formatRawDecodeError(err: unknown): Error {
  if (err instanceof Error) {
    const kind = (err as { kind?: string }).kind;
    if (kind === 'UnsupportedFormat') {
      return new Error(`Unsupported camera RAW format: ${err.message}`);
    }
    if (kind === 'UnsupportedCompression') {
      return new Error(`Unsupported RAW sensor compression: ${err.message}`);
    }
    if (kind === 'CorruptFile' || kind === 'InvalidMetadata') {
      return new Error(`Corrupted or incomplete RAW file: ${err.message}`);
    }
    if (kind === 'CameraUnsupported') {
      return new Error(`Unsupported camera model in RAW file: ${err.message}`);
    }
    return err;
  }
  return new Error('Failed to decode camera RAW file');
}

/**
 * Stage 1 (`<20 ms` when warm): Zero-sensor-decode metadata & embedded JPEG preview extraction
 * for immediate craft-table layer placement while Stage 2 develops the `Float16` Smart Preview.
 */
export async function extractRawQuickPreview(
  input: RawBinaryInput
): Promise<RawQuickPreviewResult> {
  try {
    const pool = await getRawWorkerPool();
    const workerInput = await normalizeWorkerInput(input);
    const handle = await pool.open(workerInput);

    try {
      const meta = handle.metadata;
      const upright = getOrientedDimensions(meta.width, meta.height, meta.orientation);
      const dims = computeCanonicalRawDimensions(upright.width, upright.height);
      const cameraName = formatCameraName(meta);

      const encoded = (await handle.preview()) ?? (await handle.thumbnail());
      if (!encoded || encoded.byteLength === 0) {
        return {
          previewBlob: null,
          previewOrientation: 1,
          ...dims,
          cameraName,
          format: meta.format,
        };
      }

      if (encoded.mimeType === 'image/jpeg' && encoded.data.byteLength > 0) {
        const bytes = new Uint8Array(encoded.data);
        return {
          previewBlob: new Blob([bytes], { type: 'image/jpeg' }),
          previewOrientation: normalizeExifOrientation(encoded.orientation),
          ...dims,
          cameraName,
          format: meta.format,
        };
      }

      // Non-JPEG embedded preview (e.g. uncompressed RGB8 / YCbCr422): decode in worker to RGBA8
      const rgbaPreview = await handle.preview({ format: 'rgba8' });
      if (rgbaPreview && rgbaPreview.data.byteLength > 0) {
        const oriented = orientRgba8Buffer(
          rgbaPreview.data,
          rgbaPreview.width,
          rgbaPreview.height,
          rgbaPreview.orientation
        );
        const blob = await encodeRgba8ToNeutralBlob(
          oriented.rgba,
          oriented.width,
          oriented.height
        );
        return {
          previewBlob: blob,
          previewOrientation: 1,
          ...dims,
          cameraName,
          format: meta.format,
        };
      }

      return {
        previewBlob: null,
        previewOrientation: 1,
        ...dims,
        cameraName,
        format: meta.format,
      };
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    throw formatRawDecodeError(err);
  }
}

/**
 * Stage 2: Decodes `linear-rgb` `Float16` in the WASM Worker pool (with ProRAW gain table map,
 * DNG opcodes, and clipped highlight reconstruction), applies EXIF upright orientation + linear
 * box area downscale to `maxSmartSide` (`1536px` desktop / `1280px` tablet), and renders `neutralBlob`.
 */
export async function decodeRawLinearSmartPreview(
  input: RawBinaryInput,
  maxSmartSide = getRecommendedSmartPreviewSide()
): Promise<DecodedRawSmartPreview> {
  try {
    const pool = await getRawWorkerPool();
    const workerInput = await normalizeWorkerInput(input);
    const handle = await pool.open(workerInput);

    let frameWidth: number;
    let frameHeight: number;
    let frameOrientation: number;
    let frameData: Uint16Array;
    let frameToneHint: RawToneHint | null;
    let usedPreviewFallback: boolean;
    let meta: RawMetadata;

    try {
      meta = handle.metadata;
      const strategy = planRawDecodeStrategy({
        sensorWidth: meta.width,
        sensorHeight: meta.height,
        layout: meta.layout,
        targetMaxSide: maxSmartSide,
      });

      const frame = await handle.decode({
        output: 'linear-rgb',
        sampleType: 'f16',
        demosaic: strategy.demosaic,
        applyGainTableMap: true,
        highlights: 'reconstruct',
        previewFallback: true,
      });

      frameWidth = frame.width;
      frameHeight = frame.height;
      frameOrientation = frame.orientation;
      frameData = frame.data;
      frameToneHint = normalizeToneHint(frame.toneHint);
      usedPreviewFallback = frame.source === 'preview';
    } finally {
      // Close worker WASM handle immediately before downscaling & encoding on JS side
      await handle.close().catch(() => {});
    }

    const uprightSensor = getOrientedDimensions(meta.width, meta.height, meta.orientation);
    const dims = computeCanonicalRawDimensions(uprightSensor.width, uprightSensor.height);

    const smart = orientAndResizeLinearF16Rgb({
      src: frameData,
      srcWidth: frameWidth,
      srcHeight: frameHeight,
      orientation: frameOrientation,
      maxSide: maxSmartSide,
      forceCopy: true,
    });

    const neutralRgba = renderNeutralLinearRawToRgba8({
      f16Rgb: smart.data,
      width: smart.width,
      height: smart.height,
      toneHint: frameToneHint,
    });
    const neutralBlob = await encodeRgba8ToNeutralBlob(
      neutralRgba,
      smart.width,
      smart.height
    );

    return {
      width: smart.width,
      height: smart.height,
      ...dims,
      f16Rgb: smart.data,
      toneHint: frameToneHint,
      neutralBlob,
      cameraName: formatCameraName(meta),
      format: meta.format,
      usedPreviewFallback,
    };
  } catch (err) {
    throw formatRawDecodeError(err);
  }
}

/**
 * On-demand single-asset 4K (`maxExportSide = 4096`) `Float16` linear RAW decode for final export
 * and 1:1 Artboard Snapshots. Uses ~64 MiB transiently for a 3:2 4K asset and frees immediately after compositing.
 */
export async function decodeRawLinearExportBuffer(
  input: RawBinaryInput,
  maxExportSide = MAX_RAW_CANONICAL_SIDE
): Promise<DecodedRawExportBuffer> {
  try {
    const pool = await getRawWorkerPool();
    const workerInput = await normalizeWorkerInput(input);
    const handle = await pool.open(workerInput);

    let frameWidth: number;
    let frameHeight: number;
    let frameOrientation: number;
    let frameData: Uint16Array;
    let frameToneHint: RawToneHint | null;
    let usedPreviewFallback: boolean;
    let cameraName: string;

    try {
      const meta = handle.metadata;
      cameraName = formatCameraName(meta);
      const strategy = planRawDecodeStrategy({
        sensorWidth: meta.width,
        sensorHeight: meta.height,
        layout: meta.layout,
        targetMaxSide: maxExportSide,
      });

      const frame = await handle.decode({
        output: 'linear-rgb',
        sampleType: 'f16',
        demosaic: strategy.demosaic,
        applyGainTableMap: true,
        highlights: 'reconstruct',
        previewFallback: true,
      });

      frameWidth = frame.width;
      frameHeight = frame.height;
      frameOrientation = frame.orientation;
      frameData = frame.data;
      frameToneHint = normalizeToneHint(frame.toneHint);
      usedPreviewFallback = frame.source === 'preview';
    } finally {
      await handle.close().catch(() => {});
    }

    const oriented = orientAndResizeLinearF16Rgb({
      src: frameData,
      srcWidth: frameWidth,
      srcHeight: frameHeight,
      orientation: frameOrientation,
      maxSide: maxExportSide,
      forceCopy: false,
    });

    return {
      width: oriented.width,
      height: oriented.height,
      f16Rgb: oriented.data,
      toneHint: frameToneHint,
      cameraName,
      usedPreviewFallback,
    };
  } catch (err) {
    throw formatRawDecodeError(err);
  }
}
