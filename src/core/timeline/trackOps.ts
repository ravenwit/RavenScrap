import {
  TICKS_PER_SECOND,
  cloneColorAdjustments,
  type AudioClip,
  type FragmentLayer,
  type Keyframe,
  type MaskAnimatableChannel,
  type Point2D,
  type ProjectDocument,
  type TimelineDocument,
  type TimelineTrack,
  type Transform2D,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import {
  createDefaultTimelineDocument,
  normalizeUnplacedLayerIds,
} from '@core/document/migrations';
import {
  evaluateChannel,
  splitKeyframesAtTick,
  type CubicBezierTuple,
} from './keyframes';
import {
  clampSpeed,
  ticksPerFrame,
} from './timebase';
import {
  getDefaultChannelValue,
  resolveClipBaseVideoTransform,
} from './evaluator';

const MIN_CLIP_FRAMES = 1;

/** Premiere Pro factory default duration (5 seconds) for placing still images onto the timeline. */
export const DEFAULT_STILL_CLIP_TICKS = 5 * TICKS_PER_SECOND;

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function getTimeline(doc: ProjectDocument): TimelineDocument {
  return doc.timeline ?? createDefaultTimelineDocument(doc.layers, doc.assets);
}

function minClipDurationTicks(tl: TimelineDocument): number {
  return Math.max(10, ticksPerFrame(tl.fps) * MIN_CLIP_FRAMES);
}

function computeNextUnplacedLayerIds(
  doc: ProjectDocument,
  tl: TimelineDocument,
  nextVideoClips: readonly VideoClip[],
  newlyUnplacedCandidates: Iterable<string>
): string[] | undefined {
  const layerIds = new Set(doc.layers.map((l) => l.id));
  const placedLayerIds = new Set(nextVideoClips.map((c) => c.layerId));
  const combined: string[] = [...(tl.unplacedLayerIds ?? []), ...newlyUnplacedCandidates];
  const normalized = normalizeUnplacedLayerIds(layerIds, placedLayerIds, combined);
  return normalized.length > 0 ? normalized : undefined;
}

function renumberDefaultTrackNames(tracks: readonly TimelineTrack[]): TimelineTrack[] {
  let vIdx = 0;
  let aIdx = 0;
  return tracks.map((t) => {
    if (t.kind === 'video') {
      vIdx += 1;
      return /^V\d+$/.test(t.name) ? { ...t, name: `V${vIdx}` } : t;
    }
    aIdx += 1;
    return /^A\d+$/.test(t.name) ? { ...t, name: `A${aIdx}` } : t;
  });
}

/**
 * Computes the default timeline duration for placing a `FragmentLayer` onto a track:
 * - Video layers use their natural media duration.
 * - Image layers placed at tick 0 on a short (<= 10s) sequence span the full sequence;
 *   otherwise they use Premiere's 5-second still default (`DEFAULT_STILL_CLIP_TICKS`).
 */
export function computeDefaultLayerClipDurationTicks(
  doc: ProjectDocument,
  tl: TimelineDocument,
  layer: FragmentLayer,
  inTick: number
): number {
  const minDur = minClipDurationTicks(tl);
  const asset = doc.assets[layer.assetId];
  if (layer.mediaKind === 'video' && asset?.durationTicks && asset.durationTicks > 0) {
    return Math.max(minDur, Math.round(asset.durationTicks));
  }
  if (inTick === 0 && tl.durationTicks <= 10 * TICKS_PER_SECOND) {
    return Math.max(minDur, Math.round(tl.durationTicks));
  }
  return Math.max(minDur, DEFAULT_STILL_CLIP_TICKS);
}

function shiftKeyframeList(
  list: readonly Keyframe[] | undefined,
  deltaTicks: number
): Keyframe[] | undefined {
  if (!list || list.length === 0) return list ? [] : undefined;
  return list.map((k) => ({
    ...k,
    tick: Math.max(0, Math.round(k.tick + deltaTicks)),
    bezier: k.bezier ? ([...k.bezier] as CubicBezierTuple) : undefined,
  }));
}

function shiftVideoClipKeyframes(clip: VideoClip, deltaTicks: number): VideoClip {
  if (deltaTicks === 0) return clip;
  const nextKf: Partial<Record<VideoAnimatableChannel, Keyframe[]>> = {};
  for (const [ch, list] of Object.entries(clip.keyframes) as Array<
    [VideoAnimatableChannel, Keyframe[] | undefined]
  >) {
    if (list) nextKf[ch] = shiftKeyframeList(list, deltaTicks);
  }

  let nextAdjKf: VideoClip['adjustmentMaskKeyframes'];
  if (clip.adjustmentMaskKeyframes) {
    nextAdjKf = {};
    for (const [amId, channels] of Object.entries(clip.adjustmentMaskKeyframes)) {
      const shifted: Partial<Record<MaskAnimatableChannel, Keyframe[]>> = {};
      for (const [ch, list] of Object.entries(channels) as Array<
        [MaskAnimatableChannel, Keyframe[] | undefined]
      >) {
        if (list) shifted[ch] = shiftKeyframeList(list, deltaTicks);
      }
      nextAdjKf[amId] = shifted;
    }
  }

  return {
    ...clip,
    keyframes: nextKf,
    adjustmentMaskKeyframes: nextAdjKf,
  };
}

function shiftAudioClipKeyframes(clip: AudioClip, deltaTicks: number): AudioClip {
  if (deltaTicks === 0) return clip;
  return {
    ...clip,
    keyframes: {
      volume: shiftKeyframeList(clip.keyframes.volume, deltaTicks),
    },
  };
}

function recomputeDuration(tl: TimelineDocument): TimelineDocument {
  let maxOut = Math.max(TICKS_PER_SECOND, tl.durationTicks);
  for (const c of tl.videoClips) {
    if (c.outTick > maxOut) maxOut = c.outTick;
  }
  for (const c of tl.audioClips) {
    if (c.outTick > maxOut) maxOut = c.outTick;
  }
  return maxOut === tl.durationTicks ? tl : { ...tl, durationTicks: maxOut };
}

function getMediaDurationTicks(
  doc: ProjectDocument,
  assetId: string,
  isVideoOrAudio: boolean
): number | undefined {
  if (!isVideoOrAudio) return undefined;
  const asset = doc.assets[assetId];
  if (asset?.durationTicks && asset.durationTicks > 0) {
    return asset.durationTicks;
  }
  return undefined;
}

/**
 * Pure trim math preserving media frame alignment in BOTH forward (v > 0) and reverse (v < 0) playback.
 * - Left-trim ('in'): shifts sourceInTick by delta * v ONLY when v > 0.
 * - Right-trim ('out'): shifts sourceInTick by -delta * |v| ONLY when v < 0.
 */
export function computeTrimmedBounds(params: {
  inTick: number;
  outTick: number;
  sourceInTick: number;
  speed: number;
  edge: 'in' | 'out';
  targetTick: number;
  minDurationTicks: number;
  mediaDurationTicks?: number;
}): { inTick: number; outTick: number; sourceInTick: number } {
  const {
    inTick,
    outTick,
    sourceInTick,
    edge,
    minDurationTicks,
    mediaDurationTicks,
  } = params;
  const speed = clampSpeed(params.speed);
  const absSpeed = Math.abs(speed);
  const isReverse = speed < 0;

  if (edge === 'in') {
    let nextIn = Math.max(0, Math.round(params.targetTick));
    nextIn = Math.min(outTick - minDurationTicks, nextIn);

    if (!isReverse) {
      // Forward: s'_in = s_in + (nextIn - inTick) * absSpeed >= 0
      const minInBySource = inTick - sourceInTick / absSpeed;
      nextIn = Math.max(nextIn, Math.ceil(minInBySource));
      const nextSourceIn = Math.max(0, Math.round(sourceInTick + (nextIn - inTick) * absSpeed));
      return { inTick: nextIn, outTick, sourceInTick: nextSourceIn };
    } else {
      // Reverse: s'_in = s_in; ensure s_in + (outTick - nextIn) * absSpeed <= mediaDurationTicks
      if (mediaDurationTicks !== undefined) {
        const maxDuration = Math.max(
          minDurationTicks,
          Math.floor((mediaDurationTicks - sourceInTick) / absSpeed)
        );
        nextIn = Math.max(nextIn, outTick - maxDuration);
      }
      return { inTick: Math.max(0, nextIn), outTick, sourceInTick };
    }
  } else {
    let nextOut = Math.max(inTick + minDurationTicks, Math.round(params.targetTick));

    if (!isReverse) {
      // Forward: s'_in = s_in; ensure s_in + (nextOut - inTick) * absSpeed <= mediaDurationTicks
      if (mediaDurationTicks !== undefined) {
        const maxDuration = Math.max(
          minDurationTicks,
          Math.floor((mediaDurationTicks - sourceInTick) / absSpeed)
        );
        nextOut = Math.min(nextOut, inTick + maxDuration);
      }
      return { inTick, outTick: Math.max(inTick + minDurationTicks, nextOut), sourceInTick };
    } else {
      // Reverse: s'_in = s_in - (nextOut - outTick) * absSpeed >= 0
      const maxOutBySource = outTick + sourceInTick / absSpeed;
      nextOut = Math.min(nextOut, Math.floor(maxOutBySource));
      nextOut = Math.max(inTick + minDurationTicks, nextOut);
      const nextSourceIn = Math.max(0, Math.round(sourceInTick - (nextOut - outTick) * absSpeed));
      return { inTick, outTick: nextOut, sourceInTick: nextSourceIn };
    }
  }
}

export function trimVideoClip(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out',
  targetTick: number,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  if (!clip) return doc;
  const track = tl.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return doc;

  const layer = doc.layers.find((l) => l.id === clip.layerId);
  const isVideo = layer?.mediaKind === 'video';
  const mediaDur = layer ? getMediaDurationTicks(doc, layer.assetId, isVideo) : undefined;

  const trimmed = computeTrimmedBounds({
    inTick: clip.inTick,
    outTick: clip.outTick,
    sourceInTick: clip.sourceInTick,
    speed: clip.speed,
    edge,
    targetTick,
    minDurationTicks: minClipDurationTicks(tl),
    mediaDurationTicks: mediaDur,
  });

  const nextVideoClips = tl.videoClips.map((c) =>
    c.id === clipId ? { ...c, ...trimmed } : c
  );

  let nextAudioClips = tl.audioClips;
  if (includeLinked && clip.linkedAudioClipId) {
    const linked = tl.audioClips.find((a) => a.id === clip.linkedAudioClipId);
    const linkedTrack = linked ? tl.tracks.find((t) => t.id === linked.trackId) : undefined;
    if (linked && !linkedTrack?.locked) {
      const audioDur = getMediaDurationTicks(doc, linked.assetId, true);
      const audioTrimmed = computeTrimmedBounds({
        inTick: linked.inTick,
        outTick: linked.outTick,
        sourceInTick: linked.sourceInTick,
        speed: linked.speed,
        edge,
        targetTick: edge === 'in' ? trimmed.inTick : trimmed.outTick,
        minDurationTicks: minClipDurationTicks(tl),
        mediaDurationTicks: audioDur,
      });
      nextAudioClips = tl.audioClips.map((a) =>
        a.id === linked.id ? { ...a, ...audioTrimmed } : a
      );
    }
  }

  return {
    ...doc,
    timeline: recomputeDuration({
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
    }),
  };
}

export function trimAudioClip(
  doc: ProjectDocument,
  clipId: string,
  edge: 'in' | 'out',
  targetTick: number,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.audioClips.find((c) => c.id === clipId);
  if (!clip) return doc;
  const track = tl.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return doc;

  const mediaDur = getMediaDurationTicks(doc, clip.assetId, true);
  const trimmed = computeTrimmedBounds({
    inTick: clip.inTick,
    outTick: clip.outTick,
    sourceInTick: clip.sourceInTick,
    speed: clip.speed,
    edge,
    targetTick,
    minDurationTicks: minClipDurationTicks(tl),
    mediaDurationTicks: mediaDur,
  });

  const nextAudioClips = tl.audioClips.map((a) =>
    a.id === clipId ? { ...a, ...trimmed } : a
  );

  let nextVideoClips = tl.videoClips;
  if (includeLinked && clip.linkedVideoClipId) {
    const linked = tl.videoClips.find((v) => v.id === clip.linkedVideoClipId);
    const linkedTrack = linked ? tl.tracks.find((t) => t.id === linked.trackId) : undefined;
    if (linked && !linkedTrack?.locked) {
      const layer = doc.layers.find((l) => l.id === linked.layerId);
      const vDur = layer
        ? getMediaDurationTicks(doc, layer.assetId, layer.mediaKind === 'video')
        : undefined;
      const vTrimmed = computeTrimmedBounds({
        inTick: linked.inTick,
        outTick: linked.outTick,
        sourceInTick: linked.sourceInTick,
        speed: linked.speed,
        edge,
        targetTick: edge === 'in' ? trimmed.inTick : trimmed.outTick,
        minDurationTicks: minClipDurationTicks(tl),
        mediaDurationTicks: vDur,
      });
      nextVideoClips = tl.videoClips.map((v) =>
        v.id === linked.id ? { ...v, ...vTrimmed } : v
      );
    }
  }

  return {
    ...doc,
    timeline: recomputeDuration({
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
    }),
  };
}

export function slipVideoClip(
  doc: ProjectDocument,
  clipId: string,
  deltaSourceTicks: number,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  if (!clip) return doc;
  const layer = doc.layers.find((l) => l.id === clip.layerId);
  if (!layer || layer.mediaKind !== 'video') return doc;

  const mediaDur = getMediaDurationTicks(doc, layer.assetId, true);
  const span = (clip.outTick - clip.inTick) * Math.abs(clampSpeed(clip.speed));
  const maxSourceIn = mediaDur !== undefined ? Math.max(0, mediaDur - span) : Infinity;
  const nextSourceIn = Math.max(
    0,
    Math.min(maxSourceIn, Math.round(clip.sourceInTick + deltaSourceTicks))
  );

  const nextVideoClips = tl.videoClips.map((c) =>
    c.id === clipId ? { ...c, sourceInTick: nextSourceIn } : c
  );
  const nextAudioClips =
    includeLinked && clip.linkedAudioClipId
      ? tl.audioClips.map((a) =>
          a.id === clip.linkedAudioClipId
            ? { ...a, sourceInTick: nextSourceIn }
            : a
        )
      : tl.audioClips;

  return {
    ...doc,
    timeline: { ...tl, videoClips: nextVideoClips, audioClips: nextAudioClips },
  };
}

export function slipAudioClip(
  doc: ProjectDocument,
  clipId: string,
  deltaSourceTicks: number,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.audioClips.find((c) => c.id === clipId);
  if (!clip) return doc;

  const mediaDur = getMediaDurationTicks(doc, clip.assetId, true);
  const span = (clip.outTick - clip.inTick) * Math.abs(clampSpeed(clip.speed));
  const maxSourceIn = mediaDur !== undefined ? Math.max(0, mediaDur - span) : Infinity;
  const nextSourceIn = Math.max(
    0,
    Math.min(maxSourceIn, Math.round(clip.sourceInTick + deltaSourceTicks))
  );

  const nextAudioClips = tl.audioClips.map((a) =>
    a.id === clipId ? { ...a, sourceInTick: nextSourceIn } : a
  );
  const nextVideoClips =
    includeLinked && clip.linkedVideoClipId
      ? tl.videoClips.map((v) =>
          v.id === clip.linkedVideoClipId
            ? { ...v, sourceInTick: nextSourceIn }
            : v
        )
      : tl.videoClips;

  return {
    ...doc,
    timeline: { ...tl, videoClips: nextVideoClips, audioClips: nextAudioClips },
  };
}

export function moveVideoClip(
  doc: ProjectDocument,
  clipId: string,
  newInTick: number,
  newTrackId?: string,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.videoClips.find((c) => c.id === clipId);
  if (!clip) return doc;
  const srcTrack = tl.tracks.find((t) => t.id === clip.trackId);
  if (srcTrack?.locked) return doc;

  const targetTrackId = newTrackId ?? clip.trackId;
  const targetTrack = tl.tracks.find((t) => t.id === targetTrackId && t.kind === 'video');
  if (!targetTrack || targetTrack.locked) return doc;

  const clampedIn = Math.max(0, Math.round(newInTick));
  const delta = clampedIn - clip.inTick;
  const duration = clip.outTick - clip.inTick;

  const nextVideoClips = tl.videoClips.map((c) =>
    c.id === clipId
      ? shiftVideoClipKeyframes(
          {
            ...c,
            trackId: targetTrackId,
            inTick: clampedIn,
            outTick: clampedIn + duration,
          },
          delta
        )
      : c
  );

  let nextAudioClips = tl.audioClips;
  if (includeLinked && clip.linkedAudioClipId && delta !== 0) {
    const linked = tl.audioClips.find((a) => a.id === clip.linkedAudioClipId);
    const linkedTrack = linked ? tl.tracks.find((t) => t.id === linked.trackId) : undefined;
    if (linked && !linkedTrack?.locked) {
      const aDur = linked.outTick - linked.inTick;
      const aIn = Math.max(0, linked.inTick + delta);
      const aDelta = aIn - linked.inTick;
      nextAudioClips = tl.audioClips.map((a) =>
        a.id === linked.id
          ? shiftAudioClipKeyframes(
              { ...a, inTick: aIn, outTick: aIn + aDur },
              aDelta
            )
          : a
      );
    }
  }

  return {
    ...doc,
    timeline: recomputeDuration({
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
    }),
  };
}

export function moveAudioClip(
  doc: ProjectDocument,
  clipId: string,
  newInTick: number,
  newTrackId?: string,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const clip = tl.audioClips.find((c) => c.id === clipId);
  if (!clip) return doc;
  const srcTrack = tl.tracks.find((t) => t.id === clip.trackId);
  if (srcTrack?.locked) return doc;

  const targetTrackId = newTrackId ?? clip.trackId;
  const targetTrack = tl.tracks.find((t) => t.id === targetTrackId && t.kind === 'audio');
  if (!targetTrack || targetTrack.locked) return doc;

  const clampedIn = Math.max(0, Math.round(newInTick));
  const delta = clampedIn - clip.inTick;
  const duration = clip.outTick - clip.inTick;

  const nextAudioClips = tl.audioClips.map((a) =>
    a.id === clipId
      ? shiftAudioClipKeyframes(
          {
            ...a,
            trackId: targetTrackId,
            inTick: clampedIn,
            outTick: clampedIn + duration,
          },
          delta
        )
      : a
  );

  let nextVideoClips = tl.videoClips;
  if (includeLinked && clip.linkedVideoClipId && delta !== 0) {
    const linked = tl.videoClips.find((v) => v.id === clip.linkedVideoClipId);
    const linkedTrack = linked ? tl.tracks.find((t) => t.id === linked.trackId) : undefined;
    if (linked && !linkedTrack?.locked) {
      const vDur = linked.outTick - linked.inTick;
      const vIn = Math.max(0, linked.inTick + delta);
      const vDelta = vIn - linked.inTick;
      nextVideoClips = tl.videoClips.map((v) =>
        v.id === linked.id
          ? shiftVideoClipKeyframes(
              { ...v, inTick: vIn, outTick: vIn + vDur },
              vDelta
            )
          : v
      );
    }
  }

  return {
    ...doc,
    timeline: recomputeDuration({
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
    }),
  };
}

function cloneCraftLayerForSplit(orig: FragmentLayer, newId: string): FragmentLayer {
  return {
    ...orig,
    id: newId,
    name: `${orig.name} (Split)`,
    mask: {
      outer: orig.mask.outer.map((p) => [p[0], p[1]] as Point2D),
      holes: orig.mask.holes.map((h) => h.map((p) => [p[0], p[1]] as Point2D)),
    },
    transform: { ...orig.transform },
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
    adjustmentMasks: (orig.adjustmentMasks ?? []).map((am, idx) => ({
      ...am,
      id: `${am.id}_sp_${idx}_${newId.slice(-4)}`,
      develop: cloneColorAdjustments(am.develop),
    })),
  };
}

function splitVideoClipPair(
  doc: ProjectDocument,
  clip: VideoClip,
  layer: FragmentLayer,
  splitTick: number,
  rightLayerId: string,
  rightClipId: string
): { left: VideoClip; right: VideoClip; rightLayer: FragmentLayer } {
  const speed = clampSpeed(clip.speed);
  const absSpeed = Math.abs(speed);
  const dLeft = splitTick - clip.inTick;
  const dRight = clip.outTick - splitTick;

  // Forward: Left=[s_in, s_in + dLeft*v), Right=[s_in + dLeft*v, s_out)
  // Reverse: Left plays [s_in + dRight*|v|, s_out] backwards; Right plays [s_in, s_in + dRight*|v|] backwards
  const leftSourceIn =
    speed > 0 ? clip.sourceInTick : Math.round(clip.sourceInTick + dRight * absSpeed);
  const rightSourceIn =
    speed > 0 ? Math.round(clip.sourceInTick + dLeft * absSpeed) : clip.sourceInTick;

  const leftKf: Partial<Record<VideoAnimatableChannel, Keyframe[]>> = {};
  const rightKf: Partial<Record<VideoAnimatableChannel, Keyframe[]>> = {};

  for (const [ch, list] of Object.entries(clip.keyframes) as Array<
    [VideoAnimatableChannel, Keyframe[] | undefined]
  >) {
    if (!list || list.length === 0) continue;
    const defVal = getDefaultChannelValue(doc, clip, layer, ch);
    const { left, right } = splitKeyframesAtTick(list, splitTick, defVal);
    if (left) leftKf[ch] = left;
    if (right) rightKf[ch] = right;
  }

  const rightLayer = cloneCraftLayerForSplit(layer, rightLayerId);

  let leftAdjKf: VideoClip['adjustmentMaskKeyframes'];
  let rightAdjKf: VideoClip['adjustmentMaskKeyframes'];
  if (clip.adjustmentMaskKeyframes) {
    leftAdjKf = {};
    rightAdjKf = {};
    const origMasks = layer.adjustmentMasks ?? [];
    const clonedMasks = rightLayer.adjustmentMasks ?? [];

    for (let i = 0; i < origMasks.length; i++) {
      const origId = origMasks[i].id;
      const clonedId = clonedMasks[i]?.id ?? origId;
      const channels = clip.adjustmentMaskKeyframes[origId];
      if (!channels) continue;

      const lCh: Partial<Record<MaskAnimatableChannel, Keyframe[]>> = {};
      const rCh: Partial<Record<MaskAnimatableChannel, Keyframe[]>> = {};
      for (const [ch, list] of Object.entries(channels) as Array<
        [MaskAnimatableChannel, Keyframe[] | undefined]
      >) {
        if (!list || list.length === 0) continue;
        const defVal =
          ch === 'maskScaleX' || ch === 'maskScaleY'
            ? 1
            : ch === 'maskOpacity'
              ? origMasks[i].opacity
              : 0;
        const { left, right } = splitKeyframesAtTick(list, splitTick, defVal);
        if (left) lCh[ch] = left;
        if (right) rCh[ch] = right;
      }
      if (Object.keys(lCh).length > 0) leftAdjKf[origId] = lCh;
      if (Object.keys(rCh).length > 0) rightAdjKf[clonedId] = rCh;
    }
  }

  const left: VideoClip = {
    ...clip,
    outTick: splitTick,
    sourceInTick: leftSourceIn,
    keyframes: leftKf,
    adjustmentMaskKeyframes:
      leftAdjKf && Object.keys(leftAdjKf).length > 0 ? leftAdjKf : undefined,
    transitionOut: undefined,
  };

  const right: VideoClip = {
    ...clip,
    id: rightClipId,
    layerId: rightLayerId,
    inTick: splitTick,
    sourceInTick: rightSourceIn,
    videoTransform: clip.videoTransform ? { ...clip.videoTransform } : undefined,
    keyframes: rightKf,
    adjustmentMaskKeyframes:
      rightAdjKf && Object.keys(rightAdjKf).length > 0 ? rightAdjKf : undefined,
    transitionIn: undefined,
  };

  return { left, right, rightLayer };
}

function splitAudioClipPair(
  clip: AudioClip,
  splitTick: number,
  rightClipId: string
): { left: AudioClip; right: AudioClip } {
  const speed = clampSpeed(clip.speed);
  const absSpeed = Math.abs(speed);
  const dLeft = splitTick - clip.inTick;
  const dRight = clip.outTick - splitTick;

  const leftSourceIn =
    speed > 0 ? clip.sourceInTick : Math.round(clip.sourceInTick + dRight * absSpeed);
  const rightSourceIn =
    speed > 0 ? Math.round(clip.sourceInTick + dLeft * absSpeed) : clip.sourceInTick;

  const splitVol = splitKeyframesAtTick(clip.keyframes.volume, splitTick, clip.gain);

  const left: AudioClip = {
    ...clip,
    outTick: splitTick,
    sourceInTick: leftSourceIn,
    fadeOutTicks: 0,
    fadeOutCurve: undefined,
    keyframes: splitVol.left ? { volume: splitVol.left } : {},
  };

  const right: AudioClip = {
    ...clip,
    id: rightClipId,
    inTick: splitTick,
    sourceInTick: rightSourceIn,
    fadeInTicks: 0,
    fadeInCurve: undefined,
    keyframes: splitVol.right ? { volume: splitVol.right } : {},
  };

  return { left, right };
}

/**
 * Premiere-style Razor Split at `splitTick`.
 * - Keeps sequential pieces on the SAME track backed by independent cloned craft `FragmentLayer`s.
 * - Guarantees zero frame discontinuity at `splitTick` for both forward and reverse playback.
 * - Automatically splits linked audio/video partners and links Left<->Left, Right<->Right.
 */
export function razorSplitAtTick(
  doc: ProjectDocument,
  splitTick: number,
  options?: {
    targetClipIds?: string[];
  }
): { doc: ProjectDocument; createdClipIds: string[]; didSplit: boolean } {
  const tl = getTimeline(doc);
  const tick = Math.round(splitTick);
  const minDur = minClipDurationTicks(tl);

  const trackLocked = new Set(tl.tracks.filter((t) => t.locked).map((t) => t.id));
  const targetSet = options?.targetClipIds?.length
    ? new Set(options.targetClipIds)
    : null;

  // Expand targetSet to include linked audio/video counterparts
  const expandedTargets = targetSet ? new Set(targetSet) : null;
  if (expandedTargets) {
    for (const vc of tl.videoClips) {
      if (expandedTargets.has(vc.id) && vc.linkedAudioClipId) {
        expandedTargets.add(vc.linkedAudioClipId);
      }
    }
    for (const ac of tl.audioClips) {
      if (expandedTargets.has(ac.id) && ac.linkedVideoClipId) {
        expandedTargets.add(ac.linkedVideoClipId);
      }
    }
  }

  const canSplit = (c: { id: string; trackId: string; inTick: number; outTick: number }) =>
    !trackLocked.has(c.trackId) &&
    (!expandedTargets || expandedTargets.has(c.id)) &&
    tick >= c.inTick + minDur &&
    tick <= c.outTick - minDur;

  const nextLayers = doc.layers.slice();
  const nextVideoClips: VideoClip[] = [];
  const nextAudioClips: AudioClip[] = [];
  const createdClipIds: string[] = [];

  // Map original clip IDs to their newly created right-hand IDs for preserving links
  const rightVideoIdByOrig = new Map<string, string>();
  const rightAudioIdByOrig = new Map<string, string>();

  for (const vc of tl.videoClips) {
    if (canSplit(vc)) {
      rightVideoIdByOrig.set(vc.id, uid('vclip'));
    }
  }
  for (const ac of tl.audioClips) {
    if (canSplit(ac)) {
      rightAudioIdByOrig.set(ac.id, uid('aclip'));
    }
  }

  let didSplit = false;

  for (const vc of tl.videoClips) {
    const rightId = rightVideoIdByOrig.get(vc.id);
    if (!rightId) {
      nextVideoClips.push(vc);
      continue;
    }
    const layer = doc.layers.find((l) => l.id === vc.layerId);
    if (!layer) {
      nextVideoClips.push(vc);
      continue;
    }

    const rightLayerId = uid('layer_split');
    const { left, right, rightLayer } = splitVideoClipPair(
      doc,
      vc,
      layer,
      tick,
      rightLayerId,
      rightId
    );

    const linkedRightAudioId = vc.linkedAudioClipId
      ? rightAudioIdByOrig.get(vc.linkedAudioClipId)
      : undefined;
    right.linkedAudioClipId = linkedRightAudioId;

    const layerIdx = nextLayers.findIndex((l) => l.id === layer.id);
    if (layerIdx >= 0) {
      nextLayers.splice(layerIdx + 1, 0, rightLayer);
    } else {
      nextLayers.push(rightLayer);
    }

    nextVideoClips.push(left, right);
    createdClipIds.push(right.id);
    didSplit = true;
  }

  for (const ac of tl.audioClips) {
    const rightId = rightAudioIdByOrig.get(ac.id);
    if (!rightId) {
      nextAudioClips.push(ac);
      continue;
    }
    const { left, right } = splitAudioClipPair(ac, tick, rightId);
    const linkedRightVideoId = ac.linkedVideoClipId
      ? rightVideoIdByOrig.get(ac.linkedVideoClipId)
      : undefined;
    right.linkedVideoClipId = linkedRightVideoId;

    nextAudioClips.push(left, right);
    createdClipIds.push(right.id);
    didSplit = true;
  }

  if (!didSplit) {
    return { doc, createdClipIds: [], didSplit: false };
  }

  return {
    doc: {
      ...doc,
      layers: nextLayers,
      timeline: {
        ...tl,
        videoClips: nextVideoClips,
        audioClips: nextAudioClips,
      },
    },
    createdClipIds,
    didSplit: true,
  };
}

/**
 * Lift / Clear Delete: removes the targeted clip(s) (and linked partner if requested) from the
 * timeline while leaving a gap (no ripple). Underlying `FragmentLayer`s in `doc.layers` are
 * preserved safely in Photo Studio / Craft Layers (Premiere Project Bin vs. Timeline model).
 */
export function deleteTimelineClips(
  doc: ProjectDocument,
  clipIds: readonly string[],
  includeLinked = true
): ProjectDocument {
  if (clipIds.length === 0) return doc;
  const tl = getTimeline(doc);
  const targetSet = new Set(clipIds);
  const removedVideoIds = new Set<string>();
  const removedAudioIds = new Set<string>();

  const scheduleVideoRemove = (vc: VideoClip) => {
    const tr = tl.tracks.find((t) => t.id === vc.trackId);
    if (tr?.locked) return;
    removedVideoIds.add(vc.id);
  };

  const scheduleAudioRemove = (ac: AudioClip) => {
    const tr = tl.tracks.find((t) => t.id === ac.trackId);
    if (tr?.locked) return;
    removedAudioIds.add(ac.id);
  };

  for (const vc of tl.videoClips) {
    if (!targetSet.has(vc.id)) continue;
    scheduleVideoRemove(vc);
    if (includeLinked && vc.linkedAudioClipId) {
      const partner = tl.audioClips.find((a) => a.id === vc.linkedAudioClipId);
      if (partner) scheduleAudioRemove(partner);
    }
  }
  for (const ac of tl.audioClips) {
    if (!targetSet.has(ac.id)) continue;
    scheduleAudioRemove(ac);
    if (includeLinked && ac.linkedVideoClipId) {
      const partner = tl.videoClips.find((v) => v.id === ac.linkedVideoClipId);
      if (partner) scheduleVideoRemove(partner);
    }
  }

  if (removedVideoIds.size === 0 && removedAudioIds.size === 0) return doc;

  const nextVideoClips = tl.videoClips
    .filter((c) => !removedVideoIds.has(c.id))
    .map((c) =>
      removedAudioIds.has(c.linkedAudioClipId ?? '')
        ? { ...c, linkedAudioClipId: undefined }
        : c
    );

  const nextAudioClips = tl.audioClips
    .filter((a) => !removedAudioIds.has(a.id))
    .map((a) =>
      removedVideoIds.has(a.linkedVideoClipId ?? '')
        ? { ...a, linkedVideoClipId: undefined }
        : a
    );

  const removedLayerIds = tl.videoClips
    .filter((c) => removedVideoIds.has(c.id))
    .map((c) => c.layerId);
  const nextUnplaced = computeNextUnplacedLayerIds(doc, tl, nextVideoClips, removedLayerIds);

  return {
    ...doc,
    timeline: {
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
      unplacedLayerIds: nextUnplaced,
    },
  };
}

/**
 * Ripple Delete: deletes the targeted clip (and linked partner if requested) and pulls all
 * subsequent clips on the same track(s) earlier by the deleted duration, shifting keyframes cleanly.
 * Underlying `FragmentLayer`s in `doc.layers` are preserved safely in Photo Studio / Craft Layers.
 */
export function rippleDeleteClip(
  doc: ProjectDocument,
  clipId: string,
  includeLinked = true
): ProjectDocument {
  const tl = getTimeline(doc);
  const vClip = tl.videoClips.find((c) => c.id === clipId);
  const aClip = tl.audioClips.find((c) => c.id === clipId);
  if (!vClip && !aClip) return doc;

  const removedVideoIds = new Set<string>();
  const removedAudioIds = new Set<string>();
  const trackRipple = new Map<string, { afterTick: number; gap: number }>();

  const scheduleVideoRemove = (vc: VideoClip) => {
    const tr = tl.tracks.find((t) => t.id === vc.trackId);
    if (tr?.locked) return;
    removedVideoIds.add(vc.id);
    trackRipple.set(vc.trackId, {
      afterTick: vc.outTick,
      gap: Math.max(0, vc.outTick - vc.inTick),
    });
  };

  const scheduleAudioRemove = (ac: AudioClip) => {
    const tr = tl.tracks.find((t) => t.id === ac.trackId);
    if (tr?.locked) return;
    removedAudioIds.add(ac.id);
    trackRipple.set(ac.trackId, {
      afterTick: ac.outTick,
      gap: Math.max(0, ac.outTick - ac.inTick),
    });
  };

  if (vClip) {
    scheduleVideoRemove(vClip);
    if (includeLinked && vClip.linkedAudioClipId) {
      const partner = tl.audioClips.find((a) => a.id === vClip.linkedAudioClipId);
      if (partner) scheduleAudioRemove(partner);
    }
  } else if (aClip) {
    scheduleAudioRemove(aClip);
    if (includeLinked && aClip.linkedVideoClipId) {
      const partner = tl.videoClips.find((v) => v.id === aClip.linkedVideoClipId);
      if (partner) scheduleVideoRemove(partner);
    }
  }

  if (removedVideoIds.size === 0 && removedAudioIds.size === 0) return doc;

  const nextVideoClips = tl.videoClips
    .filter((c) => !removedVideoIds.has(c.id))
    .map((c) => {
      const next = removedAudioIds.has(c.linkedAudioClipId ?? '')
        ? { ...c, linkedAudioClipId: undefined }
        : c;
      const rip = trackRipple.get(next.trackId);
      if (!rip || next.inTick < rip.afterTick) return next;
      const shift = -Math.min(rip.gap, next.inTick);
      return shiftVideoClipKeyframes(
        { ...next, inTick: next.inTick + shift, outTick: next.outTick + shift },
        shift
      );
    });

  const nextAudioClips = tl.audioClips
    .filter((a) => !removedAudioIds.has(a.id))
    .map((a) => {
      const next = removedVideoIds.has(a.linkedVideoClipId ?? '')
        ? { ...a, linkedVideoClipId: undefined }
        : a;
      const rip = trackRipple.get(next.trackId);
      if (!rip || next.inTick < rip.afterTick) return next;
      const shift = -Math.min(rip.gap, next.inTick);
      return shiftAudioClipKeyframes(
        { ...next, inTick: next.inTick + shift, outTick: next.outTick + shift },
        shift
      );
    });

  const removedLayerIds = tl.videoClips
    .filter((c) => removedVideoIds.has(c.id))
    .map((c) => c.layerId);
  const nextUnplaced = computeNextUnplacedLayerIds(doc, tl, nextVideoClips, removedLayerIds);

  return {
    ...doc,
    timeline: {
      ...tl,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
      unplacedLayerIds: nextUnplaced,
    },
  };
}

/**
 * Unlinks a video/audio clip pair (1-click Unlink in Premiere workflow).
 */
export function unlinkClipPair(
  doc: ProjectDocument,
  clipId: string
): ProjectDocument {
  const tl = getTimeline(doc);
  const vClip = tl.videoClips.find((c) => c.id === clipId);
  const aClip = tl.audioClips.find((c) => c.id === clipId);
  const vId = vClip?.id ?? aClip?.linkedVideoClipId;
  const aId = aClip?.id ?? vClip?.linkedAudioClipId;
  if (!vId && !aId) return doc;

  return {
    ...doc,
    timeline: {
      ...tl,
      videoClips: tl.videoClips.map((c) =>
        c.id === vId ? { ...c, linkedAudioClipId: undefined } : c
      ),
      audioClips: tl.audioClips.map((a) =>
        a.id === aId ? { ...a, linkedVideoClipId: undefined } : a
      ),
    },
  };
}

export function relinkClipPair(
  doc: ProjectDocument,
  videoClipId: string,
  audioClipId: string
): ProjectDocument {
  const tl = getTimeline(doc);
  if (
    !tl.videoClips.some((c) => c.id === videoClipId) ||
    !tl.audioClips.some((a) => a.id === audioClipId)
  ) {
    return doc;
  }
  return {
    ...doc,
    timeline: {
      ...tl,
      videoClips: tl.videoClips.map((c) =>
        c.id === videoClipId ? { ...c, linkedAudioClipId: audioClipId } : c
      ),
      audioClips: tl.audioClips.map((a) =>
        a.id === audioClipId ? { ...a, linkedVideoClipId: videoClipId } : a
      ),
    },
  };
}

/**
 * Magnetic timeline snap: snaps `targetTick` to the closest playhead, marker, clip edge, or 0 within `thresholdTicks`.
 */
export function computeSnapTick(
  doc: ProjectDocument,
  targetTick: number,
  options?: {
    playheadTick?: number;
    excludeClipIds?: Set<string>;
    thresholdTicks?: number;
    snapEnabled?: boolean;
  }
): { tick: number; snappedTo: number | null } {
  const rounded = Math.max(0, Math.round(targetTick));
  if (options?.snapEnabled === false) {
    return { tick: rounded, snappedTo: null };
  }

  const tl = getTimeline(doc);
  const threshold = options?.thresholdTicks ?? 90; // 150ms default magnetic window
  const exclude = options?.excludeClipIds ?? new Set<string>();

  const candidates: number[] = [0, tl.durationTicks];
  if (options?.playheadTick !== undefined) {
    candidates.push(Math.round(options.playheadTick));
  }
  for (const m of tl.markers) {
    candidates.push(m.tick);
  }
  for (const c of tl.videoClips) {
    if (exclude.has(c.id)) continue;
    candidates.push(c.inTick, c.outTick);
  }
  for (const a of tl.audioClips) {
    if (exclude.has(a.id)) continue;
    candidates.push(a.inTick, a.outTick);
  }

  let bestTick = rounded;
  let bestDist = threshold + 1;
  let snappedTo: number | null = null;

  for (const cand of candidates) {
    const dist = Math.abs(cand - rounded);
    if (dist <= threshold && dist < bestDist) {
      bestDist = dist;
      bestTick = cand;
      snappedTo = cand;
    }
  }

  return { tick: bestTick, snappedTo };
}

/**
 * Exact affine anchor-shift delta vector:
 * Delta(T) = R(theta) * diag(fx * sx, fy * sy) * (childAnchor - parentAnchor) + nudge
 */
export function computeAnchorShiftDelta(
  transform: Pick<Transform2D, 'scaleX' | 'scaleY' | 'rotation' | 'flipX' | 'flipY'>,
  parentAnchor: Point2D,
  childAnchor: Point2D,
  nudge: Point2D = [0, 0]
): Point2D {
  const dx = (childAnchor[0] - parentAnchor[0]) * (transform.flipX ? -1 : 1) * transform.scaleX;
  const dy = (childAnchor[1] - parentAnchor[1]) * (transform.flipY ? -1 : 1) * transform.scaleY;
  const cos = Math.cos(transform.rotation);
  const sin = Math.sin(transform.rotation);
  return [
    dx * cos - dy * sin + nudge[0],
    dx * sin + dy * cos + nudge[1],
  ];
}

/**
 * Reconciles `doc.timeline.videoClips` after a layer is ripped or cut into `replacementLayers`.
 * - Every resulting fragment inherits the parent clip's timing, speed, stop-motion, transitions, and keyframes!
 * - For detached Video clips (`!syncTransformWithPhoto`) or animated `x`/`y` keyframes, applies exact
 *   anchor re-centering `Delta(T)` + tear separation nudge so animated paper rips never jump!
 */
export function reconcileClipsAfterLayerSplit(
  doc: ProjectDocument,
  parentLayer: FragmentLayer,
  replacementLayers: readonly FragmentLayer[],
  options?: {
    /** Optional per-child nudge vectors (in Video canvas space) applied when ripping inside Video Mode. */
    videoNudgesByLayerId?: Record<string, Point2D>;
  }
): ProjectDocument {
  if (!doc.timeline || replacementLayers.length === 0) return doc;
  const tl = doc.timeline;
  const parentClips = tl.videoClips.filter((c) => c.layerId === parentLayer.id);
  if (parentClips.length === 0) {
    if (tl.unplacedLayerIds?.includes(parentLayer.id)) {
      const nextUnplaced = computeNextUnplacedLayerIds(
        doc,
        tl,
        tl.videoClips,
        replacementLayers.map((r) => r.id)
      );
      return {
        ...doc,
        timeline: {
          ...tl,
          unplacedLayerIds: nextUnplaced,
        },
      };
    }
    return doc;
  }

  const tracks = tl.tracks.slice();
  const nextVideoClips: VideoClip[] = [];

  const allocateTrackAbove = (afterTrackId: string): string => {
    const videoTracks = tracks.filter((t) => t.kind === 'video');
    const nextNum = videoTracks.length + 1;
    const newTrack: TimelineTrack = {
      id: uid(`track_v${nextNum}`),
      kind: 'video',
      name: `V${nextNum}`,
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    };
    const afterIdx = tracks.findIndex((t) => t.id === afterTrackId);
    const firstAudioIdx = tracks.findIndex((t) => t.kind === 'audio');
    const insertIdx =
      afterIdx >= 0
        ? Math.min(afterIdx + 1, firstAudioIdx >= 0 ? firstAudioIdx : tracks.length)
        : firstAudioIdx >= 0
          ? firstAudioIdx
          : tracks.length;
    tracks.splice(insertIdx, 0, newTrack);
    return newTrack.id;
  };

  for (const clip of tl.videoClips) {
    if (clip.layerId !== parentLayer.id) {
      nextVideoClips.push(clip);
      continue;
    }

    const baseParentTransform = resolveClipBaseVideoTransform(doc, clip, parentLayer);
    const parentAnchor: Point2D = [
      baseParentTransform.anchorX,
      baseParentTransform.anchorY,
    ];

    // Pre-allocate tracks for sibling fragments so they stack cleanly without overlapping on the same track
    const assignedTracks: string[] = [clip.trackId];
    for (let i = 1; i < replacementLayers.length; i++) {
      assignedTracks.push(allocateTrackAbove(assignedTracks[i - 1]));
    }

    for (let i = 0; i < replacementLayers.length; i++) {
      const child = replacementLayers[i];
      const childAnchor: Point2D = [child.transform.anchorX, child.transform.anchorY];
      const nudge: Point2D = options?.videoNudgesByLayerId?.[child.id] ?? [0, 0];

      // Clone keyframes & apply exact anchor shift to x/y keyframes
      const nextKf: Partial<Record<VideoAnimatableChannel, Keyframe[]>> = {};
      for (const [ch, list] of Object.entries(clip.keyframes) as Array<
        [VideoAnimatableChannel, Keyframe[] | undefined]
      >) {
        if (!list) continue;
        nextKf[ch] = list.map((k) => ({
          ...k,
          id: i === 0 ? k.id : `${k.id}_f${i}`,
          bezier: k.bezier ? ([...k.bezier] as CubicBezierTuple) : undefined,
        }));
      }

      if (nextKf.anchorX) {
        const dAx = childAnchor[0] - parentAnchor[0];
        nextKf.anchorX = nextKf.anchorX.map((k) => ({ ...k, value: k.value + dAx }));
      }
      if (nextKf.anchorY) {
        const dAy = childAnchor[1] - parentAnchor[1];
        nextKf.anchorY = nextKf.anchorY.map((k) => ({ ...k, value: k.value + dAy }));
      }

      if (nextKf.x || nextKf.y) {
        const keyTicks = Array.from(
          new Set([
            ...(nextKf.x?.map((k) => k.tick) ?? []),
            ...(nextKf.y?.map((k) => k.tick) ?? []),
          ])
        );
        const shiftByTick = new Map<number, Point2D>();
        for (const t of keyTicks) {
          const evalT: Transform2D = {
            ...baseParentTransform,
            scaleX: evaluateChannel(clip.keyframes.scaleX, t, baseParentTransform.scaleX),
            scaleY: evaluateChannel(clip.keyframes.scaleY, t, baseParentTransform.scaleY),
            rotation: evaluateChannel(clip.keyframes.rotation, t, baseParentTransform.rotation),
          };
          shiftByTick.set(t, computeAnchorShiftDelta(evalT, parentAnchor, childAnchor, nudge));
        }

        if (nextKf.x) {
          nextKf.x = nextKf.x.map((k) => ({
            ...k,
            value: k.value + (shiftByTick.get(k.tick)?.[0] ?? 0),
          }));
        }
        if (nextKf.y) {
          nextKf.y = nextKf.y.map((k) => ({
            ...k,
            value: k.value + (shiftByTick.get(k.tick)?.[1] ?? 0),
          }));
        }
      }

      // Compute child's independent videoTransform if parent clip was detached
      let childVideoTransform: Transform2D | undefined;
      if (!clip.syncTransformWithPhoto) {
        const delta = computeAnchorShiftDelta(
          baseParentTransform,
          parentAnchor,
          childAnchor,
          nudge
        );
        childVideoTransform = {
          ...baseParentTransform,
          anchorX: childAnchor[0],
          anchorY: childAnchor[1],
          x: baseParentTransform.x + delta[0],
          y: baseParentTransform.y + delta[1],
        };
      }

      // Remap adjustmentMaskKeyframes from parent adjustment mask IDs to cloned child adjustment mask IDs
      let childAdjKf: VideoClip['adjustmentMaskKeyframes'];
      if (clip.adjustmentMaskKeyframes) {
        const mapped: NonNullable<VideoClip['adjustmentMaskKeyframes']> = {};
        const pMasks = parentLayer.adjustmentMasks ?? [];
        const cMasks = child.adjustmentMasks ?? [];
        for (let m = 0; m < pMasks.length; m++) {
          const srcCh = clip.adjustmentMaskKeyframes[pMasks[m].id];
          const dstId = cMasks[m]?.id;
          if (!srcCh || !dstId) continue;
          const clonedCh: Partial<Record<MaskAnimatableChannel, Keyframe[]>> = {};
          for (const [ch, list] of Object.entries(srcCh) as Array<
            [MaskAnimatableChannel, Keyframe[] | undefined]
          >) {
            if (!list || list.length === 0) continue;
            clonedCh[ch] = list.map((k) => ({
              ...k,
              id: i === 0 ? k.id : `${k.id}_f${i}`,
              bezier: k.bezier ? ([...k.bezier] as CubicBezierTuple) : undefined,
            }));
          }
          if (Object.keys(clonedCh).length > 0) {
            mapped[dstId] = clonedCh;
          }
        }
        if (Object.keys(mapped).length > 0) {
          childAdjKf = mapped;
        }
      }

      nextVideoClips.push({
        ...clip,
        id: i === 0 ? clip.id : uid('vclip'),
        trackId: assignedTracks[i],
        layerId: child.id,
        linkedAudioClipId: i === 0 ? clip.linkedAudioClipId : undefined,
        videoTransform: childVideoTransform,
        keyframes: nextKf,
        adjustmentMaskKeyframes: childAdjKf,
      });
    }
  }

  return {
    ...doc,
    timeline: {
      ...tl,
      tracks,
      videoClips: nextVideoClips,
    },
  };
}

export function addTrack(
  doc: ProjectDocument,
  kind: 'video' | 'audio'
): { doc: ProjectDocument; track: TimelineTrack } {
  const tl = getTimeline(doc);
  const existingOfKind = tl.tracks.filter((t) => t.kind === kind);
  const num = existingOfKind.length + 1;
  const track: TimelineTrack = {
    id: uid(kind === 'video' ? `track_v${num}` : `track_a${num}`),
    kind,
    name: `${kind === 'video' ? 'V' : 'A'}${num}`,
    muted: false,
    solo: false,
    locked: false,
    visible: true,
  };

  const nextTracks = tl.tracks.slice();
  if (kind === 'video') {
    const firstAudioIdx = nextTracks.findIndex((t) => t.kind === 'audio');
    if (firstAudioIdx >= 0) nextTracks.splice(firstAudioIdx, 0, track);
    else nextTracks.push(track);
  } else {
    nextTracks.push(track);
  }

  return {
    doc: {
      ...doc,
      timeline: { ...tl, tracks: nextTracks },
    },
    track,
  };
}

export function removeTrack(
  doc: ProjectDocument,
  trackId: string
): ProjectDocument {
  const tl = getTimeline(doc);
  const target = tl.tracks.find((t) => t.id === trackId);
  if (!target) return doc;
  if (target.locked) return doc;
  const sameKindCount = tl.tracks.filter((t) => t.kind === target.kind).length;
  if (sameKindCount <= 1) return doc; // Always preserve at least V1 and A1

  const nextTracks = renumberDefaultTrackNames(tl.tracks.filter((t) => t.id !== trackId));
  const removedVideoIds = new Set(
    tl.videoClips.filter((c) => c.trackId === trackId).map((c) => c.id)
  );
  const removedAudioIds = new Set(
    tl.audioClips.filter((a) => a.trackId === trackId).map((a) => a.id)
  );

  const nextVideoClips = tl.videoClips
    .filter((c) => c.trackId !== trackId)
    .map((c) =>
      removedAudioIds.has(c.linkedAudioClipId ?? '')
        ? { ...c, linkedAudioClipId: undefined }
        : c
    );
  const nextAudioClips = tl.audioClips
    .filter((a) => a.trackId !== trackId)
    .map((a) =>
      removedVideoIds.has(a.linkedVideoClipId ?? '')
        ? { ...a, linkedVideoClipId: undefined }
        : a
    );

  // Premiere Project Bin vs. Timeline separation: preserve `doc.layers` intact and
  // mark any newly clip-less layers as unplaced so `syncTimelineWithLayers` won't re-add them.
  const removedLayerIds = tl.videoClips
    .filter((c) => c.trackId === trackId)
    .map((c) => c.layerId);
  const nextUnplaced = computeNextUnplacedLayerIds(doc, tl, nextVideoClips, removedLayerIds);

  return {
    ...doc,
    timeline: {
      ...tl,
      tracks: nextTracks,
      videoClips: nextVideoClips,
      audioClips: nextAudioClips,
      unplacedLayerIds: nextUnplaced,
    },
  };
}

export function updateTrack(
  doc: ProjectDocument,
  trackId: string,
  patch: Partial<Pick<TimelineTrack, 'name' | 'muted' | 'solo' | 'locked' | 'visible'>>
): ProjectDocument {
  const tl = getTimeline(doc);
  return {
    ...doc,
    timeline: {
      ...tl,
      tracks: tl.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
    },
  };
}

export interface PlaceLayerOnTimelineOptions {
  /** Target timeline in-point tick (defaults to 0). */
  inTick?: number;
  /** Optional preferred video track ID (e.g., from drag-and-drop onto a specific track). */
  trackId?: string;
  /** Optional explicit duration override in ticks. */
  durationTicks?: number;
  /** When true and the layer is a video whose asset has audio, also creates a linked AudioClip. */
  includeLinkedAudio?: boolean;
}

/**
 * Places any Craft Layer (`FragmentLayer` in `doc.layers`) onto the video timeline, clearing its
 * `unplacedLayerIds` entry if present. Supports placing the same layer multiple times (each clip
 * receives a unique ID), targeting a specific unlocked video track or auto-allocating a free track,
 * and optionally creating a linked `AudioClip` for video layers with audio.
 */
export function placeLayerOnTimeline(
  doc: ProjectDocument,
  layerId: string,
  options: PlaceLayerOnTimelineOptions = {}
): { doc: ProjectDocument; videoClip: VideoClip | null; audioClip: AudioClip | null } {
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer) return { doc, videoClip: null, audioClip: null };

  const tl = getTimeline(doc);
  const minDur = minClipDurationTicks(tl);
  const inTick = Math.max(0, Math.round(options.inTick ?? 0));
  const dur =
    options.durationTicks !== undefined
      ? Math.max(minDur, Math.round(options.durationTicks))
      : computeDefaultLayerClipDurationTicks(doc, tl, layer, inTick);
  const outTick = inTick + dur;

  const nextTracks = tl.tracks.slice();

  const overlapsOnTrack = (
    clips: ReadonlyArray<{ trackId: string; inTick: number; outTick: number }>,
    trackId: string
  ) => clips.some((c) => c.trackId === trackId && c.inTick < outTick && c.outTick > inTick);

  const allocateTrack = (kind: 'video' | 'audio'): TimelineTrack => {
    const existingOfKind = nextTracks.filter((t) => t.kind === kind);
    const num = existingOfKind.length + 1;
    const newTrack: TimelineTrack = {
      id: uid(kind === 'video' ? `track_v${num}` : `track_a${num}`),
      kind,
      name: `${kind === 'video' ? 'V' : 'A'}${num}`,
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    };
    if (kind === 'video') {
      const firstAudioIdx = nextTracks.findIndex((t) => t.kind === 'audio');
      if (firstAudioIdx >= 0) nextTracks.splice(firstAudioIdx, 0, newTrack);
      else nextTracks.push(newTrack);
    } else {
      nextTracks.push(newTrack);
    }
    return newTrack;
  };

  let targetVideoTrack: TimelineTrack | undefined;
  if (options.trackId) {
    targetVideoTrack = nextTracks.find(
      (t) => t.id === options.trackId && t.kind === 'video' && !t.locked
    );
  }
  if (!targetVideoTrack) {
    const videoTracks = nextTracks.filter((t) => t.kind === 'video');
    targetVideoTrack =
      videoTracks.find(
        (t) => !t.locked && t.visible && !overlapsOnTrack(tl.videoClips, t.id)
      ) ??
      videoTracks.find((t) => !t.locked && !overlapsOnTrack(tl.videoClips, t.id)) ??
      allocateTrack('video');
  }

  const videoClipId = uid('vclip');
  const asset = doc.assets[layer.assetId];
  let createdAudioClip: AudioClip | null = null;
  const nextAudioClips = tl.audioClips.slice();

  if (options.includeLinkedAudio && layer.mediaKind === 'video' && asset?.hasAudio) {
    const audioTracks = nextTracks.filter((t) => t.kind === 'audio');
    const targetAudioTrack =
      audioTracks.find((t) => !t.locked && !overlapsOnTrack(nextAudioClips, t.id)) ??
      allocateTrack('audio');
    createdAudioClip = {
      id: uid('aclip'),
      trackId: targetAudioTrack.id,
      assetId: asset.id,
      name: `${layer.name} (Audio)`,
      inTick,
      outTick,
      sourceInTick: 0,
      speed: 1,
      linkedVideoClipId: videoClipId,
      gain: 1,
      fadeInTicks: 0,
      fadeOutTicks: 0,
      keyframes: {},
    };
    nextAudioClips.push(createdAudioClip);
  }

  const createdVideoClip: VideoClip = {
    id: videoClipId,
    trackId: targetVideoTrack.id,
    layerId: layer.id,
    inTick,
    outTick,
    sourceInTick: 0,
    speed: 1,
    linkedAudioClipId: createdAudioClip?.id,
    syncTransformWithPhoto: true,
    keyframes: {},
  };

  const nextVideoClips = [...tl.videoClips, createdVideoClip];
  const nextUnplaced = computeNextUnplacedLayerIds(doc, tl, nextVideoClips, []);

  return {
    doc: {
      ...doc,
      timeline: recomputeDuration({
        ...tl,
        tracks: nextTracks,
        videoClips: nextVideoClips,
        audioClips: nextAudioClips,
        unplacedLayerIds: nextUnplaced,
      }),
    },
    videoClip: createdVideoClip,
    audioClip: createdAudioClip,
  };
}
