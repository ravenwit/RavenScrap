import {
  cloneColorAdjustments,
  type FragmentLayer,
  type LayerGroup,
  type ProjectDocument,
} from './types';

export type LayerStackBlock =
  | {
      kind: 'layer';
      layer: FragmentLayer;
      docIndex: number;
    }
  | {
      kind: 'group';
      group: LayerGroup;
      /** Bottom-to-top member entries in `doc.layers` (always contiguous). */
      members: Array<{ layer: FragmentLayer; docIndex: number }>;
      startIndex: number;
      endIndex: number;
    };

export function getGroupById(
  doc: Pick<ProjectDocument, 'groups'>,
  groupId: string | undefined | null
): LayerGroup | undefined {
  if (!groupId || !doc.groups || doc.groups.length === 0) return undefined;
  return doc.groups.find((g) => g.id === groupId);
}

export function getGroupForLayer(
  doc: Pick<ProjectDocument, 'groups'>,
  layer: Pick<FragmentLayer, 'groupId'> | undefined | null
): LayerGroup | undefined {
  if (!layer?.groupId) return undefined;
  return getGroupById(doc, layer.groupId);
}

export function getGroupLayers(
  doc: Pick<ProjectDocument, 'layers'>,
  groupId: string
): FragmentLayer[] {
  return doc.layers.filter((l) => l.groupId === groupId);
}

export function getGroupMemberIds(
  doc: Pick<ProjectDocument, 'layers'>,
  groupId: string
): string[] {
  return doc.layers.filter((l) => l.groupId === groupId).map((l) => l.id);
}

/**
 * Single source of truth for hierarchical non-destructive visibility.
 * A layer is visible iff BOTH the layer itself and its parent group (if any) are visible in `mode`.
 */
export function isLayerEffectivelyVisible(
  doc: Pick<ProjectDocument, 'groups'>,
  layer: Pick<FragmentLayer, 'visible' | 'visibleInVideo' | 'groupId'>,
  mode: 'photo' | 'video' = 'photo'
): boolean {
  const selfVisible =
    mode === 'video' ? layer.visibleInVideo !== false : Boolean(layer.visible);
  if (!selfVisible) return false;
  const group = getGroupForLayer(doc, layer);
  if (!group) return true;
  return mode === 'video' ? group.visibleInVideo !== false : Boolean(group.visible);
}

/**
 * Single source of truth for hierarchical non-destructive locking.
 * A layer is locked iff EITHER the layer itself OR its parent group is locked.
 */
export function isLayerEffectivelyLocked(
  doc: Pick<ProjectDocument, 'groups'>,
  layer: Pick<FragmentLayer, 'locked' | 'groupId'>
): boolean {
  if (layer.locked) return true;
  const group = getGroupForLayer(doc, layer);
  return Boolean(group?.locked);
}

export function isGroupVisibleInMode(
  group: Pick<LayerGroup, 'visible' | 'visibleInVideo'>,
  mode: 'photo' | 'video' = 'photo'
): boolean {
  return mode === 'video' ? group.visibleInVideo !== false : Boolean(group.visible);
}

export function computeNextGroupName(existingGroups: readonly LayerGroup[] = []): string {
  const used = new Set(existingGroups.map((g) => g.name.trim()));
  let n = 1;
  while (used.has(`Group ${n}`)) n++;
  return `Group ${n}`;
}

/**
 * Enforces document group invariants:
 * 1. Strips dangling `layer.groupId` references pointing to non-existent groups.
 * 2. Prunes groups that have zero member layers remaining.
 * 3. Guarantees every group's member layers occupy a single contiguous z-order slice in `doc.layers`,
 *    anchoring any split group at its highest member index while preserving relative bottom-to-top order.
 * 4. Normalizes optional fields (`visibleInVideo`, `rotation`).
 */
export function normalizeLayerGroups(doc: ProjectDocument): ProjectDocument {
  const rawGroups = doc.groups ?? [];
  if (rawGroups.length === 0) {
    const hasDangling = doc.layers.some((l) => l.groupId !== undefined);
    if (!hasDangling && doc.groups === undefined) return doc;
    return {
      ...doc,
      groups: undefined,
      layers: hasDangling
        ? doc.layers.map((l) => (l.groupId !== undefined ? { ...l, groupId: undefined } : l))
        : doc.layers,
    };
  }

  const groupMap = new Map<string, LayerGroup>();
  for (const g of rawGroups) {
    if (!g || !g.id) continue;
    groupMap.set(g.id, {
      id: g.id,
      name: g.name || 'Group',
      visible: g.visible !== false,
      visibleInVideo: g.visibleInVideo ?? true,
      locked: Boolean(g.locked),
      collapsed: Boolean(g.collapsed),
      rotation: Number.isFinite(g.rotation) ? g.rotation : 0,
    });
  }

  // Strip dangling groupIds
  const cleanedLayers = doc.layers.map((l) =>
    l.groupId && !groupMap.has(l.groupId) ? { ...l, groupId: undefined } : l
  );

  // Measure highest member index per group so any non-contiguous group gathers cleanly at its topmost member
  const membersByGroup = new Map<string, FragmentLayer[]>();
  const topIndexByGroup = new Map<string, number>();
  for (let i = 0; i < cleanedLayers.length; i++) {
    const l = cleanedLayers[i];
    if (!l.groupId) continue;
    const list = membersByGroup.get(l.groupId) ?? [];
    list.push(l);
    membersByGroup.set(l.groupId, list);
    topIndexByGroup.set(l.groupId, i);
  }

  const nextLayers: FragmentLayer[] = [];
  for (let i = 0; i < cleanedLayers.length; i++) {
    const l = cleanedLayers[i];
    if (!l.groupId) {
      nextLayers.push(l);
      continue;
    }
    if (topIndexByGroup.get(l.groupId) === i) {
      const members = membersByGroup.get(l.groupId);
      if (members) {
        nextLayers.push(...members);
      }
    }
  }

  const nextGroups = Array.from(groupMap.values()).filter((g) =>
    membersByGroup.has(g.id)
  );

  return {
    ...doc,
    layers: nextLayers,
    groups: nextGroups.length > 0 ? nextGroups : undefined,
  };
}

/**
 * Partitions `doc.layers` (bottom-to-top) into contiguous top-level blocks (either a standalone layer
 * or a LayerGroup with all its contiguous members). Assumes `doc` satisfies group contiguity.
 */
export function buildLayerStackBlocks(doc: ProjectDocument): LayerStackBlock[] {
  const blocks: LayerStackBlock[] = [];
  const groupMap = new Map<string, LayerGroup>();
  for (const g of doc.groups ?? []) {
    groupMap.set(g.id, g);
  }

  let i = 0;
  while (i < doc.layers.length) {
    const layer = doc.layers[i];
    const group = layer.groupId ? groupMap.get(layer.groupId) : undefined;
    if (!group) {
      blocks.push({ kind: 'layer', layer, docIndex: i });
      i++;
      continue;
    }

    const startIndex = i;
    const members: Array<{ layer: FragmentLayer; docIndex: number }> = [];
    while (i < doc.layers.length && doc.layers[i].groupId === group.id) {
      members.push({ layer: doc.layers[i], docIndex: i });
      i++;
    }
    blocks.push({
      kind: 'group',
      group,
      members,
      startIndex,
      endIndex: i - 1,
    });
  }

  return blocks;
}

/**
 * Groups `layerIds` into a new LayerGroup positioned at the highest selected layer's z-index
 * (Photoshop `Cmd/Ctrl+G` semantics), keeping relative bottom-to-top order of selected layers.
 */
export function createGroupFromLayers(
  doc: ProjectDocument,
  layerIds: readonly string[],
  options?: {
    groupId?: string;
    name?: string;
  }
): { doc: ProjectDocument; group: LayerGroup | null; memberIds: string[] } {
  const targetSet = new Set(layerIds);
  const selectedEntries = doc.layers
    .map((layer, index) => ({ layer, index }))
    .filter((e) => targetSet.has(e.layer.id));

  if (selectedEntries.length === 0) {
    return { doc, group: null, memberIds: [] };
  }

  const groupId =
    options?.groupId ??
    `group_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const group: LayerGroup = {
    id: groupId,
    name: options?.name?.trim() || computeNextGroupName(doc.groups),
    visible: true,
    visibleInVideo: true,
    locked: false,
    collapsed: false,
    rotation: 0,
  };

  const highestIdx = selectedEntries[selectedEntries.length - 1].index;
  const groupedSlice = selectedEntries.map((e) => ({
    ...e.layer,
    groupId,
  }));

  const nextLayers: FragmentLayer[] = [];
  for (let i = 0; i < doc.layers.length; i++) {
    const l = doc.layers[i];
    if (i === highestIdx) {
      nextLayers.push(...groupedSlice);
    } else if (!targetSet.has(l.id)) {
      nextLayers.push(l);
    }
  }

  const rawNext: ProjectDocument = {
    ...doc,
    layers: nextLayers,
    groups: [...(doc.groups ?? []), group],
  };

  return {
    doc: normalizeLayerGroups(rawNext),
    group,
    memberIds: groupedSlice.map((l) => l.id),
  };
}

/**
 * Dissolves `groupId`, releasing all its member layers in place at their exact z-order positions.
 */
export function ungroupLayersInDoc(
  doc: ProjectDocument,
  groupId: string
): { doc: ProjectDocument; releasedLayerIds: string[] } {
  const releasedLayerIds: string[] = [];
  const nextLayers = doc.layers.map((l) => {
    if (l.groupId === groupId) {
      releasedLayerIds.push(l.id);
      return { ...l, groupId: undefined };
    }
    return l;
  });
  const nextGroups = (doc.groups ?? []).filter((g) => g.id !== groupId);

  return {
    doc: normalizeLayerGroups({
      ...doc,
      layers: nextLayers,
      groups: nextGroups.length > 0 ? nextGroups : undefined,
    }),
    releasedLayerIds,
  };
}

/**
 * Moves a layer into an existing group (placing it at the top of that group's contiguous slice).
 */
export function moveLayerIntoGroup(
  doc: ProjectDocument,
  layerId: string,
  targetGroupId: string
): ProjectDocument {
  const targetGroup = getGroupById(doc, targetGroupId);
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!targetGroup || !layer || layer.groupId === targetGroupId) return doc;

  const remaining = doc.layers.filter((l) => l.id !== layerId);
  let lastGroupMemberIdx = -1;
  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i].groupId === targetGroupId) {
      lastGroupMemberIdx = i;
    }
  }

  const updatedLayer: FragmentLayer = { ...layer, groupId: targetGroupId };
  const nextLayers = remaining.slice();
  if (lastGroupMemberIdx >= 0) {
    nextLayers.splice(lastGroupMemberIdx + 1, 0, updatedLayer);
  } else {
    nextLayers.push(updatedLayer);
  }

  return normalizeLayerGroups({
    ...doc,
    layers: nextLayers,
  });
}

/**
 * Removes a single layer from its current group, placing it directly above the group in z-order.
 */
export function removeLayerFromGroup(
  doc: ProjectDocument,
  layerId: string
): ProjectDocument {
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer || !layer.groupId) return doc;
  const oldGroupId = layer.groupId;

  const remaining = doc.layers.filter((l) => l.id !== layerId);
  let lastSiblingIdx = -1;
  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i].groupId === oldGroupId) {
      lastSiblingIdx = i;
    }
  }

  const released: FragmentLayer = { ...layer, groupId: undefined };
  const nextLayers = remaining.slice();
  if (lastSiblingIdx >= 0) {
    nextLayers.splice(lastSiblingIdx + 1, 0, released);
  } else {
    const origIdx = doc.layers.findIndex((l) => l.id === layerId);
    nextLayers.splice(Math.max(0, origIdx), 0, released);
  }

  return normalizeLayerGroups({
    ...doc,
    layers: nextLayers,
  });
}

/**
 * Moves a top-level stack block (either an ungrouped layer or an entire LayerGroup slice)
 * up (`direction === 'up'`, higher z-order) or down (`direction === 'down'`, lower z-order)
 * past the adjacent top-level block without ever tearing any group slice apart.
 */
export function reorderTopLevelBlock(
  doc: ProjectDocument,
  blockKey: { kind: 'layer'; layerId: string } | { kind: 'group'; groupId: string },
  direction: 'up' | 'down'
): ProjectDocument {
  const blocks = buildLayerStackBlocks(doc);
  const idx = blocks.findIndex((b) =>
    blockKey.kind === 'group'
      ? b.kind === 'group' && b.group.id === blockKey.groupId
      : b.kind === 'layer' && b.layer.id === blockKey.layerId
  );
  if (idx === -1) return doc;
  const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
  if (targetIdx < 0 || targetIdx >= blocks.length) return doc;

  const reorderedBlocks = blocks.slice();
  const [moved] = reorderedBlocks.splice(idx, 1);
  reorderedBlocks.splice(targetIdx, 0, moved);

  const nextLayers: FragmentLayer[] = [];
  for (const b of reorderedBlocks) {
    if (b.kind === 'layer') nextLayers.push(b.layer);
    else nextLayers.push(...b.members.map((m) => m.layer));
  }

  return {
    ...doc,
    layers: nextLayers,
  };
}

/**
 * Reorders a grouped child layer up or down strictly within its parent group's contiguous slice.
 */
export function reorderLayerWithinGroup(
  doc: ProjectDocument,
  layerId: string,
  direction: 'up' | 'down'
): ProjectDocument {
  const idx = doc.layers.findIndex((l) => l.id === layerId);
  if (idx === -1) return doc;
  const layer = doc.layers[idx];
  if (!layer.groupId) {
    return reorderTopLevelBlock(doc, { kind: 'layer', layerId }, direction);
  }

  const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
  if (swapIdx < 0 || swapIdx >= doc.layers.length) return doc;
  if (doc.layers[swapIdx].groupId !== layer.groupId) return doc;

  const nextLayers = doc.layers.slice();
  const tmp = nextLayers[idx];
  nextLayers[idx] = nextLayers[swapIdx];
  nextLayers[swapIdx] = tmp;
  return {
    ...doc,
    layers: nextLayers,
  };
}

/**
 * Duplicates a LayerGroup and all its member layers in place directly above the original group,
 * offsetting each member by `offsetPx` while preserving relative layout, edge styles, Develop, and masks.
 */
export function duplicateGroupInDoc(
  doc: ProjectDocument,
  groupId: string,
  options?: {
    offsetPx?: number;
    idSeed?: string;
  }
): { doc: ProjectDocument; newGroup: LayerGroup | null; newMemberIds: string[] } {
  const origGroup = getGroupById(doc, groupId);
  if (!origGroup) return { doc, newGroup: null, newMemberIds: [] };

  const blocks = buildLayerStackBlocks(doc);
  const block = blocks.find((b) => b.kind === 'group' && b.group.id === groupId);
  if (!block || block.kind !== 'group' || block.members.length === 0) {
    return { doc, newGroup: null, newMemberIds: [] };
  }

  const offset = options?.offsetPx ?? 22;
  const seed = options?.idSeed ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const newGroupId = `group_dup_${seed}`;
  const newGroup: LayerGroup = {
    ...origGroup,
    id: newGroupId,
    name: `${origGroup.name} Copy`,
  };

  const clonedMembers: FragmentLayer[] = block.members.map(({ layer: orig }, i) => {
    const newLayerId = `layer_dup_${seed}_${i}`;
    return {
      ...orig,
      id: newLayerId,
      name: `${orig.name} Copy`,
      groupId: newGroupId,
      transform: {
        ...orig.transform,
        x: orig.transform.x + offset,
        y: orig.transform.y + offset,
      },
      edgeStyle: {
        ...orig.edgeStyle,
        params: { ...orig.edgeStyle.params },
      },
      appearance: {
        ...orig.appearance,
        shadow: { ...orig.appearance.shadow },
        color: cloneColorAdjustments(orig.appearance.color),
      },
      layerMask: orig.layerMask ? { ...orig.layerMask } : undefined,
      adjustmentMasks: orig.adjustmentMasks
        ? orig.adjustmentMasks.map((am, amIdx) => ({
            ...am,
            id: `${am.id}_dup_${seed}_${i}_${amIdx}`,
            develop: cloneColorAdjustments(am.develop),
          }))
        : [],
    };
  });

  const insertAt = block.endIndex + 1;
  const nextLayers = [
    ...doc.layers.slice(0, insertAt),
    ...clonedMembers,
    ...doc.layers.slice(insertAt),
  ];

  // Mirror unplacedLayerIds if all original members were unplaced
  let nextTimeline = doc.timeline;
  if (nextTimeline?.unplacedLayerIds && nextTimeline.unplacedLayerIds.length > 0) {
    const unplacedSet = new Set(nextTimeline.unplacedLayerIds);
    const addedUnplaced: string[] = [];
    block.members.forEach(({ layer }, i) => {
      if (unplacedSet.has(layer.id)) {
        addedUnplaced.push(clonedMembers[i].id);
      }
    });
    if (addedUnplaced.length > 0) {
      nextTimeline = {
        ...nextTimeline,
        unplacedLayerIds: [...nextTimeline.unplacedLayerIds, ...addedUnplaced],
      };
    }
  }

  return {
    doc: normalizeLayerGroups({
      ...doc,
      layers: nextLayers,
      groups: [...(doc.groups ?? []), newGroup],
      timeline: nextTimeline,
    }),
    newGroup,
    newMemberIds: clonedMembers.map((l) => l.id),
  };
}
