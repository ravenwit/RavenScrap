import { describe, expect, it } from 'vitest';
import {
  Mp4Muxer,
  buildAacAudioSpecificConfig,
} from '@engine/media/muxers/mp4Muxer';
import {
  WebmMuxer,
  buildOpusHead,
  computeOpusCodecDelayNs,
  encodeEbmlVintSize,
} from '@engine/media/muxers/webmMuxer';
import {
  computeExportBitrateBps,
  encodeAudioBufferWithWebCodecs,
  estimateVideoExportBytes,
  extractBufferSourceBytes,
} from '@engine/renderer/videoExporter';
import { TICKS_PER_SECOND } from '@core/document/types';

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function readU32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    offset,
    false
  );
}

function findByteSequence(haystack: Uint8Array, needle: readonly number[]): number {
  outer: for (let i = 0; i <= haystack.byteLength - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe('Phase 5: Pure-TS MP4 & WebM Muxers + Export Bitrate Math', () => {
  it('builds exact 2-byte AAC-LC AudioSpecificConfig for 48kHz stereo (0x11 0x90)', () => {
    const asc = buildAacAudioSpecificConfig(48000, 2);
    expect(Array.from(asc)).toEqual([0x11, 0x90]);
  });

  it('extracts exact byteOffset/byteLength slice from ArrayBufferView without leaking parent ArrayBuffer', () => {
    const backing = new Uint8Array([
      0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x64, 0x00, 0x28, 0xee, 0xff,
    ]);
    const subView = new Uint8Array(backing.buffer, 4, 4);
    const extracted = extractBufferSourceBytes(subView);
    expect(extracted).toBeDefined();
    expect(Array.from(extracted!)).toEqual([0x01, 0x64, 0x00, 0x28]);
    expect(extracted!.byteLength).toBe(4);

    const dv = new DataView(backing.buffer, 2, 3);
    expect(Array.from(extractBufferSourceBytes(dv)!)).toEqual([0xcc, 0xdd, 0x01]);

    const abCopy = extractBufferSourceBytes(backing.buffer);
    expect(abCopy?.byteLength).toBe(backing.byteLength);
    expect(extractBufferSourceBytes(undefined)).toBeUndefined();
  });

  it('produces valid fast-start ISO-BMFF MP4 container (ftyp -> moov -> mdat) with exact chunk offsets', () => {
    const fakeAvcC = new Uint8Array([0x01, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x02, 0x67, 0x64, 0x01, 0x00, 0x02, 0x68, 0xee]);
    const muxer = new Mp4Muxer({
      video: { width: 1920, height: 1080, fps: 30, avcC: fakeAvcC },
      audio: { sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 },
    });

    const vFrame0 = new Uint8Array([0, 0, 0, 4, 0x65, 0x11, 0x22, 0x33]);
    const vFrame1 = new Uint8Array([0, 0, 0, 4, 0x41, 0x44, 0x55, 0x66]);
    const aPacket0 = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0xaa, 0xbb]);

    muxer.addVideoSample(vFrame0, 0, 33333, true);
    muxer.addVideoSample(vFrame1, 33333, 33334, false);
    muxer.addAudioSample(aPacket0, 0, 21333);

    const mp4 = muxer.finalize();

    // Top-level boxes must be ftyp -> moov -> mdat with exact contiguous sizes summing to mp4.byteLength
    let offset = 0;
    const topBoxes: Array<{ type: string; offset: number; size: number }> = [];
    while (offset < mp4.byteLength) {
      const size = readU32(mp4, offset);
      const type = readFourCC(mp4, offset + 4);
      expect(size).toBeGreaterThanOrEqual(8);
      topBoxes.push({ type, offset, size });
      offset += size;
    }
    expect(offset).toBe(mp4.byteLength);
    expect(topBoxes.map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat']);

    // Verify mdat payload contains our exact concatenated samples at mdat.offset + 8
    const mdat = topBoxes[2];
    const mdatPayload = mp4.subarray(mdat.offset + 8, mdat.offset + mdat.size);
    expect(Array.from(mdatPayload.subarray(0, 8))).toEqual(Array.from(vFrame0));
    expect(Array.from(mdatPayload.subarray(8, 16))).toEqual(Array.from(vFrame1));
    expect(Array.from(mdatPayload.subarray(16, 22))).toEqual(Array.from(aPacket0));
  });

  it('produces valid EBML/Matroska WebM container with VP9 + OpusHead, CodecDelay (0x56AA), and SeekPreRoll (0x56BB)', () => {
    expect(Array.from(encodeEbmlVintSize(5))).toEqual([0x85]);
    expect(Array.from(encodeEbmlVintSize(127))).toEqual([0x40, 0x7f]);
    expect(Array.from(encodeEbmlVintSize(16383))).toEqual([0x20, 0x3f, 0xff]);

    const opusHead = buildOpusHead(48000, 2);
    expect(opusHead.byteLength).toBe(19);
    expect(String.fromCharCode(...opusHead.subarray(0, 8))).toBe('OpusHead');
    expect(opusHead[9]).toBe(2);
    // Default 312 pre-skip @ 48 kHz = 6_500_000 ns (0x632EA0)
    expect(computeOpusCodecDelayNs(opusHead)).toBe(6_500_000);

    const webm = new WebmMuxer({
      video: { codec: 'V_VP9', width: 1080, height: 1920 },
      audio: { sampleRate: 48000, numberOfChannels: 2 },
    });
    webm.addVideoChunk(new Uint8Array([1, 2, 3, 4]), 0, 33333, true);
    webm.addAudioChunk(new Uint8Array([9, 8, 7]), 0, 20000);
    webm.addVideoChunk(new Uint8Array([5, 6, 7, 8]), 33333, 33334, false);

    const bytes = webm.finalize();
    // Starts with EBML magic ID 0x1A 0x45 0xDF 0xA3
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    // Contains DocType 'webm', 'V_VP9', 'A_OPUS', and 'OpusHead'
    const ascii = String.fromCharCode(...bytes);
    expect(ascii).toContain('webm');
    expect(ascii).toContain('V_VP9');
    expect(ascii).toContain('A_OPUS');
    expect(ascii).toContain('OpusHead');

    // Verify Matroska CodecDelay (0x56AA, len=3, 6_500_000 ns = 0x632EA0)
    expect(findByteSequence(bytes, [0x56, 0xaa, 0x83, 0x63, 0x2e, 0xa0])).toBeGreaterThan(-1);
    // Verify Matroska SeekPreRoll (0x56BB, len=4, 80_000_000 ns = 0x04C4B400)
    expect(
      findByteSequence(bytes, [0x56, 0xbb, 0x84, 0x04, 0xc4, 0xb4, 0x00])
    ).toBeGreaterThan(-1);
  });

  it('uses encoder-provided OpusHead CodecPrivate, rejects invalid RFC 7845 headers, and derives matching CodecDelay (0x56AA)', () => {
    // Build custom encoder-provided OpusHead with preSkip = 384 samples @ 48 kHz => 8_000_000 ns (0x7A1200)
    const customHead = buildOpusHead(48000, 1);
    new DataView(customHead.buffer).setUint16(10, 384, true);
    expect(computeOpusCodecDelayNs(customHead)).toBe(8_000_000);

    // Invalid OpusHead with 0 channels must be rejected
    const zeroChanHead = buildOpusHead(48000, 1);
    zeroChanHead[9] = 0;

    // Invalid OpusHead with major version != 0 must be rejected
    const badVerHead = buildOpusHead(48000, 1);
    badVerHead[8] = 0x10;

    const webm = new WebmMuxer({
      video: { codec: 'V_VP8', width: 640, height: 480 },
      audio: { sampleRate: 48000, numberOfChannels: 1 },
    });
    webm.addVideoChunk(new Uint8Array([1, 2, 3]), 0, 33333, true);
    // Short / invalid RFC 7845 headers ignored; valid customHead accepted!
    webm.addAudioChunk(new Uint8Array([4, 5]), 0, 20000, new Uint8Array([0x00, 0x01]));
    webm.addAudioChunk(new Uint8Array([4, 6]), 10000, 20000, zeroChanHead);
    webm.addAudioChunk(new Uint8Array([4, 7]), 15000, 20000, badVerHead);
    webm.addAudioChunk(new Uint8Array([6, 7]), 20000, 20000, customHead);

    const bytes = webm.finalize();
    // CodecPrivate ID (0x63A2) + VINT size 19 (0x93) + exact customHead bytes
    expect(
      findByteSequence(bytes, [0x63, 0xa2, 0x93, ...Array.from(customHead)])
    ).toBeGreaterThan(-1);
    // CodecDelay (0x56AA) = 8_000_000 ns = 0x7A1200
    expect(findByteSequence(bytes, [0x56, 0xaa, 0x83, 0x7a, 0x12, 0x00])).toBeGreaterThan(-1);
    // SeekPreRoll (0x56BB) = 80_000_000 ns = 0x04C4B400
    expect(
      findByteSequence(bytes, [0x56, 0xbb, 0x84, 0x04, 0xc4, 0xb4, 0x00])
    ).toBeGreaterThan(-1);
  });

  it('exercises WebCodecs AudioEncoder explicit aac format + fallback, duration<=0 guard, sub-view description slicing, and close-on-error', async () => {
    const g = globalThis as unknown as { AudioEncoder?: unknown; AudioData?: unknown };
    const origAE = g.AudioEncoder;
    const origAD = g.AudioData;

    const fakeAudioBuffer = {
      sampleRate: 48000,
      numberOfChannels: 2,
      length: 1024,
      getChannelData: () => new Float32Array(1024),
    } as unknown as AudioBuffer;

    class MockAudioData {
      closed = false;
      constructor(public init: Record<string, unknown>) {}
      close() {
        this.closed = true;
      }
    }

    try {
      // Scenario A: Explicit `aac: { format: 'aac' }` supported, chunk.duration === 0 falls back to 21333 us,
      // and ArrayBufferView sub-slice description is sliced cleanly without leaking surrounding bytes!
      const configuredConfigs: Array<Record<string, unknown>> = [];
      let closeCount = 0;
      const paddedBacking = new Uint8Array([0xff, 0xfe, 0x11, 0x90, 0xaa, 0xbb]);
      const ascSubView = new Uint8Array(paddedBacking.buffer, 2, 2);

      class MockAacEncoder {
        encodeQueueSize = 0;
        private outCb: (chunk: unknown, meta?: unknown) => void;
        constructor(init: { output: (chunk: unknown, meta?: unknown) => void }) {
          this.outCb = init.output;
        }
        static async isConfigSupported(_cfg: Record<string, unknown>) {
          return { supported: true };
        }
        configure(cfg: Record<string, unknown>) {
          configuredConfigs.push(cfg);
        }
        encode() {
          const payload = new Uint8Array([0x21, 0x22, 0x23]);
          this.outCb(
            {
              byteLength: payload.byteLength,
              timestamp: 0,
              duration: 0, // Must trigger positive-duration fallback!
              copyTo: (dst: Uint8Array) => dst.set(payload),
            },
            { decoderConfig: { description: ascSubView } }
          );
        }
        async flush() {}
        close() {
          closeCount++;
        }
      }

      g.AudioEncoder = MockAacEncoder;
      g.AudioData = MockAudioData;

      const received: Array<{ durUs: number; desc?: Uint8Array }> = [];
      await encodeAudioBufferWithWebCodecs({
        audioBuffer: fakeAudioBuffer,
        codec: 'mp4a.40.2',
        bitrate: 192_000,
        onChunk: (_data, _ts, durUs, desc) => received.push({ durUs, desc }),
      });

      expect(configuredConfigs).toHaveLength(1);
      expect(configuredConfigs[0].aac).toEqual({ format: 'aac' });
      expect(received).toHaveLength(1);
      expect(received[0].durUs).toBe(21333);
      expect(Array.from(received[0].desc!)).toEqual([0x11, 0x90]);
      expect(closeCount).toBe(1);

      // Scenario B: Browser rejects `aac: { format: 'aac' }` -> safely falls back to base config without throwing
      const fallbackConfigs: Array<Record<string, unknown>> = [];
      class MockFallbackAacEncoder extends MockAacEncoder {
        static async isConfigSupported(cfg: Record<string, unknown>) {
          if ('aac' in cfg) throw new TypeError('Unsupported aac field');
          return { supported: true };
        }
        configure(cfg: Record<string, unknown>) {
          fallbackConfigs.push(cfg);
        }
      }
      g.AudioEncoder = MockFallbackAacEncoder;
      await encodeAudioBufferWithWebCodecs({
        audioBuffer: fakeAudioBuffer,
        codec: 'mp4a.40.2',
        bitrate: 192_000,
        onChunk: () => {},
      });
      expect(fallbackConfigs).toHaveLength(1);
      expect(fallbackConfigs[0].aac).toBeUndefined();

      // Scenario C: Opus chunk with duration === null -> falls back to 20_000 us, and close() runs even if flush throws!
      let closedOnError = false;
      const opusDurs: number[] = [];
      class MockFailingOpusEncoder {
        encodeQueueSize = 0;
        private outCb: (chunk: unknown, meta?: unknown) => void;
        constructor(init: { output: (chunk: unknown, meta?: unknown) => void }) {
          this.outCb = init.output;
        }
        static async isConfigSupported() {
          return { supported: true };
        }
        configure() {}
        encode() {
          this.outCb({
            byteLength: 2,
            timestamp: 0,
            duration: null,
            copyTo: (dst: Uint8Array) => dst.set([1, 2]),
          });
        }
        async flush() {
          throw new Error('Simulated flush error');
        }
        close() {
          closedOnError = true;
        }
      }
      g.AudioEncoder = MockFailingOpusEncoder;
      await expect(
        encodeAudioBufferWithWebCodecs({
          audioBuffer: fakeAudioBuffer,
          codec: 'opus',
          bitrate: 160_000,
          onChunk: (_d, _t, durUs) => opusDurs.push(durUs),
        })
      ).rejects.toThrow('Simulated flush error');
      expect(opusDurs).toEqual([20_000]);
      expect(closedOnError).toBe(true);
    } finally {
      g.AudioEncoder = origAE;
      g.AudioData = origAD;
    }
  });

  it('computes sensible bitrate & file size estimates matching 1080p30 budget', () => {
    const bps = computeExportBitrateBps(1920, 1080, 30, 'high');
    expect(bps).toBeGreaterThan(5_000_000);
    expect(bps).toBeLessThan(15_000_000);
    const bytes60s = estimateVideoExportBytes({
      durationTicks: 60 * TICKS_PER_SECOND,
      width: 1920,
      height: 1080,
      fps: 30,
      quality: 'high',
      includeAudio: true,
    });
    expect(bytes60s).toBeGreaterThan(40_000_000);
    expect(bytes60s).toBeLessThan(100_000_000);
  });
});
