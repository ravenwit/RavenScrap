import { describe, expect, it } from 'vitest';
import { createSeededRng, fbm1D } from '@core/prng/noise';

describe('Deterministic Seeded PRNG & Multi-Octave Noise', () => {
  it('produces identical sequences for identical seeds and distinct sequences for different seeds', () => {
    const rngA1 = createSeededRng(98765);
    const rngA2 = createSeededRng(98765);
    const rngB = createSeededRng(98766);

    const seqA1 = Array.from({ length: 12 }, () => rngA1());
    const seqA2 = Array.from({ length: 12 }, () => rngA2());
    const seqB = Array.from({ length: 12 }, () => rngB());

    expect(seqA1).toEqual(seqA2);
    expect(seqA1).not.toEqual(seqB);
  });

  it('evaluates smooth bounded fbm1D noise in [-1, 1] reproducibly', () => {
    for (let x = 0; x < 50; x += 0.37) {
      const v1 = fbm1D(4242, x, 4);
      const v2 = fbm1D(4242, x, 4);
      expect(v1).toBe(v2);
      expect(v1).toBeGreaterThanOrEqual(-1.0001);
      expect(v1).toBeLessThanOrEqual(1.0001);
    }
  });
});
