import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  Minus,
  Plus,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEditorStore } from '@ui/store/useEditorStore';
import {
  LAYER_DRAG_MIME,
  RULER_HEIGHT,
  TimelineCanvas,
  buildTimelineRowLayout,
} from './TimelineCanvas';
import { TransportBar } from './TransportBar';

const SUPPORTED_MEDIA_EXT_RE =
  /\.(png|jpe?g|webp|gif|avif|mp4|m4v|mov|webm|mp3|m4a|wav|ogg|aac|flac)$/i;

export function isSupportedTimelineDropFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    file.type.startsWith('video/') ||
    file.type.startsWith('audio/') ||
    SUPPORTED_MEDIA_EXT_RE.test(file.name)
  );
}

function hasFileTransfer(e: React.DragEvent<HTMLElement>): boolean {
  const types = Array.from(e.dataTransfer.types ?? []);
  return types.includes('Files') && !types.includes(LAYER_DRAG_MIME);
}

function hasLayerTransfer(
  e: React.DragEvent<HTMLElement>,
  draggingLayerId: string | null
): boolean {
  return (
    Array.from(e.dataTransfer.types ?? []).includes(LAYER_DRAG_MIME) ||
    Boolean(draggingLayerId)
  );
}

export const TimelinePanel: React.FC = () => {
  const [heightPx, setHeightPx] = useState(() =>
    typeof window !== 'undefined'
      ? Math.min(268, Math.max(184, Math.round(window.innerHeight * 0.34)))
      : 268
  );
  const [scrollTop, setScrollTop] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const resizingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const headersScrollRef = useRef<HTMLDivElement>(null);

  const layers = useEditorStore((s) => s.document.layers);
  const tl = useEditorStore((s) => s.document.timeline);
  const expandedTrackIds = useEditorStore((s) => s.expandedTrackIds);
  const draggingLayerId = useEditorStore((s) => s.draggingLayerId);
  const videoTrackHeight = useEditorStore((s) => s.timelineVideoTrackHeight);
  const audioTrackHeight = useEditorStore((s) => s.timelineAudioTrackHeight);
  const toggleTrackExpanded = useEditorStore((s) => s.toggleTrackExpanded);
  const updateTimelineTrack = useEditorStore((s) => s.updateTimelineTrack);
  const removeTimelineTrack = useEditorStore((s) => s.removeTimelineTrack);
  const adjustTimelineTrackHeight = useEditorStore((s) => s.adjustTimelineTrackHeight);
  const resetTimelineTrackHeights = useEditorStore((s) => s.resetTimelineTrackHeights);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const placeLayerOnTimeline = useEditorStore((s) => s.placeLayerOnTimeline);
  const setDraggingLayerId = useEditorStore((s) => s.setDraggingLayerId);

  const layout = useMemo(
    () =>
      tl
        ? buildTimelineRowLayout(tl, expandedTrackIds, layers, {
            video: videoTrackHeight,
            audio: audioTrackHeight,
          })
        : { rows: [], totalHeight: 160 },
    [tl, expandedTrackIds, layers, videoTrackHeight, audioTrackHeight]
  );

  // Native non-passive wheel listener on track headers: Alt+Wheel zooms track heights, plain Wheel scrolls vertically
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const scrollTopRef = useRef(scrollTop);
  scrollTopRef.current = scrollTop;

  useEffect(() => {
    const el = headersScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const contentY = e.clientY - rect.top + scrollTopRef.current;
        const hitRow = layoutRef.current.rows.find(
          (r) => contentY >= r.y && contentY < r.y + r.height
        );
        const targetKind: 'all' | 'video' | 'audio' = e.shiftKey
          ? 'all'
          : hitRow?.kind === 'track'
            ? hitRow.track.kind
            : 'all';
        useEditorStore
          .getState()
          .adjustTimelineTrackHeight(targetKind, e.deltaY < 0 ? 10 : -10);
        return;
      }
      const maxScrollY = Math.max(0, layoutRef.current.totalHeight - el.clientHeight);
      if (maxScrollY > 0) {
        e.preventDefault();
        setScrollTop((prev) => Math.max(0, Math.min(maxScrollY, prev + e.deltaY)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const startY = e.clientY;
    const startH = heightPx;
    const onMove = (ev: PointerEvent) => {
      if (!resizingRef.current) return;
      const dy = startY - ev.clientY;
      const maxH =
        typeof window !== 'undefined'
          ? Math.min(620, Math.round(window.innerHeight * 0.65))
          : 620;
      setHeightPx(Math.min(maxH, Math.max(168, startH + dy)));
    };
    const onUp = () => {
      resizingRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      useEditorStore.getState().fitCanvasToViewport();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLElement>) => {
    if (hasLayerTransfer(e, draggingLayerId)) {
      e.preventDefault();
      return;
    }
    if (!hasFileTransfer(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (hasLayerTransfer(e, draggingLayerId)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      return;
    }
    if (!hasFileTransfer(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (!hasFileTransfer(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);

    if (hasLayerTransfer(e, draggingLayerId)) {
      const layerId = e.dataTransfer.getData(LAYER_DRAG_MIME) || draggingLayerId;
      setDraggingLayerId(null);
      if (layerId) {
        let targetTrackId: string | undefined;
        const headerEl = headersScrollRef.current;
        if (headerEl) {
          const rect = headerEl.getBoundingClientRect();
          if (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
          ) {
            const contentY = e.clientY - rect.top + scrollTop;
            const hit = layout.rows.find(
              (r) =>
                r.kind === 'track' &&
                r.track.kind === 'video' &&
                !r.track.locked &&
                contentY >= r.y &&
                contentY < r.y + r.height
            );
            if (hit?.kind === 'track') targetTrackId = hit.track.id;
          }
        }
        placeLayerOnTimeline(layerId, { trackId: targetTrackId });
      }
      return;
    }

    const files = Array.from(e.dataTransfer.files).filter(isSupportedTimelineDropFile);
    if (files.length > 0) {
      void importMediaFiles(files);
    }
  };

  if (!tl) return null;

  const videoTrackCount = tl.tracks.filter((t) => t.kind === 'video').length;
  const audioTrackCount = tl.tracks.filter((t) => t.kind === 'audio').length;

  return (
    <section
      className={`timeline-dock${isDragOver ? ' timeline-dock--dragover' : ''}`}
      style={{ height: `${heightPx}px` }}
      aria-label="Premiere Multi-Track Timeline"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        className="timeline-resize-handle"
        title="Drag to resize Timeline Dock"
        onPointerDown={startResize}
      />

      <TransportBar />

      <div className="timeline-body">
        {/* Left: Track Headers synchronized pixel-for-pixel with TimelineCanvas */}
        <div className="timeline-headers-col">
          <div
            className="timeline-headers-ruler-spacer"
            style={{ height: RULER_HEIGHT }}
          >
            <span>Tracks</span>
            <div className="track-height-mini-ctrls">
              <button
                type="button"
                className="track-height-mini-btn"
                title="Shrink Track Heights (Shift+-)"
                onClick={() => adjustTimelineTrackHeight('all', -14)}
              >
                <Minus size={9} />
              </button>
              <button
                type="button"
                className="track-height-mini-btn"
                title="Expand Track Heights (Shift+=)"
                onClick={() => adjustTimelineTrackHeight('all', 14)}
              >
                <Plus size={9} />
              </button>
            </div>
          </div>
          <div ref={headersScrollRef} className="timeline-headers-scroll-clip">
            <div
              className="timeline-headers-inner"
              style={{ transform: `translateY(${-scrollTop}px)` }}
            >
              {layout.rows.map((row, idx) => {
                if (row.kind === 'divider') {
                  return (
                    <div
                      key={`div_${idx}`}
                      className="timeline-header-divider"
                      style={{ height: row.height }}
                    />
                  );
                }

                if (row.kind === 'kf-lane') {
                  return (
                    <div
                      key={`kf_${row.clipId}_${row.adjustmentMaskId ?? 'base'}_${row.channel}`}
                      className="timeline-kf-header-row"
                      style={{ height: row.height }}
                      title={row.label}
                    >
                      <span
                        className={`kf-lane-dot${row.adjustmentMaskId ? ' adj-mask' : ''}`}
                      />
                      <span className="kf-lane-label">{row.label}</span>
                    </div>
                  );
                }

                const tr = row.track;
                const isExpanded = expandedTrackIds.includes(tr.id);
                const canDelete =
                  tr.kind === 'video' ? videoTrackCount > 1 : audioTrackCount > 1;
                const hasKeyframesOnTrack =
                  tr.kind === 'video'
                    ? tl.videoClips.some(
                        (c) =>
                          c.trackId === tr.id &&
                          (Object.values(c.keyframes).some((k) => k && k.length > 0) ||
                            (c.adjustmentMaskKeyframes
                              ? Object.values(c.adjustmentMaskKeyframes).some((m) =>
                                  Object.values(m).some((k) => k && k.length > 0)
                                )
                              : false))
                      )
                    : tl.audioClips.some(
                        (a) =>
                          a.trackId === tr.id && (a.keyframes.volume?.length ?? 0) > 0
                      );

                return (
                  <div
                    key={tr.id}
                    className={`timeline-track-header ${tr.kind}`}
                    style={{ height: row.height }}
                  >
                    <button
                      type="button"
                      className="track-twirl-btn"
                      title={
                        hasKeyframesOnTrack
                          ? 'Expand / Collapse Keyframe Lanes'
                          : 'No keyframes on track yet'
                      }
                      style={{ opacity: hasKeyframesOnTrack ? 1 : 0.35 }}
                      onClick={() => toggleTrackExpanded(tr.id)}
                    >
                      {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>

                    <span className={`track-badge ${tr.kind}`}>{tr.name}</span>

                    <div className="track-controls">
                      {tr.kind === 'video' ? (
                        <button
                          type="button"
                          className={`track-ctrl-btn ${!tr.visible ? 'off' : ''}`}
                          title={tr.visible ? 'Hide Track' : 'Show Track'}
                          onClick={() =>
                            updateTimelineTrack(tr.id, { visible: !tr.visible })
                          }
                        >
                          {tr.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={`track-ctrl-btn ${tr.muted ? 'muted' : ''}`}
                          title={tr.muted ? 'Unmute Track' : 'Mute Track'}
                          onClick={() =>
                            updateTimelineTrack(tr.id, { muted: !tr.muted })
                          }
                        >
                          {tr.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                        </button>
                      )}

                      <button
                        type="button"
                        className={`track-ctrl-btn ${tr.solo ? 'solo' : ''}`}
                        title="Solo Track"
                        onClick={() => updateTimelineTrack(tr.id, { solo: !tr.solo })}
                      >
                        S
                      </button>

                      <button
                        type="button"
                        className={`track-ctrl-btn ${tr.locked ? 'locked' : ''}`}
                        title={tr.locked ? 'Unlock Track' : 'Lock Track'}
                        onClick={() =>
                          updateTimelineTrack(tr.id, { locked: !tr.locked })
                        }
                      >
                        {tr.locked ? <Lock size={10} /> : <Unlock size={10} />}
                      </button>

                      {canDelete && (
                        <button
                          type="button"
                          className="track-ctrl-btn"
                          disabled={tr.locked}
                          title={
                            tr.locked
                              ? `Unlock track ${tr.name} before deleting`
                              : tr.kind === 'video'
                                ? `Delete Track ${tr.name} (removes clips from timeline; keeps layers in Craft Layers)`
                                : `Delete Track ${tr.name}`
                          }
                          onClick={() => removeTimelineTrack(tr.id)}
                        >
                          <Trash2 size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div
            className="timeline-headers-footer-spacer"
            title="Click to reset track heights (Shift+0) · Alt+Wheel over headers to zoom track height"
            onClick={resetTimelineTrackHeights}
          >
            <span>V:{videoTrackHeight}px · A:{audioTrackHeight}px</span>
          </div>
        </div>

        {/* Right: High-DPI Multi-Track Canvas */}
        <TimelineCanvas
          scrollTop={scrollTop}
          onScrollTopChange={setScrollTop}
        />
      </div>

      {isDragOver && (
        <div className="timeline-drop-overlay" aria-hidden="true">
          <div className="timeline-drop-pill">
            <Upload size={14} />
            <span>Drop images, video, or audio clips onto the timeline</span>
          </div>
        </div>
      )}
    </section>
  );
};
