import { beforeEach, describe, expect, it } from 'vitest';
import { createHistoryState } from '@core/commands/history';
import { hydrateProjectDocument } from '@core/document/migrations';
import {
  createDefaultColorAdjustments,
  createEmptyDocument,
  createFullPhotoLayer,
  type ProjectDocument,
} from '@core/document/types';
import {
  computeSelectionOBB,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import { evaluateVideoFrameAtTick } from '@core/timeline/evaluator';
import { registerDefaultPlugins } from '@plugins/index';
import { useEditorStore } from '@ui/store/useEditorStore';

function makeThreeLayerDoc(): ProjectDocument {
  const base = createEmptyDocument('Group & Develop Store Test');
  base.assets['asset_a'] = {
    id: 'asset_a',
    kind: 'image',
    name: 'A.png',
    mimeType: 'image/png',
    width: 400,
    height: 300,
    hash: 'ha',
  };
  base.assets['asset_b'] = {
    id: 'asset_b',
    kind: 'image',
    name: 'B.png',
    mimeType: 'image/png',
    width: 500,
    height: 400,
    hash: 'hb',
  };
  base.assets['asset_c'] = {
    id: 'asset_c',
    kind: 'image',
    name: 'C.png',
    mimeType: 'image/png',
    width: 300,
    height: 300,
    hash: 'hc',
  };

  const la = createFullPhotoLayer({
    id: 'layer_a',
    asset: base.assets['asset_a'],
    name: 'Photo A',
    canvasWidth: base.canvas.width,
    canvasHeight: base.canvas.height,
  });
  la.transform.x = 500;
  la.transform.y = 500;
  la.transform.rotation = 0.2;

  const lb = createFullPhotoLayer({
    id: 'layer_b',
    asset: base.assets['asset_b'],
    name: 'Photo B',
    canvasWidth: base.canvas.width,
    canvasHeight: base.canvas.height,
  });
  lb.transform.x = 1100;
  lb.transform.y = 700;
  lb.transform.rotation = -0.35;

  const lc = createFullPhotoLayer({
    id: 'layer_c',
    asset: base.assets['asset_c'],
    name: 'Photo C',
    canvasWidth: base.canvas.width,
    canvasHeight: base.canvas.height,
  });
  lc.transform.x = 1400;
  lc.transform.y = 900;

  // Attach two Local Adjustment Masks on layer_a and layer_b for Develop Copy/Paste testing
  const maskA = {
    id: 'am_a1',
    name: 'Sky Mask',
    maskId: 'mask_a1',
    enabled: true,
    inverted: false,
    opacity: 1,
    feather: 4,
    develop: createDefaultColorAdjustments(),
  };
  maskA.develop.exposure = -0.65;
  maskA.develop.temperature = -30;
  maskA.develop.hsl.blue = { hue: 8, saturation: 40, luminance: -15 };
  la.adjustmentMasks = [maskA];

  const maskB = {
    id: 'am_b1',
    name: 'Subject Mask',
    maskId: 'mask_b1',
    enabled: true,
    inverted: false,
    opacity: 1,
    feather: 2,
    develop: createDefaultColorAdjustments(),
  };
  maskB.develop.contrast = 10;
  lb.adjustmentMasks = [maskB];

  base.layers = [la, lb, lc];
  return hydrateProjectDocument(base);
}

describe('Layer Groups & Develop Copy/Paste Store Integration', () => {
  beforeEach(() => {
    registerDefaultPlugins();
    const doc = makeThreeLayerDoc();
    useEditorStore.setState({
      document: doc,
      workspaceMode: 'photo',
      playheadTick: 0,
      isPlaying: false,
      selectedLayerIds: ['layer_a'],
      selectedGroupIds: [],
      selectedClipIds: [],
      activeMaskTarget: { kind: 'global' },
      developClipboard: null,
      inspectorTab: 'craft',
      history: createHistoryState(60),
      toasts: [],
    });
  });

  it('groups layers, toggles Photo/Video visibility & lock, transforms collectively, and undoes/redoes atomically', () => {
    const store = useEditorStore.getState();

    // 1. Multi-select layer_a + layer_b and group them
    store.selectLayers(['layer_a', 'layer_b']);
    const groupId = useEditorStore.getState().groupSelectedLayers();
    expect(groupId).not.toBeNull();

    const state = useEditorStore.getState();
    expect(state.selectedGroupIds).toEqual([groupId]);
    expect(state.selectedLayerIds).toEqual(['layer_a', 'layer_b']);
    expect(state.document.groups?.length).toBe(1);

    // 2. Rename group
    state.renameGroup(groupId!, 'Foreground Pair');
    expect(useEditorStore.getState().document.groups?.[0].name).toBe('Foreground Pair');

    // 3. Toggle Photo visibility vs Video visibility independently
    useEditorStore.getState().toggleGroupVisibility(groupId!);
    expect(useEditorStore.getState().document.groups?.[0].visible).toBe(false);
    expect(useEditorStore.getState().document.groups?.[0].visibleInVideo).toBe(true);
    // Re-show in Photo
    useEditorStore.getState().toggleGroupVisibility(groupId!);
    expect(useEditorStore.getState().document.groups?.[0].visible).toBe(true);

    // Switch to Video mode -> hide group -> evaluator omits grouped clips without mutating Photo visible
    useEditorStore.getState().setWorkspaceMode('video');
    useEditorStore.getState().toggleGroupVisibility(groupId!);
    expect(useEditorStore.getState().document.groups?.[0].visibleInVideo).toBe(false);
    expect(useEditorStore.getState().document.groups?.[0].visible).toBe(true);
    const evalHidden = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0);
    expect(evalHidden.videoClips.map((c) => c.layer.id)).toEqual(['layer_c']);

    // Re-show in Video mode and return to Photo mode
    useEditorStore.getState().toggleGroupVisibility(groupId!);
    useEditorStore.getState().setWorkspaceMode('photo');

    // 4. Collective Nudge (+50, -30) moves both members identically in 1 Undo step
    const aBefore = { ...useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform };
    const bBefore = { ...useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!.transform };
    useEditorStore.getState().nudgeSelectedLayers(50, -30);

    const aAfter = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform;
    const bAfter = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!.transform;
    expect(aAfter.x).toBe(aBefore.x + 50);
    expect(aAfter.y).toBe(aBefore.y - 30);
    expect(bAfter.x).toBe(bBefore.x + 50);
    expect(bAfter.y).toBe(bBefore.y - 30);

    // 1 Undo restores both layers atomically
    useEditorStore.getState().undo();
    expect(useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform.x).toBe(aBefore.x);
    expect(useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!.transform.x).toBe(bBefore.x);

    // 5. Collective Rotate 90° CW updates group.rotation and orbits both members around group center
    useEditorStore.getState().rotateSelectedLayers90('cw');
    const gRot = useEditorStore.getState().document.groups?.[0].rotation ?? 0;
    expect(Math.abs(gRot - Math.PI / 2)).toBeLessThan(1e-9);

    // 6. Collective Flip Horizontal negates rotation & toggles flipX on both members
    useEditorStore.getState().flipSelectedLayers('x');
    const aFlipped = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform;
    const bFlipped = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!.transform;
    expect(aFlipped.flipX).toBe(true);
    expect(bFlipped.flipX).toBe(true);

    // 7. Lock group blocks collective nudge
    useEditorStore.getState().toggleGroupLock(groupId!);
    const xLockedBefore = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform.x;
    useEditorStore.getState().nudgeSelectedLayers(100, 0);
    expect(useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform.x).toBe(xLockedBefore);
    useEditorStore.getState().toggleGroupLock(groupId!);

    // 8. Collective Resize Target Width updates OBB width accurately
    useEditorStore.getState().setSelectionTargetDimension('width', 800, true);
    const curDoc = useEditorStore.getState().document;
    const entries: TransformTargetEntry[] = ['layer_a', 'layer_b'].map((id) => {
      const l = curDoc.layers.find((x) => x.id === id)!;
      return { id: l.id, mask: l.mask, transform: l.transform };
    });
    const obb = computeSelectionOBB(entries, curDoc.groups?.[0].rotation ?? 0)!;
    expect(Math.abs(obb.width - 800)).toBeLessThan(1e-4);

    // 9. Duplicate group duplicates folder + all children; Delete removes group cleanly
    useEditorStore.getState().duplicateSelectedLayer();
    expect(useEditorStore.getState().document.groups?.length).toBe(2);
    expect(useEditorStore.getState().document.layers.length).toBe(5);

    useEditorStore.getState().deleteSelectedLayers();
    expect(useEditorStore.getState().document.groups?.length).toBe(1);
    expect(useEditorStore.getState().document.layers.length).toBe(3);

    // 10. Ungroup removes group folder while preserving members
    useEditorStore.getState().selectGroup(groupId!);
    useEditorStore.getState().ungroupLayers();
    expect(useEditorStore.getState().document.groups ?? []).toEqual([]);
    expect(useEditorStore.getState().document.layers.length).toBe(3);
  });

  it('transforms a group collectively in Video Motion Studio and restores cleanly via Undo', () => {
    const s = useEditorStore.getState();
    s.selectLayers(['layer_a', 'layer_b']);
    s.groupSelectedLayers();
    s.setWorkspaceMode('video');

    const beforeEval = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0);
    const aX0 = beforeEval.videoClips.find((c) => c.layer.id === 'layer_a')!.transform.x;
    const bX0 = beforeEval.videoClips.find((c) => c.layer.id === 'layer_b')!.transform.x;

    useEditorStore.getState().nudgeSelectedLayers(40, 25);
    const afterEval = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0);
    const aX1 = afterEval.videoClips.find((c) => c.layer.id === 'layer_a')!.transform.x;
    const bX1 = afterEval.videoClips.find((c) => c.layer.id === 'layer_b')!.transform.x;
    expect(Math.abs(aX1 - (aX0 + 40))).toBeLessThan(1e-6);
    expect(Math.abs(bX1 - (bX0 + 40))).toBeLessThan(1e-6);

    useEditorStore.getState().undo();
    const undoEval = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0);
    expect(
      Math.abs(undoEval.videoClips.find((c) => c.layer.id === 'layer_a')!.transform.x - aX0)
    ).toBeLessThan(1e-6);
  });

  it('copies & pastes Develop settings across layers, local adjustment masks, selective modules, and entire groups', () => {
    const s = useEditorStore.getState();

    // Grade Photo A globally
    s.updateActiveDevelop('layer_a', (prev) => ({
      ...prev,
      preset: 'teal-amber',
      exposure: 0.9,
      contrast: 32,
      temperature: 24,
      details: {
        ...prev.details,
        clarity: 28,
        grain: { amount: 35, size: 50, roughness: 60 },
      },
    }));

    // 1. Copy full Develop from Photo A -> Paste onto Photo B (layer-to-layer)
    expect(useEditorStore.getState().copyDevelopSettings()).toBe(true);
    expect(useEditorStore.getState().developClipboard?.sourceLabel).toBe('Photo A');

    useEditorStore.getState().selectLayers(['layer_b']);
    expect(useEditorStore.getState().pasteDevelopSettings()).toBe(true);

    let layerB = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!;
    expect(layerB.appearance.color.preset).toBe('teal-amber');
    expect(layerB.appearance.color.exposure).toBe(0.9);
    expect(layerB.appearance.color.details.grain.amount).toBe(35);

    // 2. Paste Photo A's copied settings directly onto Layer B's Local Adjustment Mask ("Subject Mask")
    expect(
      useEditorStore.getState().pasteDevelopSettings({
        layerId: 'layer_b',
        adjustmentMaskId: 'am_b1',
      })
    ).toBe(true);
    layerB = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!;
    expect(layerB.adjustmentMasks?.[0].develop.exposure).toBe(0.9);
    expect(layerB.adjustmentMasks?.[0].develop.temperature).toBe(24);

    // 3. Copy from Layer A's Local Adjustment Mask ("Sky Mask") -> Paste onto Photo C (mask-to-layer)
    expect(
      useEditorStore.getState().copyDevelopSettings({
        layerId: 'layer_a',
        adjustmentMaskId: 'am_a1',
      })
    ).toBe(true);
    expect(useEditorStore.getState().developClipboard?.sourceLabel).toBe('Photo A · Sky Mask');

    useEditorStore.getState().selectLayers(['layer_c']);
    // Selective paste: ONLY HSL module onto Photo C (leaves Photo C exposure at 0!)
    expect(useEditorStore.getState().pasteDevelopSettings({ modules: ['hsl'] })).toBe(true);
    const layerC = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_c')!;
    expect(layerC.appearance.color.hsl.blue).toEqual({ hue: 8, saturation: 40, luminance: -15 });
    expect(layerC.appearance.color.exposure).toBe(0);
    expect(layerC.appearance.color.temperature).toBe(0);

    // 4. Batch paste onto an entire selected Group (skipping locked member, atomic 1-step Undo)
    useEditorStore.getState().selectLayers(['layer_b', 'layer_c']);
    const gid = useEditorStore.getState().groupSelectedLayers()!;
    // Lock layer_b individually so only layer_c receives batch paste
    useEditorStore.getState().toggleLayerLock('layer_b');
    useEditorStore.getState().selectGroup(gid);

    expect(useEditorStore.getState().pasteDevelopSettings()).toBe(true);
    const afterBatchB = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_b')!;
    const afterBatchC = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_c')!;
    expect(afterBatchB.appearance.color.exposure).toBe(0.9); // locked -> untouched
    expect(afterBatchC.appearance.color.exposure).toBe(-0.65); // unlocked -> received Sky Mask exposure
    expect(afterBatchC.appearance.color.temperature).toBe(-30);

    // Single Undo reverts batch paste
    useEditorStore.getState().undo();
    expect(
      useEditorStore.getState().document.layers.find((l) => l.id === 'layer_c')!.appearance.color.exposure
    ).toBe(0);
  });
});
