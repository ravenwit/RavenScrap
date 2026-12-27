import {
  TICKS_PER_SECOND,
  type MediaAssetMeta,
} from '@core/document/types';
import { clampSpeed } from '@core/timeline/timebase';
import type { LoadedAssetRuntime } from '@engine/renderer/fragmentCache';
import { computeBlobHash } from '@engine/storage/indexedDbStore';
import { decodeAudioBlobToBuffer, extractWaveformPeaks } from './audioEngine';

function waitForEvent(
  el: HTMLVideoElement,
  eventName: string,
  timeoutMs = 5000
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }, timeoutMs);

    const onOk = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onErr = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Video error while waiting for ${eventName}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(eventName, onOk);
      el.removeEventListener('error', onErr);
    };

    el.addEventListener(eventName, onOk, { once: true });
    el.addEventListener('error', onErr, { once: true });
  });
}

function canvasToHtmlImage(canvas: HTMLCanvasElement): Promise<HTMLImageElement> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(img);
    img.src = canvas.toDataURL('image/png');
  });
}

function generateVideoPosterAndThumb(
  video: HTMLVideoElement,
  width: number,
  height: number
): { posterCanvas: HTMLCanvasElement; thumbUrl: string } {
  const posterCanvas = document.createElement('canvas');
  posterCanvas.width = Math.max(1, width);
  posterCanvas.height = Math.max(1, height);
  const pCtx = posterCanvas.getContext('2d');
  if (pCtx) {
    try {
      pCtx.drawImage(video, 0, 0, posterCanvas.width, posterCanvas.height);
    } catch {
      pCtx.fillStyle = '#18181c';
      pCtx.fillRect(0, 0, posterCanvas.width, posterCanvas.height);
    }
  }

  const maxSide = 96;
  const scale = Math.min(1, maxSide / Math.max(1, width, height));
  const tw = Math.max(1, Math.round(width * scale));
  const th = Math.max(1, Math.round(height * scale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const tCtx = thumbCanvas.getContext('2d');
  let thumbUrl = '';
  if (tCtx) {
    tCtx.drawImage(posterCanvas, 0, 0, tw, th);
    thumbUrl = thumbCanvas.toDataURL('image/webp', 0.78);
  }
  thumbCanvas.width = 0;
  thumbCanvas.height = 0;
  return { posterCanvas, thumbUrl };
}

async function probeVideoElement(url: string): Promise<{
  width: number;
  height: number;
  durationSec: number;
  posterCanvas: HTMLCanvasElement;
  posterImage: HTMLImageElement;
  thumbUrl: string;
}> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = url;
  video.load();

  await waitForEvent(video, 'loadedmetadata', 6000);
  const width = Math.max(2, video.videoWidth || 1280);
  const height = Math.max(2, video.videoHeight || 720);
  const durationSec =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5;

  // Seek slightly past 0 to decode a crisp non-black poster frame if possible
  const seekTarget = Math.min(0.1, durationSec * 0.1);
  if (video.readyState < 2) {
    await waitForEvent(video, 'loadeddata', 4000).catch(() => {});
  }
  if (seekTarget > 0.01) {
    try {
      video.currentTime = seekTarget;
      await waitForEvent(video, 'seeked', 2000).catch(() => {});
    } catch {
      // Fallback to first frame
    }
  }

  const { posterCanvas, thumbUrl } = generateVideoPosterAndThumb(video, width, height);
  const posterImage = await canvasToHtmlImage(posterCanvas);

  // Release temporary probe element cleanly
  video.pause();
  video.removeAttribute('src');
  video.load();

  return { width, height, durationSec, posterCanvas, posterImage, thumbUrl };
}

/**
 * Imports a browser-decodable video clip as a full RavenScrap craft asset:
 * extracts dimensions, duration ticks, poster frame (so Photo Mode & masking tools work seamlessly),
 * and decodes embedded audio + waveform peaks if present.
 */
export async function prepareImportedVideo(
  file: Blob,
  fileName: string
): Promise<{
  meta: MediaAssetMeta;
  runtime: LoadedAssetRuntime;
}> {
  const objectUrl = URL.createObjectURL(file);
  let probed: Awaited<ReturnType<typeof probeVideoElement>>;
  try {
    probed = await probeVideoElement(objectUrl);
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }

  const [hash, audioBuffer] = await Promise.all([
    computeBlobHash(file),
    decodeAudioBlobToBuffer(file),
  ]);

  const assetId = `asset_${hash}`;
  const cleanName = fileName.replace(/\.[^.]+$/, '') || 'Video Clip';
  const durationTicks = Math.max(
    60,
    Math.round(probed.durationSec * TICKS_PER_SECOND)
  );
  const waveformPeaks = audioBuffer ? extractWaveformPeaks(audioBuffer, 260) : undefined;

  const meta: MediaAssetMeta = {
    id: assetId,
    name: cleanName,
    kind: 'video',
    mimeType: file.type || 'video/mp4',
    width: probed.width,
    height: probed.height,
    hash,
    durationTicks,
    fps: 30,
    hasAudio: Boolean(audioBuffer),
    sampleRate: audioBuffer?.sampleRate,
    channels: audioBuffer?.numberOfChannels,
    waveformPeaks,
    byteSize: file.size,
    storageMode: 'indexeddb',
  };

  const runtime: LoadedAssetRuntime = {
    id: assetId,
    kind: 'video',
    blob: file,
    objectUrl,
    image: probed.posterImage,
    width: probed.width,
    height: probed.height,
    thumbUrl: probed.thumbUrl,
    posterCanvas: probed.posterCanvas,
    audioBuffer,
    durationTicks,
    hasAudio: Boolean(audioBuffer),
    waveformPeaks,
  };

  return { meta, runtime };
}

export async function hydrateVideoRuntimeFromBlob(
  meta: MediaAssetMeta,
  blob: Blob
): Promise<LoadedAssetRuntime> {
  const objectUrl = URL.createObjectURL(blob);
  const [probed, audioBuffer] = await Promise.all([
    probeVideoElement(objectUrl),
    meta.hasAudio !== false ? decodeAudioBlobToBuffer(blob) : Promise.resolve(null),
  ]);

  return {
    id: meta.id,
    kind: 'video',
    blob,
    objectUrl,
    image: probed.posterImage,
    width: probed.width,
    height: probed.height,
    thumbUrl: probed.thumbUrl,
    posterCanvas: probed.posterCanvas,
    audioBuffer,
    durationTicks:
      meta.durationTicks ?? Math.max(60, Math.round(probed.durationSec * TICKS_PER_SECOND)),
    hasAudio: Boolean(audioBuffer),
    waveformPeaks:
      meta.waveformPeaks ?? (audioBuffer ? extractWaveformPeaks(audioBuffer, 260) : undefined),
  };
}

interface PooledVideoSlot {
  slotKey: string;
  assetId: string;
  objectUrl: string;
  video: HTMLVideoElement;
  lastUsedMs: number;
  seeking: boolean;
  pendingSeekTarget: number | null;
  lastCapturedCanvas: HTMLCanvasElement | null;
  reverseRing: Map<number, HTMLCanvasElement>; // quantized bucket -> canvas
}

/**
 * Pooled HTMLVideoElement runtime for 60 FPS live preview (forward + reverse step-seek ring buffer)
 * and deterministic frame-accurate seeking for offline WebCodecs export.
 */
export class VideoMediaPool {
  private slots = new Map<string, PooledVideoSlot>();
  private readonly maxSlots: number;
  private onFrameReady?: () => void;

  constructor(maxSlots = 12, onFrameReady?: () => void) {
    this.maxSlots = maxSlots;
    this.onFrameReady = onFrameReady;
  }

  setFrameReadyCallback(cb: (() => void) | undefined): void {
    this.onFrameReady = cb;
  }

  private getOrCreateSlot(
    slotKey: string,
    asset: LoadedAssetRuntime
  ): PooledVideoSlot {
    const existing = this.slots.get(slotKey);
    if (existing && existing.objectUrl === asset.objectUrl) {
      existing.lastUsedMs = performance.now();
      return existing;
    }

    if (existing) {
      this.disposeSlot(existing);
      this.slots.delete(slotKey);
    }

    while (this.slots.size >= this.maxSlots) {
      let oldestKey: string | null = null;
      let oldestMs = Infinity;
      for (const [k, s] of this.slots) {
        if (s.lastUsedMs < oldestMs) {
          oldestMs = s.lastUsedMs;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const old = this.slots.get(oldestKey);
      if (old) this.disposeSlot(old);
      this.slots.delete(oldestKey);
    }

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    video.src = asset.objectUrl;
    video.load();

    const slot: PooledVideoSlot = {
      slotKey,
      assetId: asset.id,
      objectUrl: asset.objectUrl,
      video,
      lastUsedMs: performance.now(),
      seeking: false,
      pendingSeekTarget: null,
      lastCapturedCanvas: null,
      reverseRing: new Map(),
    };

    video.addEventListener('seeked', () => {
      slot.seeking = false;
      this.captureSlotSnapshot(slot);
      if (slot.pendingSeekTarget !== null) {
        const next = slot.pendingSeekTarget;
        slot.pendingSeekTarget = null;
        this.requestSlotSeek(slot, next);
      }
      this.onFrameReady?.();
    });

    video.addEventListener('loadeddata', () => {
      this.captureSlotSnapshot(slot);
      this.onFrameReady?.();
    });

    this.slots.set(slotKey, slot);
    return slot;
  }

  private captureSlotSnapshot(slot: PooledVideoSlot): void {
    const v = slot.video;
    if (v.readyState < 2 || v.videoWidth <= 0 || v.videoHeight <= 0) return;
    if (!slot.lastCapturedCanvas) {
      slot.lastCapturedCanvas = document.createElement('canvas');
    }
    if (
      slot.lastCapturedCanvas.width !== v.videoWidth ||
      slot.lastCapturedCanvas.height !== v.videoHeight
    ) {
      slot.lastCapturedCanvas.width = v.videoWidth;
      slot.lastCapturedCanvas.height = v.videoHeight;
    }
    const ctx = slot.lastCapturedCanvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(v, 0, 0, v.videoWidth, v.videoHeight);
    }
  }

  private requestSlotSeek(slot: PooledVideoSlot, targetSeconds: number): void {
    const v = slot.video;
    const maxT =
      Number.isFinite(v.duration) && v.duration > 0
        ? Math.max(0, v.duration - 0.005)
        : Math.max(0, targetSeconds);
    const clamped = Math.max(0, Math.min(maxT, targetSeconds));

    if (slot.seeking) {
      slot.pendingSeekTarget = clamped;
      return;
    }

    if (Math.abs(v.currentTime - clamped) < 0.012 && v.readyState >= 2) {
      return;
    }

    slot.seeking = true;
    try {
      v.currentTime = clamped;
    } catch {
      slot.seeking = false;
    }
  }

  /**
   * Non-blocking frame lookup for 60 FPS live preview (forward play, reverse ring-buffer step-seek, or paused scrub).
   */
  getLiveFrameSource(params: {
    slotKey: string;
    asset: LoadedAssetRuntime;
    sourceSeconds: number;
    speed: number;
    isPlaying: boolean;
  }): CanvasImageSource {
    const { slotKey, asset, sourceSeconds, isPlaying } = params;
    const speed = clampSpeed(params.speed);
    const slot = this.getOrCreateSlot(slotKey, asset);
    const v = slot.video;

    if (isPlaying && speed > 0) {
      const clampedRate = Math.min(4, Math.max(0.25, speed));
      if (Math.abs(v.playbackRate - clampedRate) > 0.01) {
        v.playbackRate = clampedRate;
      }
      const drift = Math.abs(v.currentTime - sourceSeconds);
      if (drift > 0.16 && !slot.seeking) {
        this.requestSlotSeek(slot, sourceSeconds);
      }
      if (v.paused && v.readyState >= 2) {
        void v.play().catch(() => {});
      }
    } else if (isPlaying && speed < 0) {
      // HTMLVideoElement rejects negative playbackRate -> reverse step-seek with ring buffer
      if (!v.paused) v.pause();
      const bucket = Math.round(sourceSeconds * 24); // ~41ms step buckets for smooth reverse preview
      const cached = slot.reverseRing.get(bucket);
      if (cached) {
        return cached;
      }
      if (!slot.seeking) {
        this.requestSlotSeek(slot, sourceSeconds);
      }
      if (v.readyState >= 2 && Math.abs(v.currentTime - sourceSeconds) < 0.08) {
        const snap = document.createElement('canvas');
        snap.width = v.videoWidth || asset.width;
        snap.height = v.videoHeight || asset.height;
        const sCtx = snap.getContext('2d');
        if (sCtx) {
          sCtx.drawImage(v, 0, 0, snap.width, snap.height);
          slot.reverseRing.set(bucket, snap);
          if (slot.reverseRing.size > 24) {
            const firstKey = slot.reverseRing.keys().next().value;
            if (firstKey !== undefined) {
              const evicted = slot.reverseRing.get(firstKey);
              if (evicted) {
                evicted.width = 0;
                evicted.height = 0;
              }
              slot.reverseRing.delete(firstKey);
            }
          }
          return snap;
        }
      }
    } else {
      // Paused / scrubbing
      if (!v.paused) v.pause();
      this.requestSlotSeek(slot, sourceSeconds);
    }

    if (v.readyState >= 2 && v.videoWidth > 0) {
      return v;
    }
    if (slot.lastCapturedCanvas && slot.lastCapturedCanvas.width > 0) {
      return slot.lastCapturedCanvas;
    }
    return asset.posterCanvas ?? asset.image;
  }

  /**
   * Deterministic frame-accurate async seek for offline WebCodecs MP4/WebM export (works identically for forward & reverse!).
   */
  async seekAndGetFrameSource(
    slotKey: string,
    asset: LoadedAssetRuntime,
    sourceSeconds: number
  ): Promise<CanvasImageSource> {
    const slot = this.getOrCreateSlot(`export:${slotKey}`, asset);
    const v = slot.video;
    if (!v.paused) v.pause();

    if (v.readyState < 1) {
      await waitForEvent(v, 'loadedmetadata', 4000).catch(() => {});
    }

    const maxT =
      Number.isFinite(v.duration) && v.duration > 0
        ? Math.max(0, v.duration - 0.005)
        : Math.max(0, sourceSeconds);
    const clamped = Math.max(0, Math.min(maxT, sourceSeconds));

    if (Math.abs(v.currentTime - clamped) > 0.003 || v.readyState < 2) {
      const seekPromise = waitForEvent(v, 'seeked', 2500).catch(() => {});
      try {
        v.currentTime = clamped;
      } catch {
        // Ignore seek error
      }
      await seekPromise;
    }

    if (v.readyState < 2) {
      await waitForEvent(v, 'loadeddata', 1500).catch(() => {});
    }

    if (v.readyState >= 2 && v.videoWidth > 0) {
      return v;
    }
    return asset.posterCanvas ?? asset.image;
  }

  pauseAll(): void {
    for (const slot of this.slots.values()) {
      if (!slot.video.paused) {
        slot.video.pause();
      }
    }
  }

  private disposeSlot(slot: PooledVideoSlot): void {
    slot.video.pause();
    slot.video.removeAttribute('src');
    slot.video.load();
    if (slot.lastCapturedCanvas) {
      slot.lastCapturedCanvas.width = 0;
      slot.lastCapturedCanvas.height = 0;
    }
    for (const c of slot.reverseRing.values()) {
      c.width = 0;
      c.height = 0;
    }
    slot.reverseRing.clear();
  }

  dispose(): void {
    for (const slot of this.slots.values()) {
      this.disposeSlot(slot);
    }
    this.slots.clear();
  }
}
