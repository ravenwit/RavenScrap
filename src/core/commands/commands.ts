import {
  cloneColorAdjustments,
  type CanvasConfig,
  type FragmentLayer,
  type ImageAssetMeta,
  type ProjectDocument,
} from '@core/document/types';
import type { DocumentCommand } from './history';

function uid(prefix = 'cmd'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Generic snapshot-diff command on `layers` (and optionally `assets` or `canvas`),
 * storing only lightweight JSON metadata/polygons (a few KB per step, zero pixel buffers)
 * and supporting seamless gesture coalescing!
 */
export function createDocumentPatchCommand(params: {
  label: string;
  coalesceKey?: string;
  beforeDoc: ProjectDocument;
  afterDoc: ProjectDocument;
  timestamp?: number;
}): DocumentCommand {
  const {
    label,
    coalesceKey,
    beforeDoc,
    afterDoc,
    timestamp = Date.now(),
  } = params;

  const beforeSnapshot = {
    schemaVersion: beforeDoc.schemaVersion,
    canvas: beforeDoc.canvas,
    assets: beforeDoc.assets,
    layers: beforeDoc.layers,
    timeline: beforeDoc.timeline,
    name: beforeDoc.name,
  };

  const afterSnapshot = {
    schemaVersion: afterDoc.schemaVersion,
    canvas: afterDoc.canvas,
    assets: afterDoc.assets,
    layers: afterDoc.layers,
    timeline: afterDoc.timeline,
    name: afterDoc.name,
  };

  const buildCmd = (
    snapBefore: typeof beforeSnapshot,
    snapAfter: typeof afterSnapshot,
    ts: number
  ): DocumentCommand => ({
    id: uid(),
    label,
    coalesceKey,
    timestamp: ts,
    execute(doc: ProjectDocument): ProjectDocument {
      return {
        ...doc,
        schemaVersion: snapAfter.schemaVersion,
        name: snapAfter.name,
        canvas: snapAfter.canvas,
        assets: snapAfter.assets,
        layers: snapAfter.layers,
        timeline: snapAfter.timeline,
      };
    },
    undo(doc: ProjectDocument): ProjectDocument {
      return {
        ...doc,
        schemaVersion: snapBefore.schemaVersion,
        name: snapBefore.name,
        canvas: snapBefore.canvas,
        assets: snapBefore.assets,
        layers: snapBefore.layers,
        timeline: snapBefore.timeline,
      };
    },
    merge(next: DocumentCommand): DocumentCommand | null {
      // Replay next onto a dummy doc to capture its target snapshot cleanly
      const nextAfter = next.execute({
        id: beforeDoc.id,
        updatedAt: next.timestamp,
        ...snapAfter,
      });
      return buildCmd(
        snapBefore,
        {
          schemaVersion: nextAfter.schemaVersion,
          canvas: nextAfter.canvas,
          assets: nextAfter.assets,
          layers: nextAfter.layers,
          timeline: nextAfter.timeline,
          name: nextAfter.name,
        },
        next.timestamp
      );
    },
  });

  return buildCmd(beforeSnapshot, afterSnapshot, timestamp);
}

export function createAddPhotosCommand(
  doc: ProjectDocument,
  newAssets: ImageAssetMeta[],
  newLayers: FragmentLayer[]
): DocumentCommand {
  const updatedAssets = { ...doc.assets };
  for (const a of newAssets) {
    updatedAssets[a.id] = a;
  }
  const afterDoc: ProjectDocument = {
    ...doc,
    assets: updatedAssets,
    layers: [...doc.layers, ...newLayers],
  };
  return createDocumentPatchCommand({
    label: newLayers.length === 1 ? `Add Photo "${newLayers[0].name}"` : `Add ${newLayers.length} Photos`,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createReplaceLayerCommand(
  doc: ProjectDocument,
  targetLayerId: string,
  replacements: FragmentLayer[],
  label: string,
  coalesceKey?: string
): DocumentCommand {
  const idx = doc.layers.findIndex((l) => l.id === targetLayerId);
  if (idx === -1) {
    return createDocumentPatchCommand({ label, beforeDoc: doc, afterDoc: doc });
  }
  const nextLayers = [
    ...doc.layers.slice(0, idx),
    ...replacements,
    ...doc.layers.slice(idx + 1),
  ];
  return createDocumentPatchCommand({
    label,
    coalesceKey,
    beforeDoc: doc,
    afterDoc: { ...doc, layers: nextLayers },
  });
}

export function createUpdateLayerCommand(
  doc: ProjectDocument,
  layerId: string,
  updater: (layer: FragmentLayer) => FragmentLayer,
  label: string,
  coalesceKey?: string
): DocumentCommand {
  const nextLayers = doc.layers.map((l) => (l.id === layerId ? updater(l) : l));
  return createDocumentPatchCommand({
    label,
    coalesceKey,
    beforeDoc: doc,
    afterDoc: { ...doc, layers: nextLayers },
  });
}

export function createDeleteLayersCommand(
  doc: ProjectDocument,
  layerIds: string[]
): DocumentCommand {
  const idSet = new Set(layerIds);
  const nextLayers = doc.layers.filter((l) => !idSet.has(l.id));
  return createDocumentPatchCommand({
    label: layerIds.length === 1 ? 'Delete Piece' : `Delete ${layerIds.length} Pieces`,
    beforeDoc: doc,
    afterDoc: { ...doc, layers: nextLayers },
  });
}

export function createDuplicateLayerCommand(
  doc: ProjectDocument,
  layerId: string,
  newId: string
): DocumentCommand {
  const idx = doc.layers.findIndex((l) => l.id === layerId);
  if (idx === -1) {
    return createDocumentPatchCommand({ label: 'Duplicate Piece', beforeDoc: doc, afterDoc: doc });
  }
  const orig = doc.layers[idx];
  const copy: FragmentLayer = {
    ...orig,
    id: newId,
    name: `${orig.name} Copy`,
    transform: {
      ...orig.transform,
      x: orig.transform.x + 22,
      y: orig.transform.y + 22,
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
      ? orig.adjustmentMasks.map((am, idx) => ({
          ...am,
          id: `${am.id}_dup_${idx}_${Date.now().toString(36)}`,
          develop: cloneColorAdjustments(am.develop),
        }))
      : [],
  };
  const nextLayers = [
    ...doc.layers.slice(0, idx + 1),
    copy,
    ...doc.layers.slice(idx + 1),
  ];
  return createDocumentPatchCommand({
    label: `Duplicate "${orig.name}"`,
    beforeDoc: doc,
    afterDoc: { ...doc, layers: nextLayers },
  });
}

export function createReorderLayersCommand(
  doc: ProjectDocument,
  fromIndex: number,
  toIndex: number
): DocumentCommand {
  if (
    fromIndex < 0 ||
    fromIndex >= doc.layers.length ||
    toIndex < 0 ||
    toIndex >= doc.layers.length ||
    fromIndex === toIndex
  ) {
    return createDocumentPatchCommand({ label: 'Reorder Layers', beforeDoc: doc, afterDoc: doc });
  }
  const nextLayers = doc.layers.slice();
  const [moved] = nextLayers.splice(fromIndex, 1);
  nextLayers.splice(toIndex, 0, moved);
  return createDocumentPatchCommand({
    label: `Reorder "${moved.name}"`,
    beforeDoc: doc,
    afterDoc: { ...doc, layers: nextLayers },
  });
}

export function createUpdateCanvasCommand(
  doc: ProjectDocument,
  updater: (canvas: CanvasConfig) => CanvasConfig,
  label = 'Update Canvas',
  coalesceKey?: string
): DocumentCommand {
  return createDocumentPatchCommand({
    label,
    coalesceKey,
    beforeDoc: doc,
    afterDoc: {
      ...doc,
      canvas: updater(doc.canvas),
    },
  });
}
