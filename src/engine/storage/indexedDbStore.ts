import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ImageAssetMeta, ProjectDocument } from '@core/document/types';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';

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
  meta: {
    key: string;
    value: string;
  };
}

const DB_NAME = 'ravenscrap-v1';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<StudioDBSchema>> | null = null;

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
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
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
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image file'));
    img.src = url;
  });
}

function generateThumbUrl(img: HTMLImageElement): string {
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
    mimeType: workingBlob.type || 'image/png',
    width: img.naturalWidth,
    height: img.naturalHeight,
    hash,
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    blob: workingBlob,
    objectUrl: tempUrl,
    image: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    thumbUrl: generateThumbUrl(img),
  };

  return { meta, runtime, wasDownscaled };
}

export async function hydrateRuntimeAssetFromBlob(
  meta: ImageAssetMeta,
  blob: Blob
): Promise<LoadedAssetRuntime> {
  const objectUrl = URL.createObjectURL(blob);
  const img = await loadHtmlImage(objectUrl);
  return {
    id: meta.id,
    blob,
    objectUrl,
    image: img,
    width: img.naturalWidth,
    height: img.naturalHeight,
    thumbUrl: generateThumbUrl(img),
  };
}

export async function persistAssetBlob(hash: string, mimeType: string, blob: Blob): Promise<void> {
  const db = await getDb();
  await db.put('assets', {
    hash,
    mimeType,
    blob,
    savedAt: Date.now(),
  });
}

export async function saveActiveProjectToDb(doc: ProjectDocument): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['projects', 'meta'], 'readwrite');
  await tx.objectStore('projects').put(doc);
  await tx.objectStore('meta').put(doc.id, 'lastActiveProjectId');
  await tx.done;
}

export async function loadLastActiveProjectFromDb(): Promise<{
  document: ProjectDocument;
  runtimes: Map<string, LoadedAssetRuntime>;
} | null> {
  const db = await getDb();
  const lastId = await db.get('meta', 'lastActiveProjectId');
  if (!lastId) return null;
  const doc = await db.get('projects', lastId);
  if (!doc) return null;

  const runtimes = new Map<string, LoadedAssetRuntime>();
  for (const [assetId, meta] of Object.entries(doc.assets)) {
    const stored = await db.get('assets', meta.hash);
    if (!stored) continue;
    try {
      const runtime = await hydrateRuntimeAssetFromBlob(meta, stored.blob);
      runtimes.set(assetId, runtime);
    } catch {
      // Skip corrupted cached asset without crashing workspace load
    }
  }

  return { document: doc, runtimes };
}
