import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LINEAR_RAW_CACHE_MAX_BYTES,
  LinearRawCache,
} from '../linearRawCache';

function makeEntry(byteLen: number) {
  const f16Rgb = new Uint16Array(Math.floor(byteLen / 2));
  return {
    width: 16,
    height: 16,
    f16Rgb,
    toneHint: { exposure: 0.25 },
    cameraName: 'TestCam',
  };
}

describe('LinearRawCache (Bounded 48 MiB Float16 Smart Preview LRU)', () => {
  it('defaults to 48 MiB budget, promotes MRU on getIfLoaded, and evicts oldest entries cleanly', () => {
    expect(DEFAULT_LINEAR_RAW_CACHE_MAX_BYTES).toBe(48 * 1024 * 1024);

    // 10 KiB test cache budget
    const cache = new LinearRawCache(10 * 1024);

    cache.put('raw_a', makeEntry(4 * 1024));
    cache.put('raw_b', makeEntry(4 * 1024));
    expect(cache.entryCount).toBe(2);
    expect(cache.totalBytes).toBe(8 * 1024);

    // Touch 'raw_a' so 'raw_b' becomes the least-recently-used entry
    expect(cache.getIfLoaded('raw_a')?.hash).toBe('raw_a');

    // Adding 'raw_c' (4 KiB) exceeds 10 KiB -> must evict 'raw_b' and keep 'raw_a' + 'raw_c'
    cache.put('raw_c', makeEntry(4 * 1024));
    expect(cache.has('raw_a')).toBe(true);
    expect(cache.has('raw_b')).toBe(false);
    expect(cache.has('raw_c')).toBe(true);
    expect(cache.totalBytes).toBe(8 * 1024);

    // Oversized single buffer (> maxBytes) is rejected without corrupting existing resident entries
    expect(cache.put('too_huge', makeEntry(12 * 1024))).toBeNull();
    expect(cache.has('raw_a')).toBe(true);
    expect(cache.totalBytes).toBe(8 * 1024);
  });

  it('deduplicates concurrent ensureLoaded calls and protects sleepAll() zero-RAM state during video playback', async () => {
    const cache = new LinearRawCache(32 * 1024);
    let loaderCalls = 0;

    const loader = async () => {
      loaderCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return makeEntry(4 * 1024);
    };

    const [r1, r2] = await Promise.all([
      cache.ensureLoaded('hash_1', loader),
      cache.ensureLoaded('hash_1', loader),
    ]);
    expect(loaderCalls).toBe(1);
    expect(r1?.hash).toBe('hash_1');
    expect(r2?.hash).toBe('hash_1');
    expect(cache.totalBytes).toBe(4 * 1024);

    // Start an async re-hydration, then call sleepAll() before it resolves (simulating Video Play click)
    let releaseSlow!: () => void;
    const slowPromise = cache.ensureLoaded(
      'hash_2',
      () =>
        new Promise((resolve) => {
          releaseSlow = () => resolve(makeEntry(6 * 1024));
        })
    );

    cache.sleepAll();
    expect(cache.totalBytes).toBe(0);
    expect(cache.entryCount).toBe(0);

    releaseSlow();
    const slowResult = await slowPromise;
    expect(slowResult?.hash).toBe('hash_2');
    // Crucial invariant: late async loader completion MUST NOT re-dirty RAM after sleepAll()!
    expect(cache.totalBytes).toBe(0);
    expect(cache.entryCount).toBe(0);
  });
});
