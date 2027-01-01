import type { RawToneHint } from '@core/imaging/rawDevelopKernel';

export const DEFAULT_LINEAR_RAW_CACHE_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB (~5-7 Smart Previews)

export interface LinearRawCacheInput {
  width: number;
  height: number;
  f16Rgb: Uint16Array;
  toneHint: RawToneHint | null;
  cameraName?: string;
}

export interface LinearRawCacheEntry extends LinearRawCacheInput {
  hash: string;
  byteLength: number;
}

/**
 * Bounded in-memory LRU cache (`maxBytes = 48 MiB` default) of upright 16-bit `Float16`
 * scene-linear Smart Previews keyed by asset content `hash`.
 *
 * Lifecycle:
 * - Active RAW scraps render directly from `getIfLoaded(hash)` in ~1.5-3 ms per tight ROI.
 * - Inactive entries evict automatically when >48 MiB is touched, and re-hydrate from IndexedDB
 *   `rawPreviews` in ~5 ms via `ensureLoaded(hash, loader)` without re-running `.wasm`.
 * - `sleepAll()` drops linear RAM to `0 B` immediately when Video Motion playback starts.
 */
export class LinearRawCache {
  private entries = new Map<string, LinearRawCacheEntry>();
  private inFlight = new Map<string, Promise<LinearRawCacheEntry | null>>();
  private _totalBytes = 0;
  private sleepGeneration = 0;
  readonly maxBytes: number;

  constructor(maxBytes = DEFAULT_LINEAR_RAW_CACHE_MAX_BYTES) {
    this.maxBytes = Math.max(1024, Math.floor(maxBytes));
  }

  get totalBytes(): number {
    return this._totalBytes;
  }

  get entryCount(): number {
    return this.entries.size;
  }

  has(hash?: string | null): boolean {
    if (!hash) return false;
    return this.entries.has(hash);
  }

  getIfLoaded(hash?: string | null): LinearRawCacheEntry | undefined {
    if (!hash) return undefined;
    const found = this.entries.get(hash);
    if (!found) return undefined;
    // Promote to MRU
    this.entries.delete(hash);
    this.entries.set(hash, found);
    return found;
  }

  put(hash: string, input: LinearRawCacheInput): LinearRawCacheEntry | null {
    if (!hash || !input.f16Rgb || input.width <= 0 || input.height <= 0) {
      return null;
    }

    const byteLength = input.f16Rgb.byteLength;
    if (this.entries.has(hash)) {
      this.delete(hash);
    }

    // Never exceed configured maxBytes budget
    if (byteLength > this.maxBytes) {
      return null;
    }

    while (this._totalBytes + byteLength > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }

    const entry: LinearRawCacheEntry = {
      hash,
      width: input.width,
      height: input.height,
      f16Rgb: input.f16Rgb,
      toneHint: input.toneHint ?? null,
      cameraName: input.cameraName,
      byteLength,
    };

    this.entries.set(hash, entry);
    this._totalBytes += byteLength;
    return entry;
  }

  async ensureLoaded(
    hash: string,
    loader: () => Promise<LinearRawCacheInput | null | undefined>
  ): Promise<LinearRawCacheEntry | null> {
    if (!hash) return null;
    const existing = this.getIfLoaded(hash);
    if (existing) return existing;

    const pending = this.inFlight.get(hash);
    if (pending) return pending;

    const startGen = this.sleepGeneration;
    const task = (async (): Promise<LinearRawCacheEntry | null> => {
      try {
        const loaded = await loader();
        if (!loaded) return null;
        // If sleepAll() was invoked while loading (e.g. Video playback started), don't re-dirty RAM
        if (this.sleepGeneration !== startGen) {
          return {
            hash,
            ...loaded,
            toneHint: loaded.toneHint ?? null,
            byteLength: loaded.f16Rgb.byteLength,
          };
        }
        return this.put(hash, loaded);
      } finally {
        this.inFlight.delete(hash);
      }
    })();

    this.inFlight.set(hash, task);
    return task;
  }

  delete(hash: string): boolean {
    const existing = this.entries.get(hash);
    if (!existing) return false;
    this._totalBytes = Math.max(0, this._totalBytes - existing.byteLength);
    this.entries.delete(hash);
    return true;
  }

  /**
   * Releases all resident `Float16` Smart Preview buffers (`0 B` RAM), e.g. during Video Motion playback.
   */
  sleepAll(): void {
    this.sleepGeneration++;
    this.entries.clear();
    this._totalBytes = 0;
  }
}

export const linearRawCache = new LinearRawCache(DEFAULT_LINEAR_RAW_CACHE_MAX_BYTES);
