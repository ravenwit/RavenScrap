import {
  TICKS_PER_SECOND,
  type TimelineFps,
} from '@core/document/types';

export const MIN_PLAYBACK_SPEED = 0.25;
export const MAX_PLAYBACK_SPEED = 4.0;
export const MIN_SEQUENCE_DURATION_SECONDS = 2;
export const MAX_SEQUENCE_DURATION_SECONDS = 14400; // 4 hours = 8,640,000 ticks
export const ALLOWED_TIMELINE_FPS: readonly TimelineFps[] = [12, 24, 25, 30, 50, 60];

/**
 * Exact integer ticks per frame on the 600 ticks/sec canonical grid.
 * lcm(12, 24, 25, 30, 50, 60) = 600 => 12->50, 24->25, 25->24, 30->20, 50->12, 60->10.
 */
export function ticksPerFrame(fps: TimelineFps): number {
  return TICKS_PER_SECOND / fps;
}

export function normalizeTimelineFps(fps: number): TimelineFps {
  if (ALLOWED_TIMELINE_FPS.includes(fps as TimelineFps)) {
    return fps as TimelineFps;
  }
  let closest: TimelineFps = 30;
  let minDiff = Infinity;
  for (const candidate of ALLOWED_TIMELINE_FPS) {
    const diff = Math.abs(candidate - fps);
    if (diff < minDiff) {
      minDiff = diff;
      closest = candidate;
    }
  }
  return closest;
}

export function snapTickToFrame(tick: number, fps: TimelineFps): number {
  const step = ticksPerFrame(fps);
  return Math.max(0, Math.round(tick / step) * step);
}

export function floorTickToFrame(tick: number, fps: TimelineFps): number {
  const step = ticksPerFrame(fps);
  return Math.max(0, Math.floor(tick / step) * step);
}

export function tickToSeconds(tick: number): number {
  return tick / TICKS_PER_SECOND;
}

export function secondsToTick(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.round(seconds * TICKS_PER_SECOND));
}

export function tickToFrameIndex(tick: number, fps: TimelineFps): number {
  const step = ticksPerFrame(fps);
  return Math.max(0, Math.floor(tick / step));
}

export function frameIndexToTick(frameIndex: number, fps: TimelineFps): number {
  return Math.max(0, Math.round(frameIndex) * ticksPerFrame(fps));
}

/**
 * Even integer dimension clamped to [64, 4096] for H.264/VP9 4:2:0 chroma subsampling.
 */
export function toEvenDimension(value: number, min = 64, max = 4096): number {
  const safe = Number.isFinite(value) ? value : 1080;
  const clamped = Math.max(min, Math.min(max, safe));
  const rounded = Math.round(clamped / 2) * 2;
  return Math.max(min, Math.min(max, rounded));
}

/**
 * Clamps playback speed to [-4, -0.25] U [0.25, 4]. Zero or tiny values snap cleanly away from 0.
 */
export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed === 0) return 1;
  const sign = speed < 0 ? -1 : 1;
  const mag = Math.min(MAX_PLAYBACK_SPEED, Math.max(MIN_PLAYBACK_SPEED, Math.abs(speed)));
  // Avoid floating drift on standard UI increments
  return sign * Math.round(mag * 1000) / 1000;
}

/**
 * Maps a timeline tick inside [inTick, outTick) to the exact source media tick.
 * - Forward (v > 0): s(t) = sourceInTick + (t - inTick) * v
 * - Reverse (v < 0): s(t) = sourceInTick + (outTick - t) * |v|
 * Guaranteed exact continuity across razor splits and trims in both forward and reverse modes.
 */
export function mapTimelineTickToSourceTick(params: {
  tick: number;
  inTick: number;
  outTick: number;
  sourceInTick: number;
  speed: number;
}): number {
  const { tick, inTick, outTick, sourceInTick } = params;
  const speed = clampSpeed(params.speed);
  const absSpeed = Math.abs(speed);
  const clampedTick = Math.max(inTick, Math.min(outTick, tick));

  if (speed > 0) {
    return Math.max(0, sourceInTick + (clampedTick - inTick) * absSpeed);
  }
  return Math.max(0, sourceInTick + (outTick - clampedTick) * absSpeed);
}

/**
 * Total source media span consumed by a clip of timeline duration (outTick - inTick) at `speed`.
 */
export function getClipMediaSpanTicks(
  inTick: number,
  outTick: number,
  speed: number
): number {
  const dur = Math.max(0, outTick - inTick);
  return dur * Math.abs(clampSpeed(speed));
}

/**
 * Telescoping microsecond timestamp and duration for frame index `k` at `fps`.
 * Guarantees sum_{k=0}^{fps-1} dur_k === 1_000_000 microseconds exactly with zero drift.
 */
export function getExportFrameTimingUs(
  frameIndex: number,
  fps: TimelineFps
): { timestampUs: number; durationUs: number } {
  const k = Math.max(0, Math.floor(frameIndex));
  const ts = Math.round((k * 1_000_000) / fps);
  const nextTs = Math.round(((k + 1) * 1_000_000) / fps);
  return {
    timestampUs: ts,
    durationUs: Math.max(1, nextTs - ts),
  };
}

/**
 * Formats a tick position as MM:SS:FF (or HH:MM:SS:FF if >= 1 hour).
 */
export function formatTimecode(tick: number, fps: TimelineFps): string {
  const safeTick = Math.max(0, Math.round(tick));
  const totalFrames = Math.floor(safeTick / ticksPerFrame(fps));
  const ff = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hh > 0) {
    return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
  }
  return `${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/**
 * Parses MM:SS, MM:SS.ms, MM:SS:FF, HH:MM:SS:FF, unit strings (e.g. "15m", "1h30m", "45s"),
 * or pure numeric seconds into integer ticks.
 */
export function parseTimecode(input: string, fps: TimelineFps): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      const [mm, ss] = parts;
      return secondsToTick(mm * 60 + ss);
    }
    if (parts.length === 3) {
      const [mm, ss, ff] = parts;
      const totalFrames = (mm * 60 + ss) * fps + ff;
      return frameIndexToTick(totalFrames, fps);
    }
    if (parts.length === 4) {
      const [hh, mm, ss, ff] = parts;
      const totalFrames = ((hh * 3600 + mm * 60 + ss) * fps) + ff;
      return frameIndexToTick(totalFrames, fps);
    }
    return null;
  }

  const unitMatch = trimmed.match(
    /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/i
  );
  if (unitMatch && (unitMatch[1] !== undefined || unitMatch[2] !== undefined || unitMatch[3] !== undefined)) {
    const h = unitMatch[1] ? Number(unitMatch[1]) : 0;
    const m = unitMatch[2] ? Number(unitMatch[2]) : 0;
    const s = unitMatch[3] ? Number(unitMatch[3]) : 0;
    const totalSec = h * 3600 + m * 60 + s;
    if (!Number.isFinite(totalSec) || totalSec < 0) return null;
    return secondsToTick(totalSec);
  }

  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return secondsToTick(seconds);
}
