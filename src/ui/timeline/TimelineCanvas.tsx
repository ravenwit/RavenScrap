import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  TICKS_PER_SECOND,
  type AudioClip,
  type FragmentLayer,
  type Keyframe,
  type MaskAnimatableChannel,
  type TimelineDocument,
  type TimelineTrack,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import { evaluateChannel } from '@core/timeline/keyframes';
import { formatTimecode } from '@core/timeline/timebase';
import { computeSnapTick } from '@core/timeline/trackOps';
import { useEditorStore } from '@ui/store/useEditorStore';

export const RULER_HEIGHT = 28;
export const VIDEO_TRACK_HEIGHT = 46;
export const AUDIO_TRACK_HEIGHT = 44;
export const KF_SUBLANE_HEIGHT = 22;
export const TRACK_DIVIDER_HEIGHT = 8;

const AUDIO_CLIP_PAD_Y = 4;

/**
 * Maps an audio linear gain in [0..2] to row-local Y coordinate inside an audio track row.
 */
export function audioGainToLocalY(
  gain: number,
  trackHeight = AUDIO_TRACK_HEIGHT
): number {
  const ch = trackHeight - AUDIO_CLIP_PAD_Y * 2;
  const usable = Math.max(4, ch - 6);
  const clamped = Math.max(0, Math.min(2, gain));
  return AUDIO_CLIP_PAD_Y + ch - 3 - clamped * 0.5 * usable;
}

/**
 * Exact inverse of `audioGainToLocalY`: maps row-local Y coordinate to linear audio gain in [0..2].
 */
export function localYToAudioGain(
  localY: number,
  trackHeight = AUDIO_TRACK_HEIGHT
): number {
  const ch = trackHeight - AUDIO_CLIP_PAD_Y * 2;
  const usable = Math.max(4, ch - 6);
  const raw = ((AUDIO_CLIP_PAD_Y + ch - 3 - localY) * 2) / usable;
  return Math.max(0, Math.min(2, Math.round(raw * 100) / 100));
}

export type TimelineRowItem =
  | {
      kind: 'track';
      track: TimelineTrack;
      y: number;
      height: number;
    }
  | {
      kind: 'kf-lane';
      trackId: string;
      clipKind: 'video' | 'audio';
      clipId: string;
      channel: VideoAnimatableChannel | 'volume';
      adjustmentMaskId?: string;
      label: string;
      y: number;
      height: number;
    }
  | {
      kind: 'divider';
      y: number;
      height: number;
    };

function getLaneKeyframes(
  tl: TimelineDocument,
  row: Extract<TimelineRowItem, { kind: 'kf-lane' }>
): Keyframe[] | undefined {
  if (row.clipKind === 'audio') {
    return tl.audioClips.find((c) => c.id === row.clipId)?.keyframes.volume;
  }
  const clip = tl.videoClips.find((c) => c.id === row.clipId);
  if (!clip) return undefined;
  if (row.adjustmentMaskId) {
    return clip.adjustmentMaskKeyframes?.[row.adjustmentMaskId]?.[
      row.channel as MaskAnimatableChannel
    ];
  }
  return clip.keyframes[row.channel as VideoAnimatableChannel];
}

/**
 * Shared deterministic row layout builder used by BOTH Track Headers (`TimelinePanel`)
 * and `TimelineCanvas` so every track row & keyframe sub-lane aligns pixel-for-pixel.
 */
export function buildTimelineRowLayout(
  tl: TimelineDocument,
  expandedTrackIds: readonly string[],
  layers?: readonly FragmentLayer[]
): { rows: TimelineRowItem[]; totalHeight: number } {
  const expandedSet = new Set(expandedTrackIds);
  const videoTracks = tl.tracks.filter((t) => t.kind === 'video').slice().reverse(); // Premiere order: V_top .. V1
  const audioTracks = tl.tracks.filter((t) => t.kind === 'audio'); // A1 .. A_bottom

  const adjMaskNameById = new Map<string, string>();
  if (layers) {
    for (const l of layers) {
      for (const am of l.adjustmentMasks ?? []) {
        adjMaskNameById.set(am.id, am.name);
      }
    }
  }

  const rows: TimelineRowItem[] = [];
  let y = 0;

  for (const track of videoTracks) {
    rows.push({ kind: 'track', track, y, height: VIDEO_TRACK_HEIGHT });
    y += VIDEO_TRACK_HEIGHT;

    if (expandedSet.has(track.id)) {
      const clips = tl.videoClips.filter((c) => c.trackId === track.id);
      for (const clip of clips) {
        for (const [ch, list] of Object.entries(clip.keyframes) as Array<
          [VideoAnimatableChannel, VideoClip['keyframes'][VideoAnimatableChannel]]
        >) {
          if (!list || list.length === 0) continue;
          rows.push({
            kind: 'kf-lane',
            trackId: track.id,
            clipKind: 'video',
            clipId: clip.id,
            channel: ch,
            label: ch,
            y,
            height: KF_SUBLANE_HEIGHT,
          });
          y += KF_SUBLANE_HEIGHT;
        }

        if (clip.adjustmentMaskKeyframes) {
          for (const [amId, channels] of Object.entries(clip.adjustmentMaskKeyframes)) {
            const amName = adjMaskNameById.get(amId) ?? 'Adj Mask';
            for (const [ch, list] of Object.entries(channels) as Array<
              [MaskAnimatableChannel, Keyframe[] | undefined]
            >) {
              if (!list || list.length === 0) continue;
              rows.push({
                kind: 'kf-lane',
                trackId: track.id,
                clipKind: 'video',
                clipId: clip.id,
                channel: ch,
                adjustmentMaskId: amId,
                label: `${amName} · ${ch}`,
                y,
                height: KF_SUBLANE_HEIGHT,
              });
              y += KF_SUBLANE_HEIGHT;
            }
          }
        }
      }
    }
  }

  if (videoTracks.length > 0 && audioTracks.length > 0) {
    rows.push({ kind: 'divider', y, height: TRACK_DIVIDER_HEIGHT });
    y += TRACK_DIVIDER_HEIGHT;
  }

  for (const track of audioTracks) {
    rows.push({ kind: 'track', track, y, height: AUDIO_TRACK_HEIGHT });
    y += AUDIO_TRACK_HEIGHT;

    if (expandedSet.has(track.id)) {
      const clips = tl.audioClips.filter((c) => c.trackId === track.id);
      for (const clip of clips) {
        if (clip.keyframes.volume && clip.keyframes.volume.length > 0) {
          rows.push({
            kind: 'kf-lane',
            trackId: track.id,
            clipKind: 'audio',
            clipId: clip.id,
            channel: 'volume',
            label: 'volume',
            y,
            height: KF_SUBLANE_HEIGHT,
          });
          y += KF_SUBLANE_HEIGHT;
        }
      }
    }
  }

  return { rows, totalHeight: Math.max(120, y + 18) };
}

type DragAction =
  | { kind: 'scrub' }
  | {
      kind: 'move-clip';
      clipKind: 'video' | 'audio';
      clipId: string;
      initialInTick: number;
      startX: number;
      sessionKey: string;
    }
  | {
      kind: 'trim-clip';
      clipKind: 'video' | 'audio';
      clipId: string;
      edge: 'in' | 'out';
      sessionKey: string;
    }
  | {
      kind: 'slip-clip';
      clipKind: 'video' | 'audio';
      clipId: string;
      startX: number;
      lastAppliedDelta: number;
      sessionKey: string;
    }
  | {
      kind: 'fade-audio';
      clipId: string;
      edge: 'in' | 'out';
      sessionKey: string;
    }
  | {
      kind: 'drag-audio-rubberband';
      clipId: string;
      keyframeId: string;
      fixedTick: number;
      initialGain: number;
      allowHorizontalMove: boolean;
      startX: number;
      startY: number;
      unlockedX: boolean;
      unlockedY: boolean;
      occupiedTicks: ReadonlySet<number>;
      rowY: number;
      rowHeight: number;
      sessionKey: string;
    }
  | {
      kind: 'drag-kf';
      clipKind: 'video' | 'audio';
      clipId: string;
      channel: VideoAnimatableChannel | 'volume';
      adjustmentMaskId?: string;
      keyframeId: string;
      occupiedTicks: ReadonlySet<number>;
      sessionKey: string;
    };

/**
 * Resolves a target drag tick away from occupied sibling keyframe ticks so dragging
 * one keyframe across another on the same channel never silently overwrites/deletes it.
 */
export function resolveNonCollidingKeyframeTick(
  desiredTick: number,
  occupiedTicks: ReadonlySet<number>,
  minTick = 0,
  maxTick = Number.MAX_SAFE_INTEGER
): number {
  const clamped = Math.max(minTick, Math.min(maxTick, Math.round(desiredTick)));
  if (!occupiedTicks.has(clamped)) return clamped;
  for (let delta = 1; delta <= 60; delta++) {
    if (clamped + delta <= maxTick && !occupiedTicks.has(clamped + delta)) {
      return clamped + delta;
    }
    if (clamped - delta >= minTick && !occupiedTicks.has(clamped - delta)) {
      return clamped - delta;
    }
  }
  return clamped;
}

interface TimelineCanvasProps {
  scrollTop: number;
  onScrollTopChange: (nextScrollTop: number) => void;
}

export const TimelineCanvas: React.FC<TimelineCanvasProps> = ({
  scrollTop,
  onScrollTopChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragAction | null>(null);
  const [size, setSize] = useState({ width: 800, height: 220 });
  const [snapGuideTick, setSnapGuideTick] = useState<number | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [rubberbandHud, setRubberbandHud] = useState<{
    x: number;
    y: number;
    gain: number;
  } | null>(null);

  const doc = useEditorStore((s) => s.document);
  const assets = useEditorStore((s) => s.assets);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const zoomPxPerSec = useEditorStore((s) => s.timelineZoomPxPerSec);
  const scrollSec = useEditorStore((s) => s.timelineScrollSec);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const selectedKeyframe = useEditorStore((s) => s.selectedKeyframe);
  const expandedTrackIds = useEditorStore((s) => s.expandedTrackIds);

  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const setTimelineScroll = useEditorStore((s) => s.setTimelineScroll);
  const setTimelineZoom = useEditorStore((s) => s.setTimelineZoom);
  const selectClips = useEditorStore((s) => s.selectClips);
  const setSelectedKeyframe = useEditorStore((s) => s.setSelectedKeyframe);
  const moveTimelineClip = useEditorStore((s) => s.moveTimelineClip);
  const trimTimelineClip = useEditorStore((s) => s.trimTimelineClip);
  const slipTimelineClip = useEditorStore((s) => s.slipTimelineClip);
  const updateAudioClip = useEditorStore((s) => s.updateAudioClip);
  const setAudioVolumeKeyframe = useEditorStore((s) => s.setAudioVolumeKeyframe);
  const editKeyframe = useEditorStore((s) => s.editKeyframe);
  const removeTimelineMarker = useEditorStore((s) => s.removeTimelineMarker);

  const tl = doc.timeline;

  const layout = useMemo(
    () =>
      tl
        ? buildTimelineRowLayout(tl, expandedTrackIds, doc.layers)
        : { rows: [], totalHeight: 160 },
    [tl, expandedTrackIds, doc.layers]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          setSize({ width, height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tickToX = (tick: number): number =>
    ((tick / TICKS_PER_SECOND) - scrollSec) * zoomPxPerSec;

  const xToTick = (x: number): number =>
    Math.max(0, Math.round((x / Math.max(10, zoomPxPerSec) + scrollSec) * TICKS_PER_SECOND));

  // Render High-DPI Premiere Timeline Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !tl) return;

    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(size.width));
    const h = Math.max(1, Math.round(size.height));
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Background
    ctx.fillStyle = '#151519';
    ctx.fillRect(0, 0, w, h);

    const layerMap = new Map(doc.layers.map((l) => [l.id, l]));
    const selectedSet = new Set(selectedClipIds);

    // 2. Scrollable Track Lanes (clipped below ruler)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_HEIGHT, w, Math.max(0, h - RULER_HEIGHT));
    ctx.clip();

    // Sequence end shading
    const seqEndX = tickToX(tl.durationTicks);
    if (seqEndX < w) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect(Math.max(0, seqEndX), RULER_HEIGHT, w - Math.max(0, seqEndX), h - RULER_HEIGHT);
    }

    // Subtle vertical second gridlines
    const secStep = zoomPxPerSec >= 120 ? 1 : zoomPxPerSec >= 55 ? 2 : 5;
    const firstSec = Math.max(0, Math.floor(scrollSec / secStep) * secStep);
    const lastSec = Math.ceil(scrollSec + w / zoomPxPerSec) + secStep;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    for (let s = firstSec; s <= lastSec; s += secStep) {
      const gx = Math.round((s - scrollSec) * zoomPxPerSec) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, RULER_HEIGHT);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }

    // Draw rows (tracks, divider, keyframe lanes)
    for (const row of layout.rows) {
      const ry = RULER_HEIGHT + row.y - scrollTop;
      if (ry + row.height < RULER_HEIGHT || ry > h) continue;

      if (row.kind === 'divider') {
        ctx.fillStyle = '#0d0d10';
        ctx.fillRect(0, ry, w, row.height);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(0, ry + row.height - 1, w, 1);
        continue;
      }

      if (row.kind === 'kf-lane') {
        ctx.fillStyle = '#121216';
        ctx.fillRect(0, ry, w, row.height);
        ctx.strokeStyle = 'rgba(255,255,255,0.04)';
        ctx.beginPath();
        ctx.moveTo(0, ry + row.height - 0.5);
        ctx.lineTo(w, ry + row.height - 0.5);
        ctx.stroke();

        // Draw keyframe diamonds on this channel lane (including Adjustment Mask sub-lanes)
        const kfs = getLaneKeyframes(tl, row);

        if (kfs && kfs.length > 0) {
          const midY = ry + row.height * 0.5;
          // Connector line between first & last keyframe
          if (kfs.length >= 2) {
            ctx.strokeStyle = row.adjustmentMaskId
              ? 'rgba(244, 114, 182, 0.4)'
              : 'rgba(56, 189, 248, 0.35)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(tickToX(kfs[0].tick), midY);
            ctx.lineTo(tickToX(kfs[kfs.length - 1].tick), midY);
            ctx.stroke();
          }

          for (const kf of kfs) {
            const kx = tickToX(kf.tick);
            if (kx < -12 || kx > w + 12) continue;
            const isSel =
              selectedKeyframe?.clipId === row.clipId &&
              selectedKeyframe?.channel === row.channel &&
              (selectedKeyframe?.adjustmentMaskId ?? undefined) ===
                (row.adjustmentMaskId ?? undefined) &&
              selectedKeyframe?.keyframeId === kf.id;

            ctx.save();
            ctx.translate(kx, midY);
            ctx.rotate(Math.PI / 4);
            const r = isSel ? 5 : 4;
            ctx.fillStyle = isSel
              ? '#f59e0b'
              : kf.easing === 'hold'
                ? '#c084fc'
                : row.adjustmentMaskId
                  ? '#f472b6'
                  : '#38bdf8';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.2;
            ctx.fillRect(-r, -r, r * 2, r * 2);
            ctx.strokeRect(-r, -r, r * 2, r * 2);
            ctx.restore();
          }
        }
        continue;
      }

      // Track row background
      const track = row.track;
      ctx.fillStyle =
        track.kind === 'video' ? 'rgba(255,255,255,0.015)' : 'rgba(16, 185, 129, 0.025)';
      ctx.fillRect(0, ry, w, row.height);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(0, ry + row.height - 0.5);
      ctx.lineTo(w, ry + row.height - 0.5);
      ctx.stroke();

      if (track.kind === 'video') {
        const clips = tl.videoClips.filter((c) => c.trackId === track.id);
        for (const clip of clips) {
          const x0 = tickToX(clip.inTick);
          const x1 = tickToX(clip.outTick);
          const cw = Math.max(8, x1 - x0);
          if (x1 < -10 || x0 > w + 10) continue;

          const layer = layerMap.get(clip.layerId);
          const isVideoClip = layer?.mediaKind === 'video';
          const isSel = selectedSet.has(clip.id);
          const padY = 4;
          const ch = row.height - padY * 2;

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x0, ry + padY, cw, ch, 5);
          ctx.fillStyle = isVideoClip
            ? isSel
              ? '#1d4ed8'
              : '#1e3a5f'
            : isSel
              ? '#92400e'
              : '#3b2f1d';
          ctx.fill();

          ctx.strokeStyle = isSel
            ? '#f59e0b'
            : isVideoClip
              ? 'rgba(56, 189, 248, 0.45)'
              : 'rgba(245, 158, 11, 0.35)';
          ctx.lineWidth = isSel ? 1.8 : 1;
          ctx.stroke();

          ctx.clip();

          // Transition wedges (Cross-Dissolve / Dip-to-Black)
          if (clip.transitionIn && clip.transitionIn.durationTicks > 0) {
            const tw = Math.min(
              cw * 0.5,
              (clip.transitionIn.durationTicks / TICKS_PER_SECOND) * zoomPxPerSec
            );
            ctx.fillStyle =
              clip.transitionIn.kind === 'dip-to-black'
                ? 'rgba(0, 0, 0, 0.55)'
                : 'rgba(255, 255, 255, 0.22)';
            ctx.beginPath();
            ctx.moveTo(x0, ry + padY);
            ctx.lineTo(x0 + tw, ry + padY);
            ctx.lineTo(x0, ry + padY + ch);
            ctx.closePath();
            ctx.fill();
          }
          if (clip.transitionOut && clip.transitionOut.durationTicks > 0) {
            const tw = Math.min(
              cw * 0.5,
              (clip.transitionOut.durationTicks / TICKS_PER_SECOND) * zoomPxPerSec
            );
            ctx.fillStyle =
              clip.transitionOut.kind === 'dip-to-black'
                ? 'rgba(0, 0, 0, 0.55)'
                : 'rgba(255, 255, 255, 0.22)';
            ctx.beginPath();
            ctx.moveTo(x0 + cw, ry + padY);
            ctx.lineTo(x0 + cw - tw, ry + padY);
            ctx.lineTo(x0 + cw, ry + padY + ch);
            ctx.closePath();
            ctx.fill();
          }

          // Clip title & badges
          const title = layer?.name ?? 'Clip';
          const speedTag =
            Math.abs(clip.speed - 1) > 0.01 ? ` ${clip.speed.toFixed(1)}×` : '';
          const smTag = clip.stopMotionFps ? ` [${clip.stopMotionFps}fps]` : '';
          const linkTag = clip.linkedAudioClipId ? ' 🔗' : '';

          ctx.fillStyle = '#f4f4f6';
          ctx.font = '600 11px Inter, -apple-system, sans-serif';
          ctx.fillText(`${title}${speedTag}${smTag}${linkTag}`, x0 + 8, ry + padY + 15);

          // Tiny keyframe indicator dots along bottom of clip pill (including adjustment masks)
          const kfTicks = new Set<number>();
          for (const list of Object.values(clip.keyframes)) {
            if (!list) continue;
            for (const kf of list) kfTicks.add(kf.tick);
          }
          if (clip.adjustmentMaskKeyframes) {
            for (const chMap of Object.values(clip.adjustmentMaskKeyframes)) {
              for (const list of Object.values(chMap)) {
                if (!list) continue;
                for (const kf of list) kfTicks.add(kf.tick);
              }
            }
          }
          if (kfTicks.size > 0) {
            ctx.fillStyle = '#38bdf8';
            for (const kt of kfTicks) {
              const kx = tickToX(kt);
              ctx.beginPath();
              ctx.arc(kx, ry + padY + ch - 6, 2.5, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          // Trim edge grab bars
          ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
          ctx.fillRect(x0 + 1, ry + padY + 6, 3, ch - 12);
          ctx.fillRect(x0 + cw - 4, ry + padY + 6, 3, ch - 12);

          ctx.restore();
        }
      } else {
        // Audio track clips with Canvas waveforms, Fade In/Out ramps & interactive Volume rubberband!
        const clips = tl.audioClips.filter((c) => c.trackId === track.id);
        for (const clip of clips) {
          const x0 = tickToX(clip.inTick);
          const x1 = tickToX(clip.outTick);
          const cw = Math.max(8, x1 - x0);
          if (x1 < -10 || x0 > w + 10) continue;

          const isSel = selectedSet.has(clip.id);
          const padY = AUDIO_CLIP_PAD_Y;
          const ch = row.height - padY * 2;
          const assetMeta = doc.assets[clip.assetId];
          const runtime = assets.get(clip.assetId);
          const peaks = runtime?.waveformPeaks ?? assetMeta?.waveformPeaks;

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x0, ry + padY, cw, ch, 5);
          ctx.fillStyle = isSel ? '#065f46' : '#0f342c';
          ctx.fill();
          ctx.strokeStyle = isSel ? '#34d399' : 'rgba(52, 211, 153, 0.42)';
          ctx.lineWidth = isSel ? 1.8 : 1;
          ctx.stroke();
          ctx.clip();

          // Draw Waveform Peaks
          if (peaks && peaks.length > 0) {
            const midY = ry + padY + ch * 0.56;
            const maxAmp = ch * 0.4;
            const mediaDur = Math.max(
              60,
              assetMeta?.durationTicks ?? runtime?.durationTicks ?? clip.outTick - clip.inTick
            );
            const bars = Math.max(4, Math.min(260, Math.floor(cw / 2.5)));
            ctx.fillStyle = 'rgba(52, 211, 153, 0.55)';
            for (let i = 0; i < bars; i++) {
              const frac = i / bars;
              const t = clip.inTick + frac * (clip.outTick - clip.inTick);
              const absSpeed = Math.abs(clip.speed || 1);
              const srcTick =
                clip.speed >= 0
                  ? clip.sourceInTick + (t - clip.inTick) * absSpeed
                  : clip.sourceInTick + (clip.outTick - t) * absSpeed;
              const pIdx = Math.max(
                0,
                Math.min(peaks.length - 1, Math.floor((srcTick / mediaDur) * peaks.length))
              );
              const amp = Math.max(1.5, peaks[pIdx] * maxAmp * Math.min(1.4, clip.gain));
              const bx = x0 + frac * cw;
              ctx.fillRect(bx, midY - amp, 1.8, amp * 2);
            }
          }

          // Fade In / Fade Out visual ramps + corner handles
          const fadeInPx = Math.min(
            cw * 0.48,
            (clip.fadeInTicks / TICKS_PER_SECOND) * zoomPxPerSec
          );
          const fadeOutPx = Math.min(
            cw * 0.48,
            (clip.fadeOutTicks / TICKS_PER_SECOND) * zoomPxPerSec
          );
          if (fadeInPx > 2) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
            ctx.beginPath();
            ctx.moveTo(x0, ry + padY);
            ctx.lineTo(x0 + fadeInPx, ry + padY);
            ctx.lineTo(x0, ry + padY + ch);
            ctx.closePath();
            ctx.fill();
          }
          if (fadeOutPx > 2) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
            ctx.beginPath();
            ctx.moveTo(x0 + cw, ry + padY);
            ctx.lineTo(x0 + cw - fadeOutPx, ry + padY);
            ctx.lineTo(x0 + cw, ry + padY + ch);
            ctx.closePath();
            ctx.fill();
          }

          // Interactive Volume rubberband line + draggable keyframe diamonds
          const volY = (g: number) => ry + audioGainToLocalY(g, row.height);
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          const vKfs = clip.keyframes.volume;
          if (vKfs && vKfs.length > 0) {
            const hasNonLinear = vKfs.some((k) => k.easing !== 'linear');
            if (hasNonLinear) {
              const steps = Math.max(8, Math.min(200, Math.ceil(cw / 6)));
              for (let s = 0; s <= steps; s++) {
                const frac = s / steps;
                const t = clip.inTick + frac * (clip.outTick - clip.inTick);
                const g = evaluateChannel(vKfs, t, clip.gain);
                const px = x0 + frac * cw;
                const py = volY(g);
                if (s === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
            } else {
              ctx.moveTo(x0, volY(evaluateChannel(vKfs, clip.inTick, clip.gain)));
              for (const k of vKfs) {
                if (k.tick > clip.inTick && k.tick < clip.outTick) {
                  ctx.lineTo(tickToX(k.tick), volY(k.value));
                }
              }
              ctx.lineTo(x0 + cw, volY(evaluateChannel(vKfs, clip.outTick, clip.gain)));
            }
          } else {
            const ly = volY(clip.gain);
            ctx.moveTo(x0, ly);
            ctx.lineTo(x0 + cw, ly);
          }
          ctx.stroke();

          if (vKfs && vKfs.length > 0) {
            for (const k of vKfs) {
              const kx = tickToX(k.tick);
              if (kx < x0 - 6 || kx > x0 + cw + 6) continue;
              const ky = volY(k.value);
              const isKfSel =
                selectedKeyframe?.clipKind === 'audio' &&
                selectedKeyframe?.clipId === clip.id &&
                selectedKeyframe?.keyframeId === k.id;
              ctx.save();
              ctx.translate(kx, ky);
              ctx.rotate(Math.PI / 4);
              const r = isKfSel ? 4.2 : 3.4;
              ctx.fillStyle = isKfSel ? '#f59e0b' : '#fde047';
              ctx.strokeStyle = '#0f172a';
              ctx.lineWidth = 1.2;
              ctx.fillRect(-r, -r, r * 2, r * 2);
              ctx.strokeRect(-r, -r, r * 2, r * 2);
              ctx.restore();
            }
          }

          // Draggable Fade handles (top corners)
          ctx.fillStyle = '#f8fafc';
          ctx.beginPath();
          ctx.arc(x0 + Math.max(6, fadeInPx), ry + padY + 5, 3.5, 0, Math.PI * 2);
          ctx.arc(x0 + cw - Math.max(6, fadeOutPx), ry + padY + 5, 3.5, 0, Math.PI * 2);
          ctx.fill();

          // Audio label
          ctx.fillStyle = '#ecfdf5';
          ctx.font = '600 10.5px Inter, -apple-system, sans-serif';
          const linkStr = clip.linkedVideoClipId ? ' 🔗' : '';
          ctx.fillText(`${clip.name}${linkStr}`, x0 + 14, ry + padY + 13);

          ctx.restore();
        }
      }
    }

    ctx.restore(); // End clipped tracks region

    // 3. Top Time Ruler
    ctx.fillStyle = '#1b1b20';
    ctx.fillRect(0, 0, w, RULER_HEIGHT);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT - 0.5);
    ctx.lineTo(w, RULER_HEIGHT - 0.5);
    ctx.stroke();

    const majorStepSec = zoomPxPerSec >= 140 ? 1 : zoomPxPerSec >= 65 ? 2 : 5;
    const minorDivs = majorStepSec === 1 ? 5 : 4;
    const startSec = Math.max(0, Math.floor(scrollSec / majorStepSec) * majorStepSec);
    const endSec = Math.ceil(scrollSec + w / zoomPxPerSec) + majorStepSec;

    ctx.fillStyle = '#9ca3af';
    ctx.font = '500 10px ui-monospace, SFMono-Regular, monospace';

    for (let s = startSec; s <= endSec; s += majorStepSec) {
      const mx = Math.round((s - scrollSec) * zoomPxPerSec) + 0.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT - 10);
      ctx.lineTo(mx, RULER_HEIGHT);
      ctx.stroke();
      ctx.fillText(formatTimecode(s * TICKS_PER_SECOND, tl.fps), mx + 4, 13);

      for (let d = 1; d < minorDivs; d++) {
        const subX = Math.round((s + (majorStepSec * d) / minorDivs - scrollSec) * zoomPxPerSec) + 0.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.beginPath();
        ctx.moveTo(subX, RULER_HEIGHT - 5);
        ctx.lineTo(subX, RULER_HEIGHT);
        ctx.stroke();
      }
    }

    // Timeline Markers on Ruler
    for (const marker of tl.markers) {
      const mx = tickToX(marker.tick);
      if (mx < -10 || mx > w + 10) continue;
      ctx.fillStyle = marker.color || '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(mx - 5, 2);
      ctx.lineTo(mx + 5, 2);
      ctx.lineTo(mx + 5, 9);
      ctx.lineTo(mx, 14);
      ctx.lineTo(mx - 5, 9);
      ctx.closePath();
      ctx.fill();
    }

    // 4. Magnetic Snap Guide Line
    if (snapGuideTick !== null) {
      const sx = Math.round(tickToX(snapGuideTick)) + 0.5;
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, RULER_HEIGHT);
      ctx.lineTo(sx, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 5. Playhead Needle & Cap
    const px = tickToX(playheadTick);
    if (px >= -10 && px <= w + 10) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, RULER_HEIGHT - 6);
      ctx.lineTo(px, h);
      ctx.stroke();

      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(px - 6, 4);
      ctx.lineTo(px + 6, 4);
      ctx.lineTo(px + 6, 13);
      ctx.lineTo(px, 21);
      ctx.lineTo(px - 6, 13);
      ctx.closePath();
      ctx.fill();
    }

    // 6. Floating Gain Readout while dragging audio volume rubberband
    if (rubberbandHud) {
      const label = `${Math.round(rubberbandHud.gain * 100)}%`;
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, monospace';
      const tw = ctx.measureText(label).width + 12;
      const th = 19;
      const bx = Math.max(4, Math.min(w - tw - 4, rubberbandHud.x - tw * 0.5));
      const by = Math.max(RULER_HEIGHT + 2, rubberbandHud.y - th - 8);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, th, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fde047';
      ctx.fillText(label, bx + 6, by + 13);
    }

    ctx.restore();
  }, [
    doc,
    tl,
    assets,
    size,
    scrollTop,
    scrollSec,
    zoomPxPerSec,
    playheadTick,
    selectedClipIds,
    selectedKeyframe,
    layout,
    snapGuideTick,
    rubberbandHud,
  ]);

  const hitTestPoint = (x: number, y: number) => {
    if (!tl) return null;
    if (y <= RULER_HEIGHT) {
      for (const m of tl.markers) {
        if (Math.abs(tickToX(m.tick) - x) <= 7 && y <= 16) {
          return { kind: 'marker' as const, marker: m };
        }
      }
      return { kind: 'ruler' as const };
    }

    const contentY = y - RULER_HEIGHT + scrollTop;
    const row = layout.rows.find((r) => contentY >= r.y && contentY < r.y + r.height);
    if (!row || row.kind === 'divider') return null;

    if (row.kind === 'kf-lane') {
      const kfs = getLaneKeyframes(tl, row);
      const ownerTrack = tl.tracks.find((t) => t.id === row.trackId);
      if (kfs) {
        for (const kf of kfs) {
          if (Math.abs(tickToX(kf.tick) - x) <= 8) {
            return {
              kind: 'keyframe' as const,
              clipKind: row.clipKind,
              clipId: row.clipId,
              channel: row.channel,
              adjustmentMaskId: row.adjustmentMaskId,
              keyframeId: kf.id,
              locked: Boolean(ownerTrack?.locked),
              occupiedTicks: new Set(
                kfs.filter((other) => other.id !== kf.id).map((other) => other.tick)
              ),
            };
          }
        }
      }
      return null;
    }

    const track = row.track;
    const clips: Array<VideoClip | AudioClip> =
      track.kind === 'video'
        ? tl.videoClips.filter((c) => c.trackId === track.id)
        : tl.audioClips.filter((c) => c.trackId === track.id);

    for (const clip of clips) {
      const x0 = tickToX(clip.inTick);
      const x1 = tickToX(clip.outTick);
      const cw = Math.max(8, x1 - x0);
      if (x >= x0 - 4 && x <= x1 + 4) {
        const localY = contentY - row.y;
        // Audio fade handles in top corners (clamped to cw * 0.48 matching render pass)
        if (track.kind === 'audio' && !track.locked) {
          const aClip = clip as AudioClip;
          const fadeInPx = Math.min(
            cw * 0.48,
            (aClip.fadeInTicks / TICKS_PER_SECOND) * zoomPxPerSec
          );
          const fadeOutPx = Math.min(
            cw * 0.48,
            (aClip.fadeOutTicks / TICKS_PER_SECOND) * zoomPxPerSec
          );
          const fInX = x0 + Math.max(6, fadeInPx);
          const fOutX = x0 + cw - Math.max(6, fadeOutPx);
          if (localY <= 14 && Math.abs(x - fInX) <= 8) {
            return { kind: 'fade-audio' as const, clipId: aClip.id, edge: 'in' as const };
          }
          if (localY <= 14 && Math.abs(x - fOutX) <= 8) {
            return { kind: 'fade-audio' as const, clipId: aClip.id, edge: 'out' as const };
          }
        }

        if (!track.locked && Math.abs(x - x0) <= 8 && x1 - x0 > 18) {
          return {
            kind: 'trim' as const,
            clipKind: track.kind,
            clipId: clip.id,
            edge: 'in' as const,
          };
        }
        if (!track.locked && Math.abs(x - x1) <= 8 && x1 - x0 > 18) {
          return {
            kind: 'trim' as const,
            clipKind: track.kind,
            clipId: clip.id,
            edge: 'out' as const,
          };
        }

        // Audio interactive volume rubberband nodes & line
        if (track.kind === 'audio' && !track.locked && x >= x0 + 4 && x <= x1 - 4) {
          const aClip = clip as AudioClip;
          const vKfs = aClip.keyframes.volume;
          if (vKfs && vKfs.length > 0) {
            for (const kf of vKfs) {
              const kx = tickToX(kf.tick);
              if (kx < x0 - 2 || kx > x1 + 2) continue;
              const ky = audioGainToLocalY(kf.value, row.height);
              if (Math.hypot(x - kx, localY - ky) <= 7.5) {
                return {
                  kind: 'audio-rubberband-kf' as const,
                  clipId: aClip.id,
                  keyframeId: kf.id,
                  tick: kf.tick,
                  value: kf.value,
                  occupiedTicks: new Set(
                    vKfs.filter((other) => other.id !== kf.id).map((other) => other.tick)
                  ),
                  rowY: row.y,
                  rowHeight: row.height,
                };
              }
            }
          }

          const probeTick = Math.max(
            aClip.inTick,
            Math.min(aClip.outTick, xToTick(x))
          );
          const lineGain = evaluateChannel(vKfs, probeTick, aClip.gain);
          const lineLocalY = audioGainToLocalY(lineGain, row.height);
          if (Math.abs(localY - lineLocalY) <= 5) {
            return {
              kind: 'audio-rubberband-line' as const,
              clipId: aClip.id,
              tick: probeTick,
              lineGain: Math.max(0, Math.min(2, Math.round(lineGain * 100) / 100)),
              rowY: row.y,
              rowHeight: row.height,
            };
          }
        }

        return {
          kind: 'clip' as const,
          clipKind: track.kind,
          clip,
          locked: track.locked,
        };
      }
    }
    return { kind: 'empty-track' as const, track };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    e.currentTarget.setPointerCapture(e.pointerId);

    const hit = hitTestPoint(x, y);
    if (!hit) return;

    if (hit.kind === 'marker') {
      if (e.altKey) {
        removeTimelineMarker(hit.marker.id);
      } else {
        setPlayheadTick(hit.marker.tick);
      }
      return;
    }

    if (hit.kind === 'ruler') {
      dragRef.current = { kind: 'scrub' };
      const raw = xToTick(x);
      const snapped = computeSnapTick(doc, raw, { snapEnabled, thresholdTicks: 75 });
      setSnapGuideTick(snapped.snappedTo);
      setPlayheadTick(snapped.tick);
      return;
    }

    if (hit.kind === 'keyframe') {
      selectClips([hit.clipId]);
      if (e.altKey && !hit.locked) {
        editKeyframe({
          clipKind: hit.clipKind,
          clipId: hit.clipId,
          channel: hit.channel,
          adjustmentMaskId: hit.adjustmentMaskId,
          action: { type: 'remove', keyframeIdOrTick: hit.keyframeId },
        });
        setSelectedKeyframe(null);
        return;
      }
      setSelectedKeyframe({
        clipKind: hit.clipKind,
        clipId: hit.clipId,
        channel: hit.channel,
        adjustmentMaskId: hit.adjustmentMaskId,
        keyframeId: hit.keyframeId,
      });
      if (!hit.locked) {
        dragRef.current = {
          kind: 'drag-kf',
          clipKind: hit.clipKind,
          clipId: hit.clipId,
          channel: hit.channel,
          adjustmentMaskId: hit.adjustmentMaskId,
          keyframeId: hit.keyframeId,
          occupiedTicks: hit.occupiedTicks,
          sessionKey: `dkf:${hit.keyframeId}:${Date.now()}`,
        };
      }
      return;
    }

    if (hit.kind === 'audio-rubberband-kf') {
      selectClips([hit.clipId]);
      if (e.altKey) {
        editKeyframe({
          clipKind: 'audio',
          clipId: hit.clipId,
          channel: 'volume',
          action: { type: 'remove', keyframeIdOrTick: hit.keyframeId },
        });
        setSelectedKeyframe(null);
        return;
      }
      setSelectedKeyframe({
        clipKind: 'audio',
        clipId: hit.clipId,
        channel: 'volume',
        keyframeId: hit.keyframeId,
      });
      setRubberbandHud({ x: tickToX(hit.tick), y, gain: hit.value });
      dragRef.current = {
        kind: 'drag-audio-rubberband',
        clipId: hit.clipId,
        keyframeId: hit.keyframeId,
        fixedTick: hit.tick,
        initialGain: hit.value,
        allowHorizontalMove: true,
        startX: x,
        startY: y,
        unlockedX: false,
        unlockedY: false,
        occupiedTicks: hit.occupiedTicks,
        rowY: hit.rowY,
        rowHeight: hit.rowHeight,
        sessionKey: `arubkf:${hit.keyframeId}:${Date.now()}`,
      };
      return;
    }

    if (hit.kind === 'audio-rubberband-line') {
      selectClips([hit.clipId]);
      const sessionKey = `arub:${hit.clipId}:${hit.tick}:${Date.now()}`;
      // Place initial keyframe at the line's exact evaluated gain so a single click never jolts volume
      setAudioVolumeKeyframe(hit.clipId, hit.tick, hit.lineGain, sessionKey);
      const updatedClip = useEditorStore
        .getState()
        .document.timeline?.audioClips.find((c) => c.id === hit.clipId);
      const createdKf =
        updatedClip?.keyframes.volume?.find((k) => k.tick === hit.tick) ??
        updatedClip?.keyframes.volume?.reduce((best, cur) =>
          Math.abs(cur.tick - hit.tick) < Math.abs(best.tick - hit.tick) ? cur : best
        );
      if (createdKf) {
        setSelectedKeyframe({
          clipKind: 'audio',
          clipId: hit.clipId,
          channel: 'volume',
          keyframeId: createdKf.id,
        });
        setRubberbandHud({ x: tickToX(createdKf.tick), y, gain: createdKf.value });
        dragRef.current = {
          kind: 'drag-audio-rubberband',
          clipId: hit.clipId,
          keyframeId: createdKf.id,
          fixedTick: createdKf.tick,
          initialGain: createdKf.value,
          allowHorizontalMove: false,
          startX: x,
          startY: y,
          unlockedX: false,
          unlockedY: false,
          occupiedTicks: new Set(
            (updatedClip?.keyframes.volume ?? [])
              .filter((other) => other.id !== createdKf.id)
              .map((other) => other.tick)
          ),
          rowY: hit.rowY,
          rowHeight: hit.rowHeight,
          sessionKey,
        };
      }
      return;
    }

    if (hit.kind === 'fade-audio') {
      selectClips([hit.clipId]);
      dragRef.current = {
        kind: 'fade-audio',
        clipId: hit.clipId,
        edge: hit.edge,
        sessionKey: `afade:${hit.clipId}:${hit.edge}:${Date.now()}`,
      };
      return;
    }

    if (hit.kind === 'trim') {
      selectClips([hit.clipId]);
      dragRef.current = {
        kind: 'trim-clip',
        clipKind: hit.clipKind,
        clipId: hit.clipId,
        edge: hit.edge,
        sessionKey: `trim:${hit.clipId}:${hit.edge}:${Date.now()}`,
      };
      return;
    }

    if (hit.kind === 'clip') {
      selectClips([hit.clip.id]);
      if (hit.locked) return;
      if (e.altKey) {
        dragRef.current = {
          kind: 'slip-clip',
          clipKind: hit.clipKind,
          clipId: hit.clip.id,
          startX: x,
          lastAppliedDelta: 0,
          sessionKey: `slip:${hit.clip.id}:${Date.now()}`,
        };
      } else {
        dragRef.current = {
          kind: 'move-clip',
          clipKind: hit.clipKind,
          clipId: hit.clip.id,
          initialInTick: hit.clip.inTick,
          startX: x,
          sessionKey: `mclip:${hit.clip.id}:${Date.now()}`,
        };
      }
      return;
    }

    // Empty track area -> scrub playhead cleanly
    dragRef.current = { kind: 'scrub' };
    setPlayheadTick(xToTick(x));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const drag = dragRef.current;

    if (!drag) {
      const hit = hitTestPoint(x, y);
      if (hit?.kind === 'trim' || hit?.kind === 'fade-audio') setHoverCursor('ew-resize');
      else if (hit?.kind === 'audio-rubberband-kf' || hit?.kind === 'audio-rubberband-line') {
        setHoverCursor('ns-resize');
      } else if (
        (hit?.kind === 'clip' && !hit.locked) ||
        (hit?.kind === 'keyframe' && !hit.locked)
      ) {
        setHoverCursor('grab');
      } else if (hit?.kind === 'ruler') setHoverCursor('col-resize');
      else setHoverCursor('default');
      return;
    }

    const rawTick = xToTick(x);
    const snapWindowTicks = Math.max(20, Math.round((8 / Math.max(10, zoomPxPerSec)) * TICKS_PER_SECOND));

    if (drag.kind === 'scrub') {
      const snapped = computeSnapTick(doc, rawTick, {
        snapEnabled,
        thresholdTicks: snapWindowTicks,
      });
      setSnapGuideTick(snapped.snappedTo);
      setPlayheadTick(snapped.tick);
      return;
    }

    if (drag.kind === 'trim-clip') {
      const snapped = computeSnapTick(doc, rawTick, {
        playheadTick,
        excludeClipIds: new Set([drag.clipId]),
        snapEnabled,
        thresholdTicks: snapWindowTicks,
      });
      setSnapGuideTick(snapped.snappedTo);
      trimTimelineClip(drag.clipKind, drag.clipId, drag.edge, snapped.tick, drag.sessionKey);
      return;
    }

    if (drag.kind === 'move-clip') {
      const deltaTicks = Math.round(((x - drag.startX) / Math.max(10, zoomPxPerSec)) * TICKS_PER_SECOND);
      const desiredIn = Math.max(0, drag.initialInTick + deltaTicks);
      const snapped = computeSnapTick(doc, desiredIn, {
        playheadTick,
        excludeClipIds: new Set([drag.clipId]),
        snapEnabled,
        thresholdTicks: snapWindowTicks,
      });
      setSnapGuideTick(snapped.snappedTo);

      // Check vertical track reassignment (same kind only)
      const contentY = y - RULER_HEIGHT + scrollTop;
      const hoveredRow = layout.rows.find(
        (r) => r.kind === 'track' && r.track.kind === drag.clipKind && contentY >= r.y && contentY < r.y + r.height
      );
      const targetTrackId =
        hoveredRow && hoveredRow.kind === 'track' ? hoveredRow.track.id : undefined;

      moveTimelineClip(drag.clipKind, drag.clipId, snapped.tick, targetTrackId, drag.sessionKey);
      return;
    }

    if (drag.kind === 'slip-clip') {
      const totalDelta = Math.round(((x - drag.startX) / Math.max(10, zoomPxPerSec)) * TICKS_PER_SECOND);
      const stepDelta = totalDelta - drag.lastAppliedDelta;
      if (stepDelta !== 0) {
        drag.lastAppliedDelta = totalDelta;
        slipTimelineClip(drag.clipKind, drag.clipId, stepDelta, drag.sessionKey);
      }
      return;
    }

    if (drag.kind === 'fade-audio') {
      const clip = tl.audioClips.find((c) => c.id === drag.clipId);
      if (!clip) return;
      const maxFade = Math.max(0, clip.outTick - clip.inTick);
      const fadeTicks =
        drag.edge === 'in'
          ? Math.max(0, Math.min(maxFade, rawTick - clip.inTick))
          : Math.max(0, Math.min(maxFade, clip.outTick - rawTick));
      updateAudioClip(
        clip.id,
        (c) =>
          drag.edge === 'in' ? { ...c, fadeInTicks: fadeTicks } : { ...c, fadeOutTicks: fadeTicks },
        'Drag Audio Fade',
        drag.sessionKey
      );
      return;
    }

    if (drag.kind === 'drag-audio-rubberband') {
      const clip = tl.audioClips.find((c) => c.id === drag.clipId);
      if (!clip) return;
      const contentY = y - RULER_HEIGHT + scrollTop;
      if (!drag.unlockedY && Math.abs(y - drag.startY) >= 2) {
        drag.unlockedY = true;
      }
      const nextGain = drag.unlockedY
        ? localYToAudioGain(contentY - drag.rowY, drag.rowHeight)
        : drag.initialGain;

      let nextTick = drag.fixedTick;
      if (drag.allowHorizontalMove) {
        if (!drag.unlockedX && Math.abs(x - drag.startX) >= 5) {
          drag.unlockedX = true;
        }
        if (drag.unlockedX) {
          const snapped = computeSnapTick(doc, rawTick, {
            playheadTick,
            snapEnabled,
            thresholdTicks: snapWindowTicks,
          });
          setSnapGuideTick(snapped.snappedTo);
          nextTick = resolveNonCollidingKeyframeTick(
            snapped.tick,
            drag.occupiedTicks,
            clip.inTick,
            clip.outTick
          );
        }
      }

      if (!drag.unlockedX && !drag.unlockedY) return;

      setRubberbandHud({ x: tickToX(nextTick), y, gain: nextGain });
      editKeyframe({
        clipKind: 'audio',
        clipId: drag.clipId,
        channel: 'volume',
        action: {
          type: 'move',
          keyframeId: drag.keyframeId,
          nextTick,
          nextValue: nextGain,
        },
        coalesceKey: drag.sessionKey,
      });
      return;
    }

    if (drag.kind === 'drag-kf') {
      const snapped = computeSnapTick(doc, rawTick, {
        playheadTick,
        snapEnabled,
        thresholdTicks: snapWindowTicks,
      });
      setSnapGuideTick(snapped.snappedTo);
      const safeTick = resolveNonCollidingKeyframeTick(snapped.tick, drag.occupiedTicks, 0);
      editKeyframe({
        clipKind: drag.clipKind,
        clipId: drag.clipId,
        channel: drag.channel,
        adjustmentMaskId: drag.adjustmentMaskId,
        action: { type: 'move', keyframeId: drag.keyframeId, nextTick: safeTick },
        coalesceKey: drag.sessionKey,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    setSnapGuideTick(null);
    setRubberbandHud(null);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.004);
      setTimelineZoom(zoomPxPerSec * factor);
      return;
    }
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      const dx = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
      setTimelineScroll(Math.max(0, scrollSec + dx / Math.max(10, zoomPxPerSec)));
    } else {
      const maxScrollY = Math.max(0, layout.totalHeight - (size.height - RULER_HEIGHT));
      onScrollTopChange(Math.max(0, Math.min(maxScrollY, scrollTop + e.deltaY)));
    }
  };

  return (
    <div ref={containerRef} className="timeline-canvas-viewport">
      <canvas
        ref={canvasRef}
        className="timeline-canvas-el"
        style={{ cursor: hoverCursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
      />
    </div>
  );
};
