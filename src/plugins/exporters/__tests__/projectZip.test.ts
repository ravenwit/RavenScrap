import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createFullPhotoLayer,
  type ImageAssetMeta,
} from '@core/document/types';
import {
  createProjectZipArchive,
  parseProjectZipArchive,
} from '@plugins/exporters/exporters';

describe('Portable .ravenscrap.zip Project Archive Round-Trip', () => {
  it('serializes and restores ProjectDocument, torn polygon masks, seeds, and photo asset blobs', async () => {
    const doc = createEmptyDocument('Summer Zine');
    const assetMeta: ImageAssetMeta = {
      id: 'asset_sun',
      name: 'Sunset',
      mimeType: 'image/png',
      width: 400,
      height: 300,
      hash: 'a1b2c3d4e5f6',
    };
    doc.assets[assetMeta.id] = assetMeta;

    const layer = createFullPhotoLayer({
      id: 'layer_sun',
      name: 'Torn Sunset',
      asset: assetMeta,
      canvasWidth: doc.canvas.width,
      canvasHeight: doc.canvas.height,
      seed: 777123,
    });
    layer.edgeStyle.styleId = 'burnt';
    layer.edgeStyle.params = { charWidth: 15, warpRoughness: 9 };
    doc.layers.push(layer);

    const fakePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const fakeBlob = new Blob([fakePngBytes], { type: 'image/png' });

    const zipBlob = await createProjectZipArchive(doc, async (id) =>
      id === 'asset_sun' ? fakeBlob : undefined
    );
    expect(zipBlob.size).toBeGreaterThan(100);

    const zipBuffer = await zipBlob.arrayBuffer();
    const restored = await parseProjectZipArchive(zipBuffer);

    expect(restored.document.name).toBe('Summer Zine');
    expect(restored.document.layers.length).toBe(1);
    expect(restored.document.layers[0].edgeStyle.styleId).toBe('burnt');
    expect(restored.document.layers[0].edgeStyle.seed).toBe(777123);

    const restoredBlob = restored.assetBlobs.get('asset_sun');
    expect(restoredBlob).toBeDefined();
    const restoredBytes = new Uint8Array(await restoredBlob!.arrayBuffer());
    expect(Array.from(restoredBytes)).toEqual(Array.from(fakePngBytes));
    expect(restored.document.schemaVersion).toBe(2);
    expect(restored.document.timeline?.videoClips.length).toBe(1);
    expect(restored.missingAssetIds).toEqual([]);
  });

  it('supports Lightweight Relink mode omitting heavy video/audio blobs while keeping photos & timeline intact', async () => {
    const doc = createEmptyDocument('Video Reel');
    const photoMeta: ImageAssetMeta = {
      id: 'asset_photo',
      name: 'Cover',
      kind: 'image',
      mimeType: 'image/png',
      width: 400,
      height: 300,
      hash: 'photo_hash_1',
    };
    const videoMeta: ImageAssetMeta = {
      id: 'asset_vid',
      name: 'Clip',
      kind: 'video',
      mimeType: 'video/mp4',
      width: 1920,
      height: 1080,
      hash: 'video_hash_1',
      durationTicks: 3000,
    };
    doc.assets[photoMeta.id] = photoMeta;
    doc.assets[videoMeta.id] = videoMeta;
    doc.layers.push(
      createFullPhotoLayer({
        id: 'l_photo',
        name: 'Cover',
        asset: photoMeta,
        canvasWidth: 1920,
        canvasHeight: 1440,
      }),
      createFullPhotoLayer({
        id: 'l_vid',
        name: 'Clip',
        asset: videoMeta,
        canvasWidth: 1920,
        canvasHeight: 1440,
      })
    );

    const blobs = new Map<string, Blob>([
      ['asset_photo', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' })],
      ['asset_vid', new Blob([new Uint8Array(2048).fill(7)], { type: 'video/mp4' })],
    ]);

    const fullZip = await createProjectZipArchive(doc, async (id) => blobs.get(id), {
      bundleMode: 'full',
    });
    const fullRestored = await parseProjectZipArchive(await fullZip.arrayBuffer());
    expect(fullRestored.bundleMode).toBe('full');
    expect(fullRestored.missingAssetIds).toEqual([]);
    expect(fullRestored.assetBlobs.get('asset_vid')?.size).toBe(2048);

    const lightZip = await createProjectZipArchive(doc, async (id) => blobs.get(id), {
      bundleMode: 'lightweight-relink',
    });
    expect(lightZip.size).toBeLessThan(fullZip.size);
    const lightRestored = await parseProjectZipArchive(await lightZip.arrayBuffer());
    expect(lightRestored.bundleMode).toBe('lightweight-relink');
    expect(lightRestored.missingAssetIds).toEqual(['asset_vid']);
    expect(lightRestored.document.assets['asset_vid'].storageMode).toBe('external-relink');
    expect(lightRestored.assetBlobs.has('asset_photo')).toBe(true);
    expect(lightRestored.assetBlobs.has('asset_vid')).toBe(false);
  });
});
