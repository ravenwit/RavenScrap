import JSZip from 'jszip';
import { hydrateProjectDocument } from '@core/document/migrations';
import type { ProjectDocument } from '@core/document/types';
import type { ExporterPlugin } from '@core/registries/registry';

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

function mimeToExt(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4') || m.includes('m4v')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime') || m.includes('mov')) return 'mov';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('mp4a') || m.includes('m4a') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  return 'jpg';
}

function isMediaBlobStoreOnly(mime: string, kind?: string): boolean {
  if (kind === 'video' || kind === 'audio') return true;
  const m = (mime || '').toLowerCase();
  return m.startsWith('video/') || m.startsWith('audio/');
}

export type ArchiveBundleMode = 'full' | 'lightweight-relink';

export async function createProjectZipArchive(
  document: ProjectDocument,
  getAssetBlob: (assetId: string) => Promise<Blob | undefined>,
  options?: {
    bundleMode?: ArchiveBundleMode;
  }
): Promise<Blob> {
  const bundleMode: ArchiveBundleMode = options?.bundleMode ?? 'full';
  const zip = new JSZip();
  const assetFileMap: Record<string, string> = {};
  const assetsFolder = zip.folder('assets');

  const archivedAssets: ProjectDocument['assets'] = {};

  for (const [assetId, meta] of Object.entries(document.assets)) {
    const isHeavyMedia = isMediaBlobStoreOnly(meta.mimeType, meta.kind);

    if (bundleMode === 'lightweight-relink' && isHeavyMedia) {
      archivedAssets[assetId] = {
        ...meta,
        storageMode: 'external-relink',
      };
      continue;
    }

    archivedAssets[assetId] = { ...meta };
    const blob = await getAssetBlob(assetId);
    if (!blob || !assetsFolder) continue;

    const filename = `${meta.hash || assetId}.${mimeToExt(meta.mimeType)}`;
    assetFileMap[assetId] = `assets/${filename}`;
    const arrayBuf = await blob.arrayBuffer();
    assetsFolder.file(filename, arrayBuf, {
      compression: isHeavyMedia ? 'STORE' : 'DEFLATE',
      compressionOptions: isHeavyMedia ? undefined : { level: 6 },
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
    document: archivedDocument,
  };

  zip.file('project.json', JSON.stringify(manifest, null, 2), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  // Top-level STORE ensures per-file STORE entries stay uncompressed without re-deflating large video/audio
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export async function parseProjectZipArchive(zipBlob: Blob | ArrayBuffer): Promise<{
  document: ProjectDocument;
  assetBlobs: Map<string, Blob>;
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
  };

  if (
    !parsed.document ||
    (parsed.document.schemaVersion !== 1 && parsed.document.schemaVersion !== 2)
  ) {
    throw new Error('Unsupported or corrupted project document schema');
  }

  const hydratedDoc = hydrateProjectDocument(parsed.document);
  const assetBlobs = new Map<string, Blob>();
  const assetFiles = parsed.assetFiles ?? {};
  const missingAssetIds: string[] = [];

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
