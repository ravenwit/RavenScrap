import {
  TICKS_PER_SECOND,
  type AudioClip,
  type FragmentLayer,
  type Keyframe,
  type MaskAnimatableChannel,
  type PhotoToVideoFitMode,
  type Point2D,
  type ProjectDocument,
  type TimelineDocument,
  type TimelineTrack,
  type Transform2D,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import { createDefaultTimelineDocument } from '@core/document/migrations';
import { isLayerEffectivelyVisible } from '@core/document/groups';
import { evaluateAudioFadeCurve, evaluateChannel } from './keyframes';
import { clampSpeed, mapTimelineTickToSourceTick } from './timebase';

export interface EvaluatedMaskTransform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  isIdentity: boolean;
}

export interface EvaluatedGpuColor {
  exposure: number;    // EV delta (-3..+3)
  contrast: number;    // -100..+100
  saturation: number;  // -100..+100
  temperature: number; // -100..+100
  blur: number;        // 0..40 px
  developMix: number;  // 0..1 (1 = 100% full Lightroom Develop, 0 = raw ungraded)
  isNeutral: boolean;
}

export interface EvaluatedVideoClip {
  clip: VideoClip;
  track: TimelineTrack;
  layer: FragmentLayer;
  /** Evaluated timeline tick (quantized if stopMotionFps is active). */
  evaluatedTick: number;
  /** Source media tick (in 600 ticks/sec) for video layers; 0 for static photos. */
  sourceTick: number;
  /** Source media time in seconds for video playback/decoding. */
  sourceSeconds: number;
  /** Evaluated transform in Video Sequence coordinates [0..timeline.width, 0..timeline.height]. */
  transform: Transform2D;
  /** Effective opacity in [0..1] including keyframes and transitions. */
  opacity: number;
  /** 0..1 dip-to-black factor (0 = normal, 1 = pure black). */
  dipToBlack: number;
  /** Animated drop shadow blur & lift overrides. */
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  /** Animated GPU-fast color & Develop Mix channels. */
  gpuColor: EvaluatedGpuColor;
  /** Animated transform for Layer Transparency Mask. */
  layerMaskTransform: EvaluatedMaskTransform;
  /** Animated transforms per Adjustment Mask ID. */
  adjustmentMaskTransforms: Record<string, EvaluatedMaskTransform>;
}

export interface EvaluatedAudioClip {
  clip: AudioClip;
  track: TimelineTrack;
  sourceTick: number;
  sourceSeconds: number;
  /** Effective linear gain in [0..2] including clip gain, keyframes, and fade in/out ramps. */
  gain: number;
}

export interface EvaluatedTimelineFrame {
  tick: number;
  timeline: TimelineDocument;
  /** Active video clips ordered bottom-to-top for compositing. */
  videoClips: EvaluatedVideoClip[];
  /** Active audio clips that should be audible at this tick. */
  audioClips: EvaluatedAudioClip[];
}

/**
 * Computes the uniform Photo -> Video framing scale factor `s > 0`:
 * - `'contain'` (default): `min(Wv/Wp, Hv/Hp)` — entire Photo artboard fits inside Video frame with zero clipping.
 * - `'cover'`: `max(Wv/Wp, Hv/Hp)` — fills Video frame edge-to-edge full-bleed.
 * - `'native'`: `1` — keeps 1:1 raw source pixel scale centered.
 * Whenever `Wv === Wp && Hv === Hp`, all modes evaluate identically to `s = 1`.
 */
export function computePhotoToVideoScale(
  photoWidth: number,
  photoHeight: number,
  videoWidth: number,
  videoHeight: number,
  fitMode: PhotoToVideoFitMode = 'contain'
): number {
  if (fitMode === 'native') return 1;
  const pw = Math.max(1, photoWidth);
  const ph = Math.max(1, photoHeight);
  const vw = Math.max(1, videoWidth);
  const vh = Math.max(1, videoHeight);
  if (Math.abs(pw - vw) < 1e-6 && Math.abs(ph - vh) < 1e-6) return 1;
  const rx = vw / pw;
  const ry = vh / ph;
  const scale = fitMode === 'cover' ? Math.max(rx, ry) : Math.min(rx, ry);
  return Math.max(1e-6, scale);
}

/**
 * Center-anchored proportional Photo -> Video coordinate bijection.
 * Maps every source point `P_p` cleanly to `C_v + s * (P_p - C_p)` preserving all relative scrap positions & seams.
 */
export function photoTransformToVideoTransform(
  photoTransform: Transform2D,
  photoWidth: number,
  photoHeight: number,
  videoWidth: number,
  videoHeight: number,
  fitMode: PhotoToVideoFitMode = 'contain'
): Transform2D {
  const s = computePhotoToVideoScale(photoWidth, photoHeight, videoWidth, videoHeight, fitMode);
  return {
    ...photoTransform,
    x: videoWidth * 0.5 + (photoTransform.x - photoWidth * 0.5) * s,
    y: videoHeight * 0.5 + (photoTransform.y - photoHeight * 0.5) * s,
    scaleX: photoTransform.scaleX * s,
    scaleY: photoTransform.scaleY * s,
  };
}

/**
 * Exact inverse Video -> Photo coordinate bijection (`Push to Photo` & Video-mode synced rips/crops).
 */
export function videoTransformToPhotoTransform(
  videoTransform: Transform2D,
  photoWidth: number,
  photoHeight: number,
  videoWidth: number,
  videoHeight: number,
  fitMode: PhotoToVideoFitMode = 'contain'
): Transform2D {
  const s = computePhotoToVideoScale(photoWidth, photoHeight, videoWidth, videoHeight, fitMode);
  return {
    ...videoTransform,
    x: photoWidth * 0.5 + (videoTransform.x - videoWidth * 0.5) / s,
    y: photoHeight * 0.5 + (videoTransform.y - videoHeight * 0.5) / s,
    scaleX: videoTransform.scaleX / s,
    scaleY: videoTransform.scaleY / s,
  };
}

/**
 * Computes the base (non-keyframed) transform of a VideoClip in Video Sequence space.
 */
export function resolveClipBaseVideoTransform(
  doc: ProjectDocument,
  clip: VideoClip,
  layer: FragmentLayer
): Transform2D {
  const tl =
    doc.timeline ??
    createDefaultTimelineDocument(doc.layers, doc.assets, {
      width: doc.canvas.width,
      height: doc.canvas.height,
      matchCanvasDimensions: true,
    });
  if (!clip.syncTransformWithPhoto && clip.videoTransform) {
    return { ...clip.videoTransform };
  }
  return photoTransformToVideoTransform(
    layer.transform,
    doc.canvas.width,
    doc.canvas.height,
    tl.width,
    tl.height,
    tl.photoFitMode ?? 'contain'
  );
}

/**
 * Returns default non-keyframed value for any VideoAnimatableChannel on a clip.
 */
export function getDefaultChannelValue(
  doc: ProjectDocument,
  clip: VideoClip,
  layer: FragmentLayer,
  channel: VideoAnimatableChannel
): number {
  const base = resolveClipBaseVideoTransform(doc, clip, layer);
  switch (channel) {
    case 'x':
      return base.x;
    case 'y':
      return base.y;
    case 'scaleX':
      return base.scaleX;
    case 'scaleY':
      return base.scaleY;
    case 'rotation':
      return base.rotation;
    case 'anchorX':
      return base.anchorX;
    case 'anchorY':
      return base.anchorY;
    case 'opacity':
      return layer.appearance.opacity;
    case 'shadowBlur':
      return layer.appearance.shadow.blur;
    case 'shadowLift':
      return layer.appearance.shadow.offsetY;
    case 'exposure':
    case 'contrast':
    case 'saturation':
    case 'temperature':
    case 'blur':
      return 0;
    case 'developMix':
      return 1;
    case 'maskX':
    case 'maskY':
    case 'maskRotation':
      return 0;
    case 'maskScaleX':
    case 'maskScaleY':
    case 'maskOpacity':
      return 1;
  }
}

function evaluateMaskTransform(
  channels: Partial<Record<MaskAnimatableChannel, Keyframe[]>> | undefined,
  tick: number,
  defaultOpacity = 1
): EvaluatedMaskTransform {
  const x = evaluateChannel(channels?.maskX, tick, 0);
  const y = evaluateChannel(channels?.maskY, tick, 0);
  const scaleX = Math.max(0.02, evaluateChannel(channels?.maskScaleX, tick, 1));
  const scaleY = Math.max(0.02, evaluateChannel(channels?.maskScaleY, tick, 1));
  const rotation = evaluateChannel(channels?.maskRotation, tick, 0);
  const opacity = Math.max(
    0,
    Math.min(1, evaluateChannel(channels?.maskOpacity, tick, defaultOpacity))
  );

  const isIdentity =
    Math.abs(x) < 1e-4 &&
    Math.abs(y) < 1e-4 &&
    Math.abs(scaleX - 1) < 1e-4 &&
    Math.abs(scaleY - 1) < 1e-4 &&
    Math.abs(rotation) < 1e-4 &&
    Math.abs(opacity - defaultOpacity) < 1e-4;

  return { x, y, scaleX, scaleY, rotation, opacity, isIdentity };
}

function quantizeStopMotionTick(clip: VideoClip, tick: number): number {
  const fps = clip.stopMotionFps;
  if (!fps || !Number.isFinite(fps) || fps <= 0) return tick;
  const step = TICKS_PER_SECOND / Math.max(1, fps);
  const rel = Math.max(0, tick - clip.inTick);
  const quantizedRel = Math.floor(rel / step) * step;
  return Math.min(clip.outTick, Math.round(clip.inTick + quantizedRel));
}

function evaluateTransitionMultipliers(
  clip: VideoClip,
  tick: number
): { opacityMul: number; dipToBlack: number } {
  let opacityMul = 1;
  let dipToBlack = 0;
  const clipDur = Math.max(1, clip.outTick - clip.inTick);

  if (clip.transitionIn && clip.transitionIn.durationTicks > 0) {
    const dur = Math.min(clipDur, clip.transitionIn.durationTicks);
    if (tick < clip.inTick + dur) {
      const u = Math.max(0, Math.min(1, (tick - clip.inTick) / dur));
      if (clip.transitionIn.kind === 'cross-dissolve') {
        opacityMul *= u;
      } else if (clip.transitionIn.kind === 'dip-to-black') {
        dipToBlack = Math.max(dipToBlack, 1 - u);
      }
    }
  }

  if (clip.transitionOut && clip.transitionOut.durationTicks > 0) {
    const dur = Math.min(clipDur, clip.transitionOut.durationTicks);
    if (tick >= clip.outTick - dur) {
      const u = Math.max(0, Math.min(1, (clip.outTick - tick) / dur));
      if (clip.transitionOut.kind === 'cross-dissolve') {
        opacityMul *= u;
      } else if (clip.transitionOut.kind === 'dip-to-black') {
        dipToBlack = Math.max(dipToBlack, 1 - u);
      }
    }
  }

  return { opacityMul, dipToBlack };
}

export function evaluateAudioClipGainAtTick(
  clip: AudioClip,
  tick: number
): number {
  if (tick < clip.inTick || tick >= clip.outTick) return 0;

  let gain = Math.max(
    0,
    Math.min(2, evaluateChannel(clip.keyframes.volume, tick, clip.gain))
  );

  const clipDur = Math.max(1, clip.outTick - clip.inTick);
  if (clip.fadeInTicks > 0) {
    const dur = Math.min(clipDur, clip.fadeInTicks);
    if (tick < clip.inTick + dur) {
      const progress = Math.max(0, Math.min(1, (tick - clip.inTick) / dur));
      gain *= evaluateAudioFadeCurve(progress, 'in', clip.fadeInCurve ?? 'linear');
    }
  }
  if (clip.fadeOutTicks > 0) {
    const dur = Math.min(clipDur, clip.fadeOutTicks);
    if (tick > clip.outTick - dur) {
      const progress = Math.max(0, Math.min(1, (tick - (clip.outTick - dur)) / dur));
      gain *= evaluateAudioFadeCurve(progress, 'out', clip.fadeOutCurve ?? 'linear');
    }
  }

  return Math.max(0, Math.min(2, gain));
}

export function evaluateSingleVideoClipAtTick(
  doc: ProjectDocument,
  clip: VideoClip,
  track: TimelineTrack,
  layer: FragmentLayer,
  tick: number
): EvaluatedVideoClip {
  const evalTick = quantizeStopMotionTick(clip, tick);
  const baseTransform = resolveClipBaseVideoTransform(doc, clip, layer);
  const kf = clip.keyframes;

  const transform: Transform2D = {
    x: evaluateChannel(kf.x, evalTick, baseTransform.x),
    y: evaluateChannel(kf.y, evalTick, baseTransform.y),
    anchorX: evaluateChannel(kf.anchorX, evalTick, baseTransform.anchorX),
    anchorY: evaluateChannel(kf.anchorY, evalTick, baseTransform.anchorY),
    scaleX: Math.max(0.02, evaluateChannel(kf.scaleX, evalTick, baseTransform.scaleX)),
    scaleY: Math.max(0.02, evaluateChannel(kf.scaleY, evalTick, baseTransform.scaleY)),
    rotation: evaluateChannel(kf.rotation, evalTick, baseTransform.rotation),
    flipX: baseTransform.flipX,
    flipY: baseTransform.flipY,
  };

  const baseOpacity = Math.max(
    0,
    Math.min(1, evaluateChannel(kf.opacity, evalTick, layer.appearance.opacity))
  );
  const trans = evaluateTransitionMultipliers(clip, tick);
  const opacity = Math.max(0, Math.min(1, baseOpacity * trans.opacityMul));

  const shadowBlur = Math.max(
    0,
    evaluateChannel(kf.shadowBlur, evalTick, layer.appearance.shadow.blur)
  );
  const shadowLift = evaluateChannel(
    kf.shadowLift,
    evalTick,
    layer.appearance.shadow.offsetY
  );
  const origLift = layer.appearance.shadow.offsetY;
  const shadowOffsetX =
    Math.abs(origLift) > 1e-3
      ? layer.appearance.shadow.offsetX * (shadowLift / origLift)
      : shadowLift * 0.5;

  const exposure = Math.max(-3, Math.min(3, evaluateChannel(kf.exposure, evalTick, 0)));
  const contrast = Math.max(-100, Math.min(100, evaluateChannel(kf.contrast, evalTick, 0)));
  const saturation = Math.max(
    -100,
    Math.min(100, evaluateChannel(kf.saturation, evalTick, 0))
  );
  const temperature = Math.max(
    -100,
    Math.min(100, evaluateChannel(kf.temperature, evalTick, 0))
  );
  const blur = Math.max(0, Math.min(40, evaluateChannel(kf.blur, evalTick, 0)));
  const developMix = Math.max(
    0,
    Math.min(1, evaluateChannel(kf.developMix, evalTick, 1))
  );

  const gpuColor: EvaluatedGpuColor = {
    exposure,
    contrast,
    saturation,
    temperature,
    blur,
    developMix,
    isNeutral:
      Math.abs(exposure) < 1e-3 &&
      Math.abs(contrast) < 0.25 &&
      Math.abs(saturation) < 0.25 &&
      Math.abs(temperature) < 0.25 &&
      blur < 0.1 &&
      Math.abs(developMix - 1) < 1e-3,
  };

  const layerMaskTransform = evaluateMaskTransform(kf, evalTick, 1);

  const adjustmentMaskTransforms: Record<string, EvaluatedMaskTransform> = {};
  for (const am of layer.adjustmentMasks ?? []) {
    const amKf = clip.adjustmentMaskKeyframes?.[am.id];
    adjustmentMaskTransforms[am.id] = evaluateMaskTransform(amKf, evalTick, am.opacity);
  }

  const sourceTick =
    layer.mediaKind === 'video'
      ? mapTimelineTickToSourceTick({
          tick: evalTick,
          inTick: clip.inTick,
          outTick: clip.outTick,
          sourceInTick: clip.sourceInTick,
          speed: clampSpeed(clip.speed),
        })
      : 0;

  return {
    clip,
    track,
    layer,
    evaluatedTick: evalTick,
    sourceTick,
    sourceSeconds: sourceTick / TICKS_PER_SECOND,
    transform,
    opacity,
    dipToBlack: trans.dipToBlack,
    shadowBlur,
    shadowOffsetX,
    shadowOffsetY: shadowLift,
    gpuColor,
    layerMaskTransform,
    adjustmentMaskTransforms,
  };
}

/**
 * Deterministically evaluates the entire timeline at integer tick `tick`.
 * - Resolves bottom-to-top video track order (`V1`, `V2`, `V3`, ...).
 * - Honors track `visible` / `solo` and independent `layer.visibleInVideo`.
 * - Honors audio track `muted` / `solo` and computes per-clip gain + fade ramps.
 */
export function evaluateVideoFrameAtTick(
  doc: ProjectDocument,
  tick: number
): EvaluatedTimelineFrame {
  const safeTick = Math.max(0, Math.round(tick));
  const tl =
    doc.timeline ??
    createDefaultTimelineDocument(doc.layers, doc.assets, {
      width: doc.canvas.width,
      height: doc.canvas.height,
      matchCanvasDimensions: true,
    });

  const layerById = new Map<string, FragmentLayer>();
  for (const l of doc.layers) {
    layerById.set(l.id, l);
  }

  const videoTracks = tl.tracks.filter((t) => t.kind === 'video');
  const audioTracks = tl.tracks.filter((t) => t.kind === 'audio');

  const anyVideoSolo = videoTracks.some((t) => t.solo);
  const anyAudioSolo = audioTracks.some((t) => t.solo);

  const videoTrackOrder = new Map<string, number>();
  const videoTrackMap = new Map<string, TimelineTrack>();
  videoTracks.forEach((t, idx) => {
    videoTrackOrder.set(t.id, idx);
    videoTrackMap.set(t.id, t);
  });

  const audioTrackMap = new Map<string, TimelineTrack>();
  audioTracks.forEach((t) => {
    audioTrackMap.set(t.id, t);
  });

  const activeVideo: Array<{ order: number; evaluated: EvaluatedVideoClip }> = [];

  for (const clip of tl.videoClips) {
    if (safeTick < clip.inTick || safeTick >= clip.outTick) continue;
    const track = videoTrackMap.get(clip.trackId);
    if (!track) continue;
    if (!track.visible) continue;
    if (anyVideoSolo && !track.solo) continue;

    const layer = layerById.get(clip.layerId);
    if (!layer) continue;
    if (!isLayerEffectivelyVisible(doc, layer, 'video')) continue;

    const evaluated = evaluateSingleVideoClipAtTick(doc, clip, track, layer, safeTick);
    activeVideo.push({
      order: videoTrackOrder.get(track.id) ?? 0,
      evaluated,
    });
  }

  activeVideo.sort((a, b) => a.order - b.order);

  const activeAudio: EvaluatedAudioClip[] = [];
  for (const clip of tl.audioClips) {
    if (safeTick < clip.inTick || safeTick >= clip.outTick) continue;
    const track = audioTrackMap.get(clip.trackId);
    if (!track) continue;
    if (track.muted) continue;
    if (anyAudioSolo && !track.solo) continue;

    const gain = evaluateAudioClipGainAtTick(clip, safeTick);
    const sourceTick = mapTimelineTickToSourceTick({
      tick: safeTick,
      inTick: clip.inTick,
      outTick: clip.outTick,
      sourceInTick: clip.sourceInTick,
      speed: clampSpeed(clip.speed),
    });

    activeAudio.push({
      clip,
      track,
      sourceTick,
      sourceSeconds: sourceTick / TICKS_PER_SECOND,
      gain,
    });
  }

  return {
    tick: safeTick,
    timeline: tl,
    videoClips: activeVideo.map((v) => v.evaluated),
    audioClips: activeAudio,
  };
}

/**
 * Returns true if any VideoClip referencing `layerId` has at least one keyframe on any channel
 * (used for the `◆ Animated` badge in Photo Mode).
 */
export function isLayerAnimatedInVideo(
  doc: ProjectDocument,
  layerId: string
): boolean {
  const tl = doc.timeline;
  if (!tl) return false;
  for (const clip of tl.videoClips) {
    if (clip.layerId !== layerId) continue;
    for (const list of Object.values(clip.keyframes)) {
      if (list && list.length > 0) return true;
    }
    if (clip.adjustmentMaskKeyframes) {
      for (const maskChannels of Object.values(clip.adjustmentMaskKeyframes)) {
        for (const list of Object.values(maskChannels)) {
          if (list && list.length > 0) return true;
        }
      }
    }
    if (clip.stopMotionFps && clip.stopMotionFps > 0) return true;
    if (clip.transitionIn || clip.transitionOut) return true;
  }
  return false;
}

/**
 * Samples the 2D motion path (in Video Sequence coords) for a clip that has X or Y keyframes.
 */
export function sampleClipMotionPath(
  doc: ProjectDocument,
  clip: VideoClip,
  layer: FragmentLayer,
  samples = 64
): { points: Point2D[]; keyframePoints: Array<{ tick: number; point: Point2D }> } {
  const xKfs = clip.keyframes.x ?? [];
  const yKfs = clip.keyframes.y ?? [];
  if (xKfs.length === 0 && yKfs.length === 0) {
    return { points: [], keyframePoints: [] };
  }

  const base = resolveClipBaseVideoTransform(doc, clip, layer);
  const allTicks = Array.from(
    new Set([...xKfs.map((k) => k.tick), ...yKfs.map((k) => k.tick)])
  ).sort((a, b) => a - b);

  const startTick = Math.min(clip.inTick, allTicks[0] ?? clip.inTick);
  const endTick = Math.max(clip.outTick, allTicks[allTicks.length - 1] ?? clip.outTick);
  const span = Math.max(1, endTick - startTick);
  const count = Math.max(8, samples);

  const points: Point2D[] = [];
  for (let i = 0; i <= count; i++) {
    const t = startTick + (span * i) / count;
    points.push([
      evaluateChannel(xKfs, t, base.x),
      evaluateChannel(yKfs, t, base.y),
    ]);
  }

  const keyframePoints = allTicks.map((tick) => ({
    tick,
    point: [
      evaluateChannel(xKfs, tick, base.x),
      evaluateChannel(yKfs, tick, base.y),
    ] as Point2D,
  }));

  return { points, keyframePoints };
}
