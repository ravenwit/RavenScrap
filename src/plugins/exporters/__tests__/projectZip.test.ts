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
  });
});
