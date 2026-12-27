import React, { useRef, useState } from 'react';
import {
  BookmarkPlus,
  Film,
  Magnet,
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
import {
  ALLOWED_TIMELINE_FPS,
  formatTimecode,
  parseTimecode,
} from '@core/timeline/timebase';
import { useEditorStore } from '@ui/store/useEditorStore';

const SEQUENCE_ASPECT_PRESETS = [
  { id: '16:9-hd', label: '16:9 HD (1920×1080)', w: 1920, h: 1080 },
  { id: '9:16-reel', label: '9:16 Reels (1080×1920)', w: 1080, h: 1920 },
  { id: '1:1-sq', label: '1:1 Square (1080×1080)', w: 1080, h: 1080 },
  { id: '4:5-port', label: '4:5 Portrait (1080×1350)', w: 1080, h: 1350 },
  { id: '16:9-4k', label: '16:9 4K UHD (3840×2160)', w: 3840, h: 2160 },
] as const;

export const TransportBar: React.FC = () => {
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const [tcDraft, setTcDraft] = useState<string | null>(null);

  const tl = useEditorStore((s) => s.document.timeline);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const isLooping = useEditorStore((s) => s.isLooping);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const timelineZoomPxPerSec = useEditorStore((s) => s.timelineZoomPxPerSec);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);

  const togglePlay = useEditorStore((s) => s.togglePlay);
  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const stepFrames = useEditorStore((s) => s.stepFrames);
  const toggleLoop = useEditorStore((s) => s.toggleLoop);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const setTimelineZoom = useEditorStore((s) => s.setTimelineZoom);
  const updateSequenceSettings = useEditorStore((s) => s.updateSequenceSettings);
  const razorSplitAtPlayhead = useEditorStore((s) => s.razorSplitAtPlayhead);
  const rippleDeleteSelectedClip = useEditorStore((s) => s.rippleDeleteSelectedClip);
  const unlinkSelectedClip = useEditorStore((s) => s.unlinkSelectedClip);
  const addMarkerAtPlayhead = useEditorStore((s) => s.addMarkerAtPlayhead);
  const addTimelineTrack = useEditorStore((s) => s.addTimelineTrack);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);

  if (!tl) return null;

  const formattedTc = formatTimecode(playheadTick, tl.fps);
  const durationSec = Math.round(tl.durationTicks / TICKS_PER_SECOND);
  const matchedPreset = SEQUENCE_ASPECT_PRESETS.find(
    (p) => p.w === tl.width && p.h === tl.height
  );

  const selectedHasLink = selectedClipIds.some((id) => {
    const v = tl.videoClips.find((c) => c.id === id);
    if (v?.linkedAudioClipId) return true;
    const a = tl.audioClips.find((c) => c.id === id);
    return Boolean(a?.linkedVideoClipId);
  });

  return (
    <div className="timeline-transport-bar">
      {/* Left: Editing Tools (Razor, Ripple, Unlink, Snap, Marker, Add Media/Tracks) */}
      <div className="transport-group">
        <input
          ref={mediaInputRef}
          type="file"
          accept="image/*,video/*,audio/*"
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
          title="Import Video, Audio, or Photo into Timeline"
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
          title="Ripple Delete Selected Clip (Shift+Backspace)"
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

      {/* Right: Sequence Aspect/Resolution, FPS, Duration & Zoom */}
      <div className="transport-group">
        <select
          className="transport-select"
          title="Independent Video Sequence Aspect Ratio & Resolution"
          value={matchedPreset ? matchedPreset.id : 'custom'}
          onChange={(e) => {
            const found = SEQUENCE_ASPECT_PRESETS.find((p) => p.id === e.target.value);
            if (found) {
              updateSequenceSettings({ width: found.w, height: found.h });
            }
          }}
        >
          {SEQUENCE_ASPECT_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          {!matchedPreset && (
            <option value="custom">
              Custom ({tl.width}×{tl.height})
            </option>
          )}
        </select>

        <select
          className="transport-select"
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

        <label className="transport-dur-box" title="Sequence Duration (seconds)">
          <input
            type="number"
            min={2}
            max={600}
            value={durationSec}
            onChange={(e) => {
              const sec = Math.max(2, Math.min(600, Number(e.target.value) || 10));
              updateSequenceSettings({ durationTicks: sec * TICKS_PER_SECOND });
            }}
          />
          <span>s</span>
        </label>

        <div className="transport-zoom-wrap hide-tablet">
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom Out Timeline"
            onClick={() => setTimelineZoom(timelineZoomPxPerSec / 1.3)}
          >
            <ZoomOut size={12} />
          </button>
          <input
            type="range"
            min={24}
            max={360}
            step={4}
            value={timelineZoomPxPerSec}
            onChange={(e) => setTimelineZoom(Number(e.target.value))}
            style={{ width: 64 }}
            title="Timeline Zoom"
          />
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom In Timeline"
            onClick={() => setTimelineZoom(timelineZoomPxPerSec * 1.3)}
          >
            <ZoomIn size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};
