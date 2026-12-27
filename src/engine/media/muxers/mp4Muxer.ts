/**
 * Zero-dependency, pure-TypeScript ISO-BMFF (ISO/IEC 14496-12) Fast-Start MP4 Muxer.
 * Produces standard `ftyp` + `moov` + `mdat` MP4 containers for WebCodecs H.264 (`avc1`) + AAC (`mp4a`).
 */

export interface Mp4VideoConfig {
  width: number;
  height: number;
  fps: number;
  /** AVCDecoderConfigurationRecord bytes from WebCodecs VideoEncoder metadata. */
  avcC?: Uint8Array;
}

export interface Mp4AudioConfig {
  sampleRate: number;
  numberOfChannels: number;
  bitrate?: number;
  /** AudioSpecificConfig bytes from WebCodecs AudioEncoder metadata (optional; synthesized for AAC-LC if omitted). */
  audioSpecificConfig?: Uint8Array;
}

interface MuxSample {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  isKey: boolean;
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, false);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, false);
  return b;
}

function u64(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  const hi = Math.floor(v / 0x100000000);
  const lo = v >>> 0;
  dv.setUint32(0, hi >>> 0, false);
  dv.setUint32(4, lo, false);
  return b;
}

function strBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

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

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const c of children) payloadLen += c.byteLength;
  const totalLen = 8 + payloadLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, totalLen >>> 0, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff;
  let off = 8;
  for (const c of children) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function fullBox(
  type: string,
  version: number,
  flags: number,
  ...children: Uint8Array[]
): Uint8Array {
  const vf = new Uint8Array(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >>> 16) & 0xff;
  vf[2] = (flags >>> 8) & 0xff;
  vf[3] = flags & 0xff;
  return box(type, vf, ...children);
}

/**
 * Synthesizes a valid 2-byte MPEG-4 AAC-LC AudioSpecificConfig when WebCodecs doesn't supply one.
 */
export function buildAacAudioSpecificConfig(
  sampleRate: number,
  numberOfChannels: number
): Uint8Array {
  const freqIdx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  const safeFreqIdx = freqIdx >= 0 ? freqIdx : 3; // default 48000 Hz
  const audioObjectType = 2; // AAC-LC
  const ch = Math.max(1, Math.min(7, numberOfChannels));
  const packed = (audioObjectType << 11) | (safeFreqIdx << 7) | (ch << 3);
  return new Uint8Array([(packed >>> 8) & 0xff, packed & 0xff]);
}

function buildEsdsBox(audio: Mp4AudioConfig): Uint8Array {
  const asc =
    audio.audioSpecificConfig && audio.audioSpecificConfig.byteLength > 0
      ? audio.audioSpecificConfig
      : buildAacAudioSpecificConfig(audio.sampleRate, audio.numberOfChannels);

  const bitrate = audio.bitrate ?? 192_000;
  // DecSpecificInfoDescr (tag 0x05)
  const decSpecific = concatBytes([
    new Uint8Array([0x05, asc.byteLength]),
    asc,
  ]);

  // DecoderConfigDescriptor (tag 0x04)
  const decConfigPayload = concatBytes([
    new Uint8Array([
      0x40, // objectTypeIndication: Audio ISO/IEC 14496-3 (AAC)
      0x15, // streamType=5 (audio), upstream=0, reserved=1
      0x00, 0x18, 0x00, // bufferSizeDB (6144)
    ]),
    u32(bitrate), // maxBitrate
    u32(bitrate), // avgBitrate
    decSpecific,
  ]);
  const decConfig = concatBytes([
    new Uint8Array([0x04, decConfigPayload.byteLength]),
    decConfigPayload,
  ]);

  // SLConfigDescriptor (tag 0x06)
  const slConfig = new Uint8Array([0x06, 0x01, 0x02]);

  // ES_Descriptor (tag 0x03)
  const esPayload = concatBytes([
    new Uint8Array([0x00, 0x02, 0x00]), // ES_ID=2, flags=0
    decConfig,
    slConfig,
  ]);
  const esDescr = concatBytes([
    new Uint8Array([0x03, esPayload.byteLength]),
    esPayload,
  ]);

  return fullBox('esds', 0, 0, esDescr);
}

/**
 * Fallback Annex-B start-code splitter to convert Annex-B H.264 streams to AVCC length-prefixed format
 * and extract SPS/PPS into an AVCDecoderConfigurationRecord if a browser omitted `description`.
 */
function parseAnnexBNalUnits(data: Uint8Array): Uint8Array[] {
  const units: Uint8Array[] = [];
  let i = 0;
  const n = data.byteLength;
  const findStartCode = (from: number): { pos: number; len: number } | null => {
    for (let k = from; k < n - 2; k++) {
      if (data[k] === 0 && data[k + 1] === 0) {
        if (data[k + 2] === 1) return { pos: k, len: 3 };
        if (k + 3 < n && data[k + 2] === 0 && data[k + 3] === 1) {
          return { pos: k, len: 4 };
        }
      }
    }
    return null;
  };

  let cur = findStartCode(0);
  if (!cur) return [];
  while (cur) {
    const start = cur.pos + cur.len;
    const next = findStartCode(start);
    const end = next ? next.pos : n;
    if (end > start) {
      units.push(data.subarray(start, end));
    }
    cur = next;
    i = end;
    if (i >= n) break;
  }
  return units;
}

function isAnnexBPayload(data: Uint8Array): boolean {
  return (
    data.byteLength >= 4 &&
    data[0] === 0 &&
    data[1] === 0 &&
    (data[2] === 1 || (data[2] === 0 && data[3] === 1))
  );
}

function convertAnnexBToAvcc(data: Uint8Array): {
  avccSample: Uint8Array;
  sps?: Uint8Array;
  pps?: Uint8Array;
} {
  const nals = parseAnnexBNalUnits(data);
  if (nals.length === 0) return { avccSample: data };
  const parts: Uint8Array[] = [];
  let sps: Uint8Array | undefined;
  let pps: Uint8Array | undefined;
  for (const nal of nals) {
    const nalType = nal[0] & 0x1f;
    if (nalType === 7 && !sps) sps = nal;
    if (nalType === 8 && !pps) pps = nal;
    parts.push(u32(nal.byteLength), nal);
  }
  return { avccSample: concatBytes(parts), sps, pps };
}

function buildAvcCFromSpsPps(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  return concatBytes([
    new Uint8Array([
      1, // configurationVersion
      sps[1] ?? 0x42, // AVCProfileIndication
      sps[2] ?? 0xc0, // profile_compatibility
      sps[3] ?? 0x1f, // AVCLevelIndication
      0xff, // lengthSizeMinusOne = 3 (4-byte NAL length)
      0xe1, // numOfSequenceParameterSets = 1
    ]),
    u16(sps.byteLength),
    sps,
    new Uint8Array([1]), // numOfPictureParameterSets = 1
    u16(pps.byteLength),
    pps,
  ]);
}

function buildSttsEntries(durationsTicks: readonly number[]): Uint8Array {
  const runs: Array<{ count: number; delta: number }> = [];
  for (const d of durationsTicks) {
    const delta = Math.max(1, Math.round(d));
    const prev = runs[runs.length - 1];
    if (prev && prev.delta === delta) {
      prev.count++;
    } else {
      runs.push({ count: 1, delta });
    }
  }
  const parts: Uint8Array[] = [u32(runs.length)];
  for (const r of runs) {
    parts.push(u32(r.count), u32(r.delta));
  }
  return fullBox('stts', 0, 0, ...parts);
}

function buildStssBox(samples: readonly MuxSample[]): Uint8Array | null {
  const syncIndices: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].isKey) syncIndices.push(i + 1); // 1-based sample number
  }
  if (syncIndices.length === 0 || syncIndices.length === samples.length) {
    return null;
  }
  const parts: Uint8Array[] = [u32(syncIndices.length)];
  for (const idx of syncIndices) parts.push(u32(idx));
  return fullBox('stss', 0, 0, ...parts);
}

function buildStszBox(samples: readonly MuxSample[]): Uint8Array {
  const parts: Uint8Array[] = [u32(0), u32(samples.length)];
  for (const s of samples) parts.push(u32(s.data.byteLength));
  return fullBox('stsz', 0, 0, ...parts);
}

function buildChunkOffsetBox(offsets: readonly number[], use64Bit: boolean): Uint8Array {
  if (use64Bit) {
    const parts: Uint8Array[] = [u32(offsets.length)];
    for (const o of offsets) parts.push(u64(o));
    return fullBox('co64', 0, 0, ...parts);
  }
  const parts: Uint8Array[] = [u32(offsets.length)];
  for (const o of offsets) parts.push(u32(o));
  return fullBox('stco', 0, 0, ...parts);
}

const UNITY_MATRIX = concatBytes([
  u32(0x00010000), u32(0), u32(0),
  u32(0), u32(0x00010000), u32(0),
  u32(0), u32(0), u32(0x40000000),
]);

export class Mp4Muxer {
  private readonly videoConfig: Mp4VideoConfig;
  private readonly audioConfig?: Mp4AudioConfig;
  private videoSamples: MuxSample[] = [];
  private audioSamples: MuxSample[] = [];
  private avcC?: Uint8Array;
  private audioSpecificConfig?: Uint8Array;

  constructor(options: { video: Mp4VideoConfig; audio?: Mp4AudioConfig }) {
    this.videoConfig = options.video;
    this.audioConfig = options.audio;
    this.avcC = options.video.avcC;
    this.audioSpecificConfig = options.audio?.audioSpecificConfig;
  }

  addVideoSample(
    data: Uint8Array,
    timestampUs: number,
    durationUs: number,
    isKey: boolean,
    avcCDescription?: Uint8Array
  ): void {
    if (avcCDescription && avcCDescription.byteLength > 0 && !this.avcC) {
      this.avcC = new Uint8Array(avcCDescription);
    }

    let payload = data;
    if (isAnnexBPayload(data)) {
      const conv = convertAnnexBToAvcc(data);
      payload = conv.avccSample;
      if (!this.avcC && conv.sps && conv.pps) {
        this.avcC = buildAvcCFromSpsPps(conv.sps, conv.pps);
      }
    }

    this.videoSamples.push({
      data: payload,
      timestampUs: Math.max(0, Math.round(timestampUs)),
      durationUs: Math.max(1, Math.round(durationUs)),
      isKey,
    });
  }

  addAudioSample(
    data: Uint8Array,
    timestampUs: number,
    durationUs: number,
    audioSpecificConfig?: Uint8Array
  ): void {
    if (audioSpecificConfig && audioSpecificConfig.byteLength > 0 && !this.audioSpecificConfig) {
      this.audioSpecificConfig = new Uint8Array(audioSpecificConfig);
    }
    this.audioSamples.push({
      data,
      timestampUs: Math.max(0, Math.round(timestampUs)),
      durationUs: Math.max(1, Math.round(durationUs)),
      isKey: true,
    });
  }

  finalize(): Uint8Array {
    const ftyp = box(
      'ftyp',
      strBytes('isom'),
      u32(0x00000200),
      strBytes('isom'),
      strBytes('iso2'),
      strBytes('avc1'),
      strBytes('mp41')
    );

    const orderedPayloads: Uint8Array[] = [];
    const videoRelOffsets: number[] = [];
    const audioRelOffsets: number[] = [];
    let relCursor = 0;

    for (const vs of this.videoSamples) {
      videoRelOffsets.push(relCursor);
      orderedPayloads.push(vs.data);
      relCursor += vs.data.byteLength;
    }
    for (const as of this.audioSamples) {
      audioRelOffsets.push(relCursor);
      orderedPayloads.push(as.data);
      relCursor += as.data.byteLength;
    }

    const totalPayloadBytes = relCursor;
    const mdatHeaderSize = totalPayloadBytes + 8 > 0xffffffff ? 16 : 8;

    const buildMoov = (payloadBaseOffset: number, use64Bit: boolean): Uint8Array => {
      const movieTimescale = 1000;
      const videoTimescale = 90000;

      // Compute exact video sample durations in 90 kHz ticks
      const videoDurs: number[] = this.videoSamples.map((s) =>
        Math.max(1, Math.round((s.durationUs * videoTimescale) / 1_000_000))
      );
      const videoDurationTicks = videoDurs.reduce((a, b) => a + b, 0);
      const videoDurationMs = Math.round((videoDurationTicks * movieTimescale) / videoTimescale);

      let audioDurationMs = 0;
      let audioTrak: Uint8Array | null = null;
      if (this.audioConfig && this.audioSamples.length > 0) {
        const sr = this.audioConfig.sampleRate;
        const audioDurs = this.audioSamples.map((s) =>
          Math.max(1, Math.round((s.durationUs * sr) / 1_000_000))
        );
        const audioDurationTicks = audioDurs.reduce((a, b) => a + b, 0);
        audioDurationMs = Math.round((audioDurationTicks * movieTimescale) / sr);

        const esds = buildEsdsBox({
          ...this.audioConfig,
          audioSpecificConfig: this.audioSpecificConfig,
        });
        const mp4a = box(
          'mp4a',
          new Uint8Array(6), // reserved
          u16(1), // data_reference_index
          new Uint8Array(8), // reserved
          u16(this.audioConfig.numberOfChannels),
          u16(16), // sampleSize
          u16(0), // pre_defined
          u16(0), // reserved
          u32(sr << 16), // sampleRate fixed 16.16
          esds
        );
        const stsd = fullBox('stsd', 0, 0, u32(1), mp4a);
        const stts = buildSttsEntries(audioDurs);
        const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
        const stsz = buildStszBox(this.audioSamples);
        const stco = buildChunkOffsetBox(
          audioRelOffsets.map((r) => payloadBaseOffset + r),
          use64Bit
        );
        const stbl = box('stbl', stsd, stts, stsc, stsz, stco);
        const smhd = fullBox('smhd', 0, 0, u16(0), u16(0));
        const urlBox = fullBox('url ', 0, 1);
        const dref = fullBox('dref', 0, 0, u32(1), urlBox);
        const dinf = box('dinf', dref);
        const minf = box('minf', smhd, dinf, stbl);
        const mdhd = fullBox(
          'mdhd',
          0,
          0,
          u32(0),
          u32(0),
          u32(sr),
          u32(audioDurationTicks),
          u16(0x55c4), // 'und' language
          u16(0)
        );
        const hdlr = fullBox(
          'hdlr',
          0,
          0,
          u32(0),
          strBytes('soun'),
          new Uint8Array(12),
          strBytes('SoundHandler\0')
        );
        const mdia = box('mdia', mdhd, hdlr, minf);
        const tkhd = fullBox(
          'tkhd',
          0,
          0x000003, // track_enabled | track_in_movie
          u32(0),
          u32(0),
          u32(2), // track_ID = 2
          u32(0),
          u32(audioDurationMs),
          new Uint8Array(8),
          u16(0), // layer
          u16(1), // alternate_group
          u16(0x0100), // volume 1.0
          u16(0),
          UNITY_MATRIX,
          u32(0),
          u32(0)
        );
        audioTrak = box('trak', tkhd, mdia);
      }

      const movieDurationMs = Math.max(1, videoDurationMs, audioDurationMs);
      const mvhd = fullBox(
        'mvhd',
        0,
        0,
        u32(0),
        u32(0),
        u32(movieTimescale),
        u32(movieDurationMs),
        u32(0x00010000), // rate 1.0
        u16(0x0100), // volume 1.0
        new Uint8Array(10),
        UNITY_MATRIX,
        new Uint8Array(24),
        u32(audioTrak ? 3 : 2) // next_track_ID
      );

      // Video Track (track_ID = 1)
      const avcCPayload =
        this.avcC ??
        new Uint8Array([0x01, 0x42, 0xc0, 0x1f, 0xff, 0xe0, 0x00]);
      const avcCBox = box('avcC', avcCPayload);
      const avc1 = box(
        'avc1',
        new Uint8Array(6), // reserved
        u16(1), // data_reference_index
        new Uint8Array(16), // pre_defined + reserved
        u16(this.videoConfig.width),
        u16(this.videoConfig.height),
        u32(0x00480000), // 72 dpi
        u32(0x00480000), // 72 dpi
        u32(0), // reserved
        u16(1), // frame_count
        new Uint8Array(32), // compressorname
        u16(0x0018), // depth 24
        u16(0xffff), // pre_defined = -1
        avcCBox
      );
      const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
      const stts = buildSttsEntries(videoDurs);
      const stss = buildStssBox(this.videoSamples);
      const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
      const stsz = buildStszBox(this.videoSamples);
      const stco = buildChunkOffsetBox(
        videoRelOffsets.map((r) => payloadBaseOffset + r),
        use64Bit
      );

      const stblChildren = [stsd, stts];
      if (stss) stblChildren.push(stss);
      stblChildren.push(stsc, stsz, stco);
      const stbl = box('stbl', ...stblChildren);

      const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0));
      const urlBox = fullBox('url ', 0, 1);
      const dref = fullBox('dref', 0, 0, u32(1), urlBox);
      const dinf = box('dinf', dref);
      const minf = box('minf', vmhd, dinf, stbl);
      const mdhd = fullBox(
        'mdhd',
        0,
        0,
        u32(0),
        u32(0),
        u32(videoTimescale),
        u32(videoDurationTicks),
        u16(0x55c4),
        u16(0)
      );
      const hdlr = fullBox(
        'hdlr',
        0,
        0,
        u32(0),
        strBytes('vide'),
        new Uint8Array(12),
        strBytes('VideoHandler\0')
      );
      const mdia = box('mdia', mdhd, hdlr, minf);
      const tkhd = fullBox(
        'tkhd',
        0,
        0x000003,
        u32(0),
        u32(0),
        u32(1), // track_ID = 1
        u32(0),
        u32(videoDurationMs),
        new Uint8Array(8),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        UNITY_MATRIX,
        u32(this.videoConfig.width << 16),
        u32(this.videoConfig.height << 16)
      );
      const videoTrak = box('trak', tkhd, mdia);

      const moovChildren = [mvhd, videoTrak];
      if (audioTrak) moovChildren.push(audioTrak);
      return box('moov', ...moovChildren);
    };

    // Pass 1: measure moov size with 32-bit offsets first
    const moovProbe = buildMoov(0, false);
    const estEndOffset = ftyp.byteLength + moovProbe.byteLength + mdatHeaderSize + totalPayloadBytes;
    const use64Bit = estEndOffset > 0xffffffff;
    const moovMeasured = use64Bit ? buildMoov(0, true) : moovProbe;

    // Pass 2: finalize exact fast-start chunk offsets into mdat
    const payloadBaseOffset = ftyp.byteLength + moovMeasured.byteLength + mdatHeaderSize;
    const moovFinal = buildMoov(payloadBaseOffset, use64Bit);

    const mdatHeader =
      mdatHeaderSize === 16
        ? concatBytes([u32(1), strBytes('mdat'), u64(totalPayloadBytes + 16)])
        : concatBytes([u32(totalPayloadBytes + 8), strBytes('mdat')]);

    return concatBytes([ftyp, moovFinal, mdatHeader, ...orderedPayloads]);
  }
}
