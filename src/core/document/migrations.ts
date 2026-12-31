import {
  TICKS_PER_SECOND,
  createDefaultTimeline,
  normalizeColorAdjustments,
  type FragmentLayer,
  type MediaAssetMeta,
  type PhotoToVideoFitMode,
  type ProjectDocument,
  type TimelineDocument,
  type TimelineTrack,
  type VideoClip,
} from '@core/document/types';
import { normalizeLayerGroups } from '@core/document/groups';
import { normalizeTimelineFps, toEvenDimension } from '@core/timeline/timebase';

function normalizePhotoFitMode(mode: unknown): PhotoToVideoFitMode {
  return mode === 'cover' || mode === 'native' ? mode : 'contain';
}

export function createDefaultTimelineDocument(
  layers: readonly FragmentLayer[] = [],
  assets: Record<string, MediaAssetMeta> = {},
  options?: {
    width?: number;
    height?: number;
    fps?: 12 | 24 | 25 | 30 | 50 | 60;
    durationTicks?: number;
    matchCanvasDimensions?: boolean;
    photoFitMode?: PhotoToVideoFitMode;
  }
): TimelineDocument {
  const base = createDefaultTimeline(
    10,
    options?.width ?? 1920,
    options?.height ?? 1080,
    options?.fps ?? 30,
    options?.matchCanvasDimensions ?? false,
    normalizePhotoFitMode(options?.photoFitMode)
  );

  let durationTicks = options?.durationTicks ?? base.durationTicks;
  const videoTracks: TimelineTrack[] = [];
  const videoClips: VideoClip[] = [];

  if (layers.length === 0) {
    return {
      ...base,
      durationTicks: Math.max(TICKS_PER_SECOND, durationTicks),
    };
  }

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const asset = assets[layer.assetId];
    const clipDur =
      layer.mediaKind === 'video' && asset?.durationTicks && asset.durationTicks > 0
        ? Math.round(asset.durationTicks)
        : durationTicks;
    if (clipDur > durationTicks) {
      durationTicks = clipDur;
    }

    const trackId = i === 0 ? 'track_v1' : `track_v${i + 1}`;
    videoTracks.push({
      id: trackId,
      kind: 'video',
      name: `V${i + 1}`,
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    });

    videoClips.push({
      id: `vclip_${layer.id}`,
      trackId,
      layerId: layer.id,
      inTick: 0,
      outTick: Math.max(20, clipDur),
      sourceInTick: 0,
      speed: 1,
      syncTransformWithPhoto: true,
      keyframes: {},
    });
  }

  const audioTrack: TimelineTrack = {
    id: 'track_a1',
    kind: 'audio',
    name: 'A1',
    muted: false,
    solo: false,
    locked: false,
    visible: true,
  };

  return {
    width: toEvenDimension(base.width),
    height: toEvenDimension(base.height),
    matchCanvasDimensions: base.matchCanvasDimensions,
    photoFitMode: base.photoFitMode,
    fps: normalizeTimelineFps(base.fps),
    durationTicks: Math.max(TICKS_PER_SECOND, Math.round(durationTicks)),
    tracks: [...videoTracks, audioTrack],
    videoClips,
    audioClips: [],
    markers: [],
  };
}

/**
 * Returns a deduplicated list of layer IDs that still exist in `doc.layers` and are not
 * currently referenced by any `VideoClip` on the timeline.
 */
export function normalizeUnplacedLayerIds(
  layerIds: ReadonlySet<string>,
  placedLayerIds: ReadonlySet<string>,
  raw: readonly string[] | undefined
): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of raw) {
    if (!layerIds.has(id) || placedLayerIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Ensures every newly added or unmigrated FragmentLayer in `doc.layers` has a corresponding
 * VideoClip on a valid video track (while respecting `timeline.unplacedLayerIds` for layers
 * explicitly removed from the timeline), removes orphaned VideoClips whose layer was deleted,
 * and guarantees at least V1 + A1 exist.
 */
export function syncTimelineWithLayers(doc: ProjectDocument): ProjectDocument {
  const existingTimeline = doc.timeline;
  if (!existingTimeline) {
    return {
      ...doc,
      schemaVersion: 2,
      timeline: createDefaultTimelineDocument(doc.layers, doc.assets, {
        width: toEvenDimension(doc.canvas.width),
        height: toEvenDimension(doc.canvas.height),
        matchCanvasDimensions: true,
        photoFitMode: 'contain',
      }),
    };
  }

  const layerIds = new Set(doc.layers.map((l) => l.id));
  const tracks = existingTimeline.tracks.slice();

  // Guarantee at least one video track and one audio track
  if (!tracks.some((t) => t.kind === 'video')) {
    tracks.unshift({
      id: 'track_v1',
      kind: 'video',
      name: 'V1',
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    });
  }
  if (!tracks.some((t) => t.kind === 'audio')) {
    tracks.push({
      id: 'track_a1',
      kind: 'audio',
      name: 'A1',
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    });
  }

  const validTrackIds = new Set(tracks.map((t) => t.id));
  const fallbackVideoTrackId = tracks.find((t) => t.kind === 'video')!.id;

  // Drop clips referencing deleted layers and fix invalid track references
  const videoClips = existingTimeline.videoClips
    .filter((c) => layerIds.has(c.layerId))
    .map((c) =>
      validTrackIds.has(c.trackId) ? c : { ...c, trackId: fallbackVideoTrackId }
    );

  const clipLayerIds = new Set(videoClips.map((c) => c.layerId));
  const unplacedList = normalizeUnplacedLayerIds(
    layerIds,
    clipLayerIds,
    existingTimeline.unplacedLayerIds
  );
  const unplacedSet = new Set(unplacedList);
  let durationTicks = Math.max(TICKS_PER_SECOND, Math.round(existingTimeline.durationTicks));

  // Auto-stack any new layers that don't yet have a VideoClip (and were not explicitly unplaced)
  for (const layer of doc.layers) {
    if (clipLayerIds.has(layer.id) || unplacedSet.has(layer.id)) continue;

    const existingVideoTracks = tracks.filter((t) => t.kind === 'video');
    // Pick the first empty video track if available, otherwise allocate V(n+1)
    let targetTrack = existingVideoTracks.find(
      (t) => !t.locked && !videoClips.some((c) => c.trackId === t.id)
    );
    if (!targetTrack) {
      const nextNum = existingVideoTracks.length + 1;
      const newTrackId = `track_v${nextNum}_${Math.random().toString(36).slice(2, 5)}`;
      targetTrack = {
        id: newTrackId,
        kind: 'video',
        name: `V${nextNum}`,
        muted: false,
        solo: false,
        locked: false,
        visible: true,
      };
      // Insert video tracks before audio tracks so track ordering stays V1..Vn then A1..An
      const firstAudioIdx = tracks.findIndex((t) => t.kind === 'audio');
      if (firstAudioIdx >= 0) {
        tracks.splice(firstAudioIdx, 0, targetTrack);
      } else {
        tracks.push(targetTrack);
      }
    }

    const asset = doc.assets[layer.assetId];
    const clipOut =
      layer.mediaKind === 'video' && asset?.durationTicks && asset.durationTicks > 0
        ? Math.round(asset.durationTicks)
        : durationTicks;
    if (clipOut > durationTicks) {
      durationTicks = clipOut;
    }

    videoClips.push({
      id: `vclip_${layer.id}`,
      trackId: targetTrack.id,
      layerId: layer.id,
      inTick: 0,
      outTick: Math.max(20, clipOut),
      sourceInTick: 0,
      speed: 1,
      syncTransformWithPhoto: true,
      keyframes: {},
    });
    clipLayerIds.add(layer.id);
  }

  // Clean up audioClips linkedVideoClipId if that video clip no longer exists
  const validVideoClipIds = new Set(videoClips.map((c) => c.id));
  const fallbackAudioTrackId = tracks.find((t) => t.kind === 'audio')!.id;
  const audioClips = existingTimeline.audioClips.map((ac) => ({
    ...ac,
    trackId: validTrackIds.has(ac.trackId) ? ac.trackId : fallbackAudioTrackId,
    linkedVideoClipId:
      ac.linkedVideoClipId && validVideoClipIds.has(ac.linkedVideoClipId)
        ? ac.linkedVideoClipId
        : undefined,
  }));

  for (const vc of videoClips) {
    if (vc.outTick > durationTicks) durationTicks = vc.outTick;
  }
  for (const ac of audioClips) {
    if (ac.outTick > durationTicks) durationTicks = ac.outTick;
  }

  const matchCanvasDimensions = Boolean(existingTimeline.matchCanvasDimensions);
  const resolvedWidth = matchCanvasDimensions
    ? toEvenDimension(doc.canvas.width)
    : toEvenDimension(existingTimeline.width);
  const resolvedHeight = matchCanvasDimensions
    ? toEvenDimension(doc.canvas.height)
    : toEvenDimension(existingTimeline.height);

  const nextUnplaced = normalizeUnplacedLayerIds(layerIds, clipLayerIds, unplacedList);

  return {
    ...doc,
    schemaVersion: 2,
    timeline: {
      ...existingTimeline,
      width: resolvedWidth,
      height: resolvedHeight,
      matchCanvasDimensions,
      photoFitMode: normalizePhotoFitMode(existingTimeline.photoFitMode),
      fps: normalizeTimelineFps(existingTimeline.fps),
      durationTicks: Math.max(TICKS_PER_SECOND, Math.round(durationTicks)),
      tracks,
      videoClips,
      audioClips,
      markers: existingTimeline.markers ?? [],
      unplacedLayerIds: nextUnplaced.length > 0 ? nextUnplaced : undefined,
    },
  };
}

/**
 * Lossless v1 -> v2 document hydrator.
 * - Preserves every existing Photo Mode field verbatim.
 * - Normalizes Develop color settings and MediaAssetMeta.kind.
 * - Auto-hydrates a default TimelineDocument stacking existing photo layers on V1..Vn spanning [0, durationTicks].
 */
export function hydrateProjectDocument(doc: ProjectDocument): ProjectDocument {
  const normalizedAssets: Record<string, MediaAssetMeta> = {};
  for (const [assetId, meta] of Object.entries(doc.assets ?? {})) {
    const inferredKind =
      meta.kind ??
      (meta.isMaskAsset
        ? 'mask'
        : meta.mimeType?.startsWith('video/')
          ? 'video'
          : meta.mimeType?.startsWith('audio/')
            ? 'audio'
            : 'image');
    normalizedAssets[assetId] = {
      ...meta,
      kind: inferredKind,
      storageMode: meta.storageMode ?? 'indexeddb',
    };
  }

  const normalizedLayers: FragmentLayer[] = (doc.layers ?? []).map((layer) => {
    const asset = normalizedAssets[layer.assetId];
    const mediaKind: 'image' | 'video' =
      layer.mediaKind ?? (asset?.kind === 'video' ? 'video' : 'image');

    return {
      ...layer,
      mediaKind,
      visibleInVideo: layer.visibleInVideo ?? true,
      appearance: {
        ...layer.appearance,
        color: normalizeColorAdjustments(layer.appearance?.color),
      },
      adjustmentMasks: (layer.adjustmentMasks ?? []).map((am) => ({
        ...am,
        develop: normalizeColorAdjustments(am.develop),
      })),
    };
  });

  const hydratedBase: ProjectDocument = normalizeLayerGroups({
    ...doc,
    schemaVersion: 2,
    assets: normalizedAssets,
    layers: normalizedLayers,
  });

  return syncTimelineWithLayers(hydratedBase);
}
