import {
  TICKS_PER_SECOND,
  type ProjectDocument,
  type TimelineFps,
} from '@core/document/types';
import { createDefaultTimelineDocument } from '@core/document/migrations';
import {
  frameIndexToTick,
  getExportFrameTimingUs,
  toEvenDimension,
} from '@core/timeline/timebase';
import { renderOfflineAudioMixdown } from '@engine/media/audioEngine';
import { Mp4Muxer } from '@engine/media/muxers/mp4Muxer';
import { WebmMuxer } from '@engine/media/muxers/webmMuxer';
import { VideoMediaPool } from '@engine/media/videoDecoderRuntime';
import { renderVideoFrameToCanvas } from '@engine/renderer/compositor';
import {
  FragmentBitmapCache,
  VideoEdgeStyleCache,
  type LoadedAssetRuntime,
} from '@engine/renderer/fragmentCache';
import type { MaskRuntime } from '@engine/storage/maskStorage';

interface WebCodecsAudioChunkLike {
  readonly byteLength: number;
  readonly timestamp: number;
  readonly duration: number | null;
  copyTo(destination: BufferSource): void;
}

interface WebCodecsAudioMetaLike {
  decoderConfig?: { description?: BufferSource };
}

interface WebCodecsAudioDataLike {
  close(): void;
}

interface WebCodecsAudioEncoderConfigLike {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate?: number;
  aac?: { format: 'aac' | 'adts' };
}

interface WebCodecsAudioEncoderLike {
  readonly encodeQueueSize: number;
  configure(config: WebCodecsAudioEncoderConfigLike): void;
  encode(data: WebCodecsAudioDataLike): void;
  flush(): Promise<void>;
  close(): void;
}

interface WebCodecsAudioEncoderConstructor {
  new (init: {
    output: (chunk: WebCodecsAudioChunkLike, meta?: WebCodecsAudioMetaLike) => void;
    error: (err: unknown) => void;
  }): WebCodecsAudioEncoderLike;
  isConfigSupported(
    config: WebCodecsAudioEncoderConfigLike
  ): Promise<{ supported?: boolean }>;
}

interface WebCodecsAudioDataConstructor {
  new (init: {
    format: 'f32-planar';
    sampleRate: number;
    numberOfFrames: number;
    numberOfChannels: number;
    timestamp: number;
    data: BufferSource;
  }): WebCodecsAudioDataLike;
}

/**
 * Safely copies bytes out of a WebCodecs `BufferSource` (`ArrayBuffer` or `ArrayBufferView`),
 * strictly honoring `byteOffset` and `byteLength` for sub-views.
 */
export function extractBufferSourceBytes(
  src: BufferSource | undefined
): Uint8Array | undefined {
  if (!src) return undefined;
  if (src instanceof ArrayBuffer) {
    return new Uint8Array(src).slice();
  }
  if (ArrayBuffer.isView(src)) {
    return new Uint8Array(src.buffer, src.byteOffset, src.byteLength).slice();
  }
  return undefined;
}

function getWebCodecsAudioGlobals(): {
  AudioEncoderCtor?: WebCodecsAudioEncoderConstructor;
  AudioDataCtor?: WebCodecsAudioDataConstructor;
} {
  const g = globalThis as unknown as {
    AudioEncoder?: WebCodecsAudioEncoderConstructor;
    AudioData?: WebCodecsAudioDataConstructor;
  };
  return { AudioEncoderCtor: g.AudioEncoder, AudioDataCtor: g.AudioData };
}

export type VideoExportFormat = 'mp4' | 'webm';
export type VideoQualityPreset = 'draft' | 'high' | 'master';

export interface VideoExportOptions {
  format: VideoExportFormat;
  width: number;
  height: number;
  fps: TimelineFps;
  quality: VideoQualityPreset;
  includeAudio: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: VideoExportProgress) => void;
}

export interface VideoExportProgress {
  phase: 'preparing' | 'encoding-video' | 'encoding-audio' | 'muxing';
  frame: number;
  totalFrames: number;
  percent: number;
  etaSeconds: number | null;
}

export interface VideoCodecCapabilities {
  webCodecsAvailable: boolean;
  mp4VideoSupported: boolean;
  mp4AudioSupported: boolean;
  webmVideoCodec: 'vp09.00.10.08' | 'vp8' | null;
  webmAudioSupported: boolean;
  mediaRecorderSupported: boolean;
}

export function computeExportBitrateBps(
  width: number,
  height: number,
  fps: number,
  quality: VideoQualityPreset
): number {
  const pixels = width * height;
  const baseBpp = quality === 'master' ? 0.22 : quality === 'high' ? 0.14 : 0.08;
  const raw = pixels * fps * baseBpp;
  return Math.max(1_500_000, Math.min(45_000_000, Math.round(raw)));
}

export function estimateVideoExportBytes(params: {
  durationTicks: number;
  width: number;
  height: number;
  fps: number;
  quality: VideoQualityPreset;
  includeAudio: boolean;
}): number {
  const durationSec = Math.max(0.1, params.durationTicks / TICKS_PER_SECOND);
  const videoBps = computeExportBitrateBps(
    params.width,
    params.height,
    params.fps,
    params.quality
  );
  const audioBps = params.includeAudio ? 192_000 : 0;
  return Math.round(((videoBps + audioBps) / 8) * durationSec);
}

/**
 * Probes browser WebCodecs VideoEncoder & AudioEncoder capabilities cleanly before export.
 */
export async function probeVideoExportCapabilities(
  width = 1920,
  height = 1080,
  fps = 30
): Promise<VideoCodecCapabilities> {
  const w = toEvenDimension(width);
  const h = toEvenDimension(height);
  const webCodecsAvailable =
    typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

  let mp4VideoSupported = false;
  let mp4AudioSupported = false;
  let webmVideoCodec: 'vp09.00.10.08' | 'vp8' | null = null;
  let webmAudioSupported = false;

  if (webCodecsAvailable) {
    const h264Candidates =
      w * h > 2_100_000
        ? ['avc1.640033', 'avc1.4d0033', 'avc1.640028', 'avc1.42001f']
        : ['avc1.640028', 'avc1.4d002a', 'avc1.42001f'];
    for (const h264 of h264Candidates) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec: h264,
          width: w,
          height: h,
          bitrate: 8_000_000,
          framerate: fps,
        });
        if (res.supported) {
          mp4VideoSupported = true;
          break;
        }
      } catch {
        // Try next profile
      }
    }

    for (const vp of ['vp09.00.10.08', 'vp8'] as const) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec: vp,
          width: w,
          height: h,
          bitrate: 8_000_000,
          framerate: fps,
        });
        if (res.supported) {
          webmVideoCodec = vp;
          break;
        }
      } catch {
        // Try next codec
      }
    }
  }

  const { AudioEncoderCtor, AudioDataCtor } = getWebCodecsAudioGlobals();
  if (AudioEncoderCtor && AudioDataCtor) {
    try {
      let supported = false;
      try {
        const aacExplicit = await AudioEncoderCtor.isConfigSupported({
          codec: 'mp4a.40.2',
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 192_000,
          aac: { format: 'aac' },
        });
        supported = Boolean(aacExplicit.supported);
      } catch {
        supported = false;
      }
      if (!supported) {
        const aacBase = await AudioEncoderCtor.isConfigSupported({
          codec: 'mp4a.40.2',
          sampleRate: 48000,
          numberOfChannels: 2,
          bitrate: 192_000,
        });
        supported = Boolean(aacBase.supported);
      }
      mp4AudioSupported = supported;
    } catch {
      mp4AudioSupported = false;
    }

    try {
      const opus = await AudioEncoderCtor.isConfigSupported({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 160_000,
      });
      webmAudioSupported = Boolean(opus.supported);
    } catch {
      webmAudioSupported = false;
    }
  }

  return {
    webCodecsAvailable,
    mp4VideoSupported,
    mp4AudioSupported,
    webmVideoCodec,
    webmAudioSupported,
    mediaRecorderSupported: typeof MediaRecorder !== 'undefined',
  };
}

async function resolveSupportedH264Codec(
  width: number,
  height: number,
  bitrate: number,
  fps: number
): Promise<string | null> {
  // Choose level high enough for up to 4K (0x33 = Level 5.1, 0x28 = Level 4.0, 0x1f = Level 3.1)
  const candidates =
    width * height > 2_100_000
      ? ['avc1.640033', 'avc1.4d0033', 'avc1.640028', 'avc1.42001f']
      : ['avc1.640028', 'avc1.4d002a', 'avc1.42001f'];

  for (const codec of candidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        avc: { format: 'avc' },
      });
      if (check.supported) return codec;
    } catch {
      // Try next profile
    }
  }
  return null;
}

export async function encodeAudioBufferWithWebCodecs(params: {
  audioBuffer: AudioBuffer;
  codec: 'mp4a.40.2' | 'opus';
  bitrate: number;
  onChunk: (
    data: Uint8Array,
    timestampUs: number,
    durationUs: number,
    description?: Uint8Array
  ) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { AudioEncoderCtor, AudioDataCtor } = getWebCodecsAudioGlobals();
  if (!AudioEncoderCtor || !AudioDataCtor) return;

  const { audioBuffer, codec, bitrate, onChunk, signal } = params;
  const sampleRate = audioBuffer.sampleRate;
  const numberOfChannels = Math.min(2, audioBuffer.numberOfChannels);
  const totalFrames = audioBuffer.length;
  const fallbackDurUs =
    codec === 'opus' ? 20_000 : Math.round((1024 / sampleRate) * 1_000_000);

  let encoderError: Error | null = null;
  const encoder = new AudioEncoderCtor({
    output(chunk, meta) {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);
      const desc = extractBufferSourceBytes(meta?.decoderConfig?.description);
      const durUs =
        chunk.duration && chunk.duration > 0 ? chunk.duration : fallbackDurUs;
      onChunk(buf, chunk.timestamp, durUs, desc);
    },
    error(err) {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    const baseConfig: WebCodecsAudioEncoderConfigLike = {
      codec,
      sampleRate,
      numberOfChannels,
      bitrate,
    };

    if (codec === 'mp4a.40.2') {
      const aacConfig: WebCodecsAudioEncoderConfigLike = {
        ...baseConfig,
        aac: { format: 'aac' },
      };
      let useExplicitAac = false;
      try {
        const check = await AudioEncoderCtor.isConfigSupported(aacConfig);
        useExplicitAac = Boolean(check.supported);
      } catch {
        useExplicitAac = false;
      }
      if (useExplicitAac) {
        try {
          encoder.configure(aacConfig);
        } catch {
          encoder.configure(baseConfig);
        }
      } else {
        encoder.configure(baseConfig);
      }
    } else {
      encoder.configure(baseConfig);
    }

    // Feed planar f32-planar AudioData chunks in 4096-sample slices
    const sliceSize = 4096;
    const channels: Float32Array[] = [];
    for (let c = 0; c < numberOfChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }

    for (let offset = 0; offset < totalFrames; offset += sliceSize) {
      if (signal?.aborted) {
        throw new DOMException('Video export cancelled', 'AbortError');
      }
      if (encoderError) {
        throw encoderError;
      }

      const count = Math.min(sliceSize, totalFrames - offset);
      const planar = new Float32Array(count * numberOfChannels);
      for (let c = 0; c < numberOfChannels; c++) {
        planar.set(channels[c].subarray(offset, offset + count), c * count);
      }

      const audioData = new AudioDataCtor({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: count,
        numberOfChannels,
        timestamp: Math.round((offset / sampleRate) * 1_000_000),
        data: planar,
      });
      try {
        encoder.encode(audioData);
      } finally {
        audioData.close();
      }

      if (encoder.encodeQueueSize > 16) {
        await new Promise((r) => setTimeout(r, 4));
      }
    }

    await encoder.flush();
    if (encoderError) throw encoderError;
  } finally {
    try {
      encoder.close();
    } catch {
      // Ignore already-closed encoder
    }
  }
}

/**
 * Fallback exporter using Canvas captureStream + MediaRecorder when WebCodecs is unavailable
 * (e.g., older browsers or restricted codecs).
 */
async function exportWithMediaRecorderFallback(params: {
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  options: VideoExportOptions;
  outW: number;
  outH: number;
  totalFrames: number;
}): Promise<{ blob: Blob; extension: 'webm'; mimeType: string }> {
  const { document: doc, assets, masks, options, outW, outH, totalFrames } = params;
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;

  const photoCache = new FragmentBitmapCache(96 * 1024 * 1024, Math.max(outW, outH));
  const videoPool = new VideoMediaPool(6);
  const videoEdgeCache = new VideoEdgeStyleCache(96 * 1024 * 1024, Math.max(outW, outH));

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const stream = canvas.captureStream(options.fps);
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: computeExportBitrateBps(outW, outH, options.fps, options.quality),
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const donePromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = () => reject(new Error('MediaRecorder encoding failed'));
  });

  const startedAt = performance.now();
  recorder.start();

  try {
    const frameMs = 1000 / options.fps;
    for (let f = 0; f < totalFrames; f++) {
      if (options.signal?.aborted) {
        recorder.stop();
        throw new DOMException('Video export cancelled', 'AbortError');
      }
      const tick = frameIndexToTick(f, options.fps);
      await renderVideoFrameToCanvas({
        targetCanvas: canvas,
        document: doc,
        tick,
        assets,
        masks,
        photoCache,
        videoPool,
        videoEdgeCache,
      });

      const elapsedSec = (performance.now() - startedAt) / 1000;
      const eta = f > 2 ? (elapsedSec / (f + 1)) * (totalFrames - f - 1) : null;
      options.onProgress?.({
        phase: 'encoding-video',
        frame: f + 1,
        totalFrames,
        percent: Math.round(((f + 1) / totalFrames) * 95),
        etaSeconds: eta,
      });

      await new Promise((r) => setTimeout(r, Math.max(4, Math.round(frameMs))));
    }
    recorder.stop();
    const blob = await donePromise;
    return { blob, extension: 'webm', mimeType };
  } finally {
    photoCache.clear();
    videoPool.dispose();
    videoEdgeCache.clear();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Deterministic, frame-accurate local browser video exporter:
 * - Primary: WebCodecs VideoEncoder + AudioEncoder + OfflineAudioContext -> MP4 (H.264+AAC) or WebM (VP9/VP8+Opus).
 * - Strict `VideoFrame.close()` & `AudioData.close()` cleanup to prevent GPU memory exhaustion on long 4K exports.
 * - Automatic graceful fallback to WebM or MediaRecorder if a browser lacks H.264/WebCodecs support.
 */
export async function exportTimelineVideo(params: {
  document: ProjectDocument;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  options: VideoExportOptions;
}): Promise<{ blob: Blob; extension: 'mp4' | 'webm'; mimeType: string; usedFallback: boolean }> {
  const { document: doc, assets, masks, options } = params;
  const tl = doc.timeline ?? createDefaultTimelineDocument(doc.layers, doc.assets);
  const outW = toEvenDimension(options.width || tl.width);
  const outH = toEvenDimension(options.height || tl.height);
  const fps = options.fps;
  const durationSec = Math.max(0.5, tl.durationTicks / TICKS_PER_SECOND);
  const totalFrames = Math.max(1, Math.round(durationSec * fps));

  options.onProgress?.({
    phase: 'preparing',
    frame: 0,
    totalFrames,
    percent: 1,
    etaSeconds: null,
  });

  const caps = await probeVideoExportCapabilities(outW, outH, fps);
  const videoBitrate = computeExportBitrateBps(outW, outH, fps, options.quality);

  let effectiveFormat: VideoExportFormat = options.format;
  let usedFallback = false;

  if (!caps.webCodecsAvailable) {
    if (!caps.mediaRecorderSupported) {
      throw new Error('This browser does not support WebCodecs or MediaRecorder video export.');
    }
    const res = await exportWithMediaRecorderFallback({
      document: doc,
      assets,
      masks,
      options,
      outW,
      outH,
      totalFrames,
    });
    return { ...res, usedFallback: true };
  }

  let videoCodecStr: string | null = null;
  if (effectiveFormat === 'mp4') {
    videoCodecStr = await resolveSupportedH264Codec(outW, outH, videoBitrate, fps);
    if (!videoCodecStr && caps.webmVideoCodec) {
      effectiveFormat = 'webm';
      videoCodecStr = caps.webmVideoCodec;
      usedFallback = true;
    }
  } else {
    videoCodecStr = caps.webmVideoCodec;
    if (!videoCodecStr && caps.mp4VideoSupported) {
      effectiveFormat = 'mp4';
      videoCodecStr = await resolveSupportedH264Codec(outW, outH, videoBitrate, fps);
      usedFallback = true;
    }
  }

  if (!videoCodecStr) {
    if (caps.mediaRecorderSupported) {
      const res = await exportWithMediaRecorderFallback({
        document: doc,
        assets,
        masks,
        options,
        outW,
        outH,
        totalFrames,
      });
      return { ...res, usedFallback: true };
    }
    throw new Error('No supported WebCodecs video encoder was found on this browser.');
  }

  // 1. Offline Audio Mixdown (when enabled & audible audio exists)
  let mixedAudio: AudioBuffer | null = null;
  const canEncodeAudio =
    options.includeAudio &&
    (effectiveFormat === 'mp4' ? caps.mp4AudioSupported : caps.webmAudioSupported);

  if (canEncodeAudio) {
    mixedAudio = await renderOfflineAudioMixdown(doc, assets, 48000);
  }

  const mp4Muxer =
    effectiveFormat === 'mp4'
      ? new Mp4Muxer({
          video: { width: outW, height: outH, fps },
          audio: mixedAudio
            ? {
                sampleRate: mixedAudio.sampleRate,
                numberOfChannels: Math.min(2, mixedAudio.numberOfChannels),
                bitrate: 192_000,
              }
            : undefined,
        })
      : null;

  const webmMuxer =
    effectiveFormat === 'webm'
      ? new WebmMuxer({
          video: {
            codec: videoCodecStr.startsWith('vp09') ? 'V_VP9' : 'V_VP8',
            width: outW,
            height: outH,
          },
          audio: mixedAudio
            ? {
                sampleRate: mixedAudio.sampleRate,
                numberOfChannels: Math.min(2, mixedAudio.numberOfChannels),
              }
            : undefined,
        })
      : null;

  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = outW;
  exportCanvas.height = outH;
  const photoCache = new FragmentBitmapCache(128 * 1024 * 1024, Math.max(outW, outH));
  const videoPool = new VideoMediaPool(6);
  const videoEdgeCache = new VideoEdgeStyleCache(128 * 1024 * 1024, Math.max(outW, outH));

  let videoEncoderError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output(chunk, meta) {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      const isKey = chunk.type === 'key';
      const durUs =
        chunk.duration && chunk.duration > 0
          ? chunk.duration
          : Math.round(1_000_000 / fps);
      if (mp4Muxer) {
        const desc = extractBufferSourceBytes(meta?.decoderConfig?.description);
        mp4Muxer.addVideoSample(bytes, chunk.timestamp, durUs, isKey, desc);
      } else if (webmMuxer) {
        webmMuxer.addVideoChunk(bytes, chunk.timestamp, durUs, isKey);
      }
    },
    error(err) {
      videoEncoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  videoEncoder.configure({
    codec: videoCodecStr,
    width: outW,
    height: outH,
    bitrate: videoBitrate,
    framerate: fps,
    ...(effectiveFormat === 'mp4' ? { avc: { format: 'avc' as const } } : {}),
  });

  const startedAt = performance.now();

  try {
    // 2. Deterministic Frame-by-Frame Render & VideoEncode
    const keyFrameInterval = Math.max(fps, Math.min(fps * 2, 60));
    for (let f = 0; f < totalFrames; f++) {
      if (options.signal?.aborted) {
        throw new DOMException('Video export cancelled', 'AbortError');
      }
      if (videoEncoderError) throw videoEncoderError;

      const tick = frameIndexToTick(f, fps);
      await renderVideoFrameToCanvas({
        targetCanvas: exportCanvas,
        document: doc,
        tick,
        assets,
        masks,
        photoCache,
        videoPool,
        videoEdgeCache,
      });

      const { timestampUs, durationUs } = getExportFrameTimingUs(f, fps);
      const frame = new VideoFrame(exportCanvas, {
        timestamp: timestampUs,
        duration: durationUs,
      });
      try {
        videoEncoder.encode(frame, { keyFrame: f % keyFrameInterval === 0 });
      } finally {
        frame.close();
      }

      // Backpressure guard to prevent encoder queue bloat on 4K timelines
      while (videoEncoder.encodeQueueSize > 8) {
        if (options.signal?.aborted) {
          throw new DOMException('Video export cancelled', 'AbortError');
        }
        await new Promise((r) => setTimeout(r, 4));
      }

      const elapsedSec = (performance.now() - startedAt) / 1000;
      const eta = f > 2 ? (elapsedSec / (f + 1)) * (totalFrames - f - 1) : null;
      const videoWeight = mixedAudio ? 88 : 96;
      options.onProgress?.({
        phase: 'encoding-video',
        frame: f + 1,
        totalFrames,
        percent: Math.min(videoWeight, Math.round(((f + 1) / totalFrames) * videoWeight)),
        etaSeconds: eta,
      });
    }

    await videoEncoder.flush();
    if (videoEncoderError) throw videoEncoderError;

    // 3. Audio Encoding (AAC for MP4, Opus for WebM)
    if (mixedAudio) {
      options.onProgress?.({
        phase: 'encoding-audio',
        frame: totalFrames,
        totalFrames,
        percent: 90,
        etaSeconds: 1,
      });

      await encodeAudioBufferWithWebCodecs({
        audioBuffer: mixedAudio,
        codec: effectiveFormat === 'mp4' ? 'mp4a.40.2' : 'opus',
        bitrate: effectiveFormat === 'mp4' ? 192_000 : 160_000,
        signal: options.signal,
        onChunk(data, timestampUs, durationUs, desc) {
          if (mp4Muxer) {
            mp4Muxer.addAudioSample(data, timestampUs, durationUs, desc);
          } else if (webmMuxer) {
            webmMuxer.addAudioChunk(data, timestampUs, durationUs, desc);
          }
        },
      });
    }

    // 4. Container Finalization & Blob Assembly
    options.onProgress?.({
      phase: 'muxing',
      frame: totalFrames,
      totalFrames,
      percent: 98,
      etaSeconds: 0,
    });

    const bytes = mp4Muxer ? mp4Muxer.finalize() : webmMuxer!.finalize();
    const mimeType = effectiveFormat === 'mp4' ? 'video/mp4' : 'video/webm';
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });

    options.onProgress?.({
      phase: 'muxing',
      frame: totalFrames,
      totalFrames,
      percent: 100,
      etaSeconds: 0,
    });

    return {
      blob,
      extension: effectiveFormat,
      mimeType,
      usedFallback,
    };
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // Ignore close error
    }
    photoCache.clear();
    videoPool.dispose();
    videoEdgeCache.clear();
    exportCanvas.width = 0;
    exportCanvas.height = 0;
  }
}
