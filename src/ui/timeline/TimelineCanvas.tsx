import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TICKS_PER_SECOND,
  type AudioClip,
  type FragmentLayer,
  type Keyframe,
  type MaskAnimatableChannel,
  type TimelineDocument,
  type TimelineFps,
  type TimelineTrack,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import { evaluateAudioClipGainAtTick } from '@core/timeline/evaluator';
import {
  evaluateAudioFadeCurve,
  evaluateChannel,
  formatGainDb,
} from '@core/timeline/keyframes';
import {
  MAX_SEQUENCE_DURATION_SECONDS,
  MIN_SEQUENCE_DURATION_SECONDS,
  formatTimecode,
  ticksPerFrame,
} from '@core/timeline/timebase';
import {
  computeDefaultLayerClipDurationTicks,
  computeSnapTick,
} from '@core/timeline/trackOps';
import {
  MAX_TIMELINE_ZOOM,
  MIN_TIMELINE_ZOOM,
  useEditorStore,
} from '@ui/store/useEditorStore';

export const LAYER_DRAG_MIME = 'application/x-ravenscrap-layer-id';
export const RULER_HEIGHT = 28;
export const VIDEO_TRACK_HEIGHT = 46;
export const AUDIO_TRACK_HEIGHT = 44;
export const KF_SUBLANE_HEIGHT = 22;
export const TRACK_DIVIDER_HEIGHT = 8;

const AUDIO_CLIP_PAD_Y = 4;
const MIN_RULER_LABEL_SPACING_PX = 76;

/**
 * Computes clean tick-aligned major & minor ruler intervals so timecode labels never overlap
 * at any zoom level from 4-hour overviews (0.05 px/s) to individual frames (1200 px/s).
 */
export function computeTimelineRulerSteps(
  zoomPxPerSec: number,
  fps: TimelineFps
): { majorStepTicks: number; minorDivs: number } {
  const safeZoom = Math.max(MIN_TIMELINE_ZOOM, zoomPxPerSec);
  const tpf = ticksPerFrame(fps);

  const candidates: Array<{ ticks: number; minor: number }> = [
    { ticks: tpf, minor: 1 },
    { ticks: tpf * 2, minor: 2 },
    { ticks: tpf * 5, minor: 5 },
  ];
  if (tpf * 10 < TICKS_PER_SECOND) {
    candidates.push({ ticks: tpf * 10, minor: 5 });
  }
  const halfSecFrames = Math.round(fps / 2);
  const halfSecTicks = halfSecFrames * tpf;
  if (halfSecTicks > tpf * 5 && halfSecTicks < TICKS_PER_SECOND) {
    candidates.push({ ticks: halfSecTicks, minor: 5 });
  }

  const secondSteps: Array<{ sec: number; minor: number }> = [
    { sec: 1, minor: 5 },
    { sec: 2, minor: 4 },
    { sec: 5, minor: 5 },
    { sec: 10, minor: 5 },
    { sec: 15, minor: 3 },
    { sec: 30, minor: 6 },
    { sec: 60, minor: 6 },
    { sec: 120, minor: 4 },
    { sec: 300, minor: 5 },
    { sec: 600, minor: 6 },
    { sec: 900, minor: 3 },
    { sec: 1800, minor: 6 },
    { sec: 3600, minor: 6 },
    { sec: 7200, minor: 4 },
  ];

  for (const s of secondSteps) {
    candidates.push({ ticks: s.sec * TICKS_PER_SECOND, minor: s.minor });
  }

  for (const cand of candidates) {
    const pxSpacing = (cand.ticks / TICKS_PER_SECOND) * safeZoom;
    if (pxSpacing >= MIN_RULER_LABEL_SPACING_PX) {
      return { majorStepTicks: cand.ticks, minorDivs: cand.minor };
    }
  }

  const last = candidates[candidates.length - 1];
  return { majorStepTicks: last.ticks, minorDivs: last.minor };
}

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
  layers?: readonly FragmentLayer[],
  trackHeights?: { video?: number; audio?: number }
): { rows: TimelineRowItem[]; totalHeight: number } {
  const videoH = Math.max(24, Math.round(trackHeights?.video ?? VIDEO_TRACK_HEIGHT));
  const audioH = Math.max(24, Math.round(trackHeights?.audio ?? AUDIO_TRACK_HEIGHT));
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
    rows.push({ kind: 'track', track, y, height: videoH });
    y += videoH;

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
    rows.push({ kind: 'track', track, y, height: audioH });
    y += audioH;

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
      kind: 'drag-seq-end';
      sessionKey: string;
    }
  | {
      kind: 'move-clip';
      clipKind: 'video' | 'audio';
      clipId: string;
      initialInTick: number;
      startTick: number;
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
  const canvasStageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hScrollTrackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragAction | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{
    initialDist: number;
    initialMidX: number;
    initialMidY: number;
    initialZoom: number;
    initialScrollSec: number;
    initialScrollTop: number;
  } | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastAutoScrollMsRef = useRef<number>(0);

  const [size, setSize] = useState({ width: 800, height: 220 });
  const [snapGuideTick, setSnapGuideTick] = useState<number | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [rubberbandHud, setRubberbandHud] = useState<{
    x: number;
    y: number;
    gain: number;
    tick: number;
  } | null>(null);
  const [layerDropPreview, setLayerDropPreview] = useState<{
    trackId: string | null;
    rowY: number;
    rowHeight: number;
    inTick: number;
    durationTicks: number;
    label: string;
  } | null>(null);

  const doc = useEditorStore((s) => s.document);
  const assets = useEditorStore((s) => s.assets);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const zoomPxPerSec = useEditorStore((s) => s.timelineZoomPxPerSec);
  const scrollSec = useEditorStore((s) => s.timelineScrollSec);
  const videoTrackHeight = useEditorStore((s) => s.timelineVideoTrackHeight);
  const audioTrackHeight = useEditorStore((s) => s.timelineAudioTrackHeight);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const selectedKeyframe = useEditorStore((s) => s.selectedKeyframe);
  const expandedTrackIds = useEditorStore((s) => s.expandedTrackIds);
  const draggingLayerId = useEditorStore((s) => s.draggingLayerId);

  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const setTimelineScroll = useEditorStore((s) => s.setTimelineScroll);
  const setTimelineZoomAndScroll = useEditorStore((s) => s.setTimelineZoomAndScroll);
  const setTimelineViewportWidth = useEditorStore((s) => s.setTimelineViewportWidth);
  const selectClips = useEditorStore((s) => s.selectClips);
  const setSelectedKeyframe = useEditorStore((s) => s.setSelectedKeyframe);
  const setDraggingLayerId = useEditorStore((s) => s.setDraggingLayerId);
  const moveTimelineClip = useEditorStore((s) => s.moveTimelineClip);
  const trimTimelineClip = useEditorStore((s) => s.trimTimelineClip);
  const slipTimelineClip = useEditorStore((s) => s.slipTimelineClip);
  const updateAudioClip = useEditorStore((s) => s.updateAudioClip);
  const updateSequenceSettings = useEditorStore((s) => s.updateSequenceSettings);
  const setAudioVolumeKeyframe = useEditorStore((s) => s.setAudioVolumeKeyframe);
  const editKeyframe = useEditorStore((s) => s.editKeyframe);
  const removeTimelineMarker = useEditorStore((s) => s.removeTimelineMarker);
  const placeLayerOnTimeline = useEditorStore((s) => s.placeLayerOnTimeline);

  const tl = doc.timeline;
  const safeZoom = Math.max(MIN_TIMELINE_ZOOM, zoomPxPerSec);

  const layout = useMemo(
    () =>
      tl
        ? buildTimelineRowLayout(tl, expandedTrackIds, doc.layers, {
            video: videoTrackHeight,
            audio: audioTrackHeight,
          })
        : { rows: [], totalHeight: 160 },
    [tl, expandedTrackIds, doc.layers, videoTrackHeight, audioTrackHeight]
  );

  useEffect(() => {
    const el = canvasStageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          setSize({ width, height });
          setTimelineViewportWidth(width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [setTimelineViewportWidth]);

  // Exact inverse coordinate transforms across ALL zoom levels [0.05 .. 1200] px/s
  const tickToX = useCallback(
    (tick: number, overrideScrollSec = scrollSec, overrideZoom = safeZoom): number =>
      (tick / TICKS_PER_SECOND - overrideScrollSec) * overrideZoom,
    [scrollSec, safeZoom]
  );

  const xToTick = useCallback(
    (x: number, overrideScrollSec = scrollSec, overrideZoom = safeZoom): number =>
      Math.max(
        0,
        Math.round((x / Math.max(MIN_TIMELINE_ZOOM, overrideZoom) + overrideScrollSec) * TICKS_PER_SECOND)
      ),
    [scrollSec, safeZoom]
  );

  // Native non-passive wheel listener for smooth Premiere Alt/Cmd+Wheel cursor-anchored zoom
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const scrollTopRef = useRef(scrollTop);
  scrollTopRef.current = scrollTop;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const onScrollTopChangeRef = useRef(onScrollTopChange);
  onScrollTopChangeRef.current = onScrollTopChange;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onNativeWheel = (e: WheelEvent) => {
      const store = useEditorStore.getState();
      // Shift + Alt + Wheel => vertical track height zoom (Premiere Pro style)
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const deltaPx = e.deltaY < 0 ? 10 : -10;
        store.adjustTimelineTrackHeight('all', deltaPx);
        return;
      }
      // Alt/Option + Wheel (Premiere Pro) OR Ctrl/Cmd + Wheel (pinch/trackpad zoom) => cursor-anchored horizontal zoom
      if (e.altKey || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const cursorX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const factor = Math.exp(-e.deltaY * 0.004);
        store.zoomTimelineByFactor(factor, cursorX);
        return;
      }
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
        e.preventDefault();
        const dx = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
        const z = Math.max(MIN_TIMELINE_ZOOM, store.timelineZoomPxPerSec);
        store.setTimelineScroll(Math.max(0, store.timelineScrollSec + dx / z));
      } else {
        const curLayout = layoutRef.current;
        const curSize = sizeRef.current;
        const maxScrollY = Math.max(0, curLayout.totalHeight - (curSize.height - RULER_HEIGHT));
        if (maxScrollY > 0) {
          e.preventDefault();
          onScrollTopChangeRef.current(
            Math.max(0, Math.min(maxScrollY, scrollTopRef.current + e.deltaY))
          );
        }
      }
    };

    canvas.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onNativeWheel);
  }, []);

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
    const { majorStepTicks, minorDivs } = computeTimelineRulerSteps(safeZoom, tl.fps);
    const startTick = Math.max(
      0,
      Math.floor((scrollSec * TICKS_PER_SECOND) / majorStepTicks) * majorStepTicks
    );
    const endTick =
      Math.ceil(((scrollSec + w / safeZoom) * TICKS_PER_SECOND) / majorStepTicks) *
        majorStepTicks +
      majorStepTicks;

    // 2. Scrollable Track Lanes (clipped below ruler)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_HEIGHT, w, Math.max(0, h - RULER_HEIGHT));
    ctx.clip();

    // Sequence end shading + boundary line
    const seqEndX = tickToX(tl.durationTicks);
    if (seqEndX < w) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
      ctx.fillRect(
        Math.max(0, seqEndX),
        RULER_HEIGHT,
        w - Math.max(0, seqEndX),
        h - RULER_HEIGHT
      );
    }

    // Adaptive vertical gridlines matching ruler intervals
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    for (let t = startTick; t <= endTick; t += majorStepTicks) {
      const gx = Math.round(tickToX(t)) + 0.5;
      if (gx < -2 || gx > w + 2) continue;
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
          if (kfs.length >= 2) {
            ctx.strokeStyle = row.adjustmentMaskId
              ? 'rgba(244, 114, 182, 0.4)'
              : row.clipKind === 'audio'
                ? 'rgba(253, 224, 71, 0.4)'
                : 'rgba(56, 189, 248, 0.35)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(Math.max(-20, tickToX(kfs[0].tick)), midY);
            ctx.lineTo(Math.min(w + 20, tickToX(kfs[kfs.length - 1].tick)), midY);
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
                  : row.clipKind === 'audio'
                    ? '#fde047'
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
              (clip.transitionIn.durationTicks / TICKS_PER_SECOND) * safeZoom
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
              (clip.transitionOut.durationTicks / TICKS_PER_SECOND) * safeZoom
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

          // Clip title & badges (pinned cleanly inside visible left viewport edge when zoomed in)
          const title = layer?.name ?? 'Clip';
          const speedTag =
            Math.abs(clip.speed - 1) > 0.01 ? ` ${clip.speed.toFixed(1)}×` : '';
          const smTag = clip.stopMotionFps ? ` [${clip.stopMotionFps}fps]` : '';
          const linkTag = clip.linkedAudioClipId ? ' 🔗' : '';

          const labelX = Math.max(x0 + 8, Math.min(x0 + cw - 40, 8));
          ctx.fillStyle = '#f4f4f6';
          ctx.font = '600 11px Inter, -apple-system, sans-serif';
          ctx.fillText(`${title}${speedTag}${smTag}${linkTag}`, labelX, ry + padY + 15);

          // Tiny keyframe indicator dots along bottom of clip pill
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
              if (kx < -6 || kx > w + 6) continue;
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
        // Audio track clips: viewport-clipped gain-modulated waveform, curved fades & interactive rubberband
        const clips = tl.audioClips.filter((c) => c.trackId === track.id);
        for (const clip of clips) {
          const x0 = tickToX(clip.inTick);
          const x1 = tickToX(clip.outTick);
          const cw = Math.max(8, x1 - x0);
          if (x1 < -10 || x0 > w + 10) continue;

          const visX0 = Math.max(x0, 0);
          const visX1 = Math.min(x0 + cw, w);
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

          const volY = (g: number) => ry + audioGainToLocalY(g, row.height);

          // 0 dB (100% unity) reference line when audio track is tall enough
          if (row.height >= 58) {
            const unityY = Math.round(volY(1.0)) + 0.5;
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(visX0, unityY);
            ctx.lineTo(visX1, unityY);
            ctx.stroke();
            ctx.restore();
          }

          // Viewport-clipped Waveform Peaks (subtle raw ghost + effective gain-modulated waveform)
          if (peaks && peaks.length > 0 && visX1 > visX0) {
            const midY = ry + padY + ch * 0.56;
            const maxAmp = ch * 0.4;
            const mediaDur = Math.max(
              60,
              assetMeta?.durationTicks ?? runtime?.durationTicks ?? clip.outTick - clip.inTick
            );
            const absSpeed = Math.abs(clip.speed || 1);
            const barStep = 2.5;

            for (let bx = visX0; bx <= visX1; bx += barStep) {
              const frac = Math.max(0, Math.min(1, (bx - x0) / cw));
              const t = clip.inTick + frac * (clip.outTick - clip.inTick);
              const srcTick =
                clip.speed >= 0
                  ? clip.sourceInTick + (t - clip.inTick) * absSpeed
                  : clip.sourceInTick + (clip.outTick - t) * absSpeed;
              const pIdx = Math.max(
                0,
                Math.min(peaks.length - 1, Math.floor((srcTick / mediaDur) * peaks.length))
              );
              const rawPeak = peaks[pIdx];
              const ghostAmp = Math.max(1.2, rawPeak * maxAmp);
              const effGain = evaluateAudioClipGainAtTick(
                clip,
                Math.min(clip.outTick - 0.1, t)
              );
              const effAmp = Math.max(0.6, rawPeak * maxAmp * Math.min(1.45, effGain));

              ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
              ctx.fillRect(bx, midY - ghostAmp, 1.8, ghostAmp * 2);

              if (effGain > 0.005) {
                ctx.fillStyle = 'rgba(52, 211, 153, 0.62)';
                ctx.fillRect(bx, midY - effAmp, 1.8, effAmp * 2);
              }
            }
          }

          // True Curved Fade In / Fade Out shaded envelopes + curve outline
          const clipDurTicks = Math.max(1, clip.outTick - clip.inTick);
          const fadeInPx = Math.min(
            cw,
            (Math.min(clipDurTicks, clip.fadeInTicks) / TICKS_PER_SECOND) * safeZoom
          );
          const fadeOutPx = Math.min(
            cw,
            (Math.min(clipDurTicks, clip.fadeOutTicks) / TICKS_PER_SECOND) * safeZoom
          );
          const fadeInCurve = clip.fadeInCurve ?? 'linear';
          const fadeOutCurve = clip.fadeOutCurve ?? 'linear';

          if (fadeInPx > 2 && x0 + fadeInPx > 0 && x0 < w) {
            const segs = Math.max(8, Math.min(48, Math.ceil(fadeInPx / 4)));
            ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
            ctx.beginPath();
            ctx.moveTo(x0, ry + padY);
            ctx.lineTo(x0, ry + padY + ch);
            for (let s = 0; s <= segs; s++) {
              const p = s / segs;
              const mult = evaluateAudioFadeCurve(p, 'in', fadeInCurve);
              ctx.lineTo(x0 + p * fadeInPx, ry + padY + ch * (1 - mult));
            }
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            for (let s = 0; s <= segs; s++) {
              const p = s / segs;
              const mult = evaluateAudioFadeCurve(p, 'in', fadeInCurve);
              const fx = x0 + p * fadeInPx;
              const fy = ry + padY + ch * (1 - mult);
              if (s === 0) ctx.moveTo(fx, fy);
              else ctx.lineTo(fx, fy);
            }
            ctx.stroke();
          }

          if (fadeOutPx > 2 && x0 + cw > 0 && x0 + cw - fadeOutPx < w) {
            const segs = Math.max(8, Math.min(48, Math.ceil(fadeOutPx / 4)));
            const fadeStartX = x0 + cw - fadeOutPx;
            ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
            ctx.beginPath();
            ctx.moveTo(fadeStartX, ry + padY);
            ctx.lineTo(x0 + cw, ry + padY);
            ctx.lineTo(x0 + cw, ry + padY + ch);
            for (let s = segs; s >= 0; s--) {
              const p = s / segs;
              const mult = evaluateAudioFadeCurve(p, 'out', fadeOutCurve);
              ctx.lineTo(fadeStartX + p * fadeOutPx, ry + padY + ch * (1 - mult));
            }
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            for (let s = 0; s <= segs; s++) {
              const p = s / segs;
              const mult = evaluateAudioFadeCurve(p, 'out', fadeOutCurve);
              const fx = fadeStartX + p * fadeOutPx;
              const fy = ry + padY + ch * (1 - mult);
              if (s === 0) ctx.moveTo(fx, fy);
              else ctx.lineTo(fx, fy);
            }
            ctx.stroke();
          }

          // Interactive Volume rubberband curve (viewport-clipped for razor-sharp long clips)
          const vKfs = clip.keyframes.volume;
          const visStartTick = Math.max(clip.inTick, xToTick(visX0));
          const visEndTick = Math.min(clip.outTick, xToTick(visX1));

          // Subtle dashed effective-output overlay when clip fades modify volume
          if ((clip.fadeInTicks > 0 || clip.fadeOutTicks > 0) && visX1 > visX0) {
            const effSteps = Math.max(12, Math.min(240, Math.ceil((visX1 - visX0) / 4)));
            ctx.save();
            ctx.strokeStyle = 'rgba(110, 231, 183, 0.72)';
            ctx.lineWidth = 1.15;
            ctx.setLineDash([3, 2]);
            ctx.beginPath();
            for (let s = 0; s <= effSteps; s++) {
              const frac = s / effSteps;
              const px = visX0 + frac * (visX1 - visX0);
              const t = Math.min(
                clip.outTick - 0.05,
                Math.max(clip.inTick, visStartTick + frac * (visEndTick - visStartTick))
              );
              const py = volY(evaluateAudioClipGainAtTick(clip, t));
              if (s === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.stroke();
            ctx.restore();
          }

          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          if (vKfs && vKfs.length > 0 && visX1 > visX0) {
            const hasNonLinear = vKfs.some((k) => k.easing !== 'linear');
            if (hasNonLinear) {
              // Sample densely across visible range plus exact keyframe boundaries so hold steps stay vertical
              const sampleTicks = new Set<number>([visStartTick, visEndTick]);
              const steps = Math.max(12, Math.min(260, Math.ceil((visX1 - visX0) / 4)));
              for (let s = 0; s <= steps; s++) {
                sampleTicks.add(visStartTick + ((visEndTick - visStartTick) * s) / steps);
              }
              for (const k of vKfs) {
                if (k.tick >= visStartTick && k.tick <= visEndTick) {
                  if (k.tick > visStartTick) sampleTicks.add(k.tick - 0.01);
                  sampleTicks.add(k.tick);
                }
              }
              const ordered = Array.from(sampleTicks).sort((a, b) => a - b);
              for (let i = 0; i < ordered.length; i++) {
                const t = ordered[i];
                const px = tickToX(t);
                const py = volY(evaluateChannel(vKfs, t, clip.gain));
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
            } else {
              ctx.moveTo(visX0, volY(evaluateChannel(vKfs, visStartTick, clip.gain)));
              for (const k of vKfs) {
                if (k.tick > visStartTick && k.tick < visEndTick) {
                  ctx.lineTo(tickToX(k.tick), volY(k.value));
                }
              }
              ctx.lineTo(visX1, volY(evaluateChannel(vKfs, visEndTick, clip.gain)));
            }
          } else {
            const ly = volY(clip.gain);
            ctx.moveTo(visX0, ly);
            ctx.lineTo(visX1, ly);
          }
          ctx.stroke();

          if (vKfs && vKfs.length > 0) {
            for (const k of vKfs) {
              const kx = tickToX(k.tick);
              if (kx < Math.max(x0 - 6, -8) || kx > Math.min(x0 + cw + 6, w + 8)) continue;
              const ky = volY(k.value);
              const isKfSel =
                selectedKeyframe?.clipKind === 'audio' &&
                selectedKeyframe?.clipId === clip.id &&
                selectedKeyframe?.keyframeId === k.id;
              ctx.save();
              ctx.translate(kx, ky);
              ctx.rotate(Math.PI / 4);
              const r = isKfSel ? 4.5 : 3.5;
              ctx.fillStyle = isKfSel
                ? '#f59e0b'
                : k.easing === 'hold'
                  ? '#c084fc'
                  : k.easing === 'cubic-bezier'
                    ? '#38bdf8'
                    : '#fde047';
              ctx.strokeStyle = '#0f172a';
              ctx.lineWidth = 1.2;
              ctx.fillRect(-r, -r, r * 2, r * 2);
              ctx.strokeRect(-r, -r, r * 2, r * 2);
              ctx.restore();
            }
          }

          // Draggable Fade handles (top corners, clamped inside visible clip bounds)
          const fadeInHandleX = x0 + Math.max(6, Math.min(cw * 0.48, fadeInPx));
          const fadeOutHandleX = x0 + cw - Math.max(6, Math.min(cw * 0.48, fadeOutPx));
          ctx.fillStyle = '#f8fafc';
          ctx.beginPath();
          ctx.arc(fadeInHandleX, ry + padY + 5, 3.5, 0, Math.PI * 2);
          ctx.arc(fadeOutHandleX, ry + padY + 5, 3.5, 0, Math.PI * 2);
          ctx.fill();

          // Audio label (stays visible when zoomed into long clip)
          const labelX = Math.max(x0 + 14, Math.min(x0 + cw - 40, 12));
          ctx.fillStyle = '#ecfdf5';
          ctx.font = '600 10.5px Inter, -apple-system, sans-serif';
          const linkStr = clip.linkedVideoClipId ? ' 🔗' : '';
          ctx.fillText(`${clip.name}${linkStr}`, labelX, ry + padY + 13);

          ctx.restore();
        }
      }
    }

    // Sequence End vertical boundary line (draggable to extend/trim sequence)
    if (seqEndX >= -4 && seqEndX <= w + 4) {
      const ex = Math.round(seqEndX) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(ex, RULER_HEIGHT);
      ctx.lineTo(ex, h);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // End clipped tracks region

    // 3. Top Time Ruler (adaptive tick-aligned intervals)
    ctx.fillStyle = '#1b1b20';
    ctx.fillRect(0, 0, w, RULER_HEIGHT);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.moveTo(0, RULER_HEIGHT - 0.5);
    ctx.lineTo(w, RULER_HEIGHT - 0.5);
    ctx.stroke();

    ctx.fillStyle = '#9ca3af';
    ctx.font = '500 10px ui-monospace, SFMono-Regular, monospace';

    for (let t = startTick; t <= endTick; t += majorStepTicks) {
      const mx = Math.round(tickToX(t)) + 0.5;
      if (mx >= -80 && mx <= w + 80) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.beginPath();
        ctx.moveTo(mx, RULER_HEIGHT - 10);
        ctx.lineTo(mx, RULER_HEIGHT);
        ctx.stroke();
        ctx.fillText(formatTimecode(t, tl.fps), mx + 4, 13);
      }

      if (minorDivs > 1) {
        for (let d = 1; d < minorDivs; d++) {
          const subT = t + (majorStepTicks * d) / minorDivs;
          const subX = Math.round(tickToX(subT)) + 0.5;
          if (subX < -2 || subX > w + 2) continue;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
          ctx.beginPath();
          ctx.moveTo(subX, RULER_HEIGHT - 5);
          ctx.lineTo(subX, RULER_HEIGHT);
          ctx.stroke();
        }
      }
    }

    // Draggable Sequence End Bracket on Ruler
    if (seqEndX >= -10 && seqEndX <= w + 10) {
      const ex = Math.round(seqEndX);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.roundRect(ex - 4, RULER_HEIGHT - 12, 8, 12, [3, 3, 0, 0]);
      ctx.fill();
      ctx.fillStyle = '#082f49';
      ctx.fillRect(ex - 1, RULER_HEIGHT - 9, 2, 6);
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

    // 3b. Craft Layer Drag-and-Drop Ghost Preview
    if (layerDropPreview) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, RULER_HEIGHT, w, Math.max(0, h - RULER_HEIGHT));
      ctx.clip();

      const rowScreenY = RULER_HEIGHT + layerDropPreview.rowY - scrollTop;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
      ctx.fillRect(0, rowScreenY, w, layerDropPreview.rowHeight);

      const gx0 = tickToX(layerDropPreview.inTick);
      const gx1 = tickToX(layerDropPreview.inTick + layerDropPreview.durationTicks);
      const gw = Math.max(10, gx1 - gx0);
      const gy = rowScreenY + 4;
      const gh = Math.max(14, layerDropPreview.rowHeight - 8);

      ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.roundRect(gx0, gy, gw, gh, 5);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);

      if (gw > 36) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(gx0 + 6, gy, gw - 12, gh);
        ctx.clip();
        ctx.fillStyle = '#e0f2fe';
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        const tc = formatTimecode(layerDropPreview.inTick, tl.fps);
        ctx.fillText(`+ ${layerDropPreview.label} · ${tc}`, gx0 + 7, gy + gh * 0.5 + 4);
        ctx.restore();
      }

      ctx.restore();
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

    // 6. Floating Gain + Timestamp + dB Readout while dragging audio volume rubberband
    if (rubberbandHud) {
      const tc = formatTimecode(rubberbandHud.tick, tl.fps);
      const label = `${tc} · ${Math.round(rubberbandHud.gain * 100)}% (${formatGainDb(
        rubberbandHud.gain
      )})`;
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, monospace';
      const tw = ctx.measureText(label).width + 14;
      const th = 20;
      const bx = Math.max(4, Math.min(w - tw - 4, rubberbandHud.x - tw * 0.5));
      const by = Math.max(RULER_HEIGHT + 2, rubberbandHud.y - th - 10);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, th, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fde047';
      ctx.fillText(label, bx + 7, by + 13.5);
    }

    ctx.restore();
  }, [
    doc,
    tl,
    assets,
    size,
    scrollTop,
    scrollSec,
    safeZoom,
    playheadTick,
    selectedClipIds,
    selectedKeyframe,
    layout,
    snapGuideTick,
    rubberbandHud,
    layerDropPreview,
    tickToX,
    xToTick,
  ]);

  const stopEdgeAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  useEffect(() => () => stopEdgeAutoScroll(), [stopEdgeAutoScroll]);

  const applyActiveDragAt = useCallback(
    (x: number, y: number) => {
      const drag = dragRef.current;
      if (!drag) return;
      const store = useEditorStore.getState();
      const curDoc = store.document;
      const curTl = curDoc.timeline;
      if (!curTl) return;

      const curZoom = Math.max(MIN_TIMELINE_ZOOM, store.timelineZoomPxPerSec);
      const curScroll = store.timelineScrollSec;
      const curPlayhead = store.playheadTick;
      const curSnap = store.snapEnabled;

      const rawTick = Math.max(
        0,
        Math.round((x / curZoom + curScroll) * TICKS_PER_SECOND)
      );
      const snapWindowTicks = Math.max(
        10,
        Math.round((8 / curZoom) * TICKS_PER_SECOND)
      );

      if (drag.kind === 'scrub') {
        const snapped = computeSnapTick(curDoc, rawTick, {
          snapEnabled: curSnap,
          thresholdTicks: snapWindowTicks,
        });
        setSnapGuideTick(snapped.snappedTo);
        setPlayheadTick(snapped.tick);
        return;
      }

      if (drag.kind === 'drag-seq-end') {
        const minTicks = MIN_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND;
        const maxTicks = MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND;
        const snapped = computeSnapTick(curDoc, rawTick, {
          playheadTick: curPlayhead,
          snapEnabled: curSnap,
          thresholdTicks: snapWindowTicks,
        });
        setSnapGuideTick(snapped.snappedTo);
        const clamped = Math.max(minTicks, Math.min(maxTicks, snapped.tick));
        updateSequenceSettings({ durationTicks: clamped }, drag.sessionKey);
        return;
      }

      if (drag.kind === 'trim-clip') {
        const maxTicks = MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND;
        const snapped = computeSnapTick(curDoc, Math.min(maxTicks, rawTick), {
          playheadTick: curPlayhead,
          excludeClipIds: new Set([drag.clipId]),
          snapEnabled: curSnap,
          thresholdTicks: snapWindowTicks,
        });
        setSnapGuideTick(snapped.snappedTo);
        trimTimelineClip(
          drag.clipKind,
          drag.clipId,
          drag.edge,
          Math.min(maxTicks, snapped.tick),
          drag.sessionKey
        );
        return;
      }

      if (drag.kind === 'move-clip') {
        const deltaTicks = rawTick - drag.startTick;
        const maxIn = MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND;
        const desiredIn = Math.max(0, Math.min(maxIn, drag.initialInTick + deltaTicks));
        const snapped = computeSnapTick(curDoc, desiredIn, {
          playheadTick: curPlayhead,
          excludeClipIds: new Set([drag.clipId]),
          snapEnabled: curSnap,
          thresholdTicks: snapWindowTicks,
        });
        setSnapGuideTick(snapped.snappedTo);

        const contentY = y - RULER_HEIGHT + scrollTopRef.current;
        const hoveredRow = layoutRef.current.rows.find(
          (r) =>
            r.kind === 'track' &&
            r.track.kind === drag.clipKind &&
            contentY >= r.y &&
            contentY < r.y + r.height
        );
        const targetTrackId =
          hoveredRow && hoveredRow.kind === 'track' ? hoveredRow.track.id : undefined;

        moveTimelineClip(
          drag.clipKind,
          drag.clipId,
          snapped.tick,
          targetTrackId,
          drag.sessionKey
        );
        return;
      }

      if (drag.kind === 'slip-clip') {
        const totalDelta = Math.round(((x - drag.startX) / curZoom) * TICKS_PER_SECOND);
        const stepDelta = totalDelta - drag.lastAppliedDelta;
        if (stepDelta !== 0) {
          drag.lastAppliedDelta = totalDelta;
          slipTimelineClip(drag.clipKind, drag.clipId, stepDelta, drag.sessionKey);
        }
        return;
      }

      if (drag.kind === 'fade-audio') {
        const clip = curTl.audioClips.find((c) => c.id === drag.clipId);
        if (!clip) return;
        const maxFade = Math.max(0, clip.outTick - clip.inTick);
        const fadeTicks =
          drag.edge === 'in'
            ? Math.max(0, Math.min(maxFade, rawTick - clip.inTick))
            : Math.max(0, Math.min(maxFade, clip.outTick - rawTick));
        updateAudioClip(
          clip.id,
          (c) =>
            drag.edge === 'in'
              ? { ...c, fadeInTicks: fadeTicks }
              : { ...c, fadeOutTicks: fadeTicks },
          'Drag Audio Fade',
          drag.sessionKey
        );
        return;
      }

      if (drag.kind === 'drag-audio-rubberband') {
        const clip = curTl.audioClips.find((c) => c.id === drag.clipId);
        if (!clip) return;
        const contentY = y - RULER_HEIGHT + scrollTopRef.current;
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
            const snapped = computeSnapTick(curDoc, rawTick, {
              playheadTick: curPlayhead,
              snapEnabled: curSnap,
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

        const hudX = (nextTick / TICKS_PER_SECOND - curScroll) * curZoom;
        setRubberbandHud({ x: hudX, y, gain: nextGain, tick: nextTick });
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
        const snapped = computeSnapTick(curDoc, rawTick, {
          playheadTick: curPlayhead,
          snapEnabled: curSnap,
          thresholdTicks: snapWindowTicks,
        });
        setSnapGuideTick(snapped.snappedTo);
        const safeTick = resolveNonCollidingKeyframeTick(
          snapped.tick,
          drag.occupiedTicks,
          0
        );
        editKeyframe({
          clipKind: drag.clipKind,
          clipId: drag.clipId,
          channel: drag.channel,
          adjustmentMaskId: drag.adjustmentMaskId,
          action: { type: 'move', keyframeId: drag.keyframeId, nextTick: safeTick },
          coalesceKey: drag.sessionKey,
        });
      }
    },
    [
      editKeyframe,
      moveTimelineClip,
      setPlayheadTick,
      slipTimelineClip,
      trimTimelineClip,
      updateAudioClip,
      updateSequenceSettings,
    ]
  );

  const ensureEdgeAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;
    lastAutoScrollMsRef.current = performance.now();

    const step = (now: number) => {
      const drag = dragRef.current;
      const ptr = pointerPosRef.current;
      if (!drag || !ptr || drag.kind === 'slip-clip') {
        autoScrollRafRef.current = null;
        return;
      }

      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastAutoScrollMsRef.current) / 1000));
      lastAutoScrollMsRef.current = now;

      const curW = sizeRef.current.width;
      const edgeZone = 36;
      const store = useEditorStore.getState();
      const curZoom = Math.max(MIN_TIMELINE_ZOOM, store.timelineZoomPxPerSec);
      const curScroll = store.timelineScrollSec;

      let panPxPerSec = 0;
      if (ptr.x > curW - edgeZone) {
        const strength = Math.min(2.6, Math.max(0.2, (ptr.x - (curW - edgeZone)) / edgeZone));
        panPxPerSec = strength * 420;
      } else if (ptr.x < edgeZone && curScroll > 0) {
        const strength = Math.min(2.6, Math.max(0.2, (edgeZone - ptr.x) / edgeZone));
        panPxPerSec = -strength * 420;
      }

      if (panPxPerSec !== 0) {
        const maxScrollSec = MAX_SEQUENCE_DURATION_SECONDS;
        const nextScroll = Math.max(
          0,
          Math.min(maxScrollSec, curScroll + (panPxPerSec * dtSec) / curZoom)
        );
        if (Math.abs(nextScroll - curScroll) > 1e-6) {
          store.setTimelineScroll(nextScroll);
          applyActiveDragAt(ptr.x, ptr.y);
        }
      }

      autoScrollRafRef.current = requestAnimationFrame(step);
    };

    autoScrollRafRef.current = requestAnimationFrame(step);
  }, [applyActiveDragAt]);

  const hitTestPoint = (x: number, y: number, isTouch = false) => {
    if (!tl) return null;
    const hitScale = isTouch ? 1.9 : 1;
    const seqEndX = tickToX(tl.durationTicks);

    if (y <= RULER_HEIGHT) {
      if (Math.abs(seqEndX - x) <= 8 * hitScale && y >= RULER_HEIGHT - (isTouch ? 24 : 16)) {
        return { kind: 'seq-end' as const };
      }
      for (const m of tl.markers) {
        if (Math.abs(tickToX(m.tick) - x) <= 7 * hitScale && y <= (isTouch ? 24 : 16)) {
          return { kind: 'marker' as const, marker: m };
        }
      }
      return { kind: 'ruler' as const };
    }

    const contentY = y - RULER_HEIGHT + scrollTop;
    const row = layout.rows.find((r) => contentY >= r.y && contentY < r.y + r.height);
    if (!row || row.kind === 'divider') {
      if (Math.abs(seqEndX - x) <= 7 * hitScale) {
        return { kind: 'seq-end' as const };
      }
      return null;
    }

    if (row.kind === 'kf-lane') {
      const kfs = getLaneKeyframes(tl, row);
      const ownerTrack = tl.tracks.find((t) => t.id === row.trackId);
      if (kfs) {
        for (const kf of kfs) {
          if (Math.abs(tickToX(kf.tick) - x) <= 8 * hitScale) {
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
      if (x >= x0 - 4 * hitScale && x <= x1 + 4 * hitScale) {
        const localY = contentY - row.y;
        // Audio fade handles in top corners (clamped to cw * 0.48 matching render pass)
        if (track.kind === 'audio' && !track.locked) {
          const aClip = clip as AudioClip;
          const clipDurTicks = Math.max(1, aClip.outTick - aClip.inTick);
          const fadeInPx = Math.min(
            cw * 0.48,
            (Math.min(clipDurTicks, aClip.fadeInTicks) / TICKS_PER_SECOND) * safeZoom
          );
          const fadeOutPx = Math.min(
            cw * 0.48,
            (Math.min(clipDurTicks, aClip.fadeOutTicks) / TICKS_PER_SECOND) * safeZoom
          );
          const fInX = x0 + Math.max(6, fadeInPx);
          const fOutX = x0 + cw - Math.max(6, fadeOutPx);
          const fadeMaxY = isTouch ? 22 : 14;
          if (localY <= fadeMaxY && Math.abs(x - fInX) <= 8 * hitScale) {
            return { kind: 'fade-audio' as const, clipId: aClip.id, edge: 'in' as const };
          }
          if (localY <= fadeMaxY && Math.abs(x - fOutX) <= 8 * hitScale) {
            return { kind: 'fade-audio' as const, clipId: aClip.id, edge: 'out' as const };
          }
        }

        const trimMinWidth = isTouch ? 32 : 18;
        const trimHit = 8 * hitScale;
        if (!track.locked && Math.abs(x - x0) <= trimHit && x1 - x0 > trimMinWidth) {
          return {
            kind: 'trim' as const,
            clipKind: track.kind,
            clipId: clip.id,
            edge: 'in' as const,
          };
        }
        if (!track.locked && Math.abs(x - x1) <= trimHit && x1 - x0 > trimMinWidth) {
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
              if (Math.hypot(x - kx, localY - ky) <= 8 * hitScale) {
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
          if (Math.abs(localY - lineLocalY) <= 5.5 * hitScale) {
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

    if (Math.abs(seqEndX - x) <= 7 * hitScale) {
      return { kind: 'seq-end' as const };
    }

    return { kind: 'empty-track' as const, track };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl) return;
    if (e.pointerType !== 'touch' && e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    pointerPosRef.current = { x, y };
    e.currentTarget.setPointerCapture(e.pointerId);

    // iPad / Touch: 2-finger pinch-to-zoom & 2-finger pan (horizontal + vertical)
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.set(e.pointerId, { x, y });
      if (activeTouchPointersRef.current.size >= 2) {
        dragRef.current = null;
        stopEdgeAutoScroll();
        setSnapGuideTick(null);
        setRubberbandHud(null);
        const pts = Array.from(activeTouchPointersRef.current.values());
        const p1 = pts[0]!;
        const p2 = pts[1]!;
        const live = useEditorStore.getState();
        pinchStateRef.current = {
          initialDist: Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          initialMidX: (p1.x + p2.x) * 0.5,
          initialMidY: (p1.y + p2.y) * 0.5,
          initialZoom: Math.max(MIN_TIMELINE_ZOOM, live.timelineZoomPxPerSec),
          initialScrollSec: live.timelineScrollSec,
          initialScrollTop: scrollTopRef.current,
        };
        return;
      }
    }

    const hit = hitTestPoint(x, y, e.pointerType === 'touch');
    if (!hit) return;

    if (hit.kind === 'seq-end') {
      dragRef.current = {
        kind: 'drag-seq-end',
        sessionKey: `seqend:${Date.now()}`,
      };
      ensureEdgeAutoScroll();
      return;
    }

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
      const snapWin = Math.max(10, Math.round((8 / safeZoom) * TICKS_PER_SECOND));
      const snapped = computeSnapTick(doc, raw, { snapEnabled, thresholdTicks: snapWin });
      setSnapGuideTick(snapped.snappedTo);
      setPlayheadTick(snapped.tick);
      ensureEdgeAutoScroll();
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
        ensureEdgeAutoScroll();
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
      setRubberbandHud({ x: tickToX(hit.tick), y, gain: hit.value, tick: hit.tick });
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
      ensureEdgeAutoScroll();
      return;
    }

    if (hit.kind === 'audio-rubberband-line') {
      selectClips([hit.clipId]);
      const sessionKey = `arub:${hit.clipId}:${hit.tick}:${Date.now()}`;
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
        setRubberbandHud({
          x: tickToX(createdKf.tick),
          y,
          gain: createdKf.value,
          tick: createdKf.tick,
        });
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
      ensureEdgeAutoScroll();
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
      ensureEdgeAutoScroll();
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
          startTick: xToTick(x),
          sessionKey: `mclip:${hit.clip.id}:${Date.now()}`,
        };
        ensureEdgeAutoScroll();
      }
      return;
    }

    // Empty track area -> scrub playhead cleanly
    dragRef.current = { kind: 'scrub' };
    setPlayheadTick(xToTick(x));
    ensureEdgeAutoScroll();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!tl) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    pointerPosRef.current = { x, y };

    // Active 2-finger pinch-to-zoom + 2-finger pan (anchor-invariant)
    if (e.pointerType === 'touch' && activeTouchPointersRef.current.has(e.pointerId)) {
      activeTouchPointersRef.current.set(e.pointerId, { x, y });
      if (activeTouchPointersRef.current.size >= 2 && pinchStateRef.current) {
        const pts = Array.from(activeTouchPointersRef.current.values());
        const p1 = pts[0]!;
        const p2 = pts[1]!;
        const pinch = pinchStateRef.current;
        const dist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const midX = (p1.x + p2.x) * 0.5;
        const midY = (p1.y + p2.y) * 0.5;
        const scale = dist / pinch.initialDist;
        const nextZoom = Math.max(
          MIN_TIMELINE_ZOOM,
          Math.min(MAX_TIMELINE_ZOOM, pinch.initialZoom * scale)
        );
        const anchorSec = pinch.initialScrollSec + pinch.initialMidX / pinch.initialZoom;
        const nextScrollSec = Math.max(0, anchorSec - midX / nextZoom);
        setTimelineZoomAndScroll(nextZoom, nextScrollSec);

        const maxScrollY = Math.max(
          0,
          layoutRef.current.totalHeight - Math.max(0, sizeRef.current.height - RULER_HEIGHT)
        );
        if (maxScrollY > 0) {
          const nextScrollTop = Math.max(
            0,
            Math.min(maxScrollY, pinch.initialScrollTop - (midY - pinch.initialMidY))
          );
          onScrollTopChangeRef.current(nextScrollTop);
        }
        return;
      }
    }

    if (!dragRef.current) {
      if (e.pointerType === 'touch') return;
      const hit = hitTestPoint(x, y, false);
      if (hit?.kind === 'trim' || hit?.kind === 'fade-audio' || hit?.kind === 'seq-end') {
        setHoverCursor('ew-resize');
      } else if (
        hit?.kind === 'audio-rubberband-kf' ||
        hit?.kind === 'audio-rubberband-line'
      ) {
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

    applyActiveDragAt(x, y);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId);
      if (activeTouchPointersRef.current.size < 2) {
        pinchStateRef.current = null;
      }
    }
    dragRef.current = null;
    pointerPosRef.current = null;
    stopEdgeAutoScroll();
    setSnapGuideTick(null);
    setRubberbandHud(null);
  };

  // Premiere Pro-style Horizontal Scroll & Zoom Bar math
  const durationSec = Math.max(1, (tl?.durationTicks ?? 6000) / TICKS_PER_SECOND);
  const viewSec = Math.max(0.05, size.width / safeZoom);
  const worldSec = Math.max(durationSec * 1.15 + 10, scrollSec + viewSec);
  const thumbLeftFrac = Math.max(0, Math.min(1, scrollSec / worldSec));
  const thumbWidthFrac = Math.max(0, Math.min(1 - thumbLeftFrac, viewSec / worldSec));
  const seqEndFrac = Math.min(1, durationSec / worldSec);
  const playheadFrac = Math.min(1, playheadTick / TICKS_PER_SECOND / worldSec);

  const startScrollbarDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    mode: 'pan' | 'left' | 'right'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const trackEl = hScrollTrackRef.current;
    if (!trackEl) return;
    const trackRect = trackEl.getBoundingClientRect();
    const trackW = Math.max(40, trackRect.width);
    const startClientX = e.clientX;
    const startScroll = scrollSec;
    const startView = viewSec;
    const dragWorld = worldSec;
    const viewportW = Math.max(80, size.width);

    const onMove = (ev: PointerEvent) => {
      if (mode === 'pan') {
        const dxSec = ((ev.clientX - startClientX) / trackW) * dragWorld;
        const maxScroll = Math.max(0, dragWorld - startView);
        setTimelineScroll(Math.max(0, Math.min(maxScroll, startScroll + dxSec)));
      } else if (mode === 'right') {
        const pointerFrac = Math.max(0, Math.min(1.5, (ev.clientX - trackRect.left) / trackW));
        const minView = viewportW / MAX_TIMELINE_ZOOM;
        const maxView = viewportW / MIN_TIMELINE_ZOOM;
        const targetRight = Math.max(
          startScroll + minView,
          Math.min(startScroll + maxView, pointerFrac * dragWorld)
        );
        const nextView = Math.max(minView, targetRight - startScroll);
        setTimelineZoomAndScroll(viewportW / nextView, startScroll);
      } else {
        const fixedRight = startScroll + startView;
        const pointerFrac = Math.max(0, Math.min(1, (ev.clientX - trackRect.left) / trackW));
        const minView = viewportW / MAX_TIMELINE_ZOOM;
        const maxView = viewportW / MIN_TIMELINE_ZOOM;
        const minLeft = Math.max(0, fixedRight - maxView);
        const maxLeft = Math.max(0, fixedRight - minView);
        const targetLeft = Math.max(minLeft, Math.min(maxLeft, pointerFrac * dragWorld));
        const nextView = Math.max(minView, fixedRight - targetLeft);
        setTimelineZoomAndScroll(viewportW / nextView, targetLeft);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleScrollbarTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetSec = frac * worldSec - viewSec * 0.5;
    setTimelineScroll(Math.max(0, Math.min(Math.max(0, worldSec - viewSec), targetSec)));
  };

  useEffect(() => {
    if (!draggingLayerId) {
      setLayerDropPreview(null);
    }
  }, [draggingLayerId]);

  const isLayerTransfer = (e: React.DragEvent<HTMLElement>): boolean =>
    Array.from(e.dataTransfer.types ?? []).includes(LAYER_DRAG_MIME) ||
    Boolean(draggingLayerId);

  const resolveLayerDropTarget = (
    clientX: number,
    clientY: number,
    layerId: string | null
  ) => {
    const canvasEl = canvasRef.current;
    if (!canvasEl || !tl) return null;
    const rect = canvasEl.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    const y = clientY - rect.top;
    const rawTick = xToTick(x);
    let inTick = rawTick;
    let snappedTo: number | null = null;
    if (snapEnabled) {
      const thresholdTicks = Math.max(
        20,
        Math.round((10 / Math.max(MIN_TIMELINE_ZOOM, safeZoom)) * TICKS_PER_SECOND)
      );
      const snap = computeSnapTick(doc, rawTick, { playheadTick, thresholdTicks });
      inTick = snap.tick;
      snappedTo = snap.snappedTo;
    }

    const contentY = y - RULER_HEIGHT + scrollTop;
    const directVideoRow = layout.rows.find(
      (r): r is Extract<TimelineRowItem, { kind: 'track' }> =>
        r.kind === 'track' &&
        r.track.kind === 'video' &&
        !r.track.locked &&
        contentY >= r.y &&
        contentY < r.y + r.height
    );
    const fallbackVideoRow = layout.rows.find(
      (r): r is Extract<TimelineRowItem, { kind: 'track' }> =>
        r.kind === 'track' && r.track.kind === 'video' && !r.track.locked
    );
    const previewRow = directVideoRow ?? fallbackVideoRow;
    const layer = layerId ? doc.layers.find((l) => l.id === layerId) : undefined;
    const durationTicks = layer
      ? computeDefaultLayerClipDurationTicks(doc, tl, layer, inTick)
      : 5 * TICKS_PER_SECOND;

    return {
      trackId: directVideoRow ? directVideoRow.track.id : null,
      rowY: previewRow ? previewRow.y : 0,
      rowHeight: previewRow ? previewRow.height : videoTrackHeight,
      inTick,
      durationTicks,
      label: layer?.name ?? 'Craft Layer',
      snappedTo,
    };
  };

  const handleStageDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isLayerTransfer(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const target = resolveLayerDropTarget(e.clientX, e.clientY, draggingLayerId);
    if (target) {
      setLayerDropPreview({
        trackId: target.trackId,
        rowY: target.rowY,
        rowHeight: target.rowHeight,
        inTick: target.inTick,
        durationTicks: target.durationTicks,
        label: target.label,
      });
      setSnapGuideTick(target.snappedTo);
    }
  };

  const handleStageDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isLayerTransfer(e)) return;
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setLayerDropPreview(null);
    setSnapGuideTick(null);
  };

  const handleStageDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isLayerTransfer(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const layerId = e.dataTransfer.getData(LAYER_DRAG_MIME) || draggingLayerId;
    const target = resolveLayerDropTarget(e.clientX, e.clientY, layerId);
    setLayerDropPreview(null);
    setSnapGuideTick(null);
    setDraggingLayerId(null);
    if (layerId && target) {
      placeLayerOnTimeline(layerId, {
        inTick: target.inTick,
        trackId: target.trackId ?? undefined,
      });
    }
  };

  return (
    <div className="timeline-canvas-viewport">
      <div
        ref={canvasStageRef}
        className="timeline-canvas-stage"
        onDragOver={handleStageDragOver}
        onDragLeave={handleStageDragLeave}
        onDrop={handleStageDrop}
      >
        <canvas
          ref={canvasRef}
          className="timeline-canvas-el"
          style={{ cursor: hoverCursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />
      </div>

      {/* Premiere Pro-style Horizontal Scroll & Zoom Bar */}
      <div
        ref={hScrollTrackRef}
        className="timeline-hscroll-bar"
        title="Drag bar to pan timeline · Drag side handles to zoom horizontally"
        onPointerDown={handleScrollbarTrackPointerDown}
      >
        <div
          className="timeline-hscroll-seq-end"
          style={{ left: `${seqEndFrac * 100}%` }}
          title="Sequence End"
        />
        <div
          className="timeline-hscroll-playhead"
          style={{ left: `${playheadFrac * 100}%` }}
        />
        <div
          className="timeline-hscroll-thumb"
          style={{
            left: `${thumbLeftFrac * 100}%`,
            width: `${Math.max(3, thumbWidthFrac * 100)}%`,
          }}
          onPointerDown={(e) => startScrollbarDrag(e, 'pan')}
        >
          <div
            className="timeline-hscroll-handle left"
            title="Drag to zoom timeline"
            onPointerDown={(e) => startScrollbarDrag(e, 'left')}
          />
          <div
            className="timeline-hscroll-handle right"
            title="Drag to zoom timeline"
            onPointerDown={(e) => startScrollbarDrag(e, 'right')}
          />
        </div>
      </div>
    </div>
  );
};
