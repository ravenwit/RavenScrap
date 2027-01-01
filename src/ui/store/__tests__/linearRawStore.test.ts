import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { linearRawCache } from '@engine/media/linearRawCache';
import { terminateRawWorkerPool } from '@engine/media/rawDecoder';
import { createProjectZipArchive } from '@plugins/exporters/exporters';
import { registerDefaultPlugins } from '@plugins/index';
import { useEditorStore } from '@ui/store/useEditorStore';

function buildMiniTestDng(): Uint8Array {
  const prevW = 8;
  const prevH = 6;
  const prevBytes = prevW * prevH * 3;
  const rawW = 24;
  const rawH = 16;
  const rawBytes = rawW * rawH * 2;

  const buf = new ArrayBuffer(3072);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);

  u8[0] = 0x49;
  u8[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  let heap = 640;
  const alloc = (len: number) => {
    const a = (heap + 3) & ~3;
    heap = a + len;
    return a;
  };
  const writeAscii = (s: string) => {
    const b = new TextEncoder().encode(`${s}\0`);
    const o = alloc(b.length);
    u8.set(b, o);
    return { offset: o, count: b.length };
  };

  const makeStr = writeAscii('Apple');
  const modelStr = writeAscii('iPhone 15 Pro');

  const prevBpsOff = alloc(6);
  dv.setUint16(prevBpsOff, 8, true);
  dv.setUint16(prevBpsOff + 2, 8, true);
  dv.setUint16(prevBpsOff + 4, 8, true);

  const cm1Off = alloc(72);
  const cm1 = [6722, -635, -963, -4287, 12460, 2028, -908, 2162, 5668];
  for (let i = 0; i < 9; i++) {
    dv.setInt32(cm1Off + i * 8, cm1[i], true);
    dv.setInt32(cm1Off + i * 8 + 4, 10000, true);
  }

  const asnOff = alloc(24);
  for (let i = 0; i < 3; i++) {
    dv.setUint32(asnOff + i * 8, 10000, true);
    dv.setUint32(asnOff + i * 8 + 4, 10000, true);
  }

  const prevStripOff = alloc(prevBytes);
  u8.fill(160, prevStripOff, prevStripOff + prevBytes);

  const rawStripOff = alloc(rawBytes);
  for (let i = 0; i < rawW * rawH; i++) {
    dv.setUint16(rawStripOff + i * 2, 24000, true);
  }

  const subIfdOff = 340;
  const writeIfd = (
    base: number,
    entries: Array<{ tag: number; type: number; count: number; value: number }>
  ) => {
    const sorted = entries.slice().sort((a, b) => a.tag - b.tag);
    dv.setUint16(base, sorted.length, true);
    let p = base + 2;
    for (const e of sorted) {
      dv.setUint16(p, e.tag, true);
      dv.setUint16(p + 2, e.type, true);
      dv.setUint32(p + 4, e.count, true);
      dv.setUint32(p + 8, e.value >>> 0, true);
      p += 12;
    }
    dv.setUint32(p, 0, true);
  };

  writeIfd(8, [
    { tag: 0x00fe, type: 4, count: 1, value: 1 },
    { tag: 0x0100, type: 4, count: 1, value: prevW },
    { tag: 0x0101, type: 4, count: 1, value: prevH },
    { tag: 0x0102, type: 3, count: 3, value: prevBpsOff },
    { tag: 0x0103, type: 3, count: 1, value: 1 },
    { tag: 0x0106, type: 3, count: 1, value: 2 },
    { tag: 0x010f, type: 2, count: makeStr.count, value: makeStr.offset },
    { tag: 0x0110, type: 2, count: modelStr.count, value: modelStr.offset },
    { tag: 0x0111, type: 4, count: 1, value: prevStripOff },
    { tag: 0x0112, type: 3, count: 1, value: 1 },
    { tag: 0x0115, type: 3, count: 1, value: 3 },
    { tag: 0x0116, type: 4, count: 1, value: prevH },
    { tag: 0x0117, type: 4, count: 1, value: prevBytes },
    { tag: 0x014a, type: 4, count: 1, value: subIfdOff },
    { tag: 0xc612, type: 1, count: 4, value: 0x00000401 },
    { tag: 0xc614, type: 2, count: modelStr.count, value: modelStr.offset },
    { tag: 0xc621, type: 10, count: 9, value: cm1Off },
    { tag: 0xc628, type: 5, count: 3, value: asnOff },
    { tag: 0xc65a, type: 3, count: 1, value: 21 },
  ]);

  writeIfd(subIfdOff, [
    { tag: 0x00fe, type: 4, count: 1, value: 0 },
    { tag: 0x0100, type: 4, count: 1, value: rawW },
    { tag: 0x0101, type: 4, count: 1, value: rawH },
    { tag: 0x0102, type: 3, count: 1, value: 16 },
    { tag: 0x0103, type: 3, count: 1, value: 1 },
    { tag: 0x0106, type: 3, count: 1, value: 32803 },
    { tag: 0x0111, type: 4, count: 1, value: rawStripOff },
    { tag: 0x0115, type: 3, count: 1, value: 1 },
    { tag: 0x0116, type: 4, count: 1, value: rawH },
    { tag: 0x0117, type: 4, count: 1, value: rawBytes },
    { tag: 0x828d, type: 3, count: 2, value: 0x00020002 },
    { tag: 0x828e, type: 1, count: 4, value: 0x02010100 },
    { tag: 0xc61a, type: 3, count: 1, value: 0 },
    { tag: 0xc61d, type: 4, count: 1, value: 65535 },
  ]);

  return u8.slice(0, heap);
}

afterAll(() => {
  terminateRawWorkerPool();
});

describe('useEditorStore — 2-Stage Progressive RAW Import, Drag Gear & Zero-RAM Video Sleep', () => {
  beforeEach(() => {
    registerDefaultPlugins();
    useEditorStore.getState().newProject('RAW Studio Test', 1600, 1200);
  });

  it('places RAW craft layer immediately via Stage 1, upgrades seamlessly on Stage 2, and round-trips Lightweight .ravenscrap.zip', async () => {
    const dngBytes = buildMiniTestDng();
    const dngFile = new File([dngBytes], 'ProRAW_0042.DNG', { type: '' });

    await useEditorStore.getState().importMediaFiles([dngFile]);

    // Immediately after importMediaFiles resolves, the layer is already placed and selected!
    const state1 = useEditorStore.getState();
    expect(state1.document.layers.length).toBe(1);
    const layer = state1.document.layers[0];
    expect(layer.name).toBe('ProRAW_0042');
    const meta1 = state1.document.assets[layer.assetId];
    expect(meta1.isRaw).toBe(true);
    expect(meta1.mimeType).toBe('image/x-adobe-dng');
    expect(meta1.width).toBe(24);
    expect(meta1.height).toBe(16);

    // Move the layer while Stage 2 may still be running — Stage 2 must NOT overwrite user transforms!
    useEditorStore
      .getState()
      .updateLayerTransform(layer.id, (t) => ({ ...t, x: 777, y: 555 }));

    // Wait for background Stage 2 Float16 Smart Preview development to complete
    const deadline = Date.now() + 8000;
    while (
      useEditorStore.getState().assets.get(layer.assetId)?.isRawDeveloping &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }

    const state2 = useEditorStore.getState();
    const runtime2 = state2.assets.get(layer.assetId)!;
    expect(runtime2.isRaw).toBe(true);
    expect(runtime2.isRawDeveloping).toBe(false);
    expect(runtime2.rawVersion).toBeGreaterThanOrEqual(1);
    expect(linearRawCache.has(meta1.hash)).toBe(true);
    expect(linearRawCache.totalBytes).toBeGreaterThan(0);

    // User transform performed during Stage 1 is 100% preserved!
    const updatedLayer = state2.document.layers[0];
    expect(updatedLayer.transform.x).toBe(777);
    expect(updatedLayer.transform.y).toBe(555);

    // Live Develop slider drag activates layer-scoped 512px drag gear and settles 100ms after idle
    state2.updateActiveDevelop(
      layer.id,
      (prev) => ({ ...prev, highlights: -75, exposure: -0.4 }),
      'Adjust Highlights',
      `dev:${layer.id}:highlights`
    );
    expect(useEditorStore.getState().isInteractiveColorPreview).toBe(true);
    expect(
      useEditorStore.getState().fragmentCache.isInteractiveColorDrag(layer.id)
    ).toBe(true);
    expect(
      useEditorStore.getState().fragmentCache.isInteractiveColorDrag('other_layer')
    ).toBe(false);

    await new Promise((r) => setTimeout(r, 140));
    expect(useEditorStore.getState().isInteractiveColorPreview).toBe(false);
    expect(
      useEditorStore.getState().fragmentCache.isInteractiveColorDrag(layer.id)
    ).toBe(false);

    // Export a Lightweight .ravenscrap.zip (omitting cold DNG, bundling Float16 Smart Preview) and re-import it!
    const docBeforeZip = useEditorStore.getState().document;
    const lightZip = await createProjectZipArchive(
      docBeforeZip,
      async () => runtime2.rawSourceBlob,
      { bundleMode: 'lightweight-relink' }
    );

    useEditorStore.getState().newProject('Blank Intermediate');
    expect(linearRawCache.totalBytes).toBe(0);

    await useEditorStore.getState().importProjectArchive(lightZip);
    const restoredState = useEditorStore.getState();
    expect(restoredState.document.layers.length).toBe(1);
    expect(restoredState.document.layers[0].appearance.color.highlights).toBe(-75);
    expect(restoredState.missingMediaAssetIds).toContain(layer.assetId);
    // Even without the cold DNG file, the 16-bit Float16 Smart Preview is immediately live in linearRawCache!
    expect(linearRawCache.has(meta1.hash)).toBe(true);

    // Starting Video Motion playback puts linearRawCache to sleep (0 B linear RAM)!
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 16) as unknown as number) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) =>
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>)) as typeof cancelAnimationFrame;
    try {
      restoredState.play();
      expect(useEditorStore.getState().isPlaying).toBe(true);
      expect(linearRawCache.totalBytes).toBe(0);
      useEditorStore.getState().pause();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });
});
