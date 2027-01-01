import { describe, expect, it } from 'vitest';
import {
  ALL_MEDIA_ACCEPT,
  PHOTO_VIDEO_ACCEPT,
  RAW_EXTENSIONS,
  getFileExtension,
  getRawExtensionFromMimeOrName,
  getRawMimeTypeForFile,
  isAudioMediaFile,
  isRawExtension,
  isRawImageFile,
  isRawMimeType,
  isSupportedMediaFile,
  isVideoMediaFile,
  planRawDecodeStrategy,
} from '../rawFormats';

describe('Camera RAW Formats & Decode Strategy Planner', () => {
  it('recognizes all ~39 camera RAW extensions case-insensitively regardless of missing or TIFF browser MIME', () => {
    expect(RAW_EXTENSIONS.length).toBeGreaterThanOrEqual(35);

    const majorFormats = [
      'IMG_0001.DNG',
      'canon_r5.cr3',
      'canon_5d.CR2',
      'old_canon.crw',
      'nikon_z8.nef',
      'coolpix.nrw',
      'sony_a7rv.ARW',
      'sony_old.sr2',
      'sony_srf.srf',
      'sony_pixelshift.arq',
      'fuji_xt5.raf',
      'lumix_s5.rw2',
      'leica_q3.rwl',
      'panasonic.raw',
      'olympus_om1.orf',
      'om_highres.ori',
      'pentax_k3.pef',
      'samsung_nx1.srw',
      'hasselblad_x2d.3fr',
      'hasselblad_studio.fff',
      'phaseone_iq4.iiq',
      'leaf_credo.mos',
      'sigma_fp.x3f',
      'kodak_pro.dcr',
      'kodak_kdc.kdc',
      'epson_rd1.erf',
      'mamiya_zd.mef',
      'minolta_a2.mrw',
      'arri_alexa.ari',
      'gopro_hero.gpr',
    ];

    for (const fileName of majorFormats) {
      // Browsers commonly report empty MIME '' or 'image/tiff' for camera RAW files
      const emptyMimeFile = new Blob(['raw'], { type: '' });
      const tiffMimeFile = new Blob(['raw'], { type: 'image/tiff' });
      expect(isRawImageFile(emptyMimeFile, fileName)).toBe(true);
      expect(isRawImageFile(tiffMimeFile, fileName)).toBe(true);
      expect(isSupportedMediaFile({ name: fileName, type: '' })).toBe(true);
      expect(
        isSupportedMediaFile({ name: fileName, type: '' }, { allowAudio: false })
      ).toBe(true);
    }

    for (const ext of RAW_EXTENSIONS) {
      expect(isRawExtension(ext)).toBe(true);
      expect(isRawExtension(`.${ext.toUpperCase()}`)).toBe(true);
      expect(ALL_MEDIA_ACCEPT).toContain(`.${ext}`);
      expect(PHOTO_VIDEO_ACCEPT).toContain(`.${ext}`);
    }
  });

  it('does NOT misclassify standard .tif/.tiff, raster images, video, audio, or documents as camera RAW', () => {
    // Standard TIFF has 'image/tiff' MIME and .tif / .tiff extension — must stay on standard raster path
    expect(
      isRawImageFile({ name: 'scan_archive.tiff', type: 'image/tiff' })
    ).toBe(false);
    expect(isRawImageFile({ name: 'print.TIF', type: 'image/tiff' })).toBe(false);
    expect(isSupportedMediaFile({ name: 'print.TIF', type: 'image/tiff' })).toBe(true);

    expect(isRawImageFile({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(false);
    expect(isRawImageFile({ name: 'photo.webp', type: 'image/webp' })).toBe(false);
    expect(isRawImageFile({ name: 'clip.mp4', type: 'video/mp4' })).toBe(false);
    expect(isRawImageFile({ name: 'song.flac', type: 'audio/flac' })).toBe(false);

    // Unsupported documents must be rejected by isSupportedMediaFile
    expect(isSupportedMediaFile({ name: 'readme.txt', type: 'text/plain' })).toBe(false);
    expect(isSupportedMediaFile({ name: 'invoice.pdf', type: 'application/pdf' })).toBe(
      false
    );
    expect(isSupportedMediaFile({ name: 'archive.zip', type: 'application/zip' })).toBe(
      false
    );
    expect(isSupportedMediaFile({ name: 'noext', type: '' })).toBe(false);
    expect(getFileExtension('trailingdot.')).toBe('');
    expect(getFileExtension('')).toBe('');

    // Audio gating when allowAudio === false
    expect(
      isSupportedMediaFile(
        { name: 'voiceover.m4a', type: 'audio/mp4' },
        { allowAudio: true }
      )
    ).toBe(true);
    expect(
      isSupportedMediaFile(
        { name: 'voiceover.m4a', type: 'audio/mp4' },
        { allowAudio: false }
      )
    ).toBe(false);
    expect(isVideoMediaFile({ name: 'rush.MOV', type: '' })).toBe(true);
    expect(isAudioMediaFile({ name: 'track.WAV', type: '' })).toBe(true);
  });

  it('round-trips canonical RAW MIME types and file extensions for .ravenscrap.zip archives', () => {
    expect(isRawMimeType('image/x-adobe-dng; charset=binary')).toBe(true);
    expect(isRawMimeType('image/x-canon-cr3')).toBe(true);
    expect(isRawMimeType('image/png')).toBe(false);

    //Unnamed Blob with explicit RAW MIME still resolves as RAW
    const unnamedDng = new Blob(['dng'], { type: 'image/x-adobe-dng' });
    expect(isRawImageFile(unnamedDng)).toBe(true);

    expect(getRawMimeTypeForFile('DSC01234.ARW', '')).toBe('image/x-sony-arw');
    expect(getRawMimeTypeForFile('IMG_9999.CR3', 'application/octet-stream')).toBe(
      'image/x-canon-cr3'
    );
    expect(getRawMimeTypeForFile(undefined, 'image/x-nikon-nef')).toBe(
      'image/x-nikon-nef'
    );

    expect(getRawExtensionFromMimeOrName('image/x-sony-arw', 'DSC01234')).toBe('arw');
    expect(getRawExtensionFromMimeOrName('image/tiff', 'AppleProRAW.DNG')).toBe('dng');
    expect(getRawExtensionFromMimeOrName('image/png', 'Layer 1')).toBeNull();
  });

  it('plans half-size 2x2 Bayer binning ONLY when Bayer half-dimensions meet targetMaxSide', () => {
    // 24 MP Bayer (6000x4000) -> 1536px Smart Preview: half = 3000x2000 >= 1536 -> half-size!
    const smart24Mp = planRawDecodeStrategy({
      sensorWidth: 6000,
      sensorHeight: 4000,
      layout: 'bayer',
      targetMaxSide: 1536,
    });
    expect(smart24Mp.demosaic).toBe('half-size');
    expect(smart24Mp.expectedWidth).toBe(3000);
    expect(smart24Mp.expectedHeight).toBe(2000);

    // 24 MP Bayer (6000x4000) -> 4096px 4K Export: halfMax = 3000 < 4096 -> full demosaic ('auto')!
    const export24Mp = planRawDecodeStrategy({
      sensorWidth: 6000,
      sensorHeight: 4000,
      layout: 'bayer',
      targetMaxSide: 4096,
    });
    expect(export24Mp.demosaic).toBe('auto');
    expect(export24Mp.expectedWidth).toBe(6000);
    expect(export24Mp.expectedHeight).toBe(4000);

    // 61 MP Bayer (9504x6336) -> 4096px 4K Export: halfMax = 4752 >= 4096 -> half-size safely exceeds 4K!
    const export61Mp = planRawDecodeStrategy({
      sensorWidth: 9504,
      sensorHeight: 6336,
      layout: 'bayer',
      targetMaxSide: 4096,
    });
    expect(export61Mp.demosaic).toBe('half-size');
    expect(export61Mp.expectedMaxSide).toBe(4752);

    // Fujifilm X-Trans (6x6 CFA) & Apple ProRAW Linear DNG must always use 'auto'
    expect(
      planRawDecodeStrategy({
        sensorWidth: 6240,
        sensorHeight: 4160,
        layout: 'xtrans',
        targetMaxSide: 1280,
      }).demosaic
    ).toBe('auto');

    expect(
      planRawDecodeStrategy({
        sensorWidth: 8064,
        sensorHeight: 6048,
        layout: 'linear',
        targetMaxSide: 1536,
      }).demosaic
    ).toBe('auto');
  });
});
