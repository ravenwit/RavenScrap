import {
  type AudioClip,
  type ClipTransition,
  type KeyframeEasing,
  type MaskAnimatableChannel,
  type PhotoToVideoFitMode,
  type ProjectDocument,
  type TimelineDocument,
  type TimelineFps,
  type TimelineMarker,
  type TimelineTrack,
  type Transform2D,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import { createDefaultTimelineDocument } from '@core/document/migrations';
import {
  getDefaultChannelValue,
  resolveClipBaseVideoTransform,
  videoTransformToPhotoTransform,
} from '@core/timeline/evaluator';
import {
  evaluateChannel,
  moveKeyframe,
  removeKeyframe,
  updateKeyframeEasing,
  upsertKeyframe,
  type CubicBezierTuple,
} from '@core/timeline/keyframes';
import {
  applyCollageMotionPreset,
  type CollageMotionPresetId,
} from '@core/timeline/motionPresets';
import {
  clampSpeed,
  normalizeTimelineFps,
  toEvenDimension,
} from '@core/timeline/timebase';
import {
  addTrack,
  deleteTimelineClips,
  moveAudioClip,
  moveVideoClip,
  placeLayerOnTimeline,
  razorSplitAtTick,
  relinkClipPair,
  removeTrack,
  rippleDeleteClip,
  slipAudioClip,
  slipVideoClip,
  trimAudioClip,
  trimVideoClip,
  unlinkClipPair,
  updateTrack,
  type PlaceLayerOnTimelineOptions,
} from '@core/timeline/trackOps';
import { createDocumentPatchCommand } from './commands';
import type { DocumentCommand } from './history';

function ensureTimeline(doc: ProjectDocument): TimelineDocument {
  return (
    doc.timeline ??
    createDefaultTimelineDocument(doc.layers, doc.assets, {
      width: toEvenDimension(doc.canvas.width),
      height: toEvenDimension(doc.canvas.height),
      matchCanvasDimensions: true,
      photoFitMode: 'contain',
    })
  );
}

function patchTimeline(
  doc: ProjectDocument,
  updater: (tl: TimelineDocument) => TimelineDocument,
  label: string,
  coalesceKey?: string
): DocumentCommand {
  const tl = ensureTimeline(doc);
  return createDocumentPatchCommand({
    label,
    coalesceKey,
    beforeDoc: doc,
    afterDoc: {
      ...doc,
      schemaVersion: 2,
      timeline: updater(tl),
    },
  });
}

export function createUpdateSequenceSettingsCommand(
  doc: ProjectDocument,
  patch: Partial<{
    width: number;
    height: number;
    matchCanvasDimensions: boolean;
    photoFitMode: PhotoToVideoFitMode;
    fps: TimelineFps;
    durationTicks: number;
  }>,
  label = 'Update Sequence Settings',
  coalesceKey?: string
): DocumentCommand {
  return patchTimeline(
    doc,
    (tl) => {
      const explicitResize = patch.width !== undefined || patch.height !== undefined;
      const nextMatch =
        patch.matchCanvasDimensions !== undefined
          ? patch.matchCanvasDimensions
          : explicitResize
            ? false
            : Boolean(tl.matchCanvasDimensions);

      const nextWidth = nextMatch
        ? toEvenDimension(doc.canvas.width)
        : patch.width !== undefined
          ? toEvenDimension(patch.width)
          : tl.width;
      const nextHeight = nextMatch
        ? toEvenDimension(doc.canvas.height)
        : patch.height !== undefined
          ? toEvenDimension(patch.height)
          : tl.height;

      const nextFitMode: PhotoToVideoFitMode =
        patch.photoFitMode === 'contain' ||
        patch.photoFitMode === 'cover' ||
        patch.photoFitMode === 'native'
          ? patch.photoFitMode
          : (tl.photoFitMode ?? 'contain');

      return {
        ...tl,
        width: nextWidth,
        height: nextHeight,
        matchCanvasDimensions: nextMatch,
        photoFitMode: nextFitMode,
        fps: patch.fps !== undefined ? normalizeTimelineFps(patch.fps) : tl.fps,
        durationTicks:
          patch.durationTicks !== undefined
            ? Math.max(600, Math.round(patch.durationTicks))
            : tl.durationTicks,
      };
    },
    label,
    coalesceKey
  );
}

export function createAddTrackCommand(
  doc: ProjectDocument,
  kind: 'video' | 'audio'
): DocumentCommand {
  const { doc: afterDoc, track } = addTrack(doc, kind);
  return createDocumentPatchCommand({
    label: `Add Track ${track.name}`,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createRemoveTrackCommand(
  doc: ProjectDocument,
  trackId: string
): DocumentCommand {
  const trackName = doc.timeline?.tracks.find((t) => t.id === trackId)?.name;
  const afterDoc = removeTrack(doc, trackId);
  return createDocumentPatchCommand({
    label: trackName ? `Remove Track ${trackName}` : 'Remove Track',
    beforeDoc: doc,
    afterDoc,
  });
}

export function createUpdateTrackCommand(
  doc: ProjectDocument,
  trackId: string,
  patch: Partial<Pick<TimelineTrack, 'name' | 'muted' | 'solo' | 'locked' | 'visible'>>,
  label = 'Update Track'
): DocumentCommand {
  const afterDoc = updateTrack(doc, trackId, patch);
  return createDocumentPatchCommand({
    label,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createTrimClipCommand(
  doc: ProjectDocument,
  clipKind: 'video' | 'audio',
  clipId: string,
  edge: 'in' | 'out',
  targetTick: number,
  coalesceKey?: string
): DocumentCommand {
  const afterDoc =
    clipKind === 'video'
      ? trimVideoClip(doc, clipId, edge, targetTick)
      : trimAudioClip(doc, clipId, edge, targetTick);
  return createDocumentPatchCommand({
    label: edge === 'in' ? 'Trim Clip In' : 'Trim Clip Out',
    coalesceKey,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createSlipClipCommand(
  doc: ProjectDocument,
  clipKind: 'video' | 'audio',
  clipId: string,
  deltaSourceTicks: number,
  coalesceKey?: string
): DocumentCommand {
  const afterDoc =
    clipKind === 'video'
      ? slipVideoClip(doc, clipId, deltaSourceTicks)
      : slipAudioClip(doc, clipId, deltaSourceTicks);
  return createDocumentPatchCommand({
    label: 'Slip Clip Media',
    coalesceKey,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createMoveClipCommand(
  doc: ProjectDocument,
  clipKind: 'video' | 'audio',
  clipId: string,
  newInTick: number,
  newTrackId?: string,
  coalesceKey?: string
): DocumentCommand {
  const afterDoc =
    clipKind === 'video'
      ? moveVideoClip(doc, clipId, newInTick, newTrackId)
      : moveAudioClip(doc, clipId, newInTick, newTrackId);
  return createDocumentPatchCommand({
    label: 'Move Clip',
    coalesceKey,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createRazorSplitCommand(
  doc: ProjectDocument,
  splitTick: number,
  targetClipIds?: string[]
): { command: DocumentCommand; createdClipIds: string[]; didSplit: boolean } {
  const res = razorSplitAtTick(doc, splitTick, { targetClipIds });
  return {
    command: createDocumentPatchCommand({
      label: 'Razor Split',
      beforeDoc: doc,
      afterDoc: res.doc,
    }),
    createdClipIds: res.createdClipIds,
    didSplit: res.didSplit,
  };
}

export function createDeleteClipsCommand(
  doc: ProjectDocument,
  clipIds: readonly string[],
  includeLinked = true
): DocumentCommand {
  const afterDoc = deleteTimelineClips(doc, clipIds, includeLinked);
  return createDocumentPatchCommand({
    label: clipIds.length === 1 ? 'Remove Clip from Timeline' : `Remove ${clipIds.length} Clips from Timeline`,
    beforeDoc: doc,
    afterDoc,
  });
}

export function createRippleDeleteClipCommand(
  doc: ProjectDocument,
  clipId: string
): DocumentCommand {
  const afterDoc = rippleDeleteClip(doc, clipId, true);
  return createDocumentPatchCommand({
    label: 'Ripple Delete Clip',
    beforeDoc: doc,
    afterDoc,
  });
}

export function createPlaceLayerOnTimelineCommand(
  doc: ProjectDocument,
  layerId: string,
  options: PlaceLayerOnTimelineOptions = {}
): { command: DocumentCommand; clipId: string | null } {
  const layerName = doc.layers.find((l) => l.id === layerId)?.name;
  const res = placeLayerOnTimeline(doc, layerId, options);
  return {
    command: createDocumentPatchCommand({
      label: layerName ? `Add "${layerName}" to Timeline` : 'Add Layer to Timeline',
      beforeDoc: doc,
      afterDoc: res.doc,
    }),
    clipId: res.videoClip?.id ?? null,
  };
}

export function createUnlinkClipCommand(
  doc: ProjectDocument,
  clipId: string
): DocumentCommand {
  return createDocumentPatchCommand({
    label: 'Unlink Audio & Video',
    beforeDoc: doc,
    afterDoc: unlinkClipPair(doc, clipId),
  });
}

export function createRelinkClipCommand(
  doc: ProjectDocument,
  videoClipId: string,
  audioClipId: string
): DocumentCommand {
  return createDocumentPatchCommand({
    label: 'Link Audio & Video',
    beforeDoc: doc,
    afterDoc: relinkClipPair(doc, videoClipId, audioClipId),
  });
}

/**
 * Updates a VideoClip's properties (speed, stopMotionFps, transitions, videoTransform, etc.).
 * Automatically mirrors speed onto a linked AudioClip when `speed` changes.
 */
export function createUpdateVideoClipCommand(
  doc: ProjectDocument,
  clipId: string,
  updater: (clip: VideoClip) => VideoClip,
  label = 'Update Video Clip',
  coalesceKey?: string
): DocumentCommand {
  return patchTimeline(
    doc,
    (tl) => {
      const target = tl.videoClips.find((c) => c.id === clipId);
      if (!target) return tl;
      const updated = updater(target);
      const speedChanged = updated.speed !== target.speed;
      const clampedUpdated: VideoClip = speedChanged
        ? { ...updated, speed: clampSpeed(updated.speed) }
        : updated;

      return {
        ...tl,
        videoClips: tl.videoClips.map((c) => (c.id === clipId ? clampedUpdated : c)),
        audioClips:
          speedChanged && clampedUpdated.linkedAudioClipId
            ? tl.audioClips.map((a) =>
                a.id === clampedUpdated.linkedAudioClipId
                  ? { ...a, speed: clampedUpdated.speed }
                  : a
              )
            : tl.audioClips,
      };
    },
    label,
    coalesceKey
  );
}

export function createUpdateAudioClipCommand(
  doc: ProjectDocument,
  clipId: string,
  updater: (clip: AudioClip) => AudioClip,
  label = 'Update Audio Clip',
  coalesceKey?: string
): DocumentCommand {
  return patchTimeline(
    doc,
    (tl) => ({
      ...tl,
      audioClips: tl.audioClips.map((a) => (a.id === clipId ? updater(a) : a)),
    }),
    label,
    coalesceKey
  );
}

export function createSetVideoClipTransitionCommand(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out',
  transition: ClipTransition | undefined
): DocumentCommand {
  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (c) => (edge === 'in' ? { ...c, transitionIn: transition } : { ...c, transitionOut: transition }),
    transition ? `Set ${transition.kind} (${edge})` : `Clear Transition (${edge})`
  );
}

/**
 * Sets or updates a video channel value at `tick`:
 * - Detaches `syncTransformWithPhoto = false` (capturing Video-space `videoTransform`).
 * - If `forceKeyframe` is true OR the channel already has keyframes, upserts a keyframe at `tick`.
 * - Otherwise updates the clip's static `videoTransform` (for transform channels) or inserts a single keyframe for non-transform channels.
 */
export function createSetVideoChannelValueCommand(
  doc: ProjectDocument,
  params: {
    clipId: string;
    channel: VideoAnimatableChannel;
    tick: number;
    value: number;
    forceKeyframe?: boolean;
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
    coalesceKey?: string;
  }
): DocumentCommand {
  const { clipId, channel, tick, value, forceKeyframe = false, easing, bezier, coalesceKey } = params;
  const tl = ensureTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  const layer = clip ? doc.layers.find((l) => l.id === clip.layerId) : undefined;
  if (!clip || !layer) {
    return createDocumentPatchCommand({ label: 'Set Motion Channel', beforeDoc: doc, afterDoc: doc });
  }

  const baseVideoTransform = resolveClipBaseVideoTransform(doc, clip, layer);
  const existingKfs = clip.keyframes[channel];
  const isAnimated = Boolean(existingKfs && existingKfs.length > 0);
  const isTransformChannel =
    channel === 'x' ||
    channel === 'y' ||
    channel === 'scaleX' ||
    channel === 'scaleY' ||
    channel === 'rotation' ||
    channel === 'anchorX' ||
    channel === 'anchorY';

  let nextVideoTransform: Transform2D = { ...baseVideoTransform };
  let nextKeyframes = { ...clip.keyframes };

  if (forceKeyframe || isAnimated || !isTransformChannel) {
    nextKeyframes = {
      ...nextKeyframes,
      [channel]: upsertKeyframe(existingKfs, {
        tick,
        value,
        easing,
        bezier,
      }),
    };
  } else {
    nextVideoTransform = {
      ...nextVideoTransform,
      [channel]: value,
    };
  }

  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (c) => ({
      ...c,
      syncTransformWithPhoto: false,
      videoTransform: nextVideoTransform,
      keyframes: nextKeyframes,
    }),
    `Adjust ${channel}`,
    coalesceKey
  );
}

/**
 * Toggles stopwatch animation on a video channel:
 * - Turning ON captures current evaluated value at `tick` as the initial keyframe.
 * - Turning OFF bakes current evaluated value into `videoTransform` (if transform channel) and clears keyframes.
 */
export function createToggleChannelStopwatchCommand(
  doc: ProjectDocument,
  clipId: string,
  channel: VideoAnimatableChannel,
  tick: number
): DocumentCommand {
  const tl = ensureTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  const layer = clip ? doc.layers.find((l) => l.id === clip.layerId) : undefined;
  if (!clip || !layer) {
    return createDocumentPatchCommand({ label: 'Toggle Stopwatch', beforeDoc: doc, afterDoc: doc });
  }

  const existing = clip.keyframes[channel];
  const baseTransform = resolveClipBaseVideoTransform(doc, clip, layer);
  const defVal = getDefaultChannelValue(doc, clip, layer, channel);
  const curVal = evaluateChannel(existing, tick, defVal);

  if (existing && existing.length > 0) {
    const nextKf = { ...clip.keyframes };
    delete nextKf[channel];
    const nextVideoTransform: Transform2D =
      channel === 'x' ||
      channel === 'y' ||
      channel === 'scaleX' ||
      channel === 'scaleY' ||
      channel === 'rotation' ||
      channel === 'anchorX' ||
      channel === 'anchorY'
        ? { ...baseTransform, [channel]: curVal }
        : baseTransform;

    return createUpdateVideoClipCommand(
      doc,
      clipId,
      (c) => ({
        ...c,
        syncTransformWithPhoto: false,
        videoTransform: nextVideoTransform,
        keyframes: nextKf,
      }),
      `Disable ${channel} Keyframes`
    );
  }

  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (c) => ({
      ...c,
      syncTransformWithPhoto: false,
      videoTransform: baseTransform,
      keyframes: {
        ...c.keyframes,
        [channel]: upsertKeyframe([], { tick, value: curVal, easing: 'cubic-bezier' }),
      },
    }),
    `Arm ${channel} Keyframes`
  );
}

export function createEditKeyframeCommand(
  doc: ProjectDocument,
  params: {
    clipKind: 'video' | 'audio';
    clipId: string;
    channel: VideoAnimatableChannel | 'volume';
    adjustmentMaskId?: string;
    action:
      | { type: 'remove'; keyframeIdOrTick: string | number }
      | { type: 'move'; keyframeId: string; nextTick: number; nextValue?: number }
      | { type: 'easing'; keyframeId: string; easing: KeyframeEasing; bezier?: CubicBezierTuple };
    coalesceKey?: string;
  }
): DocumentCommand {
  const { clipKind, clipId, channel, adjustmentMaskId, action, coalesceKey } = params;

  const transformList = (list: VideoClip['keyframes'][VideoAnimatableChannel]) => {
    if (action.type === 'remove') return removeKeyframe(list, action.keyframeIdOrTick);
    if (action.type === 'move') return moveKeyframe(list, action.keyframeId, action.nextTick, action.nextValue);
    return updateKeyframeEasing(list, action.keyframeId, action.easing, action.bezier);
  };

  if (clipKind === 'audio') {
    return createUpdateAudioClipCommand(
      doc,
      clipId,
      (ac) => {
        const nextList = transformList(ac.keyframes.volume);
        return {
          ...ac,
          keyframes: nextList.length > 0 ? { volume: nextList } : {},
        };
      },
      'Edit Audio Keyframe',
      coalesceKey
    );
  }

  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (vc) => {
      if (adjustmentMaskId) {
        const amCh = channel as MaskAnimatableChannel;
        const prevMap = vc.adjustmentMaskKeyframes?.[adjustmentMaskId] ?? {};
        const nextList = transformList(prevMap[amCh]);
        const nextAmMap = { ...prevMap };
        if (nextList.length > 0) nextAmMap[amCh] = nextList;
        else delete nextAmMap[amCh];
        const nextAll = { ...(vc.adjustmentMaskKeyframes ?? {}) };
        if (Object.keys(nextAmMap).length > 0) {
          nextAll[adjustmentMaskId] = nextAmMap;
        } else {
          delete nextAll[adjustmentMaskId];
        }
        return {
          ...vc,
          adjustmentMaskKeyframes: Object.keys(nextAll).length > 0 ? nextAll : undefined,
        };
      }

      const vCh = channel as VideoAnimatableChannel;
      const nextList = transformList(vc.keyframes[vCh]);
      const nextKf = { ...vc.keyframes };
      if (nextList.length > 0) nextKf[vCh] = nextList;
      else delete nextKf[vCh];
      return { ...vc, keyframes: nextKf };
    },
    'Edit Keyframe',
    coalesceKey
  );
}

export function createSetAdjustmentMaskChannelCommand(
  doc: ProjectDocument,
  params: {
    clipId: string;
    adjustmentMaskId: string;
    channel: MaskAnimatableChannel;
    tick: number;
    value: number;
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
    coalesceKey?: string;
  }
): DocumentCommand {
  const { clipId, adjustmentMaskId, channel, tick, value, easing, bezier, coalesceKey } = params;
  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (vc) => {
      const prevMap = vc.adjustmentMaskKeyframes?.[adjustmentMaskId] ?? {};
      const nextList = upsertKeyframe(prevMap[channel], { tick, value, easing, bezier });
      return {
        ...vc,
        adjustmentMaskKeyframes: {
          ...(vc.adjustmentMaskKeyframes ?? {}),
          [adjustmentMaskId]: {
            ...prevMap,
            [channel]: nextList,
          },
        },
      };
    },
    `Adjust Mask ${channel}`,
    coalesceKey
  );
}

/**
 * Toggles stopwatch animation on an Adjustment Mask channel:
 * - Turning ON captures current evaluated value at `tick` as an initial cubic-bezier keyframe.
 * - Turning OFF clears all keyframes on `(adjustmentMaskId, channel)` and prunes empty maps.
 */
export function createToggleAdjustmentMaskStopwatchCommand(
  doc: ProjectDocument,
  clipId: string,
  adjustmentMaskId: string,
  channel: MaskAnimatableChannel,
  tick: number
): DocumentCommand {
  const tl = ensureTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  const layer = clip ? doc.layers.find((l) => l.id === clip.layerId) : undefined;
  const am = layer?.adjustmentMasks?.find((m) => m.id === adjustmentMaskId);
  if (!clip || !layer || !am) {
    return createDocumentPatchCommand({
      label: 'Toggle Adjustment Mask Stopwatch',
      beforeDoc: doc,
      afterDoc: doc,
    });
  }

  const prevMap = clip.adjustmentMaskKeyframes?.[adjustmentMaskId] ?? {};
  const existing = prevMap[channel];

  if (existing && existing.length > 0) {
    return createUpdateVideoClipCommand(
      doc,
      clipId,
      (vc) => {
        const curMap = { ...(vc.adjustmentMaskKeyframes?.[adjustmentMaskId] ?? {}) };
        delete curMap[channel];
        const nextAll = { ...(vc.adjustmentMaskKeyframes ?? {}) };
        if (Object.keys(curMap).length > 0) {
          nextAll[adjustmentMaskId] = curMap;
        } else {
          delete nextAll[adjustmentMaskId];
        }
        return {
          ...vc,
          adjustmentMaskKeyframes: Object.keys(nextAll).length > 0 ? nextAll : undefined,
        };
      },
      `Disable Mask ${channel} Keyframes`
    );
  }

  const defaultVal =
    channel === 'maskScaleX' || channel === 'maskScaleY'
      ? 1
      : channel === 'maskOpacity'
        ? am.opacity
        : 0;
  const curVal = evaluateChannel(existing, tick, defaultVal);

  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (vc) => {
      const curMap = vc.adjustmentMaskKeyframes?.[adjustmentMaskId] ?? {};
      return {
        ...vc,
        adjustmentMaskKeyframes: {
          ...(vc.adjustmentMaskKeyframes ?? {}),
          [adjustmentMaskId]: {
            ...curMap,
            [channel]: upsertKeyframe([], { tick, value: curVal, easing: 'cubic-bezier' }),
          },
        },
      };
    },
    `Arm Mask ${channel} Keyframes`
  );
}

export function createSetAudioVolumeKeyframeCommand(
  doc: ProjectDocument,
  clipId: string,
  tick: number,
  value: number,
  coalesceKey?: string,
  options?: {
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
  }
): DocumentCommand {
  const clamped = Math.max(0, Math.min(2, value));
  return createUpdateAudioClipCommand(
    doc,
    clipId,
    (ac) => {
      const targetTick = Math.max(0, Math.round(tick));
      const existing = ac.keyframes.volume?.find((k) => k.tick === targetTick);
      const nextEasing = options?.easing ?? existing?.easing ?? 'linear';
      const nextBezier = options?.bezier ?? existing?.bezier;
      return {
        ...ac,
        keyframes: {
          volume: upsertKeyframe(ac.keyframes.volume, {
            tick: targetTick,
            value: clamped,
            easing: nextEasing,
            bezier: nextEasing === 'cubic-bezier' ? nextBezier : undefined,
          }),
        },
      };
    },
    'Adjust Audio Volume Keyframe',
    coalesceKey
  );
}

/**
 * `Sync from Photo`: re-links the clip's transform to its Photo Studio layer pose
 * (optionally clearing transform keyframes so Photo framing drives Video cleanly).
 */
export function createSyncClipFromPhotoCommand(
  doc: ProjectDocument,
  clipId: string,
  clearTransformKeyframes = true
): DocumentCommand {
  return createUpdateVideoClipCommand(
    doc,
    clipId,
    (c) => {
      const nextKf = { ...c.keyframes };
      if (clearTransformKeyframes) {
        delete nextKf.x;
        delete nextKf.y;
        delete nextKf.scaleX;
        delete nextKf.scaleY;
        delete nextKf.rotation;
        delete nextKf.anchorX;
        delete nextKf.anchorY;
      }
      return {
        ...c,
        syncTransformWithPhoto: true,
        videoTransform: undefined,
        keyframes: nextKf,
      };
    },
    'Sync Transform from Photo'
  );
}

/**
 * Re-links every VideoClip in the timeline back to its Photo Studio layer transform in one Undo step.
 */
export function createSyncAllClipsFromPhotoCommand(
  doc: ProjectDocument,
  clearTransformKeyframes = true
): DocumentCommand {
  return patchTimeline(
    doc,
    (tl) => ({
      ...tl,
      videoClips: tl.videoClips.map((c) => {
        const nextKf = { ...c.keyframes };
        if (clearTransformKeyframes) {
          delete nextKf.x;
          delete nextKf.y;
          delete nextKf.scaleX;
          delete nextKf.scaleY;
          delete nextKf.rotation;
          delete nextKf.anchorX;
          delete nextKf.anchorY;
        }
        return {
          ...c,
          syncTransformWithPhoto: true,
          videoTransform: undefined,
          keyframes: nextKf,
        };
      }),
    }),
    'Sync All Clips from Photo'
  );
}

/**
 * `Push to Photo`: projects the clip's evaluated Video transform at `tick` back onto
 * the Photo Artboard via the exact inverse center-anchored proportional bijection!
 */
export function createPushClipToPhotoCommand(
  doc: ProjectDocument,
  clipId: string,
  tick: number
): DocumentCommand {
  const tl = ensureTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  const layer = clip ? doc.layers.find((l) => l.id === clip.layerId) : undefined;
  if (!clip || !layer) {
    return createDocumentPatchCommand({ label: 'Push Transform to Photo', beforeDoc: doc, afterDoc: doc });
  }

  const base = resolveClipBaseVideoTransform(doc, clip, layer);
  const evaluatedVideo: Transform2D = {
    ...base,
    x: evaluateChannel(clip.keyframes.x, tick, base.x),
    y: evaluateChannel(clip.keyframes.y, tick, base.y),
    scaleX: evaluateChannel(clip.keyframes.scaleX, tick, base.scaleX),
    scaleY: evaluateChannel(clip.keyframes.scaleY, tick, base.scaleY),
    rotation: evaluateChannel(clip.keyframes.rotation, tick, base.rotation),
    anchorX: evaluateChannel(clip.keyframes.anchorX, tick, base.anchorX),
    anchorY: evaluateChannel(clip.keyframes.anchorY, tick, base.anchorY),
  };

  const nextPhotoTransform = videoTransformToPhotoTransform(
    evaluatedVideo,
    doc.canvas.width,
    doc.canvas.height,
    tl.width,
    tl.height,
    tl.photoFitMode ?? 'contain'
  );

  return createDocumentPatchCommand({
    label: 'Push Transform to Photo',
    beforeDoc: doc,
    afterDoc: {
      ...doc,
      layers: doc.layers.map((l) =>
        l.id === layer.id ? { ...l, transform: nextPhotoTransform } : l
      ),
    },
  });
}

export function createApplyMotionPresetCommand(
  doc: ProjectDocument,
  clipId: string,
  presetId: CollageMotionPresetId
): DocumentCommand {
  const tl = ensureTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  const layer = clip ? doc.layers.find((l) => l.id === clip.layerId) : undefined;
  if (!clip || !layer) {
    return createDocumentPatchCommand({ label: 'Apply Motion Preset', beforeDoc: doc, afterDoc: doc });
  }
  const updated = applyCollageMotionPreset(doc, clip, layer, presetId);
  return createUpdateVideoClipCommand(
    doc,
    clipId,
    () => updated,
    `Apply Motion Preset (${presetId})`
  );
}

export function createAddMarkerCommand(
  doc: ProjectDocument,
  marker: Omit<TimelineMarker, 'id'>
): DocumentCommand {
  const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  return patchTimeline(
    doc,
    (tl) => ({
      ...tl,
      markers: [...tl.markers, { ...marker, id, tick: Math.max(0, Math.round(marker.tick)) }].sort(
        (a, b) => a.tick - b.tick
      ),
    }),
    'Add Timeline Marker'
  );
}

export function createRemoveMarkerCommand(
  doc: ProjectDocument,
  markerId: string
): DocumentCommand {
  return patchTimeline(
    doc,
    (tl) => ({
      ...tl,
      markers: tl.markers.filter((m) => m.id !== markerId),
    }),
    'Remove Timeline Marker'
  );
}
