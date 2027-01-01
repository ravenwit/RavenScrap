import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { hydrateProjectDocument } from '@core/document/migrations';
import type { ImageAssetMeta, MediaAssetMeta, ProjectDocument } from '@core/document/types';
import {
  getOrientedDimensions,
  normalizeExifOrientation,
  type ExifOrientation,
} from '@core/imaging/float16';
import type { RawToneHint } from '@core/imaging/rawDevelopKernel';
import {
  getRawMimeTypeForFile,
  isRawImageFile,
  isRawMimeType,
} from '@core/media/rawFormats';
import {
  linearRawCache,
  type LinearRawCacheEntry,
  type LinearRawCacheInput,
} from '@engine/media/linearRawCache';
import {
  decodeRawLinearSmartPreview,
  extractRawQuickPreview,
  type DecodedRawSmartPreview,
  type RawQuickPreviewResult,
} from '@engine/media/rawDecoder';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';

export interface StoredRawPreviewRecord {
  hash: string;
  docWidth: number;
  docHeight: number;
  linearWidth: number;
  linearHeight: number;
  f16Buffer: ArrayBuffer;
  toneHint: RawToneHint | null;
  neutralBlob: Blob;
  cameraName?: string;
  savedAt: number;
}

interface StudioDBSchema extends DBSchema {
  projects: {
    key: string;
    value: ProjectDocument;
  };
  assets: {
    key: string; // content hash
    value: {
      hash: string;
      mimeType: string;
      blob: Blob;
      savedAt: number;
    };
  };
  rawPreviews: {
    key: string; // content hash
    value: StoredRawPreviewRecord;
  };
  meta: {
    key: string;
    value: string;
  };
}

const DB_NAME = 'ravenscrap-v1';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<StudioDBSchema>> | null = null;
const relinkedBlobRegistry = new Map<string, Blob>();

export function registerRelinkedBlob(assetId: string, blob: Blob): void {
  relinkedBlobRegistry.set(assetId, blob);
}

export function getRelinkedBlob(assetId: string): Blob | undefined {
  return relinkedBlobRegistry.get(assetId);
}

export function clearRelinkedBlobs(): void {
  relinkedBlobRegistry.clear();
}

function isIndexedDbSupported(): boolean {
  return typeof indexedDB !== 'undefined';
}

function getDb(): Promise<IDBPDatabase<StudioDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<StudioDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('assets')) {
          db.createObjectStore('assets', { keyPath: 'hash' });
        }
        if (!db.objectStoreNames.contains('rawPreviews')) {
          db.createObjectStore('rawPreviews', { keyPath: 'hash' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
}

export function toStandaloneArrayBuffer(f16Rgb: Uint16Array): ArrayBuffer {
  if (
    f16Rgb.buffer instanceof ArrayBuffer &&
    f16Rgb.byteOffset === 0 &&
    f16Rgb.byteLength === f16Rgb.buffer.byteLength
  ) {
    return f16Rgb.buffer;
  }
  const copy = new Uint16Array(f16Rgb.length);
  copy.set(f16Rgb);
  return copy.buffer;
}

/**
 * Computes SHA-256 content hash (with pure-TS fallback when running over non-HTTPS LAN on iPad/tablet).
 */
export async function computeBlobHash(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes)
      .slice(0, 16)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback cyrb53-like hash over sampled bytes
  const bytes = new Uint8Array(buf);
  let h1 = 0xdeadbeef ^ bytes.length;
  let h2 = 0x41c6ce57 ^ bytes.length;
  const stride = Math.max(1, Math.floor(bytes.length / 65536));
  for (let i = 0; i < bytes.length; i += stride) {
    const ch = bytes[i];
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  if (typeof Image === 'undefined') {
    const stub = {
      src: url,
      naturalWidth: 1,
      naturalHeight: 1,
      width: 1,
      height: 1,
    } as unknown as HTMLImageElement;
    return Promise.resolve(stub);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image file'));
    img.src = url;
  });
}

function generateThumbUrl(img: HTMLImageElement): string {
  if (typeof document === 'undefined') return '';
  const maxSide = 96;
  const scale = Math.min(1, maxSide / Math.max(1, img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, w, h);
  const url = c.toDataURL('image/webp', 0.78);
  c.width = 0;
  c.height = 0;
  return url;
}

function applyExifCanvasTransform(
  ctx: CanvasRenderingContext2D,
  rawW: number,
  rawH: number,
  orientation: ExifOrientation
): void {
  switch (orientation) {
    case 1:
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      break;
    case 2:
      ctx.setTransform(-1, 0, 0, 1, rawW, 0);
      break;
    case 3:
      ctx.setTransform(-1, 0, 0, -1, rawW, rawH);
      break;
    case 4:
      ctx.setTransform(1, 0, 0, -1, 0, rawH);
      break;
    case 5:
      ctx.setTransform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.setTransform(0, 1, -1, 0, rawH, 0);
      break;
    case 7:
      ctx.setTransform(0, -1, -1, 0, rawH, rawW);
      break;
    case 8:
      ctx.setTransform(0, -1, 1, 0, 0, rawW);
      break;
  }
}

async function loadOrientedPreviewImage(
  blob: Blob,
  orientation: ExifOrientation,
  docWidth: number,
  docHeight: number
): Promise<{ img: HTMLImageElement; objectUrl: string; previewBlob: Blob }> {
  const orient = normalizeExifOrientation(orientation);
  if (orient === 1 || typeof document === 'undefined') {
    const objectUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';
    const img = await loadHtmlImage(objectUrl);
    return { img, objectUrl, previewBlob: blob };
  }

  // Decode unrotated pixels (`imageOrientation: 'none'`) so internal JPEG EXIF never double-rotates
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob, { imageOrientation: 'none' });
      const rawW = bmp.width;
      const rawH = bmp.height;
      const { width: dstW, height: dstH } = getOrientedDimensions(rawW, rawH, orient);
      const c = document.createElement('canvas');
      c.width = dstW;
      c.height = dstH;
      const ctx = c.getContext('2d');
      if (ctx) {
        applyExifCanvasTransform(ctx, rawW, rawH, orient);
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const rotatedBlob = await new Promise<Blob | null>((res) =>
          c.toBlob((b) => res(b), 'image/webp', 0.88)
        );
        c.width = 0;
        c.height = 0;
        if (rotatedBlob) {
          const objectUrl = URL.createObjectURL(rotatedBlob);
          const img = await loadHtmlImage(objectUrl);
          return { img, objectUrl, previewBlob: rotatedBlob };
        }
      } else {
        bmp.close();
      }
    } catch {
      // Fallback below
    }
  }

  const rawUrl = URL.createObjectURL(blob);
  const rawImg = await loadHtmlImage(rawUrl);
  const alreadyUpright =
    orient >= 5 &&
    (rawImg.naturalWidth >= rawImg.naturalHeight) === (docWidth >= docHeight);
  if (alreadyUpright) {
    return { img: rawImg, objectUrl: rawUrl, previewBlob: blob };
  }

  const rawW = rawImg.naturalWidth;
  const rawH = rawImg.naturalHeight;
  const { width: dstW, height: dstH } = getOrientedDimensions(rawW, rawH, orient);
  const c = document.createElement('canvas');
  c.width = dstW;
  c.height = dstH;
  const ctx = c.getContext('2d');
  if (ctx) {
    applyExifCanvasTransform(ctx, rawW, rawH, orient);
    ctx.drawImage(rawImg, 0, 0);
    const rotatedBlob = await new Promise<Blob | null>((res) =>
      c.toBlob((b) => res(b), 'image/webp', 0.88)
    );
    c.width = 0;
    c.height = 0;
    if (rotatedBlob) {
      URL.revokeObjectURL(rawUrl);
      const objectUrl = URL.createObjectURL(rotatedBlob);
      const img = await loadHtmlImage(objectUrl);
      return { img, objectUrl, previewBlob: rotatedBlob };
    }
  }

  return { img: rawImg, objectUrl: rawUrl, previewBlob: blob };
}

/**
 * Decodes an image Blob, optionally downscaling ultra-large (> 4096px) photos to protect tablet memory.
 */
export async function prepareImportedPhoto(
  file: Blob,
  fileName: string,
  maxAllowedSide = 4096
): Promise<{
  meta: ImageAssetMeta;
  runtime: LoadedAssetRuntime;
  wasDownscaled: boolean;
}> {
  if (isRawImageFile(file, fileName)) {
    const stage2 = await prepareRawStage2SmartPreview({
      file,
      fileName,
    });
    return {
      meta: stage2.meta,
      runtime: stage2.runtime,
      wasDownscaled:
        (stage2.meta.rawOriginalWidth ?? stage2.meta.width) > stage2.meta.width ||
        (stage2.meta.rawOriginalHeight ?? stage2.meta.height) > stage2.meta.height,
    };
  }

  let workingBlob = file;
  let tempUrl = URL.createObjectURL(workingBlob);
  let img: HTMLImageElement;

  try {
    img = await loadHtmlImage(tempUrl);
  } catch (err) {
    URL.revokeObjectURL(tempUrl);
    throw err;
  }

  let wasDownscaled = false;
  if (img.naturalWidth > maxAllowedSide || img.naturalHeight > maxAllowedSide) {
    const ratio = maxAllowedSide / Math.max(img.naturalWidth, img.naturalHeight);
    const dw = Math.max(1, Math.round(img.naturalWidth * ratio));
    const dh = Math.max(1, Math.round(img.naturalHeight * ratio));
    const c = document.createElement('canvas');
    c.width = dw;
    c.height = dh;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, dw, dh);
      const resizedBlob = await new Promise<Blob | null>((res) =>
        c.toBlob((b) => res(b), 'image/webp', 0.92)
      );
      c.width = 0;
      c.height = 0;
      if (resizedBlob) {
        URL.revokeObjectURL(tempUrl);
        workingBlob = resizedBlob;
        tempUrl = URL.createObjectURL(workingBlob);
        img = await loadHtmlImage(tempUrl);
        wasDownscaled = true;
      }
    }
  }

  const hash = await computeBlobHash(workingBlob);
  const assetId = `asset_${hash}`;
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'Photo';

  const meta: ImageAssetMeta = {
    id: assetId,
    name: cleanName,
    kind: 'image',
    mimeType: workingBlob.type || 'image/png',
    width: img.naturalWidth,
    height: img.naturalHeight,
    hash,
    byteSize: workingBlob.size,
    storageMode: 'indexeddb',
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    kind: 'image',
    hash,
    blob: workingBlob,
    objectUrl: tempUrl,
    image: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    thumbUrl: generateThumbUrl(img),
  };

  return { meta, runtime, wasDownscaled };
}

/**
 * Stage 1 (`<20 ms`) RAW import: extracts the zero-copy embedded JPEG preview + canonical upright
 * dimensions so the user can move/scale/rip the craft layer immediately while Stage 2 runs in a Worker.
 */
export async function prepareRawStage1Import(
  file: Blob,
  fileName: string
): Promise<
  | {
      hasQuickPreview: true;
      hash: string;
      meta: ImageAssetMeta;
      runtime: LoadedAssetRuntime;
      quick: RawQuickPreviewResult;
    }
  | {
      hasQuickPreview: false;
      hash: string;
      quick: RawQuickPreviewResult;
    }
> {
  const [hash, quick] = await Promise.all([
    computeBlobHash(file),
    extractRawQuickPreview(file),
  ]);

  if (!quick.previewBlob) {
    return {
      hasQuickPreview: false,
      hash,
      quick,
    };
  }

  const assetId = `asset_${hash}`;
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'RAW Photo';
  const rawMime = getRawMimeTypeForFile(fileName, file.type);

  const { img, objectUrl, previewBlob } = await loadOrientedPreviewImage(
    quick.previewBlob,
    quick.previewOrientation,
    quick.docWidth,
    quick.docHeight
  );

  const meta: ImageAssetMeta = {
    id: assetId,
    name: cleanName,
    kind: 'image',
    mimeType: rawMime,
    width: quick.docWidth,
    height: quick.docHeight,
    hash,
    byteSize: file.size,
    storageMode: 'indexeddb',
    isRaw: true,
    rawCameraName: quick.cameraName || undefined,
    rawOriginalWidth: quick.originalWidth,
    rawOriginalHeight: quick.originalHeight,
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    kind: 'image',
    hash,
    isRaw: true,
    isRawDeveloping: true,
    rawVersion: 0,
    rawSourceBlob: file,
    rawCameraName: quick.cameraName || undefined,
    blob: previewBlob,
    objectUrl,
    image: img,
    width: quick.docWidth,
    height: quick.docHeight,
    thumbUrl: generateThumbUrl(img),
  };

  return {
    hasQuickPreview: true,
    hash,
    meta,
    runtime,
    quick,
  };
}

/**
 * Stage 2 RAW import: decodes `Float16` scene-linear Smart Preview in the background WASM Worker,
 * populates `linearRawCache` (`<= 48 MiB` LRU), and persists Hybrid A + C in IndexedDB (`assets` + `rawPreviews`).
 */
export async function prepareRawStage2SmartPreview(params: {
  file: Blob;
  fileName: string;
  hash?: string;
  maxSmartSide?: number;
  persistToIdb?: boolean;
}): Promise<{
  hash: string;
  meta: ImageAssetMeta;
  runtime: LoadedAssetRuntime;
  decoded: DecodedRawSmartPreview;
  storageMode: 'indexeddb' | 'external-relink';
}> {
  const { file, fileName, maxSmartSide, persistToIdb = true } = params;
  const [hash, decoded] = await Promise.all([
    params.hash ? Promise.resolve(params.hash) : computeBlobHash(file),
    decodeRawLinearSmartPreview(file, maxSmartSide),
  ]);

  const assetId = `asset_${hash}`;
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'RAW Photo';
  const rawMime = getRawMimeTypeForFile(fileName, file.type);

  linearRawCache.put(hash, {
    width: decoded.width,
    height: decoded.height,
    f16Rgb: decoded.f16Rgb,
    toneHint: decoded.toneHint,
    cameraName: decoded.cameraName || undefined,
  });

  let storageMode: 'indexeddb' | 'external-relink' = 'indexeddb';
  if (persistToIdb && isIndexedDbSupported()) {
    storageMode = await persistRawAssetHybrid({
      hash,
      mimeType: rawMime,
      rawBlob: file,
      preview: {
        hash,
        docWidth: decoded.docWidth,
        docHeight: decoded.docHeight,
        linearWidth: decoded.width,
        linearHeight: decoded.height,
        f16Buffer: toStandaloneArrayBuffer(decoded.f16Rgb),
        toneHint: decoded.toneHint,
        neutralBlob: decoded.neutralBlob,
        cameraName: decoded.cameraName || undefined,
      },
    });
  }

  const objectUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(decoded.neutralBlob)
      : '';
  const img = await loadHtmlImage(objectUrl);

  const meta: ImageAssetMeta = {
    id: assetId,
    name: cleanName,
    kind: 'image',
    mimeType: rawMime,
    width: decoded.docWidth,
    height: decoded.docHeight,
    hash,
    byteSize: file.size,
    storageMode,
    isRaw: true,
    rawCameraName: decoded.cameraName || undefined,
    rawOriginalWidth: decoded.originalWidth,
    rawOriginalHeight: decoded.originalHeight,
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    kind: 'image',
    hash,
    isRaw: true,
    isRawDeveloping: false,
    rawVersion: 1,
    rawSourceBlob: file,
    rawCameraName: decoded.cameraName || undefined,
    blob: decoded.neutralBlob,
    objectUrl,
    image: img,
    width: decoded.docWidth,
    height: decoded.docHeight,
    thumbUrl: generateThumbUrl(img),
  };

  return {
    hash,
    meta,
    runtime,
    decoded,
    storageMode,
  };
}

export async function hydrateRuntimeFromRawSmartPreview(
  meta: MediaAssetMeta,
  preview: Omit<StoredRawPreviewRecord, 'savedAt'> & { rawSourceBlob?: Blob },
  options?: { persistPreviewToIdb?: boolean }
): Promise<LoadedAssetRuntime> {
  const f16Rgb = new Uint16Array(preview.f16Buffer);
  linearRawCache.put(meta.hash, {
    width: preview.linearWidth,
    height: preview.linearHeight,
    f16Rgb,
    toneHint: preview.toneHint,
    cameraName: preview.cameraName ?? meta.rawCameraName,
  });

  if (options?.persistPreviewToIdb && isIndexedDbSupported()) {
    try {
      await persistRawPreviewRecord(preview);
    } catch {
      // Non-fatal if browser quota reached
    }
  }

  const objectUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(preview.neutralBlob)
      : '';
  const img = await loadHtmlImage(objectUrl);

  return {
    id: meta.id,
    kind: 'image',
    hash: meta.hash,
    isRaw: true,
    isRawDeveloping: false,
    rawVersion: 1,
    rawSourceBlob: preview.rawSourceBlob,
    rawCameraName: preview.cameraName ?? meta.rawCameraName,
    blob: preview.neutralBlob,
    objectUrl,
    image: img,
    width: meta.width || preview.docWidth,
    height: meta.height || preview.docHeight,
    thumbUrl: generateThumbUrl(img),
  };
}

export async function hydrateRuntimeAssetFromBlob(
  meta: MediaAssetMeta,
  blob: Blob
): Promise<LoadedAssetRuntime> {
  const kind =
    meta.kind ??
    (meta.isMaskAsset
      ? 'mask'
      : meta.mimeType?.startsWith('video/')
        ? 'video'
        : meta.mimeType?.startsWith('audio/')
          ? 'audio'
          : 'image');

  if (kind === 'video') {
    const { hydrateVideoRuntimeFromBlob } = await import('@engine/media/videoDecoderRuntime');
    return hydrateVideoRuntimeFromBlob(meta, blob);
  }
  if (kind === 'audio') {
    const { hydrateAudioRuntimeFromBlob } = await import('@engine/media/audioEngine');
    return hydrateAudioRuntimeFromBlob(meta, blob);
  }

  if (meta.isRaw || isRawMimeType(meta.mimeType) || isRawImageFile(blob, meta.name)) {
    const existingPreview = meta.hash ? await getStoredRawPreviewRecord(meta.hash) : undefined;
    if (existingPreview) {
      return hydrateRuntimeFromRawSmartPreview(meta, {
        ...existingPreview,
        rawSourceBlob: blob,
      });
    }
    const decoded = await decodeRawLinearSmartPreview(blob);
    const previewRecord: Omit<StoredRawPreviewRecord, 'savedAt'> = {
      hash: meta.hash,
      docWidth: meta.width || decoded.docWidth,
      docHeight: meta.height || decoded.docHeight,
      linearWidth: decoded.width,
      linearHeight: decoded.height,
      f16Buffer: toStandaloneArrayBuffer(decoded.f16Rgb),
      toneHint: decoded.toneHint,
      neutralBlob: decoded.neutralBlob,
      cameraName: decoded.cameraName || meta.rawCameraName,
    };
    return hydrateRuntimeFromRawSmartPreview(
      meta,
      { ...previewRecord, rawSourceBlob: blob },
      { persistPreviewToIdb: true }
    );
  }

  const objectUrl = URL.createObjectURL(blob);
  const img = await loadHtmlImage(objectUrl);
  return {
    id: meta.id,
    kind,
    hash: meta.hash,
    blob,
    objectUrl,
    image: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    thumbUrl: generateThumbUrl(img),
  };
}

export async function persistAssetBlob(hash: string, mimeType: string, blob: Blob): Promise<void> {
  if (!isIndexedDbSupported()) return;
  const db = await getDb();
  await db.put('assets', {
    hash,
    mimeType,
    blob,
    savedAt: Date.now(),
  });
}

export async function persistRawPreviewRecord(
  record: Omit<StoredRawPreviewRecord, 'savedAt'> & { savedAt?: number }
): Promise<void> {
  if (!isIndexedDbSupported()) return;
  const db = await getDb();
  await db.put('rawPreviews', {
    ...record,
    savedAt: record.savedAt ?? Date.now(),
  });
}

/**
 * Hybrid A + C storage:
 * 1. Always stores the compact `6-9 MiB` `Float16` Smart Preview in `rawPreviews` (for ~5ms reopen & waking).
 * 2. Stores the cold original RAW file in `assets` (`0 B` RAM) for relink-free 4K export,
 *    gracefully falling back to `'external-relink'` + Smart Preview if browser disk quota is tight.
 */
export async function persistRawAssetHybrid(params: {
  hash: string;
  mimeType: string;
  rawBlob: Blob;
  preview: Omit<StoredRawPreviewRecord, 'savedAt'>;
}): Promise<'indexeddb' | 'external-relink'> {
  if (!isIndexedDbSupported()) return 'indexeddb';
  try {
    await persistRawPreviewRecord(params.preview);
  } catch {
    // Ignore preview persistence failure on ultra-low quota
  }

  try {
    await persistAssetBlob(params.hash, params.mimeType, params.rawBlob);
    return 'indexeddb';
  } catch {
    return 'external-relink';
  }
}

export async function getStoredRawPreviewRecord(
  hash: string
): Promise<StoredRawPreviewRecord | undefined> {
  if (!hash || !isIndexedDbSupported()) return undefined;
  try {
    const db = await getDb();
    return await db.get('rawPreviews', hash);
  } catch {
    return undefined;
  }
}

export async function loadLinearRawSmartPreviewFromDb(
  hash: string
): Promise<LinearRawCacheInput | null> {
  const rec = await getStoredRawPreviewRecord(hash);
  if (!rec || !rec.f16Buffer || rec.linearWidth <= 0 || rec.linearHeight <= 0) {
    return null;
  }
  return {
    width: rec.linearWidth,
    height: rec.linearHeight,
    f16Rgb: new Uint16Array(rec.f16Buffer),
    toneHint: rec.toneHint ?? null,
    cameraName: rec.cameraName,
  };
}

export async function ensureRawAssetLinearLoaded(
  hash?: string | null
): Promise<LinearRawCacheEntry | null> {
  if (!hash) return null;
  return linearRawCache.ensureLoaded(hash, () => loadLinearRawSmartPreviewFromDb(hash));
}

/**
 * Resolves the original full-fidelity asset Blob (important for RAW assets where `runtime.blob`
 * holds the lightweight `neutralBlob` after project reopen while the cold RAW file lives in IndexedDB `assets`).
 */
export async function getStoredOrRuntimeOriginalBlob(
  assetId: string,
  meta?: MediaAssetMeta,
  runtime?: LoadedAssetRuntime
): Promise<Blob | undefined> {
  const relinked = relinkedBlobRegistry.get(assetId);
  if (relinked) return relinked;
  if (runtime?.rawSourceBlob) return runtime.rawSourceBlob;

  const hash = meta?.hash ?? runtime?.hash;
  if (hash && isIndexedDbSupported()) {
    try {
      const db = await getDb();
      const stored = await db.get('assets', hash);
      if (stored?.blob) return stored.blob;
    } catch {
      // Fallback below
    }
  }

  if (meta?.isRaw || runtime?.isRaw) {
    // Do not masquerade the 8-bit neutralBlob as an original RAW file when cold RAW is offline
    return undefined;
  }
  return runtime?.blob;
}

export async function saveActiveProjectToDb(doc: ProjectDocument): Promise<void> {
  if (!isIndexedDbSupported()) return;
  const db = await getDb();
  const tx = db.transaction(['projects', 'meta'], 'readwrite');
  await tx.objectStore('projects').put(doc);
  await tx.objectStore('meta').put(doc.id, 'lastActiveProjectId');
  await tx.done;
}

export interface StorageQuotaInfo {
  usageBytes: number;
  quotaBytes: number;
  storedAssetCount: number;
  storedAssetBytes: number;
}

export async function getStorageQuotaEstimate(): Promise<StorageQuotaInfo> {
  let usageBytes = 0;
  let quotaBytes = 0;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage ?? 0;
      quotaBytes = est.quota ?? 0;
    } catch {
      // Ignore unavailable estimate
    }
  }

  let storedAssetCount = 0;
  let storedAssetBytes = 0;
  if (isIndexedDbSupported()) {
    try {
      const db = await getDb();
      const seenHashes = new Set<string>();
      const allAssets = await db.getAll('assets');
      for (const item of allAssets) {
        seenHashes.add(item.hash);
        storedAssetBytes += item.blob?.size ?? 0;
      }
      const allPreviews = await db.getAll('rawPreviews');
      for (const prev of allPreviews) {
        seenHashes.add(prev.hash);
        storedAssetBytes +=
          (prev.f16Buffer?.byteLength ?? 0) + (prev.neutralBlob?.size ?? 0);
      }
      storedAssetCount = seenHashes.size;
    } catch {
      // Ignore IDB inspection error
    }
  }

  return {
    usageBytes: Math.max(usageBytes, storedAssetBytes),
    quotaBytes,
    storedAssetCount,
    storedAssetBytes,
  };
}

/**
 * Sweeps unreferenced media blobs and `Float16` RAW Smart Previews from IndexedDB
 * (`assets` + `rawPreviews` stores) to reclaim browser storage quota.
 */
export async function cleanUnusedMedia(
  referencedHashes: Set<string>
): Promise<{ deletedCount: number; freedBytes: number }> {
  if (!isIndexedDbSupported()) return { deletedCount: 0, freedBytes: 0 };
  const db = await getDb();
  const tx = db.transaction(['assets', 'rawPreviews'], 'readwrite');
  const assetStore = tx.objectStore('assets');
  const previewStore = tx.objectStore('rawPreviews');

  const allAssets = await assetStore.getAll();
  const allPreviews = await previewStore.getAll();
  const deletedHashes = new Set<string>();
  let freedBytes = 0;

  for (const item of allAssets) {
    if (!referencedHashes.has(item.hash)) {
      freedBytes += item.blob?.size ?? 0;
      deletedHashes.add(item.hash);
      await assetStore.delete(item.hash);
    }
  }

  for (const prev of allPreviews) {
    if (!referencedHashes.has(prev.hash)) {
      freedBytes +=
        (prev.f16Buffer?.byteLength ?? 0) + (prev.neutralBlob?.size ?? 0);
      deletedHashes.add(prev.hash);
      linearRawCache.delete(prev.hash);
      await previewStore.delete(prev.hash);
    }
  }

  await tx.done;
  return { deletedCount: deletedHashes.size, freedBytes };
}

export async function loadLastActiveProjectFromDb(): Promise<{
  document: ProjectDocument;
  runtimes: Map<string, LoadedAssetRuntime>;
  missingAssetIds: string[];
} | null> {
  if (!isIndexedDbSupported()) return null;
  const db = await getDb();
  const lastId = await db.get('meta', 'lastActiveProjectId');
  if (!lastId) return null;
  const rawDoc = await db.get('projects', lastId);
  if (!rawDoc) return null;

  const doc = hydrateProjectDocument(rawDoc);
  const runtimes = new Map<string, LoadedAssetRuntime>();
  const missingAssetIds: string[] = [];

  for (const [assetId, meta] of Object.entries(doc.assets)) {
    const isRawAsset = Boolean(meta.isRaw || isRawMimeType(meta.mimeType));

    // Fast path (~5 ms): Re-hydrate RAW assets directly from `rawPreviews` without reading the 40 MB RAW blob or loading `.wasm`!
    if (isRawAsset && meta.hash) {
      const previewRec = await db.get('rawPreviews', meta.hash);
      if (previewRec) {
        try {
          const relinked = relinkedBlobRegistry.get(assetId);
          const hasColdRawKey =
            Boolean(relinked) || (await db.getKey('assets', meta.hash)) !== undefined;
          const runtime = await hydrateRuntimeFromRawSmartPreview(meta, {
            ...previewRec,
            rawSourceBlob: relinked,
          });
          runtimes.set(assetId, runtime);
          if (!hasColdRawKey) {
            missingAssetIds.push(assetId);
          }
          continue;
        } catch {
          // Fall back to full RAW blob decode below if preview record was unreadable
        }
      }
    }

    const relinked = relinkedBlobRegistry.get(assetId);
    const stored = relinked ? { blob: relinked } : await db.get('assets', meta.hash);
    if (!stored) {
      missingAssetIds.push(assetId);
      continue;
    }
    try {
      const runtime = await hydrateRuntimeAssetFromBlob(meta, stored.blob);
      runtimes.set(assetId, runtime);
    } catch {
      missingAssetIds.push(assetId);
    }
  }

  return { document: doc, runtimes, missingAssetIds };
}
