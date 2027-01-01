import { afterAll, describe, expect, it } from 'vitest';
import { createEmptyDocument } from '@core/document/types';
import { float16ToFloat32 } from '@core/imaging/float16';
import { developLinearRawRoiToRgba8 } from '@core/imaging/rawDevelopKernel';
import {
  createProjectZipArchive,
  parseProjectZipArchive,
} from '@plugins/exporters/exporters';
import { linearRawCache } from '../linearRawCache';
import {
  decodeRawLinearExportBuffer,
  decodeRawLinearSmartPreview,
  extractRawQuickPreview,
  terminateRawWorkerPool,
} from '../rawDecoder';

/**
 * Builds a spec-compliant Little-Endian Adobe DNG 1.4 binary buffer with:
 * - IFD0: Reduced-resolution (`NewSubfileType = 1`) 8x6 uncompressed RGB8 quick preview,
 *         camera Make/Model ("RavenCam" / "RavenCam Pro"), EXIF `orientation`, DNG 1.4 tags,
 *         `ColorMatrix1`, `AsShotNeutral`, and `SubIFDs` pointing to SubIFD0.
 * - SubIFD0: Full-resolution (`NewSubfileType = 0`) 32x24 16-bit uncompressed RGGB Bayer CFA sensor
 *            with normal midtones AND unclipped bright highlights so real WASM demosaic + headroom are tested end-to-end!
 */
function buildSyntheticDng14Buffer(orientation: 1 | 6 = 1): Uint8Array {
  const prevW = 8;
  const prevH = 6;
  const prevBytes = prevW * prevH * 3;

  const rawW = 32;
  const rawH = 24;
  const rawBytes = rawW * rawH * 2;

  const buf = new ArrayBuffer(4096);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // Little-endian TIFF header ('II', magic 42, IFD0 at offset 8)
  u8[0] = 0x49;
  u8[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  let heapOffset = 640; // Data pool after IFD0 & SubIFD0
  const alloc = (byteLen: number): number => {
    const aligned = (heapOffset + 3) & ~3;
    heapOffset = aligned + byteLen;
    return aligned;
  };

  const writeAscii = (str: string): { offset: number; count: number } => {
    const bytes = new TextEncoder().encode(`${str}\0`);
    const off = alloc(bytes.length);
    u8.set(bytes, off);
    return { offset: off, count: bytes.length };
  };

  const makeStr = writeAscii('RavenCam');
  const modelStr = writeAscii('RavenCam Pro');
  const uniqueModelStr = writeAscii('RavenCam Pro');

  // BitsPerSample [8, 8, 8] for IFD0 RGB8 preview
  const prevBpsOff = alloc(6);
  dv.setUint16(prevBpsOff, 8, true);
  dv.setUint16(prevBpsOff + 2, 8, true);
  dv.setUint16(prevBpsOff + 4, 8, true);

  // ColorMatrix1 (9 SRATIONALs: identity-like XYZ->Cam * 10000)
  const cm1Off = alloc(9 * 8);
  const cm1 = [
    [6722, 10000],
    [-635, 10000],
    [-963, 10000],
    [-4287, 10000],
    [12460, 10000],
    [2028, 10000],
    [-908, 10000],
    [2162, 10000],
    [5668, 10000],
  ];
  for (let i = 0; i < 9; i++) {
    dv.setInt32(cm1Off + i * 8, cm1[i][0], true);
    dv.setInt32(cm1Off + i * 8 + 4, cm1[i][1], true);
  }

  // AsShotNeutral (3 RATIONALs: [1, 1, 1])
  const asnOff = alloc(3 * 8);
  for (let i = 0; i < 3; i++) {
    dv.setUint32(asnOff + i * 8, 10000, true);
    dv.setUint32(asnOff + i * 8 + 4, 10000, true);
  }

  // Preview RGB8 pixel strip
  const prevStripOff = alloc(prevBytes);
  for (let i = 0; i < prevBytes; i += 3) {
    u8[prevStripOff + i] = 180;
    u8[prevStripOff + i + 1] = 140;
    u8[prevStripOff + i + 2] = 95;
  }

  // Raw 16-bit Bayer RGGB pixel strip (left half midtone ~12000, right half bright highlight ~62000)
  const rawStripOff = alloc(rawBytes);
  for (let y = 0; y < rawH; y++) {
    for (let x = 0; x < rawW; x++) {
      const val = x >= rawW / 2 ? 62000 : 12000;
      dv.setUint16(rawStripOff + (y * rawW + x) * 2, val, true);
    }
  }

  const subIfdOffset = 340;

  type IfdEntry = { tag: number; type: number; count: number; value: number };
  const writeIfd = (baseOffset: number, entries: IfdEntry[]) => {
    const sorted = entries.slice().sort((a, b) => a.tag - b.tag);
    dv.setUint16(baseOffset, sorted.length, true);
    let p = baseOffset + 2;
    for (const e of sorted) {
      dv.setUint16(p, e.tag, true);
      dv.setUint16(p + 2, e.type, true);
      dv.setUint32(p + 4, e.count, true);
      dv.setUint32(p + 8, e.value >>> 0, true);
      p += 12;
    }
    dv.setUint32(p, 0, true); // nextIFD = 0
  };

  // IFD0 (Preview + DNG global metadata + SubIFDs pointer)
  writeIfd(8, [
    { tag: 0x00fe, type: 4, count: 1, value: 1 }, // NewSubfileType = Reduced preview
    { tag: 0x0100, type: 4, count: 1, value: prevW },
    { tag: 0x0101, type: 4, count: 1, value: prevH },
    { tag: 0x0102, type: 3, count: 3, value: prevBpsOff },
    { tag: 0x0103, type: 3, count: 1, value: 1 }, // Uncompressed
    { tag: 0x0106, type: 3, count: 1, value: 2 }, // RGB
    { tag: 0x010f, type: 2, count: makeStr.count, value: makeStr.offset },
    { tag: 0x0110, type: 2, count: modelStr.count, value: modelStr.offset },
    { tag: 0x0111, type: 4, count: 1, value: prevStripOff },
    { tag: 0x0112, type: 3, count: 1, value: orientation },
    { tag: 0x0115, type: 3, count: 1, value: 3 },
    { tag: 0x0116, type: 4, count: 1, value: prevH },
    { tag: 0x0117, type: 4, count: 1, value: prevBytes },
    { tag: 0x014a, type: 4, count: 1, value: subIfdOffset }, // SubIFDs
    { tag: 0xc612, type: 1, count: 4, value: 0x00000401 }, // DNGVersion [1, 4, 0, 0]
    { tag: 0xc614, type: 2, count: uniqueModelStr.count, value: uniqueModelStr.offset },
    { tag: 0xc621, type: 10, count: 9, value: cm1Off }, // ColorMatrix1
    { tag: 0xc628, type: 5, count: 3, value: asnOff }, // AsShotNeutral
    { tag: 0xc65a, type: 3, count: 1, value: 21 }, // CalibrationIlluminant1 = D65
  ]);

  // SubIFD0 (16-bit Bayer RGGB RAW sensor image)
  writeIfd(subIfdOffset, [
    { tag: 0x00fe, type: 4, count: 1, value: 0 }, // NewSubfileType = Full-res RAW
    { tag: 0x0100, type: 4, count: 1, value: rawW },
    { tag: 0x0101, type: 4, count: 1, value: rawH },
    { tag: 0x0102, type: 3, count: 1, value: 16 }, // 16-bit
    { tag: 0x0103, type: 3, count: 1, value: 1 }, // Uncompressed
    { tag: 0x0106, type: 3, count: 1, value: 32803 }, // CFA
    { tag: 0x0111, type: 4, count: 1, value: rawStripOff },
    { tag: 0x0115, type: 3, count: 1, value: 1 }, // 1 channel CFA
    { tag: 0x0116, type: 4, count: 1, value: rawH },
    { tag: 0x0117, type: 4, count: 1, value: rawBytes },
    { tag: 0x828d, type: 3, count: 2, value: 0x00020002 }, // CFARepeatPatternDim [2, 2]
    { tag: 0x828e, type: 1, count: 4, value: 0x02010100 }, // CFAPattern [0, 1, 1, 2] = RGGB
    { tag: 0xc61a, type: 3, count: 1, value: 0 }, // BlackLevel = 0
    { tag: 0xc61d, type: 4, count: 1, value: 65535 }, // WhiteLevel = 65535
  ]);

  return u8.slice(0, heapOffset);
}

afterAll(() => {
  terminateRawWorkerPool();
});

describe('FlashRaw WASM Worker Decoder & Hybrid A+C .ravenscrap.zip RAW Round-Trip', () => {
  it('extracts Stage 1 quick preview and decodes Stage 2 upright Float16 linear Smart Preview + 4K export via real WASM', async () => {
    // Portrait EXIF Orientation 6 (32x24 sensor -> 24x32 upright!)
    const dngBytes = buildSyntheticDng14Buffer(6);
    const dngBlob = new Blob([dngBytes], { type: 'image/x-adobe-dng' });

    // Stage 1: Quick preview + upright canonical dimensions
    const quick = await extractRawQuickPreview(dngBlob);
    expect(quick.format.toLowerCase()).toBe('dng');
    expect(quick.cameraName).toContain('RavenCam');
    expect(quick.docWidth).toBe(24);
    expect(quick.docHeight).toBe(32);
    expect(quick.previewBlob).not.toBeNull();
    expect(quick.previewBlob!.size).toBeGreaterThan(32);

    // Stage 2: 16-bit Float16 scene-linear Smart Preview
    const smart = await decodeRawLinearSmartPreview(dngBlob, 1536);
    expect(smart.usedPreviewFallback).toBe(false);
    expect(smart.width).toBe(24);
    expect(smart.height).toBe(32);
    expect(smart.f16Rgb).toBeInstanceOf(Uint16Array);
    expect(smart.f16Rgb.length).toBe(24 * 32 * 3);
    expect(smart.neutralBlob.size).toBeGreaterThan(64);

    // Verify orientation 6 rotated the bright right-half of the 32x24 sensor to the bottom-half of the 24x32 upright buffer!
    const topMidIdx = (4 * smart.width + 12) * 3;
    const botMidIdx = (26 * smart.width + 12) * 3;
    const topLinearG = float16ToFloat32(smart.f16Rgb[topMidIdx + 1]);
    const botLinearG = float16ToFloat32(smart.f16Rgb[botMidIdx + 1]);
    expect(topLinearG).toBeGreaterThan(0.05);
    expect(botLinearG).toBeGreaterThan(topLinearG * 3);

    // On-demand 4K Export decode
    const expBuf = await decodeRawLinearExportBuffer(dngBlob, 4096);
    expect(expBuf.width).toBe(24);
    expect(expBuf.height).toBe(32);
    expect(expBuf.f16Rgb.length).toBe(24 * 32 * 3);
  });

  it('formats structured errors cleanly on corrupt or non-RAW binary inputs', async () => {
    const garbage = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
    await expect(decodeRawLinearSmartPreview(garbage)).rejects.toThrow(
      /RAW|Unsupported|Corrupt|Failed/i
    );
  });

  it('bundles full cold RAW in Full .ravenscrap.zip and compact Float16 Smart Preview in Lightweight .ravenscrap.zip', async () => {
    const dngBytes = buildSyntheticDng14Buffer(1);
    const dngBlob = new Blob([dngBytes], { type: 'image/x-adobe-dng' });
    const smart = await decodeRawLinearSmartPreview(dngBlob, 1280);

    const hash = 'raw_dng_hash_001';
    const assetId = `asset_${hash}`;
    linearRawCache.put(hash, {
      width: smart.width,
      height: smart.height,
      f16Rgb: smart.f16Rgb,
      toneHint: smart.toneHint,
      cameraName: smart.cameraName,
    });

    const doc = createEmptyDocument('RAW Archive Test');
    doc.assets[assetId] = {
      id: assetId,
      name: 'SunsetProRAW',
      kind: 'image',
      mimeType: 'image/x-adobe-dng',
      width: smart.docWidth,
      height: smart.docHeight,
      hash,
      byteSize: dngBlob.size,
      storageMode: 'indexeddb',
      isRaw: true,
      rawCameraName: smart.cameraName,
      rawOriginalWidth: smart.originalWidth,
      rawOriginalHeight: smart.originalHeight,
    };

    // 1. Full archive bundles the original cold .dng blob
    const fullZip = await createProjectZipArchive(
      doc,
      async (id) => (id === assetId ? dngBlob : undefined),
      { bundleMode: 'full' }
    );
    const parsedFull = await parseProjectZipArchive(fullZip);
    expect(parsedFull.bundleMode).toBe('full');
    expect(parsedFull.missingAssetIds).toEqual([]);
    expect(parsedFull.assetBlobs.get(assetId)?.size).toBe(dngBlob.size);

    // 2. Lightweight Relink archive omits the original .dng blob AND bundles the Float16 Smart Preview!
    const lightZip = await createProjectZipArchive(
      doc,
      async (id) => (id === assetId ? dngBlob : undefined),
      { bundleMode: 'lightweight-relink' }
    );
    const parsedLight = await parseProjectZipArchive(lightZip);
    expect(parsedLight.bundleMode).toBe('lightweight-relink');
    expect(parsedLight.assetBlobs.has(assetId)).toBe(false);
    expect(parsedLight.missingAssetIds).toContain(assetId);

    const archivedPreview = parsedLight.rawPreviews.get(assetId);
    expect(archivedPreview).toBeDefined();
    expect(archivedPreview!.linearWidth).toBe(smart.width);
    expect(archivedPreview!.linearHeight).toBe(smart.height);

    const restoredF16 = new Uint16Array(archivedPreview!.f16Buffer);
    expect(restoredF16.length).toBe(smart.f16Rgb.length);
    // Bit-exact Float16 linear fidelity survives Lightweight .ravenscrap.zip compression!
    expect(Array.from(restoredF16.slice(0, 24))).toEqual(
      Array.from(smart.f16Rgb.slice(0, 24))
    );

    const rgba = developLinearRawRoiToRgba8({
      f16Rgb: restoredF16,
      linearWidth: archivedPreview!.linearWidth,
      linearHeight: archivedPreview!.linearHeight,
      docWidth: archivedPreview!.docWidth,
      docHeight: archivedPreview!.docHeight,
      toneHint: archivedPreview!.toneHint,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      targetW: archivedPreview!.linearWidth,
      targetH: archivedPreview!.linearHeight,
      develop: { highlights: -80, temperature: 25 },
    });
    expect(rgba.length).toBe(smart.width * smart.height * 4);
    expect(rgba[3]).toBe(255);
  });
});
