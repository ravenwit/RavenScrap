import {
  TICKS_PER_SECOND,
  type AudioClip,
  type MediaAssetMeta,
  type ProjectDocument,
} from '@core/document/types';
import { evaluateAudioClipGainAtTick } from '@core/timeline/evaluator';
import {
  evaluateAudioFadeCurve,
  evaluateChannel,
  sortKeyframes,
} from '@core/timeline/keyframes';
import { clampSpeed, mapTimelineTickToSourceTick, tickToSeconds } from '@core/timeline/timebase';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';
import { computeBlobHash } from '@engine/storage/indexedDbStore';

/**
 * Pure peak extractor from raw Float32 channel arrays (unit-testable in Node without Web Audio DOM).
 * Returns `bins` normalized peaks in [0..1].
 */
export function extractWaveformPeaksFromChannelData(
  channels: readonly Float32Array[],
  bins = 240
): number[] {
  const safeBins = Math.max(8, Math.min(2000, Math.round(bins)));
  if (channels.length === 0 || channels[0].length === 0) {
    return new Array(safeBins).fill(0);
  }

  const totalSamples = channels[0].length;
  const samplesPerBin = totalSamples / safeBins;
  const rawPeaks = new Float32Array(safeBins);
  let maxPeak = 1e-4;

  for (let b = 0; b < safeBins; b++) {
    const start = Math.floor(b * samplesPerBin);
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((b + 1) * samplesPerBin)));
    // Stride large bins for fast O(1) UI import on long audio tracks
    const stride = Math.max(1, Math.floor((end - start) / 128));
    let peak = 0;

    for (let c = 0; c < channels.length; c++) {
      const data = channels[c];
      for (let i = start; i < end; i += stride) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
    }
    rawPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  const norm = maxPeak > 0.01 ? 1 / maxPeak : 1;
  const out: number[] = new Array(safeBins);
  for (let b = 0; b < safeBins; b++) {
    out[b] = Math.min(1, Math.round(rawPeaks[b] * norm * 1000) / 1000);
  }
  return out;
}

export function extractWaveformPeaks(audioBuffer: AudioBuffer, bins = 240): number[] {
  const channels: Float32Array[] = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  return extractWaveformPeaksFromChannelData(channels, bins);
}

let sharedDecodeCtx: AudioContext | null = null;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function getDecodeAudioContext(): AudioContext | null {
  if (sharedDecodeCtx && sharedDecodeCtx.state !== 'closed') {
    return sharedDecodeCtx;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  sharedDecodeCtx = new Ctor();
  return sharedDecodeCtx;
}

/**
 * Decodes an audio blob (or embedded audio stream inside MP4/WebM) into a Web Audio AudioBuffer.
 * Returns null cleanly if no audio track exists or the browser cannot decode the audio codec.
 */
export async function decodeAudioBlobToBuffer(blob: Blob): Promise<AudioBuffer | null> {
  const ctx = getDecodeAudioContext();
  if (!ctx) return null;
  try {
    const arr = await blob.arrayBuffer();
    // Copy slice because decodeAudioData detaches the passed ArrayBuffer
    const copy = arr.slice(0);
    return await ctx.decodeAudioData(copy);
  } catch {
    return null;
  }
}

export function createReversedAudioBuffer(
  source: AudioBuffer,
  ctx: BaseAudioContext
): AudioBuffer {
  const reversed = ctx.createBuffer(
    source.numberOfChannels,
    source.length,
    source.sampleRate
  );
  for (let c = 0; c < source.numberOfChannels; c++) {
    const src = source.getChannelData(c);
    const dst = reversed.getChannelData(c);
    const last = src.length - 1;
    for (let i = 0; i < src.length; i++) {
      dst[i] = src[last - i];
    }
  }
  return reversed;
}

function createPlaceholderImage(): HTMLImageElement {
  const img = new Image();
  return img;
}

export async function prepareImportedAudio(
  file: Blob,
  fileName: string
): Promise<{
  meta: MediaAssetMeta;
  runtime: LoadedAssetRuntime;
}> {
  const audioBuffer = await decodeAudioBlobToBuffer(file);
  if (!audioBuffer) {
    throw new Error(`Could not decode audio file "${fileName}"`);
  }

  const hash = await computeBlobHash(file);
  const assetId = `asset_${hash}`;
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'Audio Track';
  const durationTicks = Math.max(
    60,
    Math.round(audioBuffer.duration * TICKS_PER_SECOND)
  );
  const waveformPeaks = extractWaveformPeaks(audioBuffer, 260);
  const objectUrl = URL.createObjectURL(file);

  const meta: MediaAssetMeta = {
    id: assetId,
    name: cleanName,
    kind: 'audio',
    mimeType: file.type || 'audio/mpeg',
    width: 0,
    height: 0,
    hash,
    durationTicks,
    hasAudio: true,
    sampleRate: audioBuffer.sampleRate,
    channels: audioBuffer.numberOfChannels,
    waveformPeaks,
    byteSize: file.size,
    storageMode: 'indexeddb',
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    kind: 'audio',
    blob: file,
    objectUrl,
    image: createPlaceholderImage(),
    width: 0,
    height: 0,
    thumbUrl: '',
    audioBuffer,
    durationTicks,
    hasAudio: true,
    waveformPeaks,
  };

  return { meta, runtime };
}

export async function hydrateAudioRuntimeFromBlob(
  meta: MediaAssetMeta,
  blob: Blob
): Promise<LoadedAssetRuntime> {
  const objectUrl = URL.createObjectURL(blob);
  const audioBuffer = await decodeAudioBlobToBuffer(blob);
  const peaks =
    meta.waveformPeaks ?? (audioBuffer ? extractWaveformPeaks(audioBuffer, 260) : []);

  return {
    id: meta.id,
    kind: 'audio',
    blob,
    objectUrl,
    image: createPlaceholderImage(),
    width: 0,
    height: 0,
    thumbUrl: '',
    audioBuffer,
    durationTicks:
      meta.durationTicks ??
      (audioBuffer ? Math.round(audioBuffer.duration * TICKS_PER_SECOND) : 0),
    hasAudio: Boolean(audioBuffer),
    waveformPeaks: peaks,
  };
}

function getAudibleAudioClips(doc: ProjectDocument): AudioClip[] {
  const tl = doc.timeline;
  if (!tl) return [];
  const audioTracks = tl.tracks.filter((t) => t.kind === 'audio');
  const anySolo = audioTracks.some((t) => t.solo);
  const allowedTrackIds = new Set(
    audioTracks
      .filter((t) => !t.muted && (!anySolo || t.solo))
      .map((t) => t.id)
  );
  return tl.audioClips.filter((c) => allowedTrackIds.has(c.trackId));
}

export interface AudioGainParamLike {
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  setValueCurveAtTime(values: Float32Array | number[], startTime: number, duration: number): unknown;
}

function evalLeftLimitGain(
  clip: AudioClip,
  tStart: number,
  tEnd: number,
  isHoldSegment: boolean,
  inFadeIn: boolean,
  inFadeOut: boolean
): number {
  const clipDur = Math.max(1, clip.outTick - clip.inTick);
  const fadeInDur = clip.fadeInTicks > 0 ? Math.min(clipDur, clip.fadeInTicks) : 0;
  const fadeOutDur = clip.fadeOutTicks > 0 ? Math.min(clipDur, clip.fadeOutTicks) : 0;

  // Base volume channel at right boundary (left-limit preserves hold value strictly before tEnd)
  const sampleTick = isHoldSegment ? tStart : tEnd;
  let gain = Math.max(
    0,
    Math.min(2, evaluateChannel(clip.keyframes.volume, sampleTick, clip.gain))
  );

  if (inFadeIn && fadeInDur > 0) {
    const pIn = Math.max(0, Math.min(1, (tEnd - clip.inTick) / fadeInDur));
    gain *= evaluateAudioFadeCurve(pIn, 'in', clip.fadeInCurve ?? 'linear');
  }
  if (inFadeOut && fadeOutDur > 0) {
    const fadeOutStart = clip.outTick - fadeOutDur;
    const pOut = Math.max(0, Math.min(1, (tEnd - fadeOutStart) / fadeOutDur));
    gain *= evaluateAudioFadeCurve(pOut, 'out', clip.fadeOutCurve ?? 'linear');
  }
  return Math.max(0, Math.min(2, gain));
}

/**
 * Schedules piecewise-exact Web Audio gain automation across `[startTick, endTick]`.
 * Partitions at every volume keyframe and fade boundary so long timelines (up to hours),
 * short fades, hold steps, and curved transitions remain exact with zero overlap errors.
 */
export function scheduleClipGainAutomation(
  gainParam: AudioGainParamLike,
  clip: AudioClip,
  startTick: number,
  endTick: number,
  contextStartTime: number
): void {
  const safeStart = Math.max(clip.inTick, startTick);
  const safeEnd = Math.min(clip.outTick, endTick);
  if (safeEnd <= safeStart) {
    gainParam.setValueAtTime(clip.gain, contextStartTime);
    return;
  }

  const clipDur = Math.max(1, clip.outTick - clip.inTick);
  const fadeInEnd =
    clip.fadeInTicks > 0 ? clip.inTick + Math.min(clipDur, clip.fadeInTicks) : -1;
  const fadeOutStart =
    clip.fadeOutTicks > 0 ? clip.outTick - Math.min(clipDur, clip.fadeOutTicks) : -1;

  const vKfs = clip.keyframes.volume?.length ? sortKeyframes(clip.keyframes.volume) : [];
  const boundarySet = new Set<number>([safeStart, safeEnd]);
  if (fadeInEnd > safeStart && fadeInEnd < safeEnd) boundarySet.add(fadeInEnd);
  if (fadeOutStart > safeStart && fadeOutStart < safeEnd) boundarySet.add(fadeOutStart);
  for (const kf of vKfs) {
    if (kf.tick > safeStart && kf.tick < safeEnd) {
      boundarySet.add(kf.tick);
    }
  }

  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
  const fadeInCurve = clip.fadeInCurve ?? 'linear';
  const fadeOutCurve = clip.fadeOutCurve ?? 'linear';

  for (let idx = 0; idx < boundaries.length - 1; idx++) {
    const tA = boundaries[idx];
    const tB = boundaries[idx + 1];
    if (tB <= tA) continue;

    const ctxA = contextStartTime + (tA - startTick) / TICKS_PER_SECOND;
    const ctxB = contextStartTime + (tB - startTick) / TICKS_PER_SECOND;
    const segDurSec = ctxB - ctxA;
    if (segDurSec <= 0) continue;

    // Identify keyframe segment spanning [tA, tB] (guaranteed no keyframes strictly inside (tA, tB))
    let k0 = null;
    let k1 = null;
    for (const kf of vKfs) {
      if (kf.tick <= tA) k0 = kf;
      else if (kf.tick >= tB) {
        k1 = kf;
        break;
      }
    }

    const isHoldSegment = Boolean(k0 && k1 && k0.easing === 'hold');
    const kfIsConstant =
      !k0 ||
      !k1 ||
      isHoldSegment ||
      Math.abs(k1.value - k0.value) < 1e-6;
    const kfIsCurved = !kfIsConstant && k0?.easing === 'cubic-bezier';

    const inFadeIn = fadeInEnd > 0 && tA < fadeInEnd;
    const inFadeOut = fadeOutStart >= 0 && tB > fadeOutStart;
    const hasBothFades = inFadeIn && inFadeOut;
    const hasNonLinearFade =
      (inFadeIn && fadeInCurve !== 'linear') ||
      (inFadeOut && fadeOutCurve !== 'linear');
    const hasFadeAndRamp = (inFadeIn || inFadeOut) && !kfIsConstant;

    const isCurved = kfIsCurved || hasBothFades || hasNonLinearFade || hasFadeAndRamp;
    const isConstant = !inFadeIn && !inFadeOut && kfIsConstant;

    const gStart = evaluateAudioClipGainAtTick(clip, tA);
    const gEnd = evalLeftLimitGain(clip, tA, tB, isHoldSegment, inFadeIn, inFadeOut);

    try {
      if (isConstant || segDurSec <= 2e-4) {
        gainParam.setValueAtTime(gStart, ctxA);
      } else if (!isCurved || segDurSec <= 5e-4) {
        gainParam.setValueAtTime(gStart, ctxA);
        gainParam.linearRampToValueAtTime(gEnd, ctxB);
      } else {
        const steps = Math.max(8, Math.min(512, Math.ceil(segDurSec * 60) + 1));
        const segCurve = new Float32Array(steps);
        segCurve[0] = gStart;
        segCurve[steps - 1] = gEnd;
        for (let i = 1; i < steps - 1; i++) {
          const t = tA + ((tB - tA) * i) / (steps - 1);
          segCurve[i] = evaluateAudioClipGainAtTick(clip, t);
        }
        // Inset by 1us on each interior boundary so Web Audio engines (Blink/WebKit/Gecko)
        // never reject adjacent events sharing an exact timestamp with setValueCurveAtTime.
        const startInset = idx > 0 ? 1e-6 : 0;
        const endInset = idx < boundaries.length - 2 ? 1e-6 : 0;
        const curveStart = ctxA + startInset;
        const safeDur = Math.max(1e-4, segDurSec - startInset - endInset);
        gainParam.setValueCurveAtTime(segCurve, curveStart, safeDur);
      }
    } catch {
      gainParam.setValueAtTime(gStart, ctxA);
    }
  }
}

interface ActiveAudioNodeHandle {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * Real-time Web Audio multi-track scheduler synchronized to RavenScrap's playback clock.
 */
export class LiveAudioScheduler {
  private ctx: AudioContext | null = null;
  private activeNodes: ActiveAudioNodeHandle[] = [];
  private reversedCache = new Map<string, AudioBuffer>();
  private isPlaying = false;

  private ensureContext(): AudioContext | null {
    if (this.ctx && this.ctx.state !== 'closed') return this.ctx;
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    this.ctx = new Ctor();
    return this.ctx;
  }

  private getReversedBuffer(assetId: string, original: AudioBuffer, ctx: BaseAudioContext): AudioBuffer {
    const cached = this.reversedCache.get(assetId);
    if (cached && cached.length === original.length && cached.sampleRate === original.sampleRate) {
      return cached;
    }
    const rev = createReversedAudioBuffer(original, ctx);
    this.reversedCache.set(assetId, rev);
    return rev;
  }

  start(
    doc: ProjectDocument,
    assets: Map<string, LoadedAssetRuntime>,
    startTick: number
  ): void {
    this.stop();
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const clips = getAudibleAudioClips(doc);
    const now = ctx.currentTime + 0.02;
    this.isPlaying = true;

    for (const clip of clips) {
      if (clip.outTick <= startTick) continue;
      const runtime = assets.get(clip.assetId);
      const buffer = runtime?.audioBuffer;
      if (!buffer) continue;

      const speed = clampSpeed(clip.speed);
      const absSpeed = Math.abs(speed);
      const isReverse = speed < 0;

      const clipStartTick = Math.max(startTick, clip.inTick);
      const clipEndTick = clip.outTick;
      const playDurSec = (clipEndTick - clipStartTick) / TICKS_PER_SECOND;
      if (playDurSec <= 0.005) continue;

      const delaySec = Math.max(0, (clipStartTick - startTick) / TICKS_PER_SECOND);
      const when = now + delaySec;

      const playBuf = isReverse
        ? this.getReversedBuffer(clip.assetId, buffer, ctx)
        : buffer;

      const srcTickAtStart = mapTimelineTickToSourceTick({
        tick: clipStartTick,
        inTick: clip.inTick,
        outTick: clip.outTick,
        sourceInTick: clip.sourceInTick,
        speed,
      });
      const srcSecAtStart = tickToSeconds(srcTickAtStart);

      const offsetSec = isReverse
        ? Math.max(0, buffer.duration - srcSecAtStart)
        : Math.max(0, srcSecAtStart);

      if (offsetSec >= playBuf.duration) continue;

      const sourceDuration = Math.min(
        playDurSec * absSpeed,
        Math.max(0, playBuf.duration - offsetSec)
      );
      if (sourceDuration <= 0.005) continue;

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = playBuf;
      srcNode.playbackRate.value = absSpeed;

      const gainNode = ctx.createGain();
      scheduleClipGainAutomation(gainNode.gain, clip, clipStartTick, clipEndTick, when);

      srcNode.connect(gainNode);
      gainNode.connect(ctx.destination);
      try {
        srcNode.start(when, offsetSec, sourceDuration);
        this.activeNodes.push({ source: srcNode, gain: gainNode });
      } catch {
        srcNode.disconnect();
        gainNode.disconnect();
      }
    }
  }

  stop(): void {
    this.isPlaying = false;
    for (const handle of this.activeNodes) {
      try {
        handle.source.stop();
      } catch {
        // Already stopped
      }
      try {
        handle.source.disconnect();
        handle.gain.disconnect();
      } catch {
        // Ignore
      }
    }
    this.activeNodes = [];
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  dispose(): void {
    this.stop();
    this.reversedCache.clear();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

/**
 * Deterministic stereo float32 offline audio mixdown via OfflineAudioContext for MP4/WebM export.
 * Returns null if the timeline has no audible audio clips.
 */
export async function renderOfflineAudioMixdown(
  doc: ProjectDocument,
  assets: Map<string, LoadedAssetRuntime>,
  sampleRate = 48000
): Promise<AudioBuffer | null> {
  const tl = doc.timeline;
  if (!tl || tl.durationTicks <= 0) return null;

  const clips = getAudibleAudioClips(doc).filter((c) => {
    const rt = assets.get(c.assetId);
    return Boolean(rt?.audioBuffer);
  });
  if (clips.length === 0) return null;

  if (typeof OfflineAudioContext === 'undefined') return null;

  const durationSec = tl.durationTicks / TICKS_PER_SECOND;
  const totalFrames = Math.max(1, Math.ceil(durationSec * sampleRate));
  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);
  const revCache = new Map<string, AudioBuffer>();

  for (const clip of clips) {
    const buffer = assets.get(clip.assetId)?.audioBuffer;
    if (!buffer) continue;

    const speed = clampSpeed(clip.speed);
    const absSpeed = Math.abs(speed);
    const isReverse = speed < 0;

    const startTick = Math.max(0, clip.inTick);
    const endTick = Math.min(tl.durationTicks, clip.outTick);
    const playDurSec = (endTick - startTick) / TICKS_PER_SECOND;
    if (playDurSec <= 0.005) continue;

    let playBuf = buffer;
    if (isReverse) {
      let rev = revCache.get(clip.assetId);
      if (!rev) {
        rev = createReversedAudioBuffer(buffer, offline);
        revCache.set(clip.assetId, rev);
      }
      playBuf = rev;
    }

    const srcTickAtStart = mapTimelineTickToSourceTick({
      tick: startTick,
      inTick: clip.inTick,
      outTick: clip.outTick,
      sourceInTick: clip.sourceInTick,
      speed,
    });
    const srcSecAtStart = tickToSeconds(srcTickAtStart);
    const offsetSec = isReverse
      ? Math.max(0, buffer.duration - srcSecAtStart)
      : Math.max(0, srcSecAtStart);

    if (offsetSec >= playBuf.duration) continue;
    const sourceDuration = Math.min(
      playDurSec * absSpeed,
      Math.max(0, playBuf.duration - offsetSec)
    );
    if (sourceDuration <= 0.005) continue;

    const srcNode = offline.createBufferSource();
    srcNode.buffer = playBuf;
    srcNode.playbackRate.value = absSpeed;

    const gainNode = offline.createGain();
    const when = startTick / TICKS_PER_SECOND;
    scheduleClipGainAutomation(gainNode.gain, clip, startTick, endTick, when);

    srcNode.connect(gainNode);
    gainNode.connect(offline.destination);
    srcNode.start(when, offsetSec, sourceDuration);
  }

  return offline.startRendering();
}
