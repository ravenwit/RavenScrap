import React, { useRef, useState } from 'react';
import {
  BookmarkPlus,
  Camera,
  Film,
  HelpCircle,
  Image as ImageIcon,
  Magnet,
  Maximize2,
  Music2,
  Pause,
  Play,
  Plus,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Trash2,
  Unlink2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  type TimelineFps,
} from '@core/document/types';
import { ALL_MEDIA_ACCEPT } from '@core/media/rawFormats';
import {
  ALLOWED_TIMELINE_FPS,
  MAX_SEQUENCE_DURATION_SECONDS,
  MIN_SEQUENCE_DURATION_SECONDS,
  formatTimecode,
  parseTimecode,
  toEvenDimension,
} from '@core/timeline/timebase';
import {
  MAX_TIMELINE_ZOOM,
  MIN_TIMELINE_ZOOM,
  useEditorStore,
} from '@ui/store/useEditorStore';

export const SEQUENCE_ASPECT_PRESETS = [
  { id: '16:9-hd', label: '16:9 HD (1920×1080)', w: 1920, h: 1080 },
  { id: '9:16-reel', label: '9:16 Reels (1080×1920)', w: 1080, h: 1920 },
  { id: '4:3-art', label: '4:3 Artboard (1920×1440)', w: 1920, h: 1440 },
  { id: '1:1-sq', label: '1:1 Square (1080×1080)', w: 1080, h: 1080 },
  { id: '4:5-port', label: '4:5 Portrait (1080×1350)', w: 1080, h: 1350 },
  { id: '16:9-4k', label: '16:9 4K UHD (3840×2160)', w: 3840, h: 2160 },
] as const;

const LOG_ZOOM_RATIO = Math.log(MAX_TIMELINE_ZOOM / MIN_TIMELINE_ZOOM);

/** Exact logarithmic zoom bijection: slider [0..1] <-> zoom [0.05..1200] px/sec */
export function timelineZoomToSlider(pxPerSec: number): number {
  const clamped = Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, pxPerSec));
  return Math.log(clamped / MIN_TIMELINE_ZOOM) / LOG_ZOOM_RATIO;
}

export function sliderToTimelineZoom(sliderNorm: number): number {
  const p = Math.max(0, Math.min(1, sliderNorm));
  return MIN_TIMELINE_ZOOM * Math.exp(p * LOG_ZOOM_RATIO);
}

function formatCompactDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(rem)}`;
  return `${m}:${pad(rem)}`;
}

export const TransportBar: React.FC = () => {
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const [tcDraft, setTcDraft] = useState<string | null>(null);
  const [durDraft, setDurDraft] = useState<string | null>(null);

  const canvas = useEditorStore((s) => s.document.canvas);
  const tl = useEditorStore((s) => s.document.timeline);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const isLooping = useEditorStore((s) => s.isLooping);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const timelineZoomPxPerSec = useEditorStore((s) => s.timelineZoomPxPerSec);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const isBusy = useEditorStore((s) => s.isBusy);
  const snapshotClipDurationSec = useEditorStore((s) => s.snapshotClipDurationSec);

  const togglePlay = useEditorStore((s) => s.togglePlay);
  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const stepFrames = useEditorStore((s) => s.stepFrames);
  const toggleLoop = useEditorStore((s) => s.toggleLoop);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const setTimelineZoom = useEditorStore((s) => s.setTimelineZoom);
  const zoomTimelineByFactor = useEditorStore((s) => s.zoomTimelineByFactor);
  const toggleFitTimelineToSequence = useEditorStore((s) => s.toggleFitTimelineToSequence);
  const extendTimelineDuration = useEditorStore((s) => s.extendTimelineDuration);
  const updateSequenceSettings = useEditorStore((s) => s.updateSequenceSettings);
  const razorSplitAtPlayhead = useEditorStore((s) => s.razorSplitAtPlayhead);
  const rippleDeleteSelectedClip = useEditorStore((s) => s.rippleDeleteSelectedClip);
  const unlinkSelectedClip = useEditorStore((s) => s.unlinkSelectedClip);
  const addMarkerAtPlayhead = useEditorStore((s) => s.addMarkerAtPlayhead);
  const addTimelineTrack = useEditorStore((s) => s.addTimelineTrack);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const snapArtboardToLayer = useEditorStore((s) => s.snapArtboardToLayer);
  const toggleShortcutsHelp = useEditorStore((s) => s.toggleShortcutsHelp);

  if (!tl) return null;

  const formattedTc = formatTimecode(playheadTick, tl.fps);
  const durationSec = Math.round(tl.durationTicks / TICKS_PER_SECOND);
  const evenPhotoW = toEvenDimension(canvas.width);
  const evenPhotoH = toEvenDimension(canvas.height);
  const matchedPreset = SEQUENCE_ASPECT_PRESETS.find(
    (p) => p.w === tl.width && p.h === tl.height
  );
  const sequenceSelectValue = tl.matchCanvasDimensions
    ? 'match-photo'
    : matchedPreset
      ? matchedPreset.id
      : 'custom';

  const selectedHasLink = selectedClipIds.some((id) => {
    const v = tl.videoClips.find((c) => c.id === id);
    if (v?.linkedAudioClipId) return true;
    const a = tl.audioClips.find((c) => c.id === id);
    return Boolean(a?.linkedVideoClipId);
  });

  const commitDurationDraft = (raw: string) => {
    const parsedTicks = parseTimecode(raw, tl.fps);
    if (parsedTicks !== null) {
      const clampedTicks = Math.max(
        MIN_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND,
        Math.min(MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND, parsedTicks)
      );
      updateSequenceSettings({ durationTicks: clampedTicks });
    }
  };

  return (
    <div className="timeline-transport-bar">
      {/* Left: Editing Tools (Razor, Ripple, Unlink, Snap, Marker, Frame Snap, Add Media/Tracks) */}
      <div className="transport-group">
        <input
          ref={mediaInputRef}
          type="file"
          accept={ALL_MEDIA_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0) void importMediaFiles(list);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="btn btn-sm"
          title="Import Video, Audio, Photo, or Camera RAW into Timeline"
          onClick={() => mediaInputRef.current?.click()}
        >
          <Film size={12} />
          <span>+ Media</span>
        </button>

        <span className="hud-sep" />

        <button
          type="button"
          className="btn btn-sm"
          title="Razor Split at Playhead (Cmd/Ctrl+K)"
          onClick={razorSplitAtPlayhead}
        >
          <Scissors size={12} />
          <span className="hide-tablet">Split</span>
        </button>

        <button
          type="button"
          className="btn btn-sm"
          title="Ripple Delete Selected Clip (Shift+Backspace · keeps layer in Craft Layers)"
          disabled={selectedClipIds.length === 0}
          onClick={rippleDeleteSelectedClip}
        >
          <Trash2 size={12} />
          <span className="hide-tablet">Ripple</span>
        </button>

        {selectedHasLink && (
          <button
            type="button"
            className="btn btn-sm"
            title="Unlink Audio & Video Clip Pair"
            onClick={unlinkSelectedClip}
          >
            <Unlink2 size={12} />
            <span>Unlink</span>
          </button>
        )}

        <button
          type="button"
          className={`btn btn-sm btn-icon ${snapEnabled ? 'btn-subtle-active' : ''}`}
          title="Toggle Magnetic Timeline Snap"
          onClick={toggleSnap}
        >
          <Magnet size={13} />
        </button>

        <button
          type="button"
          className="btn btn-sm btn-icon"
          title="Add Timeline Marker at Playhead"
          onClick={() => addMarkerAtPlayhead(`M${tl.markers.length + 1}`)}
        >
          <BookmarkPlus size={13} />
        </button>

        <button
          type="button"
          className="btn btn-sm btn-icon"
          disabled={isBusy}
          aria-label={`Snap Freeze Clip (${snapshotClipDurationSec}s) at Playhead`}
          title={`Snap Freeze Clip (${snapshotClipDurationSec}s) at Playhead (Cmd/Ctrl+Shift+E) · Alt+Click for Transparent PNG`}
          onClick={(e) => {
            void snapArtboardToLayer({
              sourceMode: 'video',
              videoPlacement: 'clip',
              includeBackground: e.altKey ? false : undefined,
            });
          }}
        >
          <Camera size={13} />
        </button>

        <button
          type="button"
          className="btn btn-sm btn-icon"
          disabled={isBusy}
          aria-label="Snap Still Image Layer from Playhead Frame"
          title="Snap Still Image Layer (Full Sequence) from Playhead Frame · Alt+Click for Transparent PNG"
          onClick={(e) => {
            void snapArtboardToLayer({
              sourceMode: 'video',
              videoPlacement: 'still',
              includeBackground: e.altKey ? false : undefined,
            });
          }}
        >
          <ImageIcon size={13} />
        </button>

        <span className="hud-sep" />

        <button
          type="button"
          className="mini-chip"
          title="Add Video Track (V+)"
          onClick={() => addTimelineTrack('video')}
        >
          <Plus size={10} /> V
        </button>
        <button
          type="button"
          className="mini-chip"
          title="Add Audio Track (A+)"
          onClick={() => addTimelineTrack('audio')}
        >
          <Music2 size={10} /> +A
        </button>
      </div>

      {/* Center: Playback Transport & Editable Timecode */}
      <div className="transport-group">
        <button
          type="button"
          className="cluster-icon-btn"
          title="Jump to Start (Home)"
          onClick={() => setPlayheadTick(0)}
        >
          <SkipBack size={13} />
        </button>
        <button
          type="button"
          className="cluster-icon-btn"
          title="Step Back 1 Frame (←)"
          onClick={() => stepFrames(-1)}
        >
          <StepBack size={13} />
        </button>
        <button
          type="button"
          className={`transport-play-btn ${isPlaying ? 'playing' : ''}`}
          title="Play / Pause (Space)"
          onClick={togglePlay}
        >
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button
          type="button"
          className="cluster-icon-btn"
          title="Step Forward 1 Frame (→)"
          onClick={() => stepFrames(1)}
        >
          <StepForward size={13} />
        </button>
        <button
          type="button"
          className="cluster-icon-btn"
          title="Jump to End (End)"
          onClick={() => setPlayheadTick(tl.durationTicks)}
        >
          <SkipForward size={13} />
        </button>
        <button
          type="button"
          className={`cluster-icon-btn ${isLooping ? 'active-cyan' : ''}`}
          title="Toggle Loop Playback"
          onClick={toggleLoop}
        >
          <Repeat size={13} />
        </button>

        <input
          className="transport-timecode-input"
          aria-label="Playhead Timecode"
          value={tcDraft ?? formattedTc}
          onFocus={() => setTcDraft(formattedTc)}
          onChange={(e) => setTcDraft(e.target.value)}
          onBlur={() => {
            if (tcDraft !== null) {
              const parsed = parseTimecode(tcDraft, tl.fps);
              if (parsed !== null) setPlayheadTick(parsed, true);
            }
            setTcDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setTcDraft(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="transport-dur-label">
          / {formatTimecode(tl.durationTicks, tl.fps)}
        </span>
      </div>

      {/* Right: Sequence Aspect/Resolution, FPS, Extended Duration, Logarithmic Zoom & Help */}
      <div className="transport-group">
        <select
          className="transport-select"
          aria-label="Video Sequence Aspect Ratio and Resolution"
          title="Video Sequence Aspect Ratio & Resolution (select Match Photo to lock 1:1 to Photo Artboard)"
          value={sequenceSelectValue}
          onChange={(e) => {
            if (e.target.value === 'match-photo') {
              updateSequenceSettings({ matchCanvasDimensions: true });
              return;
            }
            const found = SEQUENCE_ASPECT_PRESETS.find((p) => p.id === e.target.value);
            if (found) {
              updateSequenceSettings({
                width: found.w,
                height: found.h,
                matchCanvasDimensions: false,
              });
            }
          }}
        >
          <option value="match-photo">
            Match Photo ({evenPhotoW}×{evenPhotoH})
          </option>
          {SEQUENCE_ASPECT_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          {!tl.matchCanvasDimensions && !matchedPreset && (
            <option value="custom">
              Custom ({tl.width}×{tl.height})
            </option>
          )}
        </select>

        <select
          className="transport-select"
          aria-label="Sequence Frame Rate"
          title="Sequence Frame Rate (FPS)"
          value={tl.fps}
          onChange={(e) =>
            updateSequenceSettings({ fps: Number(e.target.value) as TimelineFps })
          }
        >
          {ALLOWED_TIMELINE_FPS.map((f) => (
            <option key={f} value={f}>
              {f} fps
            </option>
          ))}
        </select>

        <div className="transport-dur-cluster">
          <label
            className="transport-dur-box"
            title="Sequence Duration (accepts seconds like 900, 15m, 1h, or MM:SS up to 4 hours)"
          >
            <input
              type="text"
              aria-label="Sequence Duration"
              value={durDraft ?? formatCompactDuration(durationSec)}
              onFocus={() => setDurDraft(String(durationSec))}
              onChange={(e) => setDurDraft(e.target.value)}
              onBlur={() => {
                if (durDraft !== null) commitDurationDraft(durDraft);
                setDurDraft(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                  setDurDraft(null);
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="mini-chip"
            title="Extend Sequence Duration by +30 seconds"
            onClick={() => extendTimelineDuration(30)}
          >
            +30s
          </button>
        </div>

        <div className="transport-zoom-wrap">
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom Out Timeline (-)"
            onClick={() => zoomTimelineByFactor(1 / 1.35)}
          >
            <ZoomOut size={12} />
          </button>
          <input
            type="range"
            className="hide-tablet"
            min={0}
            max={1}
            step={0.005}
            value={timelineZoomToSlider(timelineZoomPxPerSec)}
            onChange={(e) => setTimelineZoom(sliderToTimelineZoom(Number(e.target.value)))}
            style={{ width: 68 }}
            title={`Timeline Zoom (${timelineZoomPxPerSec.toFixed(1)} px/s) · Keys: = / - / \\`}
          />
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom In Timeline (=)"
            onClick={() => zoomTimelineByFactor(1.35)}
          >
            <ZoomIn size={12} />
          </button>
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom to Fit Sequence (\\ or Shift+Z)"
            onClick={toggleFitTimelineToSequence}
          >
            <Maximize2 size={11} />
          </button>
        </div>

        <button
          type="button"
          className="cluster-icon-btn"
          title="Keyboard Shortcuts Guide (?)"
          onClick={toggleShortcutsHelp}
        >
          <HelpCircle size={13} />
        </button>
      </div>
    </div>
  );
};
