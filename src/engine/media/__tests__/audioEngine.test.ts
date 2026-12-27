import { describe, expect, it } from 'vitest';
import { extractWaveformPeaksFromChannelData } from '@engine/media/audioEngine';
import { buildGpuColorFilter } from '@engine/renderer/fragmentCache';

describe('Phase 3: Media & GPU Filter Helpers', () => {
  it('extracts normalized waveform peaks in [0..1] across stereo channels', () => {
    const chL = new Float32Array(400);
    const chR = new Float32Array(400);
    for (let i = 0; i < 400; i++) {
      chL[i] = i < 200 ? 0.25 * Math.sin(i * 0.2) : 0.0;
      chR[i] = i >= 200 ? 0.5 * Math.sin(i * 0.2) : 0.0;
    }

    const peaks = extractWaveformPeaksFromChannelData([chL, chR], 16);
    expect(peaks.length).toBe(16);
    expect(Math.max(...peaks)).toBeCloseTo(1.0, 2);
    // Left half peaked at 0.25 vs right half 0.5 => left half normalized around 0.5
    const leftMax = Math.max(...peaks.slice(0, 8));
    expect(leftMax).toBeGreaterThan(0.4);
    expect(leftMax).toBeLessThan(0.6);
  });

  it('returns zeros cleanly for empty audio channel input', () => {
    const peaks = extractWaveformPeaksFromChannelData([], 12);
    expect(peaks).toEqual(new Array(12).fill(0));
  });

  it('builds accurate CSS GPU filter strings for exposure, contrast, saturation, and blur', () => {
    expect(
      buildGpuColorFilter({
        exposure: 0,
        contrast: 0,
        saturation: 0,
        temperature: 0,
        blur: 0,
        developMix: 1,
        isNeutral: true,
      })
    ).toBe('none');

    const filter = buildGpuColorFilter(
      {
        exposure: 1,
        contrast: 20,
        saturation: -50,
        temperature: 0,
        blur: 4,
        developMix: 1,
        isNeutral: false,
      },
      0.5
    );
    expect(filter).toContain('brightness(2.000)');
    expect(filter).toContain('contrast(1.200)');
    expect(filter).toContain('saturate(0.500)');
    expect(filter).toContain('blur(2.00px)');
  });
});
