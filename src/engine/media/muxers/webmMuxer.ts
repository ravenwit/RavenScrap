/**
 * Zero-dependency, pure-TypeScript EBML / Matroska WebM Muxer.
 * Produces standard WebM containers for WebCodecs VP9 (`V_VP9`) / VP8 (`V_VP8`) + Opus (`A_OPUS`).
 */

export interface WebmVideoConfig {
  codec: 'V_VP9' | 'V_VP8';
  width: number;
  height: number;
}

export interface WebmAudioConfig {
  sampleRate: number;
  numberOfChannels: number;
  /** Optional encoder-provided RFC 7845 OpusHead bytes (`CodecPrivate` 0x63A2). */
  codecPrivate?: Uint8Array;
  /** Optional Matroska CodecDelay in nanoseconds (`0x56AA`). Derived from OpusHead pre-skip if omitted. */
  codecDelayNs?: number;
  /** Optional Matroska SeekPreRoll in nanoseconds (`0x56BB`). Defaults to 80_000_000 (80 ms) per WebM Opus spec. */
  seekPreRollNs?: number;
}

interface WebmBlock {
  trackNumber: 1 | 2;
  timestampMs: number;
  isKey: boolean;
  data: Uint8Array;
}

const OPUS_DEFAULT_SEEK_PREROLL_NS = 80_000_000;

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function strBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/**
 * Encodes an EBML element ID (big-endian minimal byte sequence).
 */
function encodeId(id: number): Uint8Array {
  if (id <= 0xff) return new Uint8Array([id]);
  if (id <= 0xffff) return new Uint8Array([(id >>> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) {
    return new Uint8Array([(id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
  }
  return new Uint8Array([
    (id >>> 24) & 0xff,
    (id >>> 16) & 0xff,
    (id >>> 8) & 0xff,
    id & 0xff,
  ]);
}

/**
 * Encodes an unsigned integer as an EBML Variable-Size Integer (VINT) for data sizes.
 */
export function encodeEbmlVintSize(size: number): Uint8Array {
  const s = Math.max(0, Math.floor(size));
  if (s < 0x7f) {
    return new Uint8Array([0x80 | s]);
  }
  if (s < 0x3fff) {
    return new Uint8Array([0x40 | (s >>> 8), s & 0xff]);
  }
  if (s < 0x1fffff) {
    return new Uint8Array([0x20 | (s >>> 16), (s >>> 8) & 0xff, s & 0xff]);
  }
  if (s < 0x0fffffff) {
    return new Uint8Array([
      0x10 | (s >>> 24),
      (s >>> 16) & 0xff,
      (s >>> 8) & 0xff,
      s & 0xff,
    ]);
  }
  // 8-byte VINT for very large segments (> 268 MB)
  const hi = Math.floor(s / 0x100000000);
  const lo = s >>> 0;
  return new Uint8Array([
    0x01,
    (hi >>> 16) & 0xff,
    (hi >>> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >>> 16) & 0xff,
    (lo >>> 8) & 0xff,
    lo & 0xff,
  ]);
}

function encodeUintData(val: number): Uint8Array {
  const v = Math.max(0, Math.floor(val));
  if (v <= 0xff) return new Uint8Array([v]);
  if (v <= 0xffff) return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
  if (v <= 0xffffff) return new Uint8Array([(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  if (v <= 0xffffffff) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, false);
    return b;
  }
  const bytes: number[] = [];
  let rem = v;
  while (rem > 0) {
    bytes.unshift(rem % 256);
    rem = Math.floor(rem / 256);
  }
  return new Uint8Array(bytes);
}

function encodeFloat64Data(val: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, val, false);
  return b;
}

function ebmlEl(id: number, data: Uint8Array): Uint8Array {
  return concatBytes([encodeId(id), encodeEbmlVintSize(data.byteLength), data]);
}

function ebmlMaster(id: number, children: readonly Uint8Array[]): Uint8Array {
  return ebmlEl(id, concatBytes(children));
}

function ebmlUint(id: number, value: number): Uint8Array {
  return ebmlEl(id, encodeUintData(value));
}

function ebmlStr(id: number, text: string): Uint8Array {
  return ebmlEl(id, strBytes(text));
}

function ebmlFloat(id: number, value: number): Uint8Array {
  return ebmlEl(id, encodeFloat64Data(value));
}

function isValidOpusHead(bytes: Uint8Array | undefined): bytes is Uint8Array {
  if (!bytes || bytes.byteLength < 19) return false;
  return (
    bytes[0] === 0x4f && // O
    bytes[1] === 0x70 && // p
    bytes[2] === 0x75 && // u
    bytes[3] === 0x73 && // s
    bytes[4] === 0x48 && // H
    bytes[5] === 0x65 && // e
    bytes[6] === 0x61 && // a
    bytes[7] === 0x64 && // d
    (bytes[8] & 0xf0) === 0 && // RFC 7845 major version 0
    bytes[9] >= 1 // At least 1 audio channel
  );
}

/**
 * Derives Matroska `CodecDelay` (nanoseconds) from RFC 7845 OpusHead `preSkip` (48 kHz samples).
 */
export function computeOpusCodecDelayNs(opusHead: Uint8Array): number {
  if (opusHead.byteLength < 12) return 6_500_000;
  const preSkip = new DataView(
    opusHead.buffer,
    opusHead.byteOffset,
    opusHead.byteLength
  ).getUint16(10, true);
  return Math.round((preSkip * 1_000_000_000) / 48_000);
}

/**
 * Builds RFC 7845 19-byte OpusHead CodecPrivate header for Matroska/WebM `A_OPUS`.
 */
export function buildOpusHead(sampleRate: number, channels: number): Uint8Array {
  const buf = new Uint8Array(19);
  const dv = new DataView(buf.buffer);
  const magic = 'OpusHead';
  for (let i = 0; i < 8; i++) buf[i] = magic.charCodeAt(i);
  buf[8] = 1; // Version
  buf[9] = Math.max(1, Math.min(2, channels));
  dv.setUint16(10, 312, true); // Pre-skip (standard 312 samples @ 48 kHz = 6.5ms)
  dv.setUint32(12, sampleRate >>> 0, true);
  dv.setInt16(16, 0, true); // Output gain 0 dB
  buf[18] = 0; // Channel mapping family 0 (mono/stereo)
  return buf;
}

function buildSimpleBlock(block: WebmBlock, clusterTimecodeMs: number): Uint8Array {
  const rel = Math.max(-32768, Math.min(32767, block.timestampMs - clusterTimecodeMs));
  const header = new Uint8Array(4);
  header[0] = 0x80 | block.trackNumber; // Track number VINT (0x81 or 0x82)
  header[1] = (rel >> 8) & 0xff;
  header[2] = rel & 0xff;
  header[3] = block.isKey ? 0x80 : 0x00; // Keyframe flag
  return ebmlEl(0xa3, concatBytes([header, block.data]));
}

export class WebmMuxer {
  private readonly videoConfig: WebmVideoConfig;
  private readonly audioConfig?: WebmAudioConfig;
  private audioCodecPrivate?: Uint8Array;
  private blocks: WebmBlock[] = [];
  private maxEndMs = 0;

  constructor(options: { video: WebmVideoConfig; audio?: WebmAudioConfig }) {
    this.videoConfig = options.video;
    this.audioConfig = options.audio;
    if (isValidOpusHead(options.audio?.codecPrivate)) {
      this.audioCodecPrivate = new Uint8Array(options.audio.codecPrivate);
    }
  }

  addVideoChunk(
    data: Uint8Array,
    timestampUs: number,
    durationUs: number,
    isKey: boolean
  ): void {
    const tsMs = Math.max(0, Math.round(timestampUs / 1000));
    const endMs = Math.round((timestampUs + durationUs) / 1000);
    if (endMs > this.maxEndMs) this.maxEndMs = endMs;
    this.blocks.push({
      trackNumber: 1,
      timestampMs: tsMs,
      isKey,
      data,
    });
  }

  addAudioChunk(
    data: Uint8Array,
    timestampUs: number,
    durationUs: number,
    codecPrivate?: Uint8Array
  ): void {
    if (!this.audioCodecPrivate && isValidOpusHead(codecPrivate)) {
      this.audioCodecPrivate = new Uint8Array(codecPrivate);
    }
    const tsMs = Math.max(0, Math.round(timestampUs / 1000));
    const endMs = Math.round((timestampUs + durationUs) / 1000);
    if (endMs > this.maxEndMs) this.maxEndMs = endMs;
    this.blocks.push({
      trackNumber: 2,
      timestampMs: tsMs,
      isKey: true,
      data,
    });
  }

  finalize(): Uint8Array {
    // 1. EBML Header
    const ebmlHeader = ebmlMaster(0x1a45dfa3, [
      ebmlUint(0x4286, 1), // EBMLVersion
      ebmlUint(0x42f7, 1), // EBMLReadVersion
      ebmlUint(0x42f2, 4), // EBMLMaxIDLength
      ebmlUint(0x42f3, 8), // EBMLMaxSizeLength
      ebmlStr(0x4282, 'webm'), // DocType
      ebmlUint(0x4287, 4), // DocTypeVersion
      ebmlUint(0x4285, 2), // DocTypeReadVersion
    ]);

    // 2. Segment Info (TimecodeScale = 1ms)
    const info = ebmlMaster(0x1549a966, [
      ebmlUint(0x2ad7b1, 1_000_000), // TimestampScale = 1_000_000 ns (1 ms)
      ebmlStr(0x4d80, 'RavenScrap'), // MuxingApp
      ebmlStr(0x5741, 'RavenScrap'), // WritingApp
      ebmlFloat(0x4489, Math.max(1, this.maxEndMs)), // Duration in ms
    ]);

    // 3. Tracks
    const trackEntries: Uint8Array[] = [];
    const videoSettings = ebmlMaster(0xe0, [
      ebmlUint(0xb0, this.videoConfig.width),
      ebmlUint(0xba, this.videoConfig.height),
    ]);
    trackEntries.push(
      ebmlMaster(0xae, [
        ebmlUint(0xd7, 1), // TrackNumber = 1
        ebmlUint(0x73c5, 1), // TrackUID = 1
        ebmlUint(0x83, 1), // TrackType = 1 (video)
        ebmlStr(0x86, this.videoConfig.codec), // CodecID
        videoSettings,
      ])
    );

    const hasAudio =
      Boolean(this.audioConfig) && this.blocks.some((b) => b.trackNumber === 2);
    if (this.audioConfig && hasAudio) {
      const opusHead =
        this.audioCodecPrivate ??
        buildOpusHead(this.audioConfig.sampleRate, this.audioConfig.numberOfChannels);
      const codecDelayNs =
        this.audioConfig.codecDelayNs ?? computeOpusCodecDelayNs(opusHead);
      const seekPreRollNs =
        this.audioConfig.seekPreRollNs ?? OPUS_DEFAULT_SEEK_PREROLL_NS;

      const audioSettings = ebmlMaster(0xe1, [
        ebmlFloat(0xb5, this.audioConfig.sampleRate),
        ebmlUint(0x9f, this.audioConfig.numberOfChannels),
      ]);
      trackEntries.push(
        ebmlMaster(0xae, [
          ebmlUint(0xd7, 2), // TrackNumber = 2
          ebmlUint(0x73c5, 2), // TrackUID = 2
          ebmlUint(0x83, 2), // TrackType = 2 (audio)
          ebmlStr(0x86, 'A_OPUS'),
          ebmlEl(0x63a2, opusHead), // CodecPrivate (OpusHead)
          ebmlUint(0x56aa, codecDelayNs), // CodecDelay (ns)
          ebmlUint(0x56bb, seekPreRollNs), // SeekPreRoll (80ms in ns)
          audioSettings,
        ])
      );
    }

    const tracks = ebmlMaster(0x1654ae6b, trackEntries);

    // 4. Interleaved Clusters (sorted strictly by timestampMs, split on video keyframes / > 15s)
    const sorted = this.blocks
      .slice()
      .sort((a, b) => a.timestampMs - b.timestampMs || a.trackNumber - b.trackNumber);

    const clusters: Uint8Array[] = [];
    let currentClusterTs = 0;
    let currentElements: Uint8Array[] = [];

    const flushCluster = () => {
      if (currentElements.length === 0) return;
      clusters.push(
        ebmlMaster(0x1f43b675, [ebmlUint(0xe7, currentClusterTs), ...currentElements])
      );
      currentElements = [];
    };

    for (const blk of sorted) {
      const startNew =
        currentElements.length === 0 ||
        (blk.trackNumber === 1 &&
          blk.isKey &&
          blk.timestampMs - currentClusterTs >= 1000) ||
        blk.timestampMs - currentClusterTs >= 15000;

      if (startNew) {
        flushCluster();
        currentClusterTs = blk.timestampMs;
      }
      currentElements.push(buildSimpleBlock(blk, currentClusterTs));
    }
    flushCluster();

    const segment = ebmlMaster(0x18538067, [info, tracks, ...clusters]);
    return concatBytes([ebmlHeader, segment]);
  }
}
