import { describe, expect, it } from 'vitest';
import { createDocumentPatchCommand } from '@core/commands/commands';
import {
  buildLayerStackBlocks,
  createGroupFromLayers,
  duplicateGroupInDoc,
  isLayerEffectivelyLocked,
  isLayerEffectivelyVisible,
  moveLayerIntoGroup,
  normalizeLayerGroups,
  removeLayerFromGroup,
  reorderLayerWithinGroup,
  reorderTopLevelBlock,
  ungroupLayersInDoc,
} from '@core/document/groups';
import { hydrateProjectDocument } from '@core/document/migrations';
import {
  createDefaultColorAdjustments,
  createEmptyDocument,
  createFullPhotoLayer,
  type ImageAssetMeta,
  type ProjectDocument,
} from '@core/document/types';
import {
  ALL_DEVELOP_MODULES,
  createDevelopClipboard,
  getModifiedDevelopModules,
  isDevelopModuleModified,
  mergeDevelopSettings,
} from '@core/imaging/developClipboard';
import {
  createProjectZipArchive,
  parseProjectZipArchive,
} from '@plugins/exporters/exporters';

function makeDocWith4Layers(): ProjectDocument {
  const doc = createEmptyDocument('Group & Develop Test');
  const asset: ImageAssetMeta = {
    id: 'asset_1',
    kind: 'image',
    name: 'Photo.png',
    mimeType: 'image/png',
    width: 400,
    height: 300,
    hash: 'h1',
  };
  doc.assets[asset.id] = asset;
  doc.layers = ['l1', 'l2', 'l3', 'l4'].map((id, i) =>
    createFullPhotoLayer({
      id,
      name: `Layer ${i + 1}`,
      asset,
      canvasWidth: doc.canvas.width,
      canvasHeight: doc.canvas.height,
      seed: i + 1,
    })
  );
  return hydrateProjectDocument(doc);
}

describe('Layer Groups Core Logic & Archive Persistence', () => {
  it('groups non-adjacent layers into a contiguous slice, normalizes orphans, and increments group names', () => {
    const doc = makeDocWith4Layers();
    // Group l1 (idx 0) and l3 (idx 2): highest member was idx 2 -> placed contiguously at [l2, l1, l3, l4]
    const g1 = createGroupFromLayers(doc, ['l1', 'l3']);
    expect(g1.group?.name).toBe('Group 1');
    expect(g1.doc.layers.map((l) => l.id)).toEqual(['l2', 'l1', 'l3', 'l4']);
    expect(g1.doc.layers[1].groupId).toBe(g1.group?.id);
    expect(g1.doc.layers[2].groupId).toBe(g1.group?.id);
    expect(g1.doc.layers[0].groupId).toBeUndefined();

    // Second group auto-increments name to Group 2
    const g2 = createGroupFromLayers(g1.doc, ['l2', 'l4']);
    expect(g2.group?.name).toBe('Group 2');
    expect((g2.doc.groups ?? []).length).toBe(2);

    // Pruning: removing all layers of Group 1 prunes Group 1 automatically
    const afterRemove1 = removeLayerFromGroup(g2.doc, 'l1');
    expect((afterRemove1.groups ?? []).length).toBe(2);
    const afterRemove2 = removeLayerFromGroup(afterRemove1, 'l3');
    expect((afterRemove2.groups ?? []).length).toBe(1);
    expect(afterRemove2.groups?.[0].name).toBe('Group 2');
  });

  it('supports moving layers into groups, intra-group reorder, top-level block reorder, duplicate, and ungroup', () => {
    const doc = makeDocWith4Layers();
    const { doc: grouped, group } = createGroupFromLayers(doc, ['l1', 'l2']);
    expect(group).not.toBeNull();

    // Move l4 into Group 1
    const withL4 = moveLayerIntoGroup(grouped, 'l4', group!.id);
    const blocks = buildLayerStackBlocks(withL4);
    expect(blocks.length).toBe(2); // Group 1 (l1, l2, l4) and top-level l3
    expect(blocks[0].kind).toBe('group');

    // Reorder within group: move l1 up
    const intraUp = reorderLayerWithinGroup(withL4, 'l1', 'up');
    expect(intraUp.layers.filter((l) => l.groupId === group!.id).map((l) => l.id)).toEqual([
      'l2',
      'l1',
      'l4',
    ]);

    // Top-level block reorder: move Group 1 up above l3
    const movedGroupUp = reorderTopLevelBlock(
      intraUp,
      { kind: 'group', groupId: group!.id },
      'up'
    );
    expect(movedGroupUp.layers.map((l) => l.id)).toEqual(['l3', 'l2', 'l1', 'l4']);

    // Duplicate group creates a new group with cloned layers
    const dup = duplicateGroupInDoc(movedGroupUp, group!.id, { offsetPx: 30 });
    expect(dup.newGroup).not.toBeNull();
    expect(dup.newGroup!.name).toBe('Group 1 Copy');
    expect(dup.newMemberIds.length).toBe(3);
    expect(dup.doc.layers.length).toBe(7);

    // Ungroup dissolves folder while preserving layer order
    const { doc: ungrouped, releasedLayerIds } = ungroupLayersInDoc(movedGroupUp, group!.id);
    expect(releasedLayerIds).toEqual(['l2', 'l1', 'l4']);
    expect(ungrouped.groups ?? []).toEqual([]);
    expect(ungrouped.layers.map((l) => l.id)).toEqual(['l3', 'l2', 'l1', 'l4']);
    expect(ungrouped.layers.every((l) => l.groupId === undefined)).toBe(true);
  });

  it('evaluates inherited visibility (Photo & Video independently) and lock non-destructively', () => {
    const doc = makeDocWith4Layers();
    doc.layers[1].visible = false; // Individually hidden in Photo
    doc.layers[0].visibleInVideo = false; // Individually hidden in Video
    const { doc: grouped, group } = createGroupFromLayers(doc, ['l1', 'l2']);

    // Initially group is visible in both modes
    const l1 = grouped.layers.find((l) => l.id === 'l1')!;
    const l2 = grouped.layers.find((l) => l.id === 'l2')!;
    expect(isLayerEffectivelyVisible(grouped, l1, 'photo')).toBe(true);
    expect(isLayerEffectivelyVisible(grouped, l2, 'photo')).toBe(false);
    expect(isLayerEffectivelyVisible(grouped, l1, 'video')).toBe(false);
    expect(isLayerEffectivelyVisible(grouped, l2, 'video')).toBe(true);

    // Hide group in Photo mode only -> both hidden in Photo, Video unchanged!
    const photoHiddenDoc: ProjectDocument = {
      ...grouped,
      groups: grouped.groups!.map((g) => (g.id === group!.id ? { ...g, visible: false } : g)),
    };
    expect(isLayerEffectivelyVisible(photoHiddenDoc, l1, 'photo')).toBe(false);
    expect(isLayerEffectivelyVisible(photoHiddenDoc, l2, 'photo')).toBe(false);
    expect(isLayerEffectivelyVisible(photoHiddenDoc, l2, 'video')).toBe(true);

    // Re-show group in Photo -> l2 stays individually hidden (non-destructive!)
    expect(l1.visible).toBe(true);
    expect(l2.visible).toBe(false);

    // Lock group -> both effectively locked without mutating child.locked
    const lockedDoc: ProjectDocument = {
      ...grouped,
      groups: grouped.groups!.map((g) => (g.id === group!.id ? { ...g, locked: true } : g)),
    };
    expect(isLayerEffectivelyLocked(lockedDoc, l1)).toBe(true);
    expect(isLayerEffectivelyLocked(lockedDoc, l2)).toBe(true);
    expect(l1.locked).toBe(false);
  });

  it('snapshots groups cleanly in createDocumentPatchCommand undo/redo', () => {
    const beforeDoc = makeDocWith4Layers();
    const { doc: afterDoc, group } = createGroupFromLayers(beforeDoc, ['l1', 'l2']);
    const cmd = createDocumentPatchCommand({
      label: 'Create Group',
      beforeDoc,
      afterDoc,
    });

    const executed = cmd.execute(beforeDoc);
    expect(executed.groups?.length).toBe(1);
    expect(executed.groups?.[0].id).toBe(group!.id);

    const undone = cmd.undo(executed);
    expect(undone.groups ?? []).toEqual([]);
    expect(undone.layers.every((l) => l.groupId === undefined)).toBe(true);
  });

  it('persists groups and layer groupId through .ravenscrap.zip archive round-trip', async () => {
    const base = makeDocWith4Layers();
    const { doc: grouped, group } = createGroupFromLayers(base, ['l1', 'l3']);
    grouped.groups = grouped.groups!.map((g) =>
      g.id === group!.id
        ? {
            ...g,
            name: 'Hero Collage',
            collapsed: true,
            visible: false,
            visibleInVideo: true,
            locked: true,
            rotation: 0.45,
          }
        : g
    );

    const fakePng = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], {
      type: 'image/png',
    });
    const zipBlob = await createProjectZipArchive(grouped, async () => fakePng);
    const restored = await parseProjectZipArchive(await zipBlob.arrayBuffer());

    expect(restored.document.groups?.length).toBe(1);
    const rg = restored.document.groups![0];
    expect(rg.name).toBe('Hero Collage');
    expect(rg.collapsed).toBe(true);
    expect(rg.visible).toBe(false);
    expect(rg.visibleInVideo).toBe(true);
    expect(rg.locked).toBe(true);
    expect(Math.abs((rg.rotation ?? 0) - 0.45)).toBeLessThan(1e-9);
    expect(
      restored.document.layers.filter((l) => l.groupId === rg.id).map((l) => l.id)
    ).toEqual(['l1', 'l3']);

    // Normalize handles broken/corrupted group references cleanly
    const broken: ProjectDocument = {
      ...restored.document,
      layers: restored.document.layers.map((l) =>
        l.id === 'l2' ? { ...l, groupId: 'nonexistent_group' } : l
      ),
    };
    const fixed = normalizeLayerGroups(broken);
    expect(fixed.layers.find((l) => l.id === 'l2')?.groupId).toBeUndefined();
  });
});

describe('Develop Settings Clipboard & Selective Module Merge', () => {
  it('exhaustively merges all 6 modules, supports selective paste, and maintains deep-clone isolation', () => {
    const src = createDefaultColorAdjustments();
    src.preset = 'matte-cinema';
    src.temperature = 28;
    src.exposure = 0.75;
    src.contrast = 22;
    src.curves.master = [
      [0, 0],
      [0.4, 0.55],
      [1, 1],
    ];
    src.hsl.orange = { hue: 12, saturation: 25, luminance: -8 };
    src.grading.shadows = { hue: 215, saturation: 34, luminance: -10 };
    src.details.clarity = 35;
    src.details.dehaze = 18;
    src.details.grain = { amount: 42, size: 60, roughness: 70 };

    expect(getModifiedDevelopModules(src)).toEqual([...ALL_DEVELOP_MODULES]);
    expect(isDevelopModuleModified(createDefaultColorAdjustments(), 'tone')).toBe(false);

    const target = createDefaultColorAdjustments();
    target.exposure = -0.5;
    target.details.clarity = -10;
    target.details.grain = { amount: 15, size: 40, roughness: 50 };

    // Selective paste: only curves + grain
    const partial = mergeDevelopSettings(target, src, ['curves', 'grain']);
    expect(partial.exposure).toBe(-0.5); // tone untouched
    expect(partial.preset).toBe('none'); // tone untouched
    expect(partial.details.clarity).toBe(-10); // details untouched
    expect(partial.hsl.orange.saturation).toBe(0); // hsl untouched
    expect(partial.grading.shadows.saturation).toBe(0); // grading untouched
    expect(partial.curves.master.length).toBe(3);
    expect(partial.curves.master[1][1]).toBe(0.55);
    expect(partial.details.grain).toEqual({ amount: 42, size: 60, roughness: 70 });

    // Full merge via clipboard
    const clip = createDevelopClipboard({
      settings: src,
      sourceLabel: 'Photo 1',
    });
    const full = mergeDevelopSettings(target, clip.settings, clip.includedModules);
    expect(full).toEqual(src);

    // Deep-clone isolation: mutating source or clipboard MUST NOT mutate merged result
    src.curves.master[1][1] = 0.99;
    src.hsl.orange.hue = -90;
    src.grading.shadows.saturation = 99;
    src.details.grain.amount = 99;
    clip.settings.curves.master[1][1] = 0.11;

    expect(partial.curves.master[1][1]).toBe(0.55);
    expect(full.curves.master[1][1]).toBe(0.55);
    expect(full.hsl.orange.hue).toBe(12);
    expect(full.grading.shadows.saturation).toBe(34);
    expect(full.details.grain.amount).toBe(42);
  });
});
