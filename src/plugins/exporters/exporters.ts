import JSZip from 'jszip';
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
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  return 'jpg';
}

export async function createProjectZipArchive(
  document: ProjectDocument,
  getAssetBlob: (assetId: string) => Promise<Blob | undefined>
): Promise<Blob> {
  const zip = new JSZip();
  const assetFileMap: Record<string, string> = {};
  const assetsFolder = zip.folder('assets');

  for (const [assetId, meta] of Object.entries(document.assets)) {
    const blob = await getAssetBlob(assetId);
    if (!blob || !assetsFolder) continue;
    const filename = `${meta.hash || assetId}.${mimeToExt(meta.mimeType)}`;
    assetFileMap[assetId] = `assets/${filename}`;
    const arrayBuf = await blob.arrayBuffer();
    assetsFolder.file(filename, arrayBuf);
  }

  const manifest = {
    format: 'ravenscrap-archive',
    archiveVersion: 1,
    exportedAt: Date.now(),
    assetFiles: assetFileMap,
    document,
  };

  zip.file('project.json', JSON.stringify(manifest, null, 2));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export async function parseProjectZipArchive(zipBlob: Blob | ArrayBuffer): Promise<{
  document: ProjectDocument;
  assetBlobs: Map<string, Blob>;
}> {
  const zip = await JSZip.loadAsync(zipBlob);
  const projectFile = zip.file('project.json');
  if (!projectFile) {
    throw new Error('Invalid RavenScrap archive: missing project.json');
  }

  const rawJson = await projectFile.async('string');
  const parsed = JSON.parse(rawJson) as {
    document?: ProjectDocument;
    assetFiles?: Record<string, string>;
  };

  if (!parsed.document || parsed.document.schemaVersion !== 1) {
    throw new Error('Unsupported or corrupted project document schema');
  }

  const assetBlobs = new Map<string, Blob>();
  const assetFiles = parsed.assetFiles ?? {};

  for (const [assetId, zipPath] of Object.entries(assetFiles)) {
    const entry = zip.file(zipPath);
    if (!entry) continue;
    const buf = await entry.async('arraybuffer');
    const mime = parsed.document.assets[assetId]?.mimeType ?? 'image/png';
    assetBlobs.set(assetId, new Blob([buf], { type: mime }));
  }

  return {
    document: parsed.document,
    assetBlobs,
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
