import type { AudioFadeCurve, Keyframe, KeyframeEasing } from '@core/document/types';

export type CubicBezierTuple = [number, number, number, number];

export interface EasingPreset {
  id: string;
  label: string;
  easing: KeyframeEasing;
  bezier?: CubicBezierTuple;
}

export const EASING_PRESETS: readonly EasingPreset[] = [
  { id: 'linear', label: 'Linear', easing: 'linear' },
  { id: 'ease', label: 'Ease', easing: 'cubic-bezier', bezier: [0.25, 0.1, 0.25, 1.0] },
  { id: 'ease-in', label: 'Ease In', easing: 'cubic-bezier', bezier: [0.42, 0.0, 1.0, 1.0] },
  { id: 'ease-out', label: 'Ease Out', easing: 'cubic-bezier', bezier: [0.0, 0.0, 0.58, 1.0] },
  {
    id: 'ease-in-out',
    label: 'Ease In-Out',
    easing: 'cubic-bezier',
    bezier: [0.42, 0.0, 0.58, 1.0],
  },
  {
    id: 'paper-snap',
    label: 'Paper Snap',
    easing: 'cubic-bezier',
    bezier: [0.22, 1.28, 0.36, 1.0],
  },
  {
    id: 'elastic-pop',
    label: 'Torn Pop',
    easing: 'cubic-bezier',
    bezier: [0.34, 1.48, 0.52, 1.0],
  },
  { id: 'hold', label: 'Hold (Step)', easing: 'hold' },
];

export interface AudioFadeCurveOption {
  id: AudioFadeCurve;
  label: string;
  shortLabel: string;
  description: string;
}

export const AUDIO_FADE_CURVE_OPTIONS: readonly AudioFadeCurveOption[] = [
  {
    id: 'linear',
    label: 'Linear',
    shortLabel: 'Linear',
    description: 'Constant amplitude ramp.',
  },
  {
    id: 'constant-power',
    label: 'Const Power',
    shortLabel: 'Power',
    description: 'Equal-power sin/cos curve (Premiere Constant Power).',
  },
  {
    id: 'exponential',
    label: 'Exponential (dB)',
    shortLabel: 'Exp dB',
    description: 'Constant-dB perceptual loudness fade into/out of silence.',
  },
  {
    id: 's-curve',
    label: 'S-Curve (Ease In-Out)',
    shortLabel: 'S-Curve',
    description: 'Smooth zero-slope start and end transition.',
  },
  {
    id: 'ease-in',
    label: 'Ease In',
    shortLabel: 'Ease In',
    description: 'Slow start that accelerates toward the end of the fade.',
  },
  {
    id: 'ease-out',
    label: 'Ease Out',
    shortLabel: 'Ease Out',
    description: 'Fast initial change that settles gently at the end.',
  },
];

/**
 * Returns audio-safe easing presets with exact direction-aware Bezier fits:
 * - Const Power matches sin(pi/2 * u) (rising) and cos(pi/2 * u) (falling) within 0.12%.
 * - Exp Fade matches (e^(4u)-1)/(e^4-1) constant-dB sweep within ~1%.
 */
export function getAudioEasingPresets(
  direction: 'rising' | 'falling' = 'rising'
): readonly EasingPreset[] {
  return [
    { id: 'linear', label: 'Linear', easing: 'linear' },
    { id: 'ease-in', label: 'Ease In', easing: 'cubic-bezier', bezier: [0.42, 0.0, 1.0, 1.0] },
    { id: 'ease-out', label: 'Ease Out', easing: 'cubic-bezier', bezier: [0.0, 0.0, 0.58, 1.0] },
    {
      id: 'ease-in-out',
      label: 'Ease In-Out',
      easing: 'cubic-bezier',
      bezier: [0.42, 0.0, 0.58, 1.0],
    },
    {
      id: 'constant-power',
      label: 'Const Power',
      easing: 'cubic-bezier',
      bezier:
        direction === 'falling'
          ? [0.35, 0.0, 0.65, 0.45]
          : [0.35, 0.55, 0.65, 1.0],
    },
    {
      id: 'exponential',
      label: 'Exp Fade',
      easing: 'cubic-bezier',
      bezier:
        direction === 'falling'
          ? [0.15, 0.62, 0.37, 0.98]
          : [0.63, 0.02, 0.85, 0.38],
    },
    { id: 'hold', label: 'Hold (Step)', easing: 'hold' },
  ];
}

export const DEFAULT_BEZIER: CubicBezierTuple = [0.42, 0, 0.58, 1];

export function clampBezierTuple(bezier?: CubicBezierTuple): CubicBezierTuple {
  if (!bezier || bezier.length !== 4) return [...DEFAULT_BEZIER];
  const [x1, y1, x2, y2] = bezier;
  return [
    Math.max(0, Math.min(1, Number.isFinite(x1) ? x1 : 0.42)),
    Math.max(-2, Math.min(3, Number.isFinite(y1) ? y1 : 0)),
    Math.max(0, Math.min(1, Number.isFinite(x2) ? x2 : 0.58)),
    Math.max(-2, Math.min(3, Number.isFinite(y2) ? y2 : 1)),
  ];
}

export function clampAudioBezierTuple(bezier?: CubicBezierTuple): CubicBezierTuple {
  const [x1, y1, x2, y2] = clampBezierTuple(bezier);
  return [
    x1,
    Math.max(0, Math.min(1, y1)),
    x2,
    Math.max(0, Math.min(1, y2)),
  ];
}

const EXP_FADE_K = 4;
const EXP_FADE_DENOM = Math.exp(EXP_FADE_K) - 1;

/**
 * Evaluates a clip-level audio fade multiplier in [0, 1] at normalized time progress `progress` in [0, 1]
 * moving left-to-right across the fade window.
 * - `direction === 'in'`: monotonically rises from 0 (at p=0) to 1 (at p=1).
 * - `direction === 'out'`: monotonically falls from 1 (at p=0) to 0 (at p=1).
 */
export function evaluateAudioFadeCurve(
  progress: number,
  direction: 'in' | 'out',
  curve: AudioFadeCurve = 'linear'
): number {
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  if (p <= 0) return direction === 'in' ? 0 : 1;
  if (p >= 1) return direction === 'in' ? 1 : 0;

  switch (curve) {
    case 'constant-power':
      return direction === 'in'
        ? Math.sin((Math.PI * 0.5) * p)
        : Math.cos((Math.PI * 0.5) * p);
    case 'exponential': {
      const u = direction === 'in' ? p : 1 - p;
      return (Math.exp(EXP_FADE_K * u) - 1) / EXP_FADE_DENOM;
    }
    case 's-curve':
      return direction === 'in'
        ? 0.5 * (1 - Math.cos(Math.PI * p))
        : 0.5 * (1 + Math.cos(Math.PI * p));
    case 'ease-in': {
      const e = solveCubicBezier(p, [0.42, 0, 1, 1]);
      return direction === 'in' ? e : 1 - e;
    }
    case 'ease-out': {
      const e = solveCubicBezier(p, [0, 0, 0.58, 1]);
      return direction === 'in' ? e : 1 - e;
    }
    case 'linear':
    default:
      return direction === 'in' ? p : 1 - p;
  }
}

/**
 * Converts a linear audio gain multiplier [0..2] into a human-readable decibel string.
 */
export function formatGainDb(gain: number): string {
  if (!Number.isFinite(gain) || gain <= 1e-4) return '-∞ dB';
  const db = 20 * Math.log10(gain);
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/**
 * Returns a concise display label describing a keyframe's outgoing interpolation curve.
 */
export function describeKeyframeEasing(
  kf: Pick<Keyframe, 'easing' | 'bezier'>,
  mode: 'video' | 'audio' = 'video',
  direction: 'rising' | 'falling' = 'rising'
): string {
  if (kf.easing === 'linear') return 'Linear';
  if (kf.easing === 'hold') return 'Hold';
  const bz = clampBezierTuple(kf.bezier);
  const presets =
    mode === 'audio' ? getAudioEasingPresets(direction) : EASING_PRESETS;
  const matched = presets.find(
    (p) =>
      p.easing === 'cubic-bezier' &&
      p.bezier &&
      Math.abs(p.bezier[0] - bz[0]) < 0.03 &&
      Math.abs(p.bezier[1] - bz[1]) < 0.03 &&
      Math.abs(p.bezier[2] - bz[2]) < 0.03 &&
      Math.abs(p.bezier[3] - bz[3]) < 0.03
  );
  return matched ? matched.label : 'Custom';
}

function sampleCubic(a: number, b: number, c: number, s: number): number {
  return ((a * s + b) * s + c) * s;
}

function sampleCubicDerivative(a: number, b: number, c: number, s: number): number {
  return (3 * a * s + 2 * b) * s + c;
}

/**
 * Solves parameter `s` in [0, 1] such that B_x(s) === u via Newton-Raphson + bisection fallback (< 1e-7 accuracy).
 */
export function solveCubicBezierParameter(
  u: number,
  x1: number,
  x2: number
): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  let s = u;
  for (let i = 0; i < 6; i++) {
    const xErr = sampleCubic(ax, bx, cx, s) - u;
    if (Math.abs(xErr) < 1e-7) return s;
    const dx = sampleCubicDerivative(ax, bx, cx, s);
    if (Math.abs(dx) < 1e-6) break;
    const next = s - xErr / dx;
    if (next < 0 || next > 1) break;
    s = next;
  }

  let lo = 0;
  let hi = 1;
  s = u;
  for (let i = 0; i < 32; i++) {
    const xVal = sampleCubic(ax, bx, cx, s);
    const err = xVal - u;
    if (Math.abs(err) < 1e-7) return s;
    if (err < 0) lo = s;
    else hi = s;
    s = (lo + hi) * 0.5;
  }
  return s;
}

/**
 * Evaluates a cubic-bezier easing curve Y(X^-1(u)) for u in [0, 1].
 * Allows y1 < 0 or y2 > 1 for organic paper-snap / bounce overshoot.
 */
export function solveCubicBezier(
  u: number,
  bezier: CubicBezierTuple = DEFAULT_BEZIER
): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;

  const [x1, y1, x2, y2] = clampBezierTuple(bezier);
  if (Math.abs(x1 - y1) < 1e-7 && Math.abs(x2 - y2) < 1e-7) {
    return u;
  }

  const s = solveCubicBezierParameter(u, x1, x2);
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  return sampleCubic(ay, by, cy, s);
}

/**
 * Computes instantaneous normalized speed dY/dX at progress u in [0, 1] for the Bezier Speed Graph UI.
 */
export function sampleCubicBezierSpeed(
  u: number,
  bezier: CubicBezierTuple = DEFAULT_BEZIER
): number {
  const [x1, y1, x2, y2] = clampBezierTuple(bezier);
  const clampedU = Math.max(0.001, Math.min(0.999, u));
  const s = solveCubicBezierParameter(clampedU, x1, x2);

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const dx = Math.max(1e-4, sampleCubicDerivative(ax, bx, cx, s));
  const dy = sampleCubicDerivative(ay, by, cy, s);
  return dy / dx;
}

export function sortKeyframes(keyframes: readonly Keyframe[]): Keyframe[] {
  return keyframes
    .slice()
    .sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
}

/**
 * Evaluates an animated channel at integer tick `tick`.
 * - Empty keyframes => `defaultValue`
 * - Before first keyframe => first keyframe value
 * - After last keyframe => last keyframe value
 * - Between k0 and k1 => linear, hold, or cubic-bezier (using k0's outgoing easing)
 * Rotation values interpolate continuously in radians without modulo 2*pi wrapping.
 */
export function evaluateChannel(
  keyframes: readonly Keyframe[] | undefined,
  tick: number,
  defaultValue: number
): number {
  if (!keyframes || keyframes.length === 0) return defaultValue;
  if (keyframes.length === 1) return keyframes[0].value;

  const sorted = isAlreadySorted(keyframes) ? keyframes : sortKeyframes(keyframes);
  const first = sorted[0];
  if (tick <= first.tick) return first.value;

  const last = sorted[sorted.length - 1];
  if (tick >= last.tick) return last.value;

  // Binary search for segment [lo, lo + 1] containing tick
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].tick <= tick) lo = mid;
    else hi = mid;
  }

  const k0 = sorted[lo];
  const k1 = sorted[lo + 1];
  if (tick === k0.tick) return k0.value;
  if (tick === k1.tick) return k1.value;
  if (k0.easing === 'hold') return k0.value;

  const span = k1.tick - k0.tick;
  if (span <= 0) return k1.value;

  const u = (tick - k0.tick) / span;
  const eased =
    k0.easing === 'cubic-bezier'
      ? solveCubicBezier(u, k0.bezier ?? DEFAULT_BEZIER)
      : u;

  return k0.value + (k1.value - k0.value) * eased;
}

function isAlreadySorted(keyframes: readonly Keyframe[]): boolean {
  for (let i = 1; i < keyframes.length; i++) {
    if (keyframes[i].tick < keyframes[i - 1].tick) return false;
  }
  return true;
}

export function createKeyframeId(prefix = 'kf'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Inserts or updates a keyframe at `tick` (within optional toleranceTicks, default 0 for exact integer tick).
 */
export function upsertKeyframe(
  keyframes: readonly Keyframe[] | undefined,
  params: {
    tick: number;
    value: number;
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
    id?: string;
    toleranceTicks?: number;
  }
): Keyframe[] {
  const list = keyframes ? keyframes.slice() : [];
  const targetTick = Math.max(0, Math.round(params.tick));
  const tol = params.toleranceTicks ?? 0;

  const existingIdx = list.findIndex((k) => Math.abs(k.tick - targetTick) <= tol);
  if (existingIdx >= 0) {
    const prev = list[existingIdx];
    const nextEasing = params.easing ?? prev.easing;
    list[existingIdx] = {
      ...prev,
      tick: targetTick,
      value: params.value,
      easing: nextEasing,
      bezier:
        nextEasing === 'cubic-bezier'
          ? clampBezierTuple(params.bezier ?? prev.bezier)
          : undefined,
    };
    return sortKeyframes(list);
  }

  const nextEasing = params.easing ?? 'cubic-bezier';
  const created: Keyframe = {
    id: params.id ?? createKeyframeId(),
    tick: targetTick,
    value: params.value,
    easing: nextEasing,
    bezier:
      nextEasing === 'cubic-bezier'
        ? clampBezierTuple(params.bezier ?? DEFAULT_BEZIER)
        : undefined,
  };
  list.push(created);
  return sortKeyframes(list);
}

export function removeKeyframe(
  keyframes: readonly Keyframe[] | undefined,
  keyframeIdOrTick: string | number
): Keyframe[] {
  if (!keyframes || keyframes.length === 0) return [];
  if (typeof keyframeIdOrTick === 'string') {
    return keyframes.filter((k) => k.id !== keyframeIdOrTick);
  }
  const targetTick = Math.round(keyframeIdOrTick);
  return keyframes.filter((k) => k.tick !== targetTick);
}

export function moveKeyframe(
  keyframes: readonly Keyframe[] | undefined,
  keyframeId: string,
  nextTick: number,
  nextValue?: number
): Keyframe[] {
  if (!keyframes || keyframes.length === 0) return [];
  const clampedTick = Math.max(0, Math.round(nextTick));
  const updated = keyframes
    .filter((k) => k.id === keyframeId || k.tick !== clampedTick)
    .map((k) =>
      k.id === keyframeId
        ? {
            ...k,
            tick: clampedTick,
            value: nextValue !== undefined ? nextValue : k.value,
          }
        : k
    );
  return sortKeyframes(updated);
}

export function updateKeyframeEasing(
  keyframes: readonly Keyframe[] | undefined,
  keyframeId: string,
  easing: KeyframeEasing,
  bezier?: CubicBezierTuple
): Keyframe[] {
  if (!keyframes || keyframes.length === 0) return [];
  return keyframes.map((k) =>
    k.id === keyframeId
      ? {
          ...k,
          easing,
          bezier:
            easing === 'cubic-bezier'
              ? clampBezierTuple(bezier ?? k.bezier ?? DEFAULT_BEZIER)
              : undefined,
        }
      : k
  );
}

export function getKeyframeNeighbors(
  keyframes: readonly Keyframe[] | undefined,
  tick: number
): {
  prev: Keyframe | null;
  at: Keyframe | null;
  next: Keyframe | null;
} {
  if (!keyframes || keyframes.length === 0) {
    return { prev: null, at: null, next: null };
  }
  const sorted = sortKeyframes(keyframes);
  let prev: Keyframe | null = null;
  let at: Keyframe | null = null;
  let next: Keyframe | null = null;

  for (const kf of sorted) {
    if (kf.tick < tick) {
      prev = kf;
    } else if (kf.tick === tick) {
      at = kf;
    } else if (!next) {
      next = kf;
      break;
    }
  }
  return { prev, at, next };
}

/**
 * Splits a channel's keyframes cleanly at `splitTick`, inserting an exact interpolated boundary keyframe
 * on both sides when keyframes straddle `splitTick` so there is zero visual jump across a razor cut.
 */
export function splitKeyframesAtTick(
  keyframes: readonly Keyframe[] | undefined,
  splitTick: number,
  defaultValue: number
): { left: Keyframe[] | undefined; right: Keyframe[] | undefined } {
  if (!keyframes || keyframes.length === 0) {
    return { left: undefined, right: undefined };
  }
  const sorted = sortKeyframes(keyframes);
  const before = sorted.filter((k) => k.tick < splitTick);
  const at = sorted.find((k) => k.tick === splitTick);
  const after = sorted.filter((k) => k.tick > splitTick);

  const valAtSplit = evaluateChannel(sorted, splitTick, defaultValue);
  const leftList: Keyframe[] = before.map((k) => ({ ...k, bezier: k.bezier ? [...k.bezier] as CubicBezierTuple : undefined }));
  const rightList: Keyframe[] = after.map((k) => ({
    ...k,
    id: `${k.id}_r`,
    bezier: k.bezier ? [...k.bezier] as CubicBezierTuple : undefined,
  }));

  if (at) {
    leftList.push({
      ...at,
      bezier: at.bezier ? [...at.bezier] as CubicBezierTuple : undefined,
    });
    rightList.unshift({
      ...at,
      id: `${at.id}_r`,
      bezier: at.bezier ? [...at.bezier] as CubicBezierTuple : undefined,
    });
  } else if (before.length > 0 && after.length > 0) {
    const prevKf = before[before.length - 1];
    const boundaryEasing: KeyframeEasing = prevKf.easing === 'hold' ? 'hold' : 'linear';
    leftList.push({
      id: createKeyframeId('kf_lsplit'),
      tick: splitTick,
      value: valAtSplit,
      easing: boundaryEasing,
    });
    rightList.unshift({
      id: createKeyframeId('kf_rsplit'),
      tick: splitTick,
      value: valAtSplit,
      easing: boundaryEasing,
    });
  } else if (before.length > 0 && after.length === 0) {
    // Constant value after last keyframe: preserve that value on the right side
    rightList.push({
      id: createKeyframeId('kf_rhold'),
      tick: splitTick,
      value: valAtSplit,
      easing: 'linear',
    });
  } else if (before.length === 0 && after.length > 0) {
    // Constant value before first keyframe: preserve that value on the left side
    leftList.push({
      id: createKeyframeId('kf_lhold'),
      tick: splitTick,
      value: valAtSplit,
      easing: 'linear',
    });
  }

  return {
    left: leftList.length > 0 ? sortKeyframes(leftList) : undefined,
    right: rightList.length > 0 ? sortKeyframes(rightList) : undefined,
  };
}

/**
 * Samples normalized speed (dY/dX) across `steps` points for Speed Graph visualization.
 */
export function sampleSpeedCurve(
  bezier: CubicBezierTuple = DEFAULT_BEZIER,
  steps = 32
): Array<{ u: number; y: number; speed: number }> {
  const safeSteps = Math.max(4, Math.round(steps));
  const out: Array<{ u: number; y: number; speed: number }> = [];
  for (let i = 0; i <= safeSteps; i++) {
    const u = i / safeSteps;
    out.push({
      u,
      y: solveCubicBezier(u, bezier),
      speed: sampleCubicBezierSpeed(u, bezier),
    });
  }
  return out;
}
