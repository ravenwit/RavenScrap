import { describe, expect, it } from 'vitest';
import { TICKS_PER_SECOND, type AudioClip } from '@core/document/types';
import {
  extractWaveformPeaksFromChannelData,
  scheduleClipGainAutomation,
  type AudioGainParamLike,
} from '@engine/media/audioEngine';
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

  it('schedules piecewise-exact Web Audio gain automation with zero overlaps on 30-minute clips, curved fades, and hold steps', () => {
    type EventRecord =
      | { kind: 'set'; value: number; time: number }
      | { kind: 'linear'; value: number; time: number }
      | { kind: 'curve'; values: Float32Array; start: number; duration: number };

    const events: EventRecord[] = [];
    const mockParam: AudioGainParamLike = {
      setValueAtTime(value, startTime) {
        events.push({ kind: 'set', value, time: startTime });
      },
      linearRampToValueAtTime(value, endTime) {
        events.push({ kind: 'linear', value, time: endTime });
      },
      setValueCurveAtTime(values, startTime, duration) {
        events.push({
          kind: 'curve',
          values: values instanceof Float32Array ? values : new Float32Array(values),
          start: startTime,
          duration,
        });
      },
    };

    const thirtyMinTicks = 1800 * TICKS_PER_SECOND;
    const clip: AudioClip = {
      id: 'ac_long',
      trackId: 'track_a1',
      assetId: 'asset_long',
      name: '30m Podcast',
      inTick: 0,
      outTick: thirtyMinTicks,
      sourceInTick: 0,
      speed: 1,
      gain: 1.0,
      fadeInTicks: 300, // 0.5s exponential fade-in
      fadeInCurve: 'exponential',
      fadeOutTicks: 600, // 1.0s s-curve fade-out
      fadeOutCurve: 's-curve',
      keyframes: {
        volume: [
          { id: 'k1', tick: 900 * TICKS_PER_SECOND, value: 1.0, easing: 'hold' },
          { id: 'k2', tick: 902 * TICKS_PER_SECOND, value: 0.25, easing: 'linear' },
          { id: 'k3', tick: 904 * TICKS_PER_SECOND, value: 1.0, easing: 'linear' },
        ],
      },
    };

    scheduleClipGainAutomation(mockParam, clip, 0, thirtyMinTicks, 10.0);

    // Must produce separate high-res curves for fade-in and fade-out, exact hold step, and exact linear ramp
    const curves = events.filter((e) => e.kind === 'curve');
    expect(curves.length).toBe(2);
    expect(curves[0].start).toBeCloseTo(10.0, 5);
    expect(curves[0].values[0]).toBeCloseTo(0, 4);
    expect(curves[0].values[curves[0].values.length - 1]).toBeCloseTo(1, 4);
    // Exponential fade-in midpoint must be noticeably concave (< 0.2)
    expect(curves[0].values[Math.floor(curves[0].values.length / 2)]).toBeLessThan(0.2);

    // Fade-out curve at end of 30-min clip (1799s..1800s -> ctx 1809..1810)
    expect(curves[1].start).toBeCloseTo(1809.0, 4);
    expect(curves[1].values[0]).toBeCloseTo(1, 4);
    expect(curves[1].values[curves[1].values.length - 1]).toBeCloseTo(0, 4);

    // Hold segment [900s -> 902s] must NOT ramp; linear segment [902s -> 904s] ramps 0.25 -> 1.0
    const linearRamp = events.find((e) => e.kind === 'linear');
    expect(linearRamp).toBeDefined();
    expect(linearRamp!.time).toBeCloseTo(914.0, 5);
    expect(linearRamp!.value).toBeCloseTo(1.0, 5);

    // Strict Web Audio non-overlap invariant: no point event may fall inside [curve.start, curve.start + curve.duration]
    for (const c of curves) {
      const cEnd = c.start + c.duration;
      expect(c.duration).toBeGreaterThan(0);
      for (const other of events) {
        if (other === c) continue;
        if (other.kind === 'curve') {
          expect(cEnd < other.start || other.start + other.duration < c.start).toBe(true);
        } else {
          expect(other.time < c.start || other.time > cEnd).toBe(true);
        }
      }
    }
  });
});
