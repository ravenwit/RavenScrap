import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  Link2,
  Plus,
  RefreshCw,
  Rewind,
  Sparkles,
  Timer,
  Trash2,
  Unlink2,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  TICKS_PER_SECOND,
  type AudioFadeCurve,
  type ClipTransition,
  type Keyframe,
  type MaskAnimatableChannel,
  type TimelineFps,
  type VideoAnimatableChannel,
} from '@core/document/types';
import {
  evaluateAudioClipGainAtTick,
  evaluateSingleVideoClipAtTick,
  getDefaultChannelValue,
} from '@core/timeline/evaluator';
import {
  AUDIO_FADE_CURVE_OPTIONS,
  describeKeyframeEasing,
  evaluateChannel,
  formatGainDb,
  getKeyframeNeighbors,
  sortKeyframes,
  upsertKeyframe,
} from '@core/timeline/keyframes';
import { COLLAGE_MOTION_PRESETS } from '@core/timeline/motionPresets';
import { formatTimecode, parseTimecode } from '@core/timeline/timebase';
import { EasingCurveEditor } from '@ui/components/EasingCurveEditor';
import { resolveNonCollidingKeyframeTick } from '@ui/timeline/TimelineCanvas';
import { useEditorStore } from '@ui/store/useEditorStore';

interface AudioKeyframeRowProps {
  kf: Keyframe;
  nextKf: Keyframe | null;
  clipInTick: number;
  clipOutTick: number;
  fps: TimelineFps;
  isSelected: boolean;
  isAtPlayhead: boolean;
  occupiedTicks: ReadonlySet<number>;
  onSelect: () => void;
  onMove: (nextTick: number, nextValue: number) => void;
  onRemove: () => void;
}

const AudioKeyframeTimestampRow: React.FC<AudioKeyframeRowProps> = ({
  kf,
  nextKf,
  clipInTick,
  clipOutTick,
  fps,
  isSelected,
  isAtPlayhead,
  occupiedTicks,
  onSelect,
  onMove,
  onRemove,
}) => {
  const [tcDraft, setTcDraft] = useState<string | null>(null);
  const [pctDraft, setPctDraft] = useState<string | null>(null);

  const tcFormatted = formatTimecode(kf.tick, fps);
  const relSec = (kf.tick - clipInTick) / TICKS_PER_SECOND;
  const pctVal = Math.round(kf.value * 100);
  const segDir: 'rising' | 'falling' =
    nextKf && nextKf.value < kf.value - 1e-4 ? 'falling' : 'rising';
  const curveBadge = nextKf
    ? describeKeyframeEasing(kf, 'audio', segDir)
    : 'End';

  return (
    <div
      className={`audio-kf-row ${isSelected ? 'selected' : ''} ${isAtPlayhead ? 'at-playhead' : ''}`}
      onClick={onSelect}
    >
      <div className="audio-kf-time-col">
        <input
          className="audio-kf-tc-input"
          aria-label="Keyframe Timestamp"
          title="Sequence Timestamp (MM:SS:FF, MM:SS, or seconds)"
          value={tcDraft ?? tcFormatted}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => setTcDraft(tcFormatted)}
          onChange={(e) => setTcDraft(e.target.value)}
          onBlur={() => {
            if (tcDraft !== null) {
              const parsed = parseTimecode(tcDraft, fps);
              if (parsed !== null) {
                const safeTick = resolveNonCollidingKeyframeTick(
                  parsed,
                  occupiedTicks,
                  clipInTick,
                  clipOutTick
                );
                if (safeTick !== kf.tick) {
                  onMove(safeTick, kf.value);
                }
              }
            }
            setTcDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            else if (e.key === 'Escape') {
              setTcDraft(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="audio-kf-rel" title="Offset from clip start">
          +{Math.max(0, relSec).toFixed(2)}s
        </span>
      </div>

      <div className="audio-kf-gain-col">
        <input
          className="audio-kf-pct-input"
          aria-label="Keyframe Volume Percent"
          title="Volume Gain (0% to 200%)"
          value={pctDraft ?? String(pctVal)}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => setPctDraft(String(pctVal))}
          onChange={(e) => setPctDraft(e.target.value)}
          onBlur={() => {
            if (pctDraft !== null) {
              const parsed = Number(pctDraft.replace(/%/g, '').trim());
              if (Number.isFinite(parsed)) {
                const nextGain = Math.max(0, Math.min(2, Math.round(parsed) / 100));
                if (Math.abs(nextGain - kf.value) > 1e-4) {
                  onMove(kf.tick, nextGain);
                }
              }
            }
            setPctDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            else if (e.key === 'Escape') {
              setPctDraft(null);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="audio-kf-db">{formatGainDb(kf.value)}</span>
      </div>

      <span className={`audio-kf-curve-tag ${nextKf ? '' : 'end'}`} title={nextKf ? 'Outgoing curve to next keyframe' : 'Final keyframe (edit incoming curve above)'}>
        {curveBadge}
      </span>

      <button
        type="button"
        className="track-ctrl-btn"
        title="Delete Keyframe"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <Trash2 size={10} />
      </button>
    </div>
  );
};

interface ChannelRowProps {
  label: string;
  clipId: string;
  channel: VideoAnimatableChannel;
  adjustmentMaskId?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayMultiplier?: number;
  unit?: string;
}

const ChannelRow: React.FC<ChannelRowProps> = ({
  label,
  clipId,
  channel,
  adjustmentMaskId,
  value,
  min,
  max,
  step,
  displayMultiplier = 1,
  unit = '',
}) => {
  const doc = useEditorStore((s) => s.document);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const setVideoChannelValue = useEditorStore((s) => s.setVideoChannelValue);
  const setAdjustmentMaskChannelValue = useEditorStore(
    (s) => s.setAdjustmentMaskChannelValue
  );
  const toggleChannelStopwatch = useEditorStore((s) => s.toggleChannelStopwatch);
  const toggleAdjustmentMaskStopwatch = useEditorStore(
    (s) => s.toggleAdjustmentMaskStopwatch
  );
  const editKeyframe = useEditorStore((s) => s.editKeyframe);
  const setSelectedKeyframe = useEditorStore((s) => s.setSelectedKeyframe);

  const clip = doc.timeline?.videoClips.find((c) => c.id === clipId);
  const kfs = adjustmentMaskId
    ? clip?.adjustmentMaskKeyframes?.[adjustmentMaskId]?.[
        channel as MaskAnimatableChannel
      ]
    : clip?.keyframes[channel];
  const isArmed = Boolean(kfs && kfs.length > 0);
  const { prev, at, next } = getKeyframeNeighbors(kfs, playheadTick);

  const displayVal = value * displayMultiplier;
  const formatted =
    Math.abs(step * displayMultiplier) < 1
      ? `${displayVal.toFixed(2)}${unit}`
      : `${Math.round(displayVal)}${unit}`;

  return (
    <div className="motion-channel-row">
      <div className="motion-channel-head">
        <button
          type="button"
          className={`stopwatch-btn ${isArmed ? 'armed' : ''}`}
          title={
            isArmed
              ? `Disable ${label} animation (clear keyframes)`
              : `Enable ${label} keyframe animation`
          }
          onClick={() => {
            if (adjustmentMaskId) {
              toggleAdjustmentMaskStopwatch(
                clipId,
                adjustmentMaskId,
                channel as MaskAnimatableChannel
              );
            } else {
              toggleChannelStopwatch(clipId, channel);
            }
          }}
        >
          <Timer size={12} />
        </button>

        <span className="motion-channel-label">{label}</span>

        <div className="kf-nav-cluster">
          <button
            type="button"
            className="kf-nav-btn"
            disabled={!prev}
            title="Previous Keyframe"
            onClick={() => {
              if (!prev) return;
              setPlayheadTick(prev.tick);
              setSelectedKeyframe({
                clipKind: 'video',
                clipId,
                channel,
                adjustmentMaskId,
                keyframeId: prev.id,
              });
            }}
          >
            <ChevronLeft size={11} />
          </button>
          <button
            type="button"
            className={`kf-diamond-btn ${at ? 'active' : ''}`}
            title={at ? 'Remove Keyframe at Playhead' : 'Add Keyframe at Playhead'}
            onClick={() => {
              if (at) {
                editKeyframe({
                  clipKind: 'video',
                  clipId,
                  channel,
                  adjustmentMaskId,
                  action: { type: 'remove', keyframeIdOrTick: at.id },
                });
                setSelectedKeyframe(null);
              } else if (adjustmentMaskId) {
                setAdjustmentMaskChannelValue({
                  clipId,
                  adjustmentMaskId,
                  channel: channel as MaskAnimatableChannel,
                  value,
                });
              } else {
                setVideoChannelValue({
                  clipId,
                  channel,
                  value,
                  forceKeyframe: true,
                });
              }
            }}
          >
            <Diamond size={10} fill={at ? 'currentColor' : 'none'} />
          </button>
          <button
            type="button"
            className="kf-nav-btn"
            disabled={!next}
            title="Next Keyframe"
            onClick={() => {
              if (!next) return;
              setPlayheadTick(next.tick);
              setSelectedKeyframe({
                clipKind: 'video',
                clipId,
                channel,
                adjustmentMaskId,
                keyframeId: next.id,
              });
            }}
          >
            <ChevronRight size={11} />
          </button>
        </div>

        <span className="motion-channel-val">{formatted}</span>
      </div>

      <input
        className="motion-channel-slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.max(min, Math.min(max, value))}
        onChange={(e) => {
          const nextVal = Number(e.target.value);
          if (adjustmentMaskId) {
            setAdjustmentMaskChannelValue({
              clipId,
              adjustmentMaskId,
              channel: channel as MaskAnimatableChannel,
              value: nextVal,
              coalesceKey: `mam:${clipId}:${adjustmentMaskId}:${channel}:${playheadTick}`,
            });
          } else {
            setVideoChannelValue({
              clipId,
              channel,
              value: nextVal,
              coalesceKey: `mch:${clipId}:${channel}:${playheadTick}`,
            });
          }
        }}
      />
    </div>
  );
};

export const MotionInspector: React.FC = () => {
  const doc = useEditorStore((s) => s.document);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const selectedKeyframe = useEditorStore((s) => s.selectedKeyframe);

  const updateVideoClip = useEditorStore((s) => s.updateVideoClip);
  const updateAudioClip = useEditorStore((s) => s.updateAudioClip);
  const setVideoClipTransition = useEditorStore((s) => s.setVideoClipTransition);
  const setAudioVolumeKeyframe = useEditorStore((s) => s.setAudioVolumeKeyframe);
  const editKeyframe = useEditorStore((s) => s.editKeyframe);
  const syncClipFromPhoto = useEditorStore((s) => s.syncClipFromPhoto);
  const pushClipToPhoto = useEditorStore((s) => s.pushClipToPhoto);
  const applyMotionPreset = useEditorStore((s) => s.applyMotionPreset);
  const unlinkSelectedClip = useEditorStore((s) => s.unlinkSelectedClip);
  const placeLayerOnTimeline = useEditorStore((s) => s.placeLayerOnTimeline);

  const setPlayheadTick = useEditorStore((s) => s.setPlayheadTick);
  const setSelectedKeyframe = useEditorStore((s) => s.setSelectedKeyframe);
  const [uniformScale, setUniformScale] = useState(true);
  const [audioSegmentSide, setAudioSegmentSide] = useState<'outgoing' | 'incoming'>('outgoing');

  const tl = doc.timeline;

  const selectedAudioClip = useMemo(() => {
    if (!tl || selectedClipIds.length === 0) return null;
    return tl.audioClips.find((a) => selectedClipIds.includes(a.id)) ?? null;
  }, [tl, selectedClipIds]);

  const selectedVideoClip = useMemo(() => {
    if (!tl) return null;
    if (selectedClipIds.length > 0) {
      const byClipId = tl.videoClips.find((c) => selectedClipIds.includes(c.id));
      if (byClipId) return byClipId;
      // Do not shadow an explicitly selected audio clip with a stale layer selection
      if (selectedAudioClip) return null;
    }
    if (selectedLayerIds.length > 0) {
      const primaryLayerId = selectedLayerIds[selectedLayerIds.length - 1];
      return (
        tl.videoClips.find(
          (c) =>
            c.layerId === primaryLayerId &&
            playheadTick >= c.inTick &&
            playheadTick < c.outTick
        ) ??
        tl.videoClips.find((c) => c.layerId === primaryLayerId) ??
        null
      );
    }
    return null;
  }, [tl, selectedClipIds, selectedAudioClip, selectedLayerIds, playheadTick]);

  const selectedLayer = useMemo(() => {
    if (!selectedVideoClip) return null;
    return doc.layers.find((l) => l.id === selectedVideoClip.layerId) ?? null;
  }, [doc.layers, selectedVideoClip]);

  const evaluated = useMemo(() => {
    if (!tl || !selectedVideoClip || !selectedLayer) return null;
    const track =
      tl.tracks.find((t) => t.id === selectedVideoClip.trackId) ?? tl.tracks[0];
    if (!track) return null;
    return evaluateSingleVideoClipAtTick(
      doc,
      selectedVideoClip,
      track,
      selectedLayer,
      playheadTick
    );
  }, [doc, tl, selectedVideoClip, selectedLayer, playheadTick]);

  // Active keyframe for Bezier Speed Graph editor (video channels & adjustment masks)
  const activeKeyframeInfo = useMemo(() => {
    if (!tl) return null;
    if (selectedKeyframe && selectedKeyframe.clipKind === 'video') {
      const vc = tl.videoClips.find((c) => c.id === selectedKeyframe.clipId);
      if (vc && selectedKeyframe.adjustmentMaskId) {
        const list =
          vc.adjustmentMaskKeyframes?.[selectedKeyframe.adjustmentMaskId]?.[
            selectedKeyframe.channel as MaskAnimatableChannel
          ];
        const kf = list?.find((k) => k.id === selectedKeyframe.keyframeId);
        if (kf) {
          const ownerLayer = doc.layers.find((l) => l.id === vc.layerId);
          const amName =
            ownerLayer?.adjustmentMasks?.find(
              (m) => m.id === selectedKeyframe.adjustmentMaskId
            )?.name ?? 'Adj Mask';
          return {
            clipKind: 'video' as const,
            clipId: vc.id,
            channel: selectedKeyframe.channel,
            adjustmentMaskId: selectedKeyframe.adjustmentMaskId,
            displayLabel: `${amName} · ${selectedKeyframe.channel}`,
            keyframe: kf,
          };
        }
      } else if (vc) {
        const list = vc.keyframes[selectedKeyframe.channel as VideoAnimatableChannel];
        const kf = list?.find((k) => k.id === selectedKeyframe.keyframeId);
        if (kf) {
          return {
            clipKind: 'video' as const,
            clipId: vc.id,
            channel: selectedKeyframe.channel,
            adjustmentMaskId: undefined,
            displayLabel: selectedKeyframe.channel,
            keyframe: kf,
          };
        }
      }
    }
    if (selectedVideoClip) {
      for (const [ch, list] of Object.entries(selectedVideoClip.keyframes) as Array<
        [VideoAnimatableChannel, typeof selectedVideoClip.keyframes.x]
      >) {
        if (!list || list.length === 0) continue;
        const exact = list.find((k) => k.tick === playheadTick) ?? list[0];
        if (exact) {
          return {
            clipKind: 'video' as const,
            clipId: selectedVideoClip.id,
            channel: ch,
            adjustmentMaskId: undefined,
            displayLabel: ch,
            keyframe: exact,
          };
        }
      }
      if (selectedVideoClip.adjustmentMaskKeyframes) {
        for (const [amId, chMap] of Object.entries(
          selectedVideoClip.adjustmentMaskKeyframes
        )) {
          for (const [ch, list] of Object.entries(chMap) as Array<
            [MaskAnimatableChannel, typeof selectedVideoClip.keyframes.x]
          >) {
            if (!list || list.length === 0) continue;
            const exact = list.find((k) => k.tick === playheadTick) ?? list[0];
            if (exact) {
              const amName =
                selectedLayer?.adjustmentMasks?.find((m) => m.id === amId)?.name ??
                'Adj Mask';
              return {
                clipKind: 'video' as const,
                clipId: selectedVideoClip.id,
                channel: ch,
                adjustmentMaskId: amId,
                displayLabel: `${amName} · ${ch}`,
                keyframe: exact,
              };
            }
          }
        }
      }
    }
    return null;
  }, [
    doc.layers,
    tl,
    selectedKeyframe,
    selectedVideoClip,
    selectedLayer,
    playheadTick,
  ]);

  if (!tl) return null;

  // Audio-only clip inspector
  if (selectedAudioClip && !selectedVideoClip) {
    const sortedVolKfs = selectedAudioClip.keyframes.volume?.length
      ? sortKeyframes(selectedAudioClip.keyframes.volume)
      : [];
    const hasVolKf = sortedVolKfs.length > 0;
    const isPlayheadInClip =
      playheadTick >= selectedAudioClip.inTick && playheadTick <= selectedAudioClip.outTick;
    const clampedTargetTick = Math.max(
      selectedAudioClip.inTick,
      Math.min(selectedAudioClip.outTick, playheadTick)
    );
    const rawGain = evaluateChannel(sortedVolKfs, clampedTargetTick, selectedAudioClip.gain);
    const effectiveGain = evaluateAudioClipGainAtTick(
      selectedAudioClip,
      Math.min(selectedAudioClip.outTick - 0.1, clampedTargetTick)
    );
    const sliderGain = hasVolKf ? rawGain : selectedAudioClip.gain;
    const fadeDiffers =
      isPlayheadInClip && Math.abs(effectiveGain - sliderGain) > 0.008;

    const { prev: prevVol, at: atVol, next: nextVol } = getKeyframeNeighbors(
      sortedVolKfs,
      clampedTargetTick
    );

    const clipDurTicks = Math.max(60, selectedAudioClip.outTick - selectedAudioClip.inTick);
    const clipDurSec = clipDurTicks / TICKS_PER_SECOND;
    const fadeInSec = selectedAudioClip.fadeInTicks / TICKS_PER_SECOND;
    const fadeOutSec = selectedAudioClip.fadeOutTicks / TICKS_PER_SECOND;
    const fadeInCurve: AudioFadeCurve = selectedAudioClip.fadeInCurve ?? 'linear';
    const fadeOutCurve: AudioFadeCurve = selectedAudioClip.fadeOutCurve ?? 'linear';
    const maxFadeSliderSec = Math.max(1, Math.round(clipDurSec * 20) / 20);

    // Resolve active audio curve segment (always edits a real [fromKf -> toKf] transition!)
    let audioSegment: {
      fromKf: Keyframe;
      toKf: Keyframe;
      role: 'outgoing' | 'incoming';
      canSwitchSide: boolean;
    } | null = null;

    if (sortedVolKfs.length >= 2) {
      let selIdx = -1;
      if (
        selectedKeyframe?.clipKind === 'audio' &&
        selectedKeyframe.clipId === selectedAudioClip.id
      ) {
        selIdx = sortedVolKfs.findIndex((k) => k.id === selectedKeyframe.keyframeId);
      }

      if (selIdx >= 0) {
        const isFirst = selIdx === 0;
        const isLast = selIdx === sortedVolKfs.length - 1;
        const canSwitchSide = !isFirst && !isLast;
        if (isLast || (canSwitchSide && audioSegmentSide === 'incoming')) {
          audioSegment = {
            fromKf: sortedVolKfs[selIdx - 1],
            toKf: sortedVolKfs[selIdx],
            role: 'incoming',
            canSwitchSide,
          };
        } else {
          audioSegment = {
            fromKf: sortedVolKfs[selIdx],
            toKf: sortedVolKfs[selIdx + 1],
            role: 'outgoing',
            canSwitchSide,
          };
        }
      } else {
        // Select the segment actively containing the playhead (never silently defaulting to index 0!)
        let segIdx = 0;
        for (let i = 0; i < sortedVolKfs.length - 1; i++) {
          if (clampedTargetTick >= sortedVolKfs[i].tick) {
            segIdx = i;
          }
        }
        audioSegment = {
          fromKf: sortedVolKfs[segIdx],
          toKf: sortedVolKfs[segIdx + 1],
          role: 'outgoing',
          canSwitchSide: false,
        };
      }
    }

    const applyQuickFadeInKeyframes = () => {
      const baseGain = Math.max(0.1, selectedAudioClip.gain || 1);
      const fadeDur = Math.max(
        60,
        Math.min(Math.round(clipDurTicks * 0.45), Math.round(2 * TICKS_PER_SECOND))
      );
      const tStart = selectedAudioClip.inTick;
      const tEnd = Math.min(selectedAudioClip.outTick, tStart + fadeDur);
      updateAudioClip(
        selectedAudioClip.id,
        (c) => {
          let list = upsertKeyframe(c.keyframes.volume, {
            tick: tStart,
            value: 0,
            easing: 'cubic-bezier',
            bezier: [0.35, 0.55, 0.65, 1.0], // Const Power rising
          });
          list = upsertKeyframe(list, {
            tick: tEnd,
            value: baseGain,
            easing: 'linear',
          });
          return { ...c, keyframes: { volume: list } };
        },
        'Apply Audio Fade-In Keyframes'
      );
      const nextClip = useEditorStore
        .getState()
        .document.timeline?.audioClips.find((a) => a.id === selectedAudioClip.id);
      const startKf = nextClip?.keyframes.volume?.find((k) => k.tick === tStart);
      if (startKf) {
        setSelectedKeyframe({
          clipKind: 'audio',
          clipId: selectedAudioClip.id,
          channel: 'volume',
          keyframeId: startKf.id,
        });
      }
    };

    const applyQuickFadeOutKeyframes = () => {
      const baseGain = Math.max(0.1, selectedAudioClip.gain || 1);
      const fadeDur = Math.max(
        60,
        Math.min(Math.round(clipDurTicks * 0.45), Math.round(2 * TICKS_PER_SECOND))
      );
      const tEnd = selectedAudioClip.outTick;
      const tStart = Math.max(selectedAudioClip.inTick, tEnd - fadeDur);
      updateAudioClip(
        selectedAudioClip.id,
        (c) => {
          let list = upsertKeyframe(c.keyframes.volume, {
            tick: tStart,
            value: baseGain,
            easing: 'cubic-bezier',
            bezier: [0.15, 0.62, 0.37, 0.98], // Exp Fade constant-dB decay
          });
          list = upsertKeyframe(list, {
            tick: tEnd,
            value: 0,
            easing: 'linear',
          });
          return { ...c, keyframes: { volume: list } };
        },
        'Apply Audio Fade-Out Keyframes'
      );
      const nextClip = useEditorStore
        .getState()
        .document.timeline?.audioClips.find((a) => a.id === selectedAudioClip.id);
      const startKf = nextClip?.keyframes.volume?.find((k) => k.tick === tStart);
      if (startKf) {
        setSelectedKeyframe({
          clipKind: 'audio',
          clipId: selectedAudioClip.id,
          channel: 'volume',
          keyframeId: startKf.id,
        });
      }
    };

    const applyQuickDuckDip = () => {
      const baseGain = Math.max(0.2, selectedAudioClip.gain || 1);
      const duckGain = Math.round(baseGain * 0.25 * 100) / 100;
      const ramp = Math.max(30, Math.min(Math.round(0.45 * TICKS_PER_SECOND), Math.round(clipDurTicks * 0.14)));
      const hold = Math.max(60, Math.min(Math.round(1.0 * TICKS_PER_SECOND), Math.round(clipDurTicks * 0.26)));
      const halfSpan = Math.round(hold * 0.5) + ramp;
      const center = Math.max(
        selectedAudioClip.inTick + halfSpan,
        Math.min(selectedAudioClip.outTick - halfSpan, clampedTargetTick)
      );
      const t0 = Math.max(selectedAudioClip.inTick, center - halfSpan);
      const t1 = Math.max(t0 + 10, center - Math.round(hold * 0.5));
      const t2 = Math.min(selectedAudioClip.outTick - 10, center + Math.round(hold * 0.5));
      const t3 = Math.min(selectedAudioClip.outTick, t2 + ramp);
      updateAudioClip(
        selectedAudioClip.id,
        (c) => {
          let list = upsertKeyframe(c.keyframes.volume, {
            tick: t0,
            value: baseGain,
            easing: 'cubic-bezier',
            bezier: [0.42, 0, 0.58, 1],
          });
          list = upsertKeyframe(list, { tick: t1, value: duckGain, easing: 'linear' });
          list = upsertKeyframe(list, {
            tick: t2,
            value: duckGain,
            easing: 'cubic-bezier',
            bezier: [0.42, 0, 0.58, 1],
          });
          list = upsertKeyframe(list, { tick: t3, value: baseGain, easing: 'linear' });
          return { ...c, keyframes: { volume: list } };
        },
        'Add Audio Duck Dip'
      );
    };

    const smoothAllAudioKeyframes = () => {
      if (sortedVolKfs.length < 2) return;
      updateAudioClip(
        selectedAudioClip.id,
        (c) => {
          const list = sortKeyframes(c.keyframes.volume ?? []).map((k, idx, arr) =>
            idx < arr.length - 1 && k.easing !== 'hold'
              ? {
                  ...k,
                  easing: 'cubic-bezier' as const,
                  bezier: [0.42, 0, 0.58, 1] as [number, number, number, number],
                }
              : k
          );
          return { ...c, keyframes: { volume: list } };
        },
        'Smooth All Audio Curves (Ease In-Out)'
      );
    };

    return (
      <div className="motion-inspector-root">
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Volume2 size={13} color="#34d399" />
              Audio Clip · {selectedAudioClip.name}
            </span>
          </div>

          <div className="motion-meta-pills">
            <span>
              In {formatTimecode(selectedAudioClip.inTick, tl.fps)} → Out{' '}
              {formatTimecode(selectedAudioClip.outTick, tl.fps)} ({clipDurSec.toFixed(1)}s)
            </span>
            {selectedAudioClip.linkedVideoClipId && (
              <button
                type="button"
                className="mini-chip"
                onClick={unlinkSelectedClip}
                title="Unlink audio from video clip"
              >
                <Unlink2 size={11} /> Unlink
              </button>
            )}
          </div>

          {!isPlayheadInClip && (
            <div className="audio-playhead-notice">
              <span>Playhead is outside this clip</span>
              <button
                type="button"
                className="mini-chip"
                onClick={() => setPlayheadTick(selectedAudioClip.inTick)}
              >
                Jump In
              </button>
            </div>
          )}

          {/* Volume Gain & Keyframe Navigation */}
          <div className="motion-channel-row" style={{ marginTop: 10 }}>
            <div className="motion-channel-head">
              <button
                type="button"
                className={`stopwatch-btn ${hasVolKf ? 'armed' : ''}`}
                title={
                  hasVolKf
                    ? 'Disable Volume animation (bake current gain & clear keyframes)'
                    : 'Enable Volume keyframe animation'
                }
                onClick={() => {
                  if (hasVolKf) {
                    updateAudioClip(
                      selectedAudioClip.id,
                      (c) => ({
                        ...c,
                        gain: Math.max(0, Math.min(2, rawGain)),
                        keyframes: {},
                      }),
                      'Disable Audio Volume Keyframes'
                    );
                    setSelectedKeyframe(null);
                  } else {
                    setAudioVolumeKeyframe(
                      selectedAudioClip.id,
                      clampedTargetTick,
                      selectedAudioClip.gain
                    );
                  }
                }}
              >
                <Timer size={12} />
              </button>
              <span className="motion-channel-label">Volume Gain</span>
              <div className="kf-nav-cluster">
                <button
                  type="button"
                  className="kf-nav-btn"
                  disabled={!prevVol}
                  title="Previous Volume Keyframe"
                  onClick={() => {
                    if (!prevVol) return;
                    setPlayheadTick(prevVol.tick);
                    setSelectedKeyframe({
                      clipKind: 'audio',
                      clipId: selectedAudioClip.id,
                      channel: 'volume',
                      keyframeId: prevVol.id,
                    });
                  }}
                >
                  <ChevronLeft size={11} />
                </button>
                <button
                  type="button"
                  className={`kf-diamond-btn ${atVol ? 'active' : ''}`}
                  title={
                    atVol
                      ? 'Remove Volume Keyframe at Playhead'
                      : 'Add Volume Keyframe at Playhead (clamped inside clip)'
                  }
                  onClick={() => {
                    if (atVol) {
                      editKeyframe({
                        clipKind: 'audio',
                        clipId: selectedAudioClip.id,
                        channel: 'volume',
                        action: { type: 'remove', keyframeIdOrTick: atVol.id },
                      });
                      setSelectedKeyframe(null);
                    } else {
                      if (!isPlayheadInClip) setPlayheadTick(clampedTargetTick);
                      setAudioVolumeKeyframe(selectedAudioClip.id, clampedTargetTick, rawGain);
                    }
                  }}
                >
                  <Diamond size={10} fill={atVol ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="kf-nav-btn"
                  disabled={!nextVol}
                  title="Next Volume Keyframe"
                  onClick={() => {
                    if (!nextVol) return;
                    setPlayheadTick(nextVol.tick);
                    setSelectedKeyframe({
                      clipKind: 'audio',
                      clipId: selectedAudioClip.id,
                      channel: 'volume',
                      keyframeId: nextVol.id,
                    });
                  }}
                >
                  <ChevronRight size={11} />
                </button>
              </div>
              <span className="motion-channel-val" title={formatGainDb(sliderGain)}>
                {Math.round(sliderGain * 100)}%
              </span>
            </div>
            <input
              className="motion-channel-slider"
              type="range"
              min={0}
              max={2}
              step={0.02}
              value={sliderGain}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (hasVolKf) {
                  setAudioVolumeKeyframe(
                    selectedAudioClip.id,
                    clampedTargetTick,
                    v,
                    `avol:${selectedAudioClip.id}:${clampedTargetTick}`
                  );
                } else {
                  updateAudioClip(
                    selectedAudioClip.id,
                    (c) => ({ ...c, gain: v }),
                    'Adjust Audio Volume',
                    `again:${selectedAudioClip.id}`
                  );
                }
              }}
            />
            <div className="audio-gain-subrow">
              <span>Level: {formatGainDb(sliderGain)}</span>
              {fadeDiffers && (
                <span className="audio-effective-badge">
                  Output w/ Fade: {Math.round(effectiveGain * 100)}% ({formatGainDb(effectiveGain)})
                </span>
              )}
            </div>
          </div>

          {/* Fade In Duration + Curve Shape */}
          <div className="motion-channel-row">
            <div className="motion-channel-head">
              <span className="motion-channel-label">Fade In</span>
              <span className="motion-channel-val">{fadeInSec.toFixed(2)}s</span>
            </div>
            <input
              className="motion-channel-slider"
              type="range"
              min={0}
              max={maxFadeSliderSec}
              step={0.05}
              value={Math.min(maxFadeSliderSec, fadeInSec)}
              onChange={(e) =>
                updateAudioClip(
                  selectedAudioClip.id,
                  (c) => ({
                    ...c,
                    fadeInTicks: Math.round(Number(e.target.value) * TICKS_PER_SECOND),
                  }),
                  'Adjust Fade In',
                  `afadein:${selectedAudioClip.id}`
                )
              }
            />
            <div className="audio-fade-curve-pills">
              {AUDIO_FADE_CURVE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`mini-chip ${fadeInCurve === opt.id ? 'active' : ''}`}
                  title={opt.description}
                  onClick={() =>
                    updateAudioClip(
                      selectedAudioClip.id,
                      (c) => ({ ...c, fadeInCurve: opt.id }),
                      `Set Fade In Curve (${opt.label})`
                    )
                  }
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
          </div>

          {/* Fade Out Duration + Curve Shape */}
          <div className="motion-channel-row">
            <div className="motion-channel-head">
              <span className="motion-channel-label">Fade Out</span>
              <span className="motion-channel-val">{fadeOutSec.toFixed(2)}s</span>
            </div>
            <input
              className="motion-channel-slider"
              type="range"
              min={0}
              max={maxFadeSliderSec}
              step={0.05}
              value={Math.min(maxFadeSliderSec, fadeOutSec)}
              onChange={(e) =>
                updateAudioClip(
                  selectedAudioClip.id,
                  (c) => ({
                    ...c,
                    fadeOutTicks: Math.round(Number(e.target.value) * TICKS_PER_SECOND),
                  }),
                  'Adjust Fade Out',
                  `afadeout:${selectedAudioClip.id}`
                )
              }
            />
            <div className="audio-fade-curve-pills">
              {AUDIO_FADE_CURVE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`mini-chip ${fadeOutCurve === opt.id ? 'active' : ''}`}
                  title={opt.description}
                  onClick={() =>
                    updateAudioClip(
                      selectedAudioClip.id,
                      (c) => ({ ...c, fadeOutCurve: opt.id }),
                      `Set Fade Out Curve (${opt.label})`
                    )
                  }
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
          </div>

          {/* Speed & Reverse */}
          <div className="motion-channel-row">
            <div className="motion-channel-head">
              <span className="motion-channel-label">Speed</span>
              <span className="motion-channel-val">
                {selectedAudioClip.speed.toFixed(2)}×
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                className="motion-channel-slider"
                type="range"
                min={0.25}
                max={4}
                step={0.05}
                value={Math.abs(selectedAudioClip.speed)}
                onChange={(e) => {
                  const sign = selectedAudioClip.speed < 0 ? -1 : 1;
                  updateAudioClip(
                    selectedAudioClip.id,
                    (c) => ({ ...c, speed: sign * Number(e.target.value) }),
                    'Adjust Audio Speed',
                    `aspeed:${selectedAudioClip.id}`
                  );
                }}
              />
              <button
                type="button"
                className={`mini-chip ${selectedAudioClip.speed < 0 ? 'active' : ''}`}
                onClick={() =>
                  updateAudioClip(
                    selectedAudioClip.id,
                    (c) => ({ ...c, speed: -c.speed }),
                    'Reverse Audio Clip'
                  )
                }
              >
                <Rewind size={11} /> Rev
              </button>
            </div>
          </div>
        </div>

        {/* Audio Keyframe Timestamps & Quick Envelopes */}
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span>Volume Keyframe Timestamps ({sortedVolKfs.length})</span>
          </div>

          <div className="audio-quick-envelope-bar">
            <button
              type="button"
              className="mini-chip"
              title="Insert Constant-Power Fade-In keyframes at clip start"
              onClick={applyQuickFadeInKeyframes}
            >
              + Fade In
            </button>
            <button
              type="button"
              className="mini-chip"
              title="Insert Exponential (dB) Fade-Out keyframes at clip end"
              onClick={applyQuickFadeOutKeyframes}
            >
              + Fade Out
            </button>
            <button
              type="button"
              className="mini-chip"
              title="Insert smooth voiceover volume duck dip around playhead"
              onClick={applyQuickDuckDip}
            >
              + Duck Dip
            </button>
            {sortedVolKfs.length >= 2 && (
              <button
                type="button"
                className="mini-chip"
                title="Apply Ease In-Out S-curve to all volume segments"
                onClick={smoothAllAudioKeyframes}
              >
                Smooth All
              </button>
            )}
          </div>

          {sortedVolKfs.length === 0 ? (
            <p className="audio-kf-empty-hint">
              Click the yellow volume line on the timeline, click ◇ above, or use a quick envelope button to place timestamped audio keyframes.
            </p>
          ) : (
            <div className="audio-kf-list">
              {sortedVolKfs.map((kf, idx) => {
                const nextKf = sortedVolKfs[idx + 1] ?? null;
                const isSel =
                  selectedKeyframe?.clipKind === 'audio' &&
                  selectedKeyframe.clipId === selectedAudioClip.id &&
                  selectedKeyframe.keyframeId === kf.id;
                const occupied = new Set(
                  sortedVolKfs.filter((o) => o.id !== kf.id).map((o) => o.tick)
                );
                return (
                  <AudioKeyframeTimestampRow
                    key={kf.id}
                    kf={kf}
                    nextKf={nextKf}
                    clipInTick={selectedAudioClip.inTick}
                    clipOutTick={selectedAudioClip.outTick}
                    fps={tl.fps}
                    isSelected={isSel}
                    isAtPlayhead={kf.tick === playheadTick}
                    occupiedTicks={occupied}
                    onSelect={() => {
                      setPlayheadTick(kf.tick);
                      setSelectedKeyframe({
                        clipKind: 'audio',
                        clipId: selectedAudioClip.id,
                        channel: 'volume',
                        keyframeId: kf.id,
                      });
                    }}
                    onMove={(nextTick, nextValue) =>
                      editKeyframe({
                        clipKind: 'audio',
                        clipId: selectedAudioClip.id,
                        channel: 'volume',
                        action: {
                          type: 'move',
                          keyframeId: kf.id,
                          nextTick,
                          nextValue,
                        },
                      })
                    }
                    onRemove={() => {
                      editKeyframe({
                        clipKind: 'audio',
                        clipId: selectedAudioClip.id,
                        channel: 'volume',
                        action: { type: 'remove', keyframeIdOrTick: kf.id },
                      });
                      if (isSel) setSelectedKeyframe(null);
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Direction-Aware Audio Segment Curve Editor */}
        {sortedVolKfs.length === 1 && (
          <div className="figma-section">
            <div className="figma-section-title-row">
              <span>Volume Curve Fitting</span>
            </div>
            <p className="audio-kf-empty-hint">
              Add a 2nd keyframe at another timestamp to shape the fade / easing curve between them.
            </p>
          </div>
        )}

        {audioSegment && (
          <div className="figma-section">
            <div className="figma-section-title-row">
              <span>Segment Curve Fitting</span>
              {audioSegment.canSwitchSide && (
                <div className="seg-pill-bar cols-2" style={{ width: 122 }}>
                  <button
                    type="button"
                    className={`seg-pill ${audioSegment.role === 'incoming' ? 'active' : ''}`}
                    onClick={() => setAudioSegmentSide('incoming')}
                  >
                    Prev Seg
                  </button>
                  <button
                    type="button"
                    className={`seg-pill ${audioSegment.role === 'outgoing' ? 'active' : ''}`}
                    onClick={() => setAudioSegmentSide('outgoing')}
                  >
                    Next Seg
                  </button>
                </div>
              )}
            </div>
            <EasingCurveEditor
              mode="audio"
              easing={audioSegment.fromKf.easing}
              bezier={audioSegment.fromKf.bezier}
              fromValue={audioSegment.fromKf.value}
              toValue={audioSegment.toKf.value}
              fromTimeLabel={formatTimecode(audioSegment.fromKf.tick, tl.fps)}
              toTimeLabel={formatTimecode(audioSegment.toKf.tick, tl.fps)}
              fromValueLabel={`${Math.round(audioSegment.fromKf.value * 100)}%`}
              toValueLabel={`${Math.round(audioSegment.toKf.value * 100)}%`}
              durationSec={
                (audioSegment.toKf.tick - audioSegment.fromKf.tick) / TICKS_PER_SECOND
              }
              segmentRole={audioSegment.role}
              onChange={(easing, bezier) =>
                editKeyframe({
                  clipKind: 'audio',
                  clipId: selectedAudioClip.id,
                  channel: 'volume',
                  action: {
                    type: 'easing',
                    keyframeId: audioSegment!.fromKf.id,
                    easing,
                    bezier,
                  },
                  coalesceKey: `kf-ease:${audioSegment!.fromKf.id}`,
                })
              }
            />
          </div>
        )}
      </div>
    );
  }

  if (!selectedVideoClip || !selectedLayer || !evaluated) {
    const selectedUnplacedLayer =
      selectedLayerIds.length > 0
        ? doc.layers.find((l) => l.id === selectedLayerIds[selectedLayerIds.length - 1])
        : undefined;

    if (selectedUnplacedLayer) {
      return (
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span>Effect Controls · Motion</span>
            <span className="layer-tag-pill off-timeline" style={{ cursor: 'default' }}>
              Off Timeline
            </span>
          </div>
          <p
            style={{
              fontSize: 11.5,
              color: 'var(--text-muted)',
              margin: '0 0 10px 0',
              lineHeight: 1.5,
            }}
          >
            <strong style={{ color: 'var(--text-primary)' }}>
              {selectedUnplacedLayer.name}
            </strong>{' '}
            is preserved safely in Photo Studio / Craft Layers but currently has no clip on
            the timeline. Add it to animate motion, masks, speed, or transitions.
          </p>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => placeLayerOnTimeline(selectedUnplacedLayer.id)}
          >
            <Plus size={12} />
            <span>Add to Timeline at Playhead</span>
          </button>
        </div>
      );
    }

    return (
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Effect Controls · Motion</span>
        </div>
        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: 0, lineHeight: 1.5 }}>
          Select any photo scrap, video clip, or audio clip on the timeline or monitor to
          choreograph keyframes, Bezier easing, animated masks, speed, and transitions.
        </p>
      </div>
    );
  }

  const speedAbs = Math.abs(selectedVideoClip.speed);
  const isReverse = selectedVideoClip.speed < 0;

  return (
    <div className="motion-inspector-root">
      {/* Photo <-> Video Sync Banner */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Photo ↔ Video Transform Sync</span>
          <span
            className={`sync-status-pill ${
              selectedVideoClip.syncTransformWithPhoto ? 'linked' : 'independent'
            }`}
          >
            {selectedVideoClip.syncTransformWithPhoto ? (
              <>
                <Link2 size={10} /> Synced
              </>
            ) : (
              'Independent'
            )}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ flex: 1 }}
            title="Reset Video transform to follow Photo Studio layout"
            onClick={() => syncClipFromPhoto(selectedVideoClip.id)}
          >
            <RefreshCw size={11} />
            <span>Sync from Photo</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ flex: 1 }}
            title="Copy current Video pose back into Photo Studio layout"
            onClick={() => pushClipToPhoto(selectedVideoClip.id)}
          >
            <Upload size={11} />
            <span>Push to Photo</span>
          </button>
        </div>
      </div>

      {/* 1-Click Collage Motion Presets */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={12} color="#f59e0b" />
            Collage Motion Presets
          </span>
        </div>
        <div className="preset-motion-grid">
          {COLLAGE_MOTION_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="edge-chip"
              title={preset.description}
              onClick={() => applyMotionPreset(selectedVideoClip.id, preset.id)}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* Transform & Elevation Keyframes */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Motion & Paper Elevation</span>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 10.5,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={uniformScale}
              onChange={(e) => setUniformScale(e.target.checked)}
            />
            Lock Scale
          </label>
        </div>

        <ChannelRow
          label="Position X"
          clipId={selectedVideoClip.id}
          channel="x"
          value={evaluated.transform.x}
          min={-tl.width}
          max={tl.width * 2}
          step={1}
          unit="px"
        />
        <ChannelRow
          label="Position Y"
          clipId={selectedVideoClip.id}
          channel="y"
          value={evaluated.transform.y}
          min={-tl.height}
          max={tl.height * 2}
          step={1}
          unit="px"
        />

        {uniformScale ? (
          <div className="motion-channel-row">
            <div className="motion-channel-head">
              <button
                type="button"
                className={`stopwatch-btn ${
                  (selectedVideoClip.keyframes.scaleX?.length ?? 0) > 0 ? 'armed' : ''
                }`}
                onClick={() => {
                  useEditorStore
                    .getState()
                    .toggleChannelStopwatch(selectedVideoClip.id, 'scaleX');
                  useEditorStore
                    .getState()
                    .toggleChannelStopwatch(selectedVideoClip.id, 'scaleY');
                }}
              >
                <Timer size={12} />
              </button>
              <span className="motion-channel-label">Scale</span>
              <span className="motion-channel-val">
                {Math.round(evaluated.transform.scaleX * 100)}%
              </span>
            </div>
            <input
              className="motion-channel-slider"
              type="range"
              min={0.05}
              max={3.5}
              step={0.01}
              value={evaluated.transform.scaleX}
              onChange={(e) => {
                const v = Number(e.target.value);
                useEditorStore.getState().setVideoChannelValue({
                  clipId: selectedVideoClip.id,
                  channel: 'scaleX',
                  value: v,
                  coalesceKey: `mscale:${selectedVideoClip.id}:${playheadTick}`,
                });
                useEditorStore.getState().setVideoChannelValue({
                  clipId: selectedVideoClip.id,
                  channel: 'scaleY',
                  value: v,
                  coalesceKey: `mscaley:${selectedVideoClip.id}:${playheadTick}`,
                });
              }}
            />
          </div>
        ) : (
          <>
            <ChannelRow
              label="Scale X"
              clipId={selectedVideoClip.id}
              channel="scaleX"
              value={evaluated.transform.scaleX}
              min={0.05}
              max={3.5}
              step={0.01}
              displayMultiplier={100}
              unit="%"
            />
            <ChannelRow
              label="Scale Y"
              clipId={selectedVideoClip.id}
              channel="scaleY"
              value={evaluated.transform.scaleY}
              min={0.05}
              max={3.5}
              step={0.01}
              displayMultiplier={100}
              unit="%"
            />
          </>
        )}

        <ChannelRow
          label="Rotation"
          clipId={selectedVideoClip.id}
          channel="rotation"
          value={evaluated.transform.rotation}
          min={-Math.PI * 4}
          max={Math.PI * 4}
          step={0.01}
          displayMultiplier={180 / Math.PI}
          unit="°"
        />
        <ChannelRow
          label="Opacity"
          clipId={selectedVideoClip.id}
          channel="opacity"
          value={evaluateChannel(
            selectedVideoClip.keyframes.opacity,
            playheadTick,
            getDefaultChannelValue(doc, selectedVideoClip, selectedLayer, 'opacity')
          )}
          min={0}
          max={1}
          step={0.01}
          displayMultiplier={100}
          unit="%"
        />
        <ChannelRow
          label="Shadow Lift"
          clipId={selectedVideoClip.id}
          channel="shadowLift"
          value={evaluated.shadowOffsetY}
          min={0}
          max={48}
          step={0.5}
          unit="px"
        />
        <ChannelRow
          label="Shadow Blur"
          clipId={selectedVideoClip.id}
          channel="shadowBlur"
          value={evaluated.shadowBlur}
          min={0}
          max={64}
          step={0.5}
          unit="px"
        />
      </div>

      {/* GPU Animated Color & Develop Mix */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Animated Color & Develop Mix</span>
        </div>
        <ChannelRow
          label="Develop Mix"
          clipId={selectedVideoClip.id}
          channel="developMix"
          value={evaluated.gpuColor.developMix}
          min={0}
          max={1}
          step={0.01}
          displayMultiplier={100}
          unit="%"
        />
        <ChannelRow
          label="Exposure"
          clipId={selectedVideoClip.id}
          channel="exposure"
          value={evaluated.gpuColor.exposure}
          min={-2.5}
          max={2.5}
          step={0.05}
          unit=" EV"
        />
        <ChannelRow
          label="Contrast"
          clipId={selectedVideoClip.id}
          channel="contrast"
          value={evaluated.gpuColor.contrast}
          min={-100}
          max={100}
          step={1}
        />
        <ChannelRow
          label="Saturation"
          clipId={selectedVideoClip.id}
          channel="saturation"
          value={evaluated.gpuColor.saturation}
          min={-100}
          max={100}
          step={1}
        />
        <ChannelRow
          label="Temperature"
          clipId={selectedVideoClip.id}
          channel="temperature"
          value={evaluated.gpuColor.temperature}
          min={-100}
          max={100}
          step={1}
        />
        <ChannelRow
          label="Gaussian Blur"
          clipId={selectedVideoClip.id}
          channel="blur"
          value={evaluated.gpuColor.blur}
          min={0}
          max={30}
          step={0.5}
          unit="px"
        />
      </div>

      {/* Animated Layer Mask Transform (shown whenever a Layer Mask is present) */}
      {selectedLayer.layerMask && (() => {
        const assetMeta = doc.assets[selectedLayer.assetId];
        const maskRangeX = Math.max(
          512,
          Math.round(assetMeta?.width ?? 0),
          Math.round(Math.abs(selectedLayer.transform.anchorX) * 2)
        );
        const maskRangeY = Math.max(
          512,
          Math.round(assetMeta?.height ?? 0),
          Math.round(Math.abs(selectedLayer.transform.anchorY) * 2)
        );
        return (
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span>Animated Layer Mask Transform</span>
          </div>
          <ChannelRow
            label="Mask X"
            clipId={selectedVideoClip.id}
            channel="maskX"
            value={evaluated.layerMaskTransform.x}
            min={-maskRangeX}
            max={maskRangeX}
            step={1}
            unit="px"
          />
          <ChannelRow
            label="Mask Y"
            clipId={selectedVideoClip.id}
            channel="maskY"
            value={evaluated.layerMaskTransform.y}
            min={-maskRangeY}
            max={maskRangeY}
            step={1}
            unit="px"
          />
          <ChannelRow
            label="Mask Scale X"
            clipId={selectedVideoClip.id}
            channel="maskScaleX"
            value={evaluated.layerMaskTransform.scaleX}
            min={0.1}
            max={3}
            step={0.02}
            displayMultiplier={100}
            unit="%"
          />
          <ChannelRow
            label="Mask Scale Y"
            clipId={selectedVideoClip.id}
            channel="maskScaleY"
            value={evaluated.layerMaskTransform.scaleY}
            min={0.1}
            max={3}
            step={0.02}
            displayMultiplier={100}
            unit="%"
          />
          <ChannelRow
            label="Mask Rotation"
            clipId={selectedVideoClip.id}
            channel="maskRotation"
            value={evaluated.layerMaskTransform.rotation}
            min={-Math.PI * 2}
            max={Math.PI * 2}
            step={0.02}
            displayMultiplier={180 / Math.PI}
            unit="°"
          />
          <ChannelRow
            label="Mask Opacity"
            clipId={selectedVideoClip.id}
            channel="maskOpacity"
            value={evaluated.layerMaskTransform.opacity}
            min={0}
            max={1}
            step={0.01}
            displayMultiplier={100}
            unit="%"
          />
        </div>
        );
      })()}

      {/* Animated Adjustment Mask Transforms (shown whenever Adjustment Masks exist) */}
      {(selectedLayer.adjustmentMasks?.length ?? 0) > 0 && (
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span>Animated Adjustment Masks</span>
          </div>
          {(selectedLayer.adjustmentMasks ?? []).map((am) => {
            const mt = evaluated.adjustmentMaskTransforms[am.id] ?? {
              x: 0,
              y: 0,
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              opacity: am.opacity,
              isIdentity: true,
            };
            const assetMeta = doc.assets[selectedLayer.assetId];
            const rangeX = Math.max(
              512,
              Math.round(assetMeta?.width ?? 0),
              Math.round(Math.abs(selectedLayer.transform.anchorX) * 2)
            );
            const rangeY = Math.max(
              512,
              Math.round(assetMeta?.height ?? 0),
              Math.round(Math.abs(selectedLayer.transform.anchorY) * 2)
            );
            return (
              <div key={am.id} className="motion-adj-mask-group">
                <div className="motion-adj-mask-header">
                  <span>{am.name}</span>
                  {!am.enabled && (
                    <span className="motion-adj-mask-muted-badge">Off</span>
                  )}
                </div>
                <ChannelRow
                  label="Mask X"
                  clipId={selectedVideoClip.id}
                  channel="maskX"
                  adjustmentMaskId={am.id}
                  value={mt.x}
                  min={-rangeX}
                  max={rangeX}
                  step={1}
                  unit="px"
                />
                <ChannelRow
                  label="Mask Y"
                  clipId={selectedVideoClip.id}
                  channel="maskY"
                  adjustmentMaskId={am.id}
                  value={mt.y}
                  min={-rangeY}
                  max={rangeY}
                  step={1}
                  unit="px"
                />
                <ChannelRow
                  label="Mask Scale X"
                  clipId={selectedVideoClip.id}
                  channel="maskScaleX"
                  adjustmentMaskId={am.id}
                  value={mt.scaleX}
                  min={0.1}
                  max={3}
                  step={0.02}
                  displayMultiplier={100}
                  unit="%"
                />
                <ChannelRow
                  label="Mask Scale Y"
                  clipId={selectedVideoClip.id}
                  channel="maskScaleY"
                  adjustmentMaskId={am.id}
                  value={mt.scaleY}
                  min={0.1}
                  max={3}
                  step={0.02}
                  displayMultiplier={100}
                  unit="%"
                />
                <ChannelRow
                  label="Mask Rotation"
                  clipId={selectedVideoClip.id}
                  channel="maskRotation"
                  adjustmentMaskId={am.id}
                  value={mt.rotation}
                  min={-Math.PI * 2}
                  max={Math.PI * 2}
                  step={0.02}
                  displayMultiplier={180 / Math.PI}
                  unit="°"
                />
                <ChannelRow
                  label="Mask Opacity"
                  clipId={selectedVideoClip.id}
                  channel="maskOpacity"
                  adjustmentMaskId={am.id}
                  value={mt.opacity}
                  min={0}
                  max={1}
                  step={0.01}
                  displayMultiplier={100}
                  unit="%"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Clip Timing, Speed, Stop-Motion & Transitions */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Speed, Stop-Motion & Transitions</span>
          {selectedVideoClip.linkedAudioClipId && (
            <button
              type="button"
              className="mini-chip"
              onClick={unlinkSelectedClip}
              title="Unlink embedded audio clip"
            >
              <Unlink2 size={10} /> Unlink Audio
            </button>
          )}
        </div>

        <div className="motion-channel-row">
          <div className="motion-channel-head">
            <span className="motion-channel-label">Clip Speed</span>
            <span className="motion-channel-val">
              {selectedVideoClip.speed.toFixed(2)}×
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="motion-channel-slider"
              type="range"
              min={0.25}
              max={4}
              step={0.05}
              value={speedAbs}
              onChange={(e) => {
                const sign = isReverse ? -1 : 1;
                updateVideoClip(
                  selectedVideoClip.id,
                  (c) => ({ ...c, speed: sign * Number(e.target.value) }),
                  'Adjust Clip Speed',
                  `vspeed:${selectedVideoClip.id}`
                );
              }}
            />
            <button
              type="button"
              className={`mini-chip ${isReverse ? 'active' : ''}`}
              title="Reverse playback direction"
              onClick={() =>
                updateVideoClip(
                  selectedVideoClip.id,
                  (c) => ({ ...c, speed: -c.speed }),
                  'Reverse Clip'
                )
              }
            >
              <Rewind size={11} /> Rev
            </button>
          </div>
        </div>

        <div className="figma-select-group" style={{ marginTop: 8 }}>
          <span className="figma-field-label">Stop-Motion FPS</span>
          <select
            className="figma-select"
            value={selectedVideoClip.stopMotionFps ?? 0}
            onChange={(e) => {
              const v = Number(e.target.value);
              updateVideoClip(
                selectedVideoClip.id,
                (c) => ({ ...c, stopMotionFps: v > 0 ? v : undefined }),
                'Set Stop-Motion FPS'
              );
            }}
          >
            <option value={0}>Smooth (Sequence FPS)</option>
            <option value={6}>6 fps (Chunky Cutout)</option>
            <option value={8}>8 fps (Paper Flutter)</option>
            <option value={12}>12 fps (Stop-Motion)</option>
            <option value={15}>15 fps (Zine)</option>
          </select>
        </div>

        {(['in', 'out'] as const).map((edge) => {
          const trans =
            edge === 'in'
              ? selectedVideoClip.transitionIn
              : selectedVideoClip.transitionOut;
          return (
            <div key={edge} className="figma-select-group" style={{ marginTop: 8 }}>
              <span className="figma-field-label">
                Transition {edge === 'in' ? 'In' : 'Out'}
              </span>
              <select
                className="figma-select"
                value={trans?.kind ?? 'none'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'none') {
                    setVideoClipTransition(selectedVideoClip.id, edge, undefined);
                  } else {
                    setVideoClipTransition(selectedVideoClip.id, edge, {
                      kind: val as ClipTransition['kind'],
                      durationTicks: trans?.durationTicks ?? Math.round(0.5 * TICKS_PER_SECOND),
                    });
                  }
                }}
              >
                <option value="none">None (Hard Cut)</option>
                <option value="cross-dissolve">Cross-Dissolve (0.5s)</option>
                <option value="dip-to-black">Dip to Black (0.5s)</option>
              </select>
            </div>
          );
        })}
      </div>

      {/* Bezier Speed Graph Curve Editor (for selected or active keyframe) */}
      {activeKeyframeInfo && (
        <div className="figma-section">
          <div className="figma-section-title-row">
            <span>
              Keyframe Easing · {activeKeyframeInfo.displayLabel} @{' '}
              {formatTimecode(activeKeyframeInfo.keyframe.tick, tl.fps)}
            </span>
          </div>
          <EasingCurveEditor
            easing={activeKeyframeInfo.keyframe.easing}
            bezier={activeKeyframeInfo.keyframe.bezier}
            onChange={(easing, bezier) =>
              editKeyframe({
                clipKind: activeKeyframeInfo.clipKind,
                clipId: activeKeyframeInfo.clipId,
                channel: activeKeyframeInfo.channel,
                adjustmentMaskId: activeKeyframeInfo.adjustmentMaskId,
                action: {
                  type: 'easing',
                  keyframeId: activeKeyframeInfo.keyframe.id,
                  easing,
                  bezier,
                },
                coalesceKey: `kf-ease:${activeKeyframeInfo.keyframe.id}`,
              })
            }
          />
        </div>
      )}
    </div>
  );
};
