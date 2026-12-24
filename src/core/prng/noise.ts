/**
 * Deterministic 32-bit mulberry32 PRNG returning floats in [0, 1).
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic integer hash mapping (seed, index) -> float in [-1, 1].
 */
export function hash1D(seed: number, index: number): number {
  let h = (seed ^ Math.imul(index, 0x27d4eb2d)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483647.5) - 1;
}

/**
 * Smooth cosine/Hermite interpolated 1D value noise in [-1, 1].
 */
export function valueNoise1D(seed: number, x: number): number {
  const xi = Math.floor(x);
  const xf = x - xi;
  // Smoothstep u = 3t^2 - 2t^3
  const u = xf * xf * (3 - 2 * xf);
  const a = hash1D(seed, xi);
  const b = hash1D(seed, xi + 1);
  return a + (b - a) * u;
}

/**
 * Multi-octave 1D fractal Brownian motion (fBm) noise normalized to roughly [-1, 1].
 */
export function fbm1D(
  seed: number,
  x: number,
  octaves = 3,
  lacunarity = 2.1,
  gain = 0.5
): number {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    sum += amplitude * valueNoise1D((seed + i * 1013) >>> 0, x * frequency);
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return norm > 0 ? sum / norm : 0;
}
