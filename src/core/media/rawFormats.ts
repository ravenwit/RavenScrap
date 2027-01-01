/**
 * Single source of truth for ~40 camera RAW formats (DNG incl. Apple ProRAW & JPEG-XL DNG 1.7,
 * Canon CR2/CR3/CRW, Nikon NEF/NRW, Sony ARW/SR2/SRF/ARQ, Fujifilm RAF, Panasonic/Leica RW2/RWL/RAW,
 * OM System/Olympus ORF/ORI, Pentax PEF/PTX, Samsung SRW, Hasselblad 3FR/FFF, Phase One/Leaf IIQ/MOS/CAP/EIP,
 * Sigma X3F, Kodak KDC/DCR/DCS/DRF, Epson ERF, Mamiya MEF, Minolta MRW/MDC, ARRI ARI, GoPro GPR, etc.).
 */

export const RAW_EXTENSIONS = [
  'dng',
  'cr2',
  'cr3',
  'crw',
  'nef',
  'nrw',
  'arw',
  'sr2',
  'srf',
  'arq',
  'raf',
  'rw2',
  'rwl',
  'raw',
  'orf',
  'ori',
  'pef',
  'ptx',
  'srw',
  '3fr',
  'fff',
  'iiq',
  'mos',
  'cap',
  'eip',
  'x3f',
  'kdc',
  'dcr',
  'dcs',
  'drf',
  'erf',
  'mef',
  'mrw',
  'mdc',
  'ari',
  'gpr',
  'bay',
  'pxn',
  'rwz',
] as const;

export type RawExtension = (typeof RAW_EXTENSIONS)[number];

const RAW_EXTENSION_SET = new Set<string>(RAW_EXTENSIONS);

const EXT_TO_RAW_MIME: Record<string, string> = {
  dng: 'image/x-adobe-dng',
  cr2: 'image/x-canon-cr2',
  cr3: 'image/x-canon-cr3',
  crw: 'image/x-canon-crw',
  nef: 'image/x-nikon-nef',
  nrw: 'image/x-nikon-nrw',
  arw: 'image/x-sony-arw',
  sr2: 'image/x-sony-sr2',
  srf: 'image/x-sony-srf',
  arq: 'image/x-sony-arw',
  raf: 'image/x-fuji-raf',
  rw2: 'image/x-panasonic-rw2',
  rwl: 'image/x-leica-rwl',
  raw: 'image/x-panasonic-raw',
  orf: 'image/x-olympus-orf',
  ori: 'image/x-olympus-orf',
  pef: 'image/x-pentax-pef',
  ptx: 'image/x-pentax-pef',
  srw: 'image/x-samsung-srw',
  '3fr': 'image/x-hasselblad-3fr',
  fff: 'image/x-hasselblad-fff',
  iiq: 'image/x-phaseone-iiq',
  mos: 'image/x-leaf-mos',
  cap: 'image/x-phaseone-iiq',
  eip: 'image/x-phaseone-iiq',
  x3f: 'image/x-sigma-x3f',
  kdc: 'image/x-kodak-kdc',
  dcr: 'image/x-kodak-dcr',
  dcs: 'image/x-kodak-dcr',
  drf: 'image/x-kodak-dcr',
  erf: 'image/x-epson-erf',
  mef: 'image/x-mamiya-mef',
  mrw: 'image/x-minolta-mrw',
  mdc: 'image/x-minolta-mrw',
  ari: 'image/x-arri-ari',
  gpr: 'image/x-gopro-gpr',
  bay: 'image/x-raw',
  pxn: 'image/x-raw',
  rwz: 'image/x-raw',
};

const RAW_MIME_TO_EXT: Record<string, string> = {
  'image/x-adobe-dng': 'dng',
  'image/dng': 'dng',
  'image/x-dng': 'dng',
  'image/x-canon-cr2': 'cr2',
  'image/x-cr2': 'cr2',
  'image/x-canon-cr3': 'cr3',
  'image/x-cr3': 'cr3',
  'image/x-canon-crw': 'crw',
  'image/x-nikon-nef': 'nef',
  'image/nef': 'nef',
  'image/x-nef': 'nef',
  'image/x-nikon-nrw': 'nrw',
  'image/x-sony-arw': 'arw',
  'image/arw': 'arw',
  'image/x-sony-sr2': 'sr2',
  'image/x-sony-srf': 'srf',
  'image/x-fuji-raf': 'raf',
  'image/x-raf': 'raf',
  'image/x-panasonic-rw2': 'rw2',
  'image/x-panasonic-raw': 'raw',
  'image/x-leica-rwl': 'rwl',
  'image/x-olympus-orf': 'orf',
  'image/x-pentax-pef': 'pef',
  'image/x-samsung-srw': 'srw',
  'image/x-hasselblad-3fr': '3fr',
  'image/x-hasselblad-fff': 'fff',
  'image/x-phaseone-iiq': 'iiq',
  'image/x-leaf-mos': 'mos',
  'image/x-sigma-x3f': 'x3f',
  'image/x-kodak-kdc': 'kdc',
  'image/x-kodak-dcr': 'dcr',
  'image/x-epson-erf': 'erf',
  'image/x-mamiya-mef': 'mef',
  'image/x-minolta-mrw': 'mrw',
  'image/x-arri-ari': 'ari',
  'image/x-gopro-gpr': 'gpr',
  'image/x-raw': 'dng',
  'image/x-dcraw': 'dng',
};

export const RAW_MIME_TYPES = Object.freeze(Object.keys(RAW_MIME_TO_EXT));

const RAW_MIME_SET = new Set<string>(RAW_MIME_TYPES);

const STANDARD_IMAGE_EXTENSIONS = new Set<string>([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'avif',
  'bmp',
  'svg',
  'ico',
  'heic',
  'heif',
  'tif',
  'tiff',
]);

export const VIDEO_EXTENSIONS = [
  'mp4',
  'm4v',
  'mov',
  'webm',
] as const;

export const AUDIO_EXTENSIONS = [
  'mp3',
  'm4a',
  'wav',
  'ogg',
  'aac',
  'flac',
] as const;

const VIDEO_EXT_SET = new Set<string>(VIDEO_EXTENSIONS);
const AUDIO_EXT_SET = new Set<string>(AUDIO_EXTENSIONS);

/** Comma-separated `.ext` list + `image/x-adobe-dng` for `<input type="file" accept="...">`. */
export const RAW_FILE_ACCEPT = [
  'image/x-adobe-dng',
  ...RAW_EXTENSIONS.map((ext) => `.${ext}`),
].join(',');

/** File picker `accept` string for Photo + RAW + Video imports. */
export const PHOTO_VIDEO_ACCEPT = `image/*,video/*,${RAW_FILE_ACCEPT}`;

/** File picker `accept` string for Photo + RAW + Video + Audio imports. */
export const ALL_MEDIA_ACCEPT = `image/*,video/*,audio/*,${RAW_FILE_ACCEPT}`;

export function getFileExtension(fileName?: string | null): string {
  if (!fileName) return '';
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx < 0 || dotIdx === trimmed.length - 1) return '';
  return trimmed.slice(dotIdx + 1).toLowerCase();
}

export function isRawExtension(ext?: string | null): boolean {
  if (!ext) return false;
  const clean = ext.startsWith('.') ? ext.slice(1).toLowerCase() : ext.toLowerCase();
  return RAW_EXTENSION_SET.has(clean);
}

export function isRawMimeType(mimeType?: string | null): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.split(';')[0].trim().toLowerCase();
  return RAW_MIME_SET.has(normalized);
}

/**
 * Returns true if `file` (or `explicitName`) identifies a camera RAW image by extension or RAW MIME type.
 * Note: browsers frequently report `file.type === ''` or `image/tiff` for `.dng` / `.nef` / `.cr2` files,
 * while regular `.tif`/`.tiff` files with `image/tiff` are NOT treated as camera RAW.
 */
export function isRawImageFile(
  file: { name?: string; type?: string } | Blob,
  explicitName?: string
): boolean {
  const name =
    explicitName ??
    ('name' in file && typeof file.name === 'string' ? file.name : '');
  const ext = getFileExtension(name);
  if (ext) {
    if (RAW_EXTENSION_SET.has(ext)) return true;
    if (STANDARD_IMAGE_EXTENSIONS.has(ext) || VIDEO_EXT_SET.has(ext) || AUDIO_EXT_SET.has(ext)) {
      return false;
    }
  }
  return isRawMimeType(file.type);
}

/**
 * Resolves a canonical RAW MIME type (e.g. `image/x-adobe-dng`, `image/x-canon-cr3`) for persistence and ZIP export.
 */
export function getRawMimeTypeForFile(
  fileName?: string | null,
  reportedMime?: string | null
): string {
  const ext = getFileExtension(fileName);
  if (ext && EXT_TO_RAW_MIME[ext]) {
    return EXT_TO_RAW_MIME[ext];
  }
  if (reportedMime && isRawMimeType(reportedMime)) {
    return reportedMime.split(';')[0].trim().toLowerCase();
  }
  return 'image/x-adobe-dng';
}

/**
 * Maps a RAW MIME type (or original asset name) back to its file extension for `.ravenscrap.zip` packaging.
 */
export function getRawExtensionFromMimeOrName(
  mimeType?: string | null,
  assetName?: string | null
): string | null {
  const extFromName = getFileExtension(assetName);
  if (extFromName && RAW_EXTENSION_SET.has(extFromName)) {
    return extFromName;
  }
  if (mimeType) {
    const clean = mimeType.split(';')[0].trim().toLowerCase();
    if (RAW_MIME_TO_EXT[clean]) {
      return RAW_MIME_TO_EXT[clean];
    }
  }
  return null;
}

export function isVideoMediaFile(
  file: { name?: string; type?: string },
  explicitName?: string
): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  const ext = getFileExtension(explicitName ?? file.name);
  return VIDEO_EXT_SET.has(ext);
}

export function isAudioMediaFile(
  file: { name?: string; type?: string },
  explicitName?: string
): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('audio/')) return true;
  const ext = getFileExtension(explicitName ?? file.name);
  return AUDIO_EXT_SET.has(ext);
}

/**
 * Unified drop-target & file-picker predicate supporting standard images, ~40 camera RAW formats,
 * video containers, and (unless `allowAudio === false`) audio tracks.
 */
export function isSupportedMediaFile(
  file: { name?: string; type?: string },
  options?: { allowAudio?: boolean; explicitName?: string }
): boolean {
  const allowAudio = options?.allowAudio !== false;
  const name = options?.explicitName ?? file.name ?? '';
  const mime = (file.type || '').toLowerCase();
  const ext = getFileExtension(name);

  if (isRawImageFile(file, name)) return true;
  if (isVideoMediaFile(file, name)) return true;
  if (allowAudio && isAudioMediaFile(file, name)) return true;
  if (mime.startsWith('image/')) return true;
  if (ext && STANDARD_IMAGE_EXTENSIONS.has(ext)) return true;

  return false;
}

export interface RawDecodeStrategyPlan {
  /**
   * `'half-size'` uses 2x2 Bayer photosite binning (~4x faster & ~4x lower WASM peak RAM) ONLY when
   * sensor layout is `'bayer'` and `floor(sensorSide / 2) >= targetMaxSide` on the long edge.
   * Otherwise `'auto'` runs full-resolution sensor demosaic (AHD on Bayer, edge-aware on X-Trans, direct on Linear DNG).
   */
  demosaic: 'half-size' | 'auto';
  expectedWidth: number;
  expectedHeight: number;
  expectedMaxSide: number;
}

export function planRawDecodeStrategy(params: {
  sensorWidth: number;
  sensorHeight: number;
  layout?: string | null;
  targetMaxSide: number;
}): RawDecodeStrategyPlan {
  const w = Math.max(1, Math.floor(params.sensorWidth));
  const h = Math.max(1, Math.floor(params.sensorHeight));
  const target = Math.max(1, Math.floor(params.targetMaxSide));
  const isBayer = (params.layout ?? '').toLowerCase() === 'bayer';

  const halfW = Math.floor(w / 2);
  const halfH = Math.floor(h / 2);
  const halfMax = Math.max(halfW, halfH);

  if (isBayer && halfW >= 2 && halfH >= 2 && halfMax >= target) {
    return {
      demosaic: 'half-size',
      expectedWidth: halfW,
      expectedHeight: halfH,
      expectedMaxSide: halfMax,
    };
  }

  return {
    demosaic: 'auto',
    expectedWidth: w,
    expectedHeight: h,
    expectedMaxSide: Math.max(w, h),
  };
}
