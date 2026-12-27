import {
  TICKS_PER_SECOND,
  type AudioClip,
  type MediaAssetMeta,
  type ProjectDocument,
} from '@core/document/types';
import { evaluateAudioClipGainAtTick } from '@core/timeline/evaluator';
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

function scheduleClipGainAutomation(
  gainParam: AudioParam,
  clip: AudioClip,
  startTick: number,
  endTick: number,
  contextStartTime: number
): void {
  const durTicks = Math.max(1, endTick - startTick);
  const durSec = durTicks / TICKS_PER_SECOND;
  // Sample volume + fade envelope at ~30Hz (or dense enough for smooth keyframes & fades)
  const steps = Math.max(2, Math.min(2048, Math.ceil(durSec * 30) + 1));
  const curve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const t = startTick + (durTicks * i) / (steps - 1);
    // Clamp slightly inside outTick so final sample doesn't drop prematurely if no fadeOut
    const evalT = i === steps - 1 ? Math.max(startTick, endTick - 0.5) : t;
    curve[i] = evaluateAudioClipGainAtTick(clip, evalT);
  }
  try {
    gainParam.setValueCurveAtTime(curve, contextStartTime, Math.max(0.005, durSec));
  } catch {
    gainParam.setValueAtTime(curve[0] ?? clip.gain, contextStartTime);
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
