import JSZip from 'jszip';
import { hydrateProjectDocument } from '@core/document/migrations';
import type { MediaAssetMeta, ProjectDocument } from '@core/document/types';
import {
  renderNeutralLinearRawToRgba8,
  type RawToneHint,
} from '@core/imaging/rawDevelopKernel';
import {
  getRawExtensionFromMimeOrName,
  isRawMimeType,
} from '@core/media/rawFormats';
import type { ExporterPlugin } from '@core/registries/registry';
import { linearRawCache } from '@engine/media/linearRawCache';
import { encodeRgba8ToNeutralBlob } from '@engine/media/rawDecoder';
import {
  getStoredRawPreviewRecord,
  toStandaloneArrayBuffer,
} from '@engine/storage/indexedDbStore';

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Failed to encode image as ${mimeType}`));
      },
      mimeType,
      quality
    );
  });
}

export const pngExporter: ExporterPlugin = {
  id: 'png',
  name: 'PNG Image (Lossless + Alpha)',
  extension: 'png',
  mimeType: 'image/png',
  isImageExport: true,
  supportsQuality: false,
  async exportFile(context, options) {
    const canvas = await context.renderFullCanvas(options.maxDimension, true);
    try {
      return await canvasToBlobAsync(canvas, 'image/png');
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  },
};

export const jpgExporter: ExporterPlugin = {
  id: 'jpg',
  name: 'JPEG Image (Compact Photo)',
  extension: 'jpg',
  mimeType: 'image/jpeg',
  isImageExport: true,
  supportsQuality: true,
  async exportFile(context, options) {
    const canvas = await context.renderFullCanvas(options.maxDimension, false);
    try {
      return await canvasToBlobAsync(canvas, 'image/jpeg', options.quality);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  },
};

export const webpExporter: ExporterPlugin = {
  id: 'webp',
  name: 'WebP Image (High-Res + Alpha)',
  extension: 'webp',
  mimeType: 'image/webp',
  isImageExport: true,
  supportsQuality: true,
  async exportFile(context, options) {
    const canvas = await context.renderFullCanvas(options.maxDimension, true);
    try {
      return await canvasToBlobAsync(canvas, 'image/webp', options.quality);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  },
};

export function mimeToExt(mime: string, assetName?: string): string {
  const rawExt = getRawExtensionFromMimeOrName(mime, assetName);
  if (rawExt) return rawExt;

  const m = (mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('avif')) return 'avif';
  if (m.includes('tiff') || m.includes('tif')) return 'tif';
  if (m.includes('mp4') || m.includes('m4v')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime') || m.includes('mov')) return 'mov';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('mp4a') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('flac')) return 'flac';
  if (m.includes('wav')) return 'wav';
  return 'jpg';
}

function isHeavyVideoOrAudio(mime: string, kind?: string): boolean {
  if (kind === 'video' || kind === 'audio') return true;
  const m = (mime || '').toLowerCase();
  return m.startsWith('video/') || m.startsWith('audio/');
}

function isRawAssetMeta(meta: MediaAssetMeta): boolean {
  return Boolean(
    meta.isRaw ||
      isRawMimeType(meta.mimeType) ||
      getRawExtensionFromMimeOrName(meta.mimeType, meta.name)
  );
}

export type ArchiveBundleMode = 'full' | 'lightweight-relink';

export interface ArchivedRawSmartPreview {
  hash: string;
  docWidth: number;
  docHeight: number;
  linearWidth: number;
  linearHeight: number;
  f16Buffer: ArrayBuffer;
  toneHint: RawToneHint | null;
  neutralBlob: Blob;
  cameraName?: string;
}

interface ManifestRawPreviewEntry {
  hash: string;
  docWidth: number;
  docHeight: number;
  linearWidth: number;
  linearHeight: number;
  toneHint: RawToneHint | null;
  cameraName?: string;
  f16Path: string;
  neutralPath: string;
  neutralMimeType: string;
}

async function resolveDefaultRawSmartPreview(
  meta: MediaAssetMeta
): Promise<ArchivedRawSmartPreview | undefined> {
  if (!meta.hash) return undefined;

  const stored = await getStoredRawPreviewRecord(meta.hash);
  if (stored) {
    return {
      hash: stored.hash,
      docWidth: stored.docWidth,
      docHeight: stored.docHeight,
      linearWidth: stored.linearWidth,
      linearHeight: stored.linearHeight,
      f16Buffer: stored.f16Buffer,
      toneHint: stored.toneHint,
      neutralBlob: stored.neutralBlob,
      cameraName: stored.cameraName,
    };
  }

  const cached = linearRawCache.getIfLoaded(meta.hash);
  if (cached) {
    const neutralRgba = renderNeutralLinearRawToRgba8({
      f16Rgb: cached.f16Rgb,
      width: cached.width,
      height: cached.height,
      toneHint: cached.toneHint,
    });
    const neutralBlob = await encodeRgba8ToNeutralBlob(
      neutralRgba,
      cached.width,
      cached.height
    );
    return {
      hash: meta.hash,
      docWidth: meta.width || cached.width,
      docHeight: meta.height || cached.height,
      linearWidth: cached.width,
      linearHeight: cached.height,
      f16Buffer: toStandaloneArrayBuffer(cached.f16Rgb),
      toneHint: cached.toneHint,
      neutralBlob,
      cameraName: cached.cameraName ?? meta.rawCameraName,
    };
  }

  return undefined;
}

export async function createProjectZipArchive(
  document: ProjectDocument,
  getAssetBlob: (assetId: string) => Promise<Blob | undefined>,
  options?: {
    bundleMode?: ArchiveBundleMode;
    getRawPreview?: (
      assetId: string,
      meta: MediaAssetMeta
    ) => Promise<ArchivedRawSmartPreview | undefined>;
  }
): Promise<Blob> {
  const bundleMode: ArchiveBundleMode = options?.bundleMode ?? 'full';
  const zip = new JSZip();
  const assetFileMap: Record<string, string> = {};
  const rawPreviewMap: Record<string, ManifestRawPreviewEntry> = {};
  const assetsFolder = zip.folder('assets');
  const rawPreviewsFolder = zip.folder('raw-previews');

  const archivedAssets: ProjectDocument['assets'] = {};

  const bundleSmartPreviewForAsset = async (
    assetId: string,
    meta: MediaAssetMeta
  ): Promise<boolean> => {
    if (!rawPreviewsFolder) return false;
    const preview = options?.getRawPreview
      ? await options.getRawPreview(assetId, meta)
      : await resolveDefaultRawSmartPreview(meta);
    if (!preview) return false;

    const key = meta.hash || assetId;
    const f16Filename = `${key}.f16`;
    const neutralMime = preview.neutralBlob.type || 'image/webp';
    const neutralFilename = `${key}.neutral.${mimeToExt(neutralMime)}`;

    rawPreviewsFolder.file(f16Filename, preview.f16Buffer, {
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    rawPreviewsFolder.file(neutralFilename, await preview.neutralBlob.arrayBuffer(), {
      compression: 'STORE',
    });

    rawPreviewMap[assetId] = {
      hash: preview.hash || meta.hash,
      docWidth: preview.docWidth || meta.width,
      docHeight: preview.docHeight || meta.height,
      linearWidth: preview.linearWidth,
      linearHeight: preview.linearHeight,
      toneHint: preview.toneHint ?? null,
      cameraName: preview.cameraName ?? meta.rawCameraName,
      f16Path: `raw-previews/${f16Filename}`,
      neutralPath: `raw-previews/${neutralFilename}`,
      neutralMimeType: neutralMime,
    };
    return true;
  };

  for (const [assetId, meta] of Object.entries(document.assets)) {
    const isAvMedia = isHeavyVideoOrAudio(meta.mimeType, meta.kind);
    const isRaw = isRawAssetMeta(meta);

    if (bundleMode === 'lightweight-relink' && isAvMedia) {
      archivedAssets[assetId] = {
        ...meta,
        storageMode: 'external-relink',
      };
      continue;
    }

    if (bundleMode === 'lightweight-relink' && isRaw) {
      // Option C Lightweight Archive: omit the 30-80 MB original RAW file, bundle compact Float16 Smart Preview!
      archivedAssets[assetId] = {
        ...meta,
        isRaw: true,
        storageMode: 'external-relink',
      };
      await bundleSmartPreviewForAsset(assetId, meta);
      continue;
    }

    const blob = await getAssetBlob(assetId);
    if (!blob || !assetsFolder) {
      if (isRaw) {
        // Cold RAW was already external/offline — preserve Smart Preview in archive so recipients can edit immediately
        archivedAssets[assetId] = {
          ...meta,
          isRaw: true,
          storageMode: 'external-relink',
        };
        await bundleSmartPreviewForAsset(assetId, meta);
      } else {
        archivedAssets[assetId] = { ...meta };
      }
      continue;
    }

    archivedAssets[assetId] = { ...meta };
    const filename = `${meta.hash || assetId}.${mimeToExt(meta.mimeType, meta.name)}`;
    assetFileMap[assetId] = `assets/${filename}`;
    const arrayBuf = await blob.arrayBuffer();
    const storeUncompressed = isAvMedia || isRaw;
    assetsFolder.file(filename, arrayBuf, {
      compression: storeUncompressed ? 'STORE' : 'DEFLATE',
      compressionOptions: storeUncompressed ? undefined : { level: 6 },
    });
  }

  const archivedDocument: ProjectDocument = {
    ...document,
    assets: archivedAssets,
  };

  const manifest = {
    format: 'ravenscrap-archive',
    archiveVersion: 2,
    bundleMode,
    exportedAt: Date.now(),
    assetFiles: assetFileMap,
    rawPreviews: Object.keys(rawPreviewMap).length > 0 ? rawPreviewMap : undefined,
    document: archivedDocument,
  };

  zip.file('project.json', JSON.stringify(manifest, null, 2), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  // Top-level STORE ensures per-file STORE entries stay uncompressed without re-deflating large video/audio/RAW
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export async function parseProjectZipArchive(zipBlob: Blob | ArrayBuffer): Promise<{
  document: ProjectDocument;
  assetBlobs: Map<string, Blob>;
  rawPreviews: Map<string, ArchivedRawSmartPreview>;
  missingAssetIds: string[];
  bundleMode: ArchiveBundleMode;
}> {
  const zip = await JSZip.loadAsync(zipBlob);
  const projectFile = zip.file('project.json');
  if (!projectFile) {
    throw new Error('Invalid RavenScrap archive: missing project.json');
  }

  const rawJson = await projectFile.async('string');
  const parsed = JSON.parse(rawJson) as {
    bundleMode?: ArchiveBundleMode;
    document?: ProjectDocument;
    assetFiles?: Record<string, string>;
    rawPreviews?: Record<string, ManifestRawPreviewEntry>;
  };

  if (
    !parsed.document ||
    (parsed.document.schemaVersion !== 1 && parsed.document.schemaVersion !== 2)
  ) {
    throw new Error('Unsupported or corrupted project document schema');
  }

  const hydratedDoc = hydrateProjectDocument(parsed.document);
  const assetBlobs = new Map<string, Blob>();
  const rawPreviews = new Map<string, ArchivedRawSmartPreview>();
  const assetFiles = parsed.assetFiles ?? {};
  const manifestPreviews = parsed.rawPreviews ?? {};
  const missingAssetIds: string[] = [];

  for (const [assetId, previewEntry] of Object.entries(manifestPreviews)) {
    const f16ZipFile = previewEntry.f16Path ? zip.file(previewEntry.f16Path) : null;
    const neutralZipFile = previewEntry.neutralPath
      ? zip.file(previewEntry.neutralPath)
      : null;
    if (!f16ZipFile || !neutralZipFile) continue;

    const [f16Buffer, neutralBuf] = await Promise.all([
      f16ZipFile.async('arraybuffer'),
      neutralZipFile.async('arraybuffer'),
    ]);
    rawPreviews.set(assetId, {
      hash: previewEntry.hash,
      docWidth: previewEntry.docWidth,
      docHeight: previewEntry.docHeight,
      linearWidth: previewEntry.linearWidth,
      linearHeight: previewEntry.linearHeight,
      f16Buffer,
      toneHint: previewEntry.toneHint ?? null,
      neutralBlob: new Blob([neutralBuf], {
        type: previewEntry.neutralMimeType || 'image/webp',
      }),
      cameraName: previewEntry.cameraName,
    });
  }

  for (const [assetId, meta] of Object.entries(hydratedDoc.assets)) {
    const zipPath = assetFiles[assetId];
    const entry = zipPath ? zip.file(zipPath) : null;
    if (!entry) {
      missingAssetIds.push(assetId);
      continue;
    }
    const buf = await entry.async('arraybuffer');
    const mime = meta.mimeType ?? 'image/png';
    assetBlobs.set(assetId, new Blob([buf], { type: mime }));
  }

  return {
    document: hydratedDoc,
    assetBlobs,
    rawPreviews,
    missingAssetIds,
    bundleMode: parsed.bundleMode ?? 'full',
  };
}

export const projectZipExporter: ExporterPlugin = {
  id: 'project-zip',
  name: 'Editable RavenScrap Archive (.ravenscrap.zip)',
  extension: 'ravenscrap.zip',
  mimeType: 'application/zip',
  isImageExport: false,
  supportsQuality: false,
  async exportFile(context) {
    return createProjectZipArchive(context.document, context.getAssetBlob);
  },
};
