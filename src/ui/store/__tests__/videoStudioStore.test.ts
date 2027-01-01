import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHistoryState } from '@core/commands/history';
import {
  TICKS_PER_SECOND,
  createDefaultColorAdjustments,
  createEmptyDocument,
  createFullPhotoLayer,
  type AudioClip,
  type ProjectDocument,
} from '@core/document/types';
import { hydrateProjectDocument } from '@core/document/migrations';
import { sourceToCanvas } from '@core/geometry/polygon';
import {
  evaluateAudioClipGainAtTick,
  evaluateVideoFrameAtTick,
  isLayerAnimatedInVideo,
  photoTransformToVideoTransform,
} from '@core/timeline/evaluator';
import { registerDefaultPlugins } from '@plugins/index';
import {
  audioGainToLocalY,
  buildTimelineRowLayout,
  computeTimelineRulerSteps,
  localYToAudioGain,
  resolveNonCollidingKeyframeTick,
} from '@ui/timeline/TimelineCanvas';
import { isSupportedTimelineDropFile } from '@ui/timeline/TimelinePanel';
import {
  sliderToTimelineZoom,
  timelineZoomToSlider,
} from '@ui/timeline/TransportBar';
import {
  DEFAULT_AUDIO_TRACK_HEIGHT,
  DEFAULT_VIDEO_TRACK_HEIGHT,
  MAX_TIMELINE_ZOOM,
  MIN_TIMELINE_ZOOM,
  useEditorStore,
} from '@ui/store/useEditorStore';

function makeTwoLayerDoc(): ProjectDocument {
  const base = createEmptyDocument('Video Studio Integration');
  base.assets['asset_a'] = {
    id: 'asset_a',
    kind: 'image',
    name: 'Scrap A.png',
    mimeType: 'image/png',
    width: 600,
    height: 400,
    hash: 'hash_a',
    storageMode: 'indexeddb',
  };
  base.assets['asset_b'] = {
    id: 'asset_b',
    kind: 'image',
    name: 'Scrap B.png',
    mimeType: 'image/png',
    width: 500,
    height: 500,
    hash: 'hash_b',
    storageMode: 'indexeddb',
  };

  const layerA = createFullPhotoLayer({
    id: 'layer_a',
    asset: base.assets['asset_a'],
    name: 'Scrap A',
    canvasWidth: base.canvas.width,
    canvasHeight: base.canvas.height,
  });
  const layerB = createFullPhotoLayer({
    id: 'layer_b',
    asset: base.assets['asset_b'],
    name: 'Scrap B',
    canvasWidth: base.canvas.width,
    canvasHeight: base.canvas.height,
  });

  base.layers = [layerA, layerB];
  return hydrateProjectDocument(base);
}

describe('Video Motion Studio Store End-to-End Integration', () => {
  beforeEach(() => {
    registerDefaultPlugins();
    const doc = makeTwoLayerDoc();
    useEditorStore.setState({
      document: doc,
      workspaceMode: 'photo',
      playheadTick: 0,
      isPlaying: false,
      isLooping: true,
      snapEnabled: true,
      selectedLayerIds: ['layer_a'],
      selectedClipIds: [],
      selectedKeyframe: null,
      expandedTrackIds: [],
      inspectorTab: 'craft',
      history: createHistoryState(60),
      toasts: [],
    });
  });

  it('keeps layer visibility independent between Photo Studio and Video Motion Mode', () => {
    const store = useEditorStore.getState();

    // Switch to Video Mode and hide layer_a
    store.setWorkspaceMode('video');
    expect(useEditorStore.getState().workspaceMode).toBe('video');

    store.toggleLayerVisibility('layer_a');
    let layerA = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    expect(layerA.visibleInVideo).toBe(false);
    expect(layerA.visible).toBe(true); // Photo visibility untouched!

    // Evaluated video frame must omit layer_a while keeping layer_b
    const evHidden = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0);
    expect(evHidden.videoClips.map((c) => c.layer.id)).toEqual(['layer_b']);

    // Switch back to Photo Mode and hide layer_a there too -> independent toggle
    store.setWorkspaceMode('photo');
    store.toggleLayerVisibility('layer_a');
    layerA = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    expect(layerA.visible).toBe(false);
    expect(layerA.visibleInVideo).toBe(false);

    // Undo restores Photo visibility without re-enabling Video visibility
    store.undo();
    layerA = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    expect(layerA.visible).toBe(true);
    expect(layerA.visibleInVideo).toBe(false);
  });

  it('supports Photo <-> Video transform live sync, Video detach, Push to Photo, Sync from Photo, and Undo/Redo', () => {
    const store = useEditorStore.getState();
    const initialDoc = useEditorStore.getState().document;
    const clipA = initialDoc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;
    expect(clipA.syncTransformWithPhoto).toBe(true);

    // 1. Moving layer_a in Photo Mode automatically moves it proportionally in Video Mode
    store.updateLayerTransform('layer_a', (t) => ({ ...t, x: 1200, y: 800 }));
    const afterPhotoMoveDoc = useEditorStore.getState().document;
    const expectedVideo = photoTransformToVideoTransform(
      afterPhotoMoveDoc.layers[0].transform,
      afterPhotoMoveDoc.canvas.width,
      afterPhotoMoveDoc.canvas.height,
      afterPhotoMoveDoc.timeline!.width,
      afterPhotoMoveDoc.timeline!.height
    );
    const evSynced = evaluateVideoFrameAtTick(afterPhotoMoveDoc, 0).videoClips.find(
      (v) => v.clip.id === clipA.id
    )!;
    expect(evSynced.transform.x).toBeCloseTo(expectedVideo.x, 4);
    expect(evSynced.transform.y).toBeCloseTo(expectedVideo.y, 4);

    // 2. Interactive edit in Video Mode detaches syncTransformWithPhoto and leaves Photo untouched
    store.setWorkspaceMode('video');
    store.updateVideoTransformInteractive('layer_a', (t) => ({
      ...t,
      x: 420,
      y: 310,
      rotation: 0.25,
    }));

    const afterVideoMoveDoc = useEditorStore.getState().document;
    const updatedClipA = afterVideoMoveDoc.timeline!.videoClips.find(
      (c) => c.id === clipA.id
    )!;
    expect(updatedClipA.syncTransformWithPhoto).toBe(false);
    expect(afterVideoMoveDoc.layers[0].transform.x).toBe(1200); // Photo untouched!
    expect(afterVideoMoveDoc.layers[0].transform.y).toBe(800);

    // 3. Push current Video pose back into Photo Studio
    store.pushClipToPhoto(clipA.id);
    const afterPushDoc = useEditorStore.getState().document;
    expect(afterPushDoc.layers[0].transform.rotation).toBeCloseTo(0.25, 4);
    expect(afterPushDoc.layers[0].transform.x).not.toBe(1200);

    // 4. Sync from Photo restores live sync
    store.syncClipFromPhoto(clipA.id);
    const afterResyncDoc = useEditorStore.getState().document;
    expect(
      afterResyncDoc.timeline!.videoClips.find((c) => c.id === clipA.id)!
        .syncTransformWithPhoto
    ).toBe(true);

    // 5. Undo reverts Sync from Photo cleanly
    store.undo();
    expect(
      useEditorStore
        .getState()
        .document.timeline!.videoClips.find((c) => c.id === clipA.id)!
        .syncTransformWithPhoto
    ).toBe(false);
  });

  it('applies 1-click Collage Motion Presets, arms/disarms keyframe stopwatches, and tracks animation status', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    const clipA = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    expect(isLayerAnimatedInVideo(useEditorStore.getState().document, 'layer_a')).toBe(
      false
    );

    store.applyMotionPreset(clipA.id, 'drop-in');
    expect(isLayerAnimatedInVideo(useEditorStore.getState().document, 'layer_a')).toBe(
      true
    );

    const animatedClip = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!;
    expect((animatedClip.keyframes.y?.length ?? 0)).toBeGreaterThanOrEqual(2);
    expect((animatedClip.keyframes.opacity?.length ?? 0)).toBeGreaterThanOrEqual(2);

    // Disarming the Y stopwatch bakes the evaluated Y at playheadTick and clears Y keyframes
    store.setPlayheadTick(180);
    const evaluatedBeforeDisarm = evaluateVideoFrameAtTick(
      useEditorStore.getState().document,
      180
    ).videoClips.find((v) => v.clip.id === clipA.id)!;

    store.toggleChannelStopwatch(clipA.id, 'y');
    const disarmedClip = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!;
    expect(disarmedClip.keyframes.y).toBeUndefined();
    expect(disarmedClip.videoTransform?.y).toBeCloseTo(
      evaluatedBeforeDisarm.transform.y,
      3
    );

    // Re-arming creates a single keyframe at playheadTick (180)
    store.toggleChannelStopwatch(clipA.id, 'y');
    const rearmedClip = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!;
    expect(rearmedClip.keyframes.y).toHaveLength(1);
    expect(rearmedClip.keyframes.y![0].tick).toBe(180);
  });

  it('performs Razor Split (with linked audio), Ripple Delete (shifting keyframes), and atomic Undo/Redo', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');

    const doc = useEditorStore.getState().document;
    const clipA = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    // Attach a linked audio clip to clipA and add a keyframe at t = 4200 (7s)
    const linkedAudio: AudioClip = {
      id: 'aclip_linked',
      trackId: 'track_a1',
      assetId: 'asset_audio_test',
      name: 'Dialogue Track',
      inTick: clipA.inTick,
      outTick: clipA.outTick,
      sourceInTick: 0,
      speed: 1,
      gain: 1,
      fadeInTicks: 0,
      fadeOutTicks: 0,
      linkedVideoClipId: clipA.id,
      keyframes: {},
    };

    useEditorStore.setState({
      document: {
        ...doc,
        timeline: {
          ...doc.timeline!,
          videoClips: doc.timeline!.videoClips.map((c) =>
            c.id === clipA.id
              ? {
                  ...c,
                  linkedAudioClipId: linkedAudio.id,
                  keyframes: {
                    x: [
                      { id: 'kf1', tick: 600, value: 400, easing: 'linear' },
                      { id: 'kf2', tick: 4200, value: 1200, easing: 'linear' },
                    ],
                  },
                }
              : c
          ),
          audioClips: [linkedAudio],
        },
      },
      selectedClipIds: [clipA.id],
      playheadTick: 1800, // 3.0s
    });

    // Razor split at 3.0s
    store.razorSplitAtPlayhead();
    const afterSplit = useEditorStore.getState().document;
    const trackV1Clips = afterSplit.timeline!.videoClips.filter(
      (c) => c.trackId === clipA.trackId
    );
    expect(trackV1Clips).toHaveLength(2);
    expect(afterSplit.timeline!.audioClips).toHaveLength(2);
    expect(afterSplit.layers).toHaveLength(3); // layer_a cloned for right half!

    const leftV = trackV1Clips.find((c) => c.inTick === 0)!;
    const rightV = trackV1Clips.find((c) => c.inTick === 1800)!;
    expect(leftV.outTick).toBe(1800);
    expect(rightV.outTick).toBe(6000);
    expect(leftV.linkedAudioClipId).toBeTruthy();
    expect(rightV.linkedAudioClipId).toBeTruthy();
    expect(leftV.linkedAudioClipId).not.toBe(rightV.linkedAudioClipId);

    // Right half has kf2 at 4200 (plus split boundary keyframe at 1800)
    expect(rightV.keyframes.x!.some((k) => k.tick === 4200)).toBe(true);

    // Ripple delete leftV (duration = 1800 ticks) -> rightV shifts from [1800..6000] to [0..4200]
    store.selectClips([leftV.id]);
    store.rippleDeleteSelectedClip();
    const afterRipple = useEditorStore.getState().document;
    const remainingV1 = afterRipple.timeline!.videoClips.filter(
      (c) => c.trackId === clipA.trackId
    );
    expect(remainingV1).toHaveLength(1);
    expect(remainingV1[0].inTick).toBe(0);
    expect(remainingV1[0].outTick).toBe(4200);
    // Keyframe shifted left by exactly 1800 ticks: 4200 - 1800 = 2400!
    expect(remainingV1[0].keyframes.x!.some((k) => k.tick === 2400)).toBe(true);

    // Undo ripple delete + Undo razor split restores exact original 2 layers & 1 V1 clip
    store.undo();
    expect(
      useEditorStore
        .getState()
        .document.timeline!.videoClips.filter((c) => c.trackId === clipA.trackId)
    ).toHaveLength(2);

    store.undo();
    const restored = useEditorStore.getState().document;
    expect(restored.layers).toHaveLength(2);
    expect(
      restored.timeline!.videoClips.filter((c) => c.trackId === clipA.trackId)
    ).toHaveLength(1);
    expect(restored.timeline!.audioClips).toHaveLength(1);
  });

  it('rips an animated scrap cleanly in Video Mode, preserving animation & keeping Undo atomic', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');

    const doc = useEditorStore.getState().document;
    const clipA = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    // Animate layer_a X linearly from 500 at t=0 to 1100 at t=3000 -> at t=1500, x === 800
    store.setVideoChannelValue({
      clipId: clipA.id,
      channel: 'x',
      tick: 0,
      value: 500,
      forceKeyframe: true,
      easing: 'linear',
    });
    store.setVideoChannelValue({
      clipId: clipA.id,
      channel: 'x',
      tick: 3000,
      value: 1100,
      forceKeyframe: true,
      easing: 'linear',
    });
    store.setPlayheadTick(1500);

    const beforeRipEval = evaluateVideoFrameAtTick(
      useEditorStore.getState().document,
      1500
    ).videoClips.find((v) => v.clip.id === clipA.id)!;
    expect(beforeRipEval.transform.x).toBeCloseTo(800, 1);

    // Select layer_a and draw a vertical tear straight through its evaluated Video center (x = 800)
    store.selectLayers(['layer_a']);
    store.applyRipStrokes([
      [
        [800, 0],
        [800, 1080],
      ],
    ]);

    const afterRip = useEditorStore.getState().document;
    // Original layer_a replaced by 2 torn fragments (+ layer_b = 3 layers total)
    expect(afterRip.layers).toHaveLength(3);
    expect(afterRip.layers.some((l) => l.id === 'layer_a')).toBe(false);

    // Both torn fragments have VideoClips inheriting the X keyframes!
    const fragClips = afterRip.timeline!.videoClips.filter(
      (c) => c.layerId !== 'layer_b'
    );
    expect(fragClips).toHaveLength(2);
    for (const fc of fragClips) {
      expect(fc.keyframes.x).toHaveLength(2);
      expect(fc.inTick).toBe(0);
      expect(fc.outTick).toBe(6000);
    }

    // Undo atomically restores the un-ripped layer_a and single clipA
    store.undo();
    const afterUndo = useEditorStore.getState().document;
    expect(afterUndo.layers).toHaveLength(2);
    expect(afterUndo.layers.some((l) => l.id === 'layer_a')).toBe(true);
    expect(
      afterUndo.timeline!.videoClips.filter((c) => c.layerId === 'layer_a')
    ).toHaveLength(1);
  });

  it('orders Premiere tracks V_top..V1 then A1..A_bottom and expands keyframe lanes deterministically', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');

    const clipA = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;
    store.applyMotionPreset(clipA.id, 'peel');
    store.addTimelineTrack('audio'); // adds A2

    const tl = useEditorStore.getState().document.timeline!;
    const collapsed = buildTimelineRowLayout(tl, []);
    const trackNames = collapsed.rows
      .filter((r) => r.kind === 'track')
      .map((r) => (r.kind === 'track' ? r.track.name : ''));
    // Video tracks top-down (V2, V1), then audio tracks top-down (A1, A2)
    expect(trackNames).toEqual(['V2', 'V1', 'A1', 'A2']);

    const expanded = buildTimelineRowLayout(tl, [clipA.trackId]);
    const kfLanes = expanded.rows.filter((r) => r.kind === 'kf-lane');
    expect(kfLanes.length).toBeGreaterThanOrEqual(2);
    expect(expanded.totalHeight).toBeGreaterThan(collapsed.totalHeight);

    // Sequence settings enforce even dimensions & valid FPS
    store.updateSequenceSettings({ width: 1081, height: 1919, fps: 24, durationTicks: 5 * TICKS_PER_SECOND });
    const updatedTl = useEditorStore.getState().document.timeline!;
    expect(updatedTl.width % 2).toBe(0);
    expect(updatedTl.height % 2).toBe(0);
    expect(updatedTl.fps).toBe(24);
    expect(updatedTl.durationTicks).toBe(5 * TICKS_PER_SECOND);
  });

  it('unlinks linked A/V clip pairs, animates audio volume keyframes, and supports keyframe move/remove', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    const doc = useEditorStore.getState().document;
    const clipA = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    const audioClip: AudioClip = {
      id: 'aclip_1',
      trackId: 'track_a1',
      assetId: 'asset_audio_1',
      name: 'Voiceover',
      inTick: 0,
      outTick: 3000,
      sourceInTick: 0,
      speed: 1,
      gain: 1,
      fadeInTicks: 300,
      fadeOutTicks: 300,
      linkedVideoClipId: clipA.id,
      keyframes: {},
    };

    useEditorStore.setState({
      document: {
        ...doc,
        timeline: {
          ...doc.timeline!,
          videoClips: doc.timeline!.videoClips.map((c) =>
            c.id === clipA.id ? { ...c, linkedAudioClipId: audioClip.id } : c
          ),
          audioClips: [audioClip],
        },
      },
      selectedClipIds: [clipA.id],
    });

    // Unlink selected pair
    store.unlinkSelectedClip();
    const unlinkedDoc = useEditorStore.getState().document;
    expect(
      unlinkedDoc.timeline!.videoClips.find((c) => c.id === clipA.id)?.linkedAudioClipId
    ).toBeUndefined();
    expect(
      unlinkedDoc.timeline!.audioClips.find((a) => a.id === audioClip.id)?.linkedVideoClipId
    ).toBeUndefined();

    // Animate audio clip volume keyframes from 0.2 at t=600 to 1.0 at t=1800
    store.setAudioVolumeKeyframe('aclip_1', 600, 0.2);
    store.setAudioVolumeKeyframe('aclip_1', 1800, 1.0);
    const updatedAudio = useEditorStore
      .getState()
      .document.timeline!.audioClips.find((a) => a.id === 'aclip_1')!;
    expect(updatedAudio.keyframes.volume).toHaveLength(2);
    const midGain = evaluateAudioClipGainAtTick(updatedAudio, 1200);
    expect(midGain).toBeGreaterThan(0.2);
    expect(midGain).toBeLessThan(1.0);

    // Fade-in ramp at t=150 (halfway through 300-tick fade-in) scales gain cleanly
    const fadeGain = evaluateAudioClipGainAtTick(updatedAudio, 150);
    expect(fadeGain).toBeCloseTo(0.2 * 0.5, 2);

    // Move first audio keyframe to t=900 then remove it
    const firstKfId = updatedAudio.keyframes.volume![0].id;
    store.editKeyframe({
      clipKind: 'audio',
      clipId: 'aclip_1',
      channel: 'volume',
      action: { type: 'move', keyframeId: firstKfId, nextTick: 900 },
    });
    expect(
      useEditorStore
        .getState()
        .document.timeline!.audioClips[0].keyframes.volume![0].tick
    ).toBe(900);

    store.editKeyframe({
      clipKind: 'audio',
      clipId: 'aclip_1',
      channel: 'volume',
      action: { type: 'remove', keyframeIdOrTick: firstKfId },
    });
    expect(
      useEditorStore.getState().document.timeline!.audioClips[0].keyframes.volume
    ).toHaveLength(1);
  });

  it('builds distinct timeline sub-lanes for adjustmentMaskKeyframes and edits their easing cleanly', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    const doc = useEditorStore.getState().document;
    const clipA = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    // Attach an Adjustment Mask to layer_a
    useEditorStore.setState({
      document: {
        ...doc,
        layers: doc.layers.map((l) =>
          l.id === 'layer_a'
            ? {
                ...l,
                adjustmentMasks: [
                  {
                    id: 'adj_1',
                    name: 'Warm Sun',
                    maskId: 'mask_adj_1',
                    enabled: true,
                    inverted: false,
                    opacity: 1,
                    feather: 0,
                    develop: { ...createDefaultColorAdjustments(), exposure: 0.7 },
                  },
                ],
              }
            : l
        ),
      },
    });

    // Keyframe BOTH Layer Mask `maskX` and Adjustment Mask `adj_1` `maskX` + `maskOpacity`
    store.setVideoChannelValue({
      clipId: clipA.id,
      channel: 'maskX',
      tick: 0,
      value: 40,
      forceKeyframe: true,
    });
    store.toggleAdjustmentMaskStopwatch(clipA.id, 'adj_1', 'maskX', 0);
    store.setAdjustmentMaskChannelValue({
      clipId: clipA.id,
      adjustmentMaskId: 'adj_1',
      channel: 'maskX',
      tick: 600,
      value: -120,
    });
    store.setAdjustmentMaskChannelValue({
      clipId: clipA.id,
      adjustmentMaskId: 'adj_1',
      channel: 'maskOpacity',
      tick: 300,
      value: 0.45,
    });

    const curDoc = useEditorStore.getState().document;
    const expanded = buildTimelineRowLayout(
      curDoc.timeline!,
      [clipA.trackId],
      curDoc.layers
    );
    const kfLanes = expanded.rows.filter(
      (r): r is Extract<(typeof expanded.rows)[number], { kind: 'kf-lane' }> =>
        r.kind === 'kf-lane'
    );

    const baseMaskXLane = kfLanes.find(
      (r) => r.clipId === clipA.id && r.channel === 'maskX' && !r.adjustmentMaskId
    );
    const adjMaskXLane = kfLanes.find(
      (r) =>
        r.clipId === clipA.id &&
        r.channel === 'maskX' &&
        r.adjustmentMaskId === 'adj_1'
    );
    const adjMaskOpLane = kfLanes.find(
      (r) =>
        r.clipId === clipA.id &&
        r.channel === 'maskOpacity' &&
        r.adjustmentMaskId === 'adj_1'
    );

    expect(baseMaskXLane).toBeDefined();
    expect(adjMaskXLane).toBeDefined();
    expect(adjMaskXLane!.label).toBe('Warm Sun · maskX');
    expect(adjMaskOpLane).toBeDefined();
    expect(adjMaskOpLane!.label).toBe('Warm Sun · maskOpacity');

    // Update easing curve on adj_1 maskX keyframe using editKeyframe(adjustmentMaskId)
    const adjKf = curDoc.timeline!.videoClips.find((c) => c.id === clipA.id)!
      .adjustmentMaskKeyframes!['adj_1']!.maskX![0];
    store.editKeyframe({
      clipKind: 'video',
      clipId: clipA.id,
      channel: 'maskX',
      adjustmentMaskId: 'adj_1',
      action: {
        type: 'easing',
        keyframeId: adjKf.id,
        easing: 'cubic-bezier',
        bezier: [0.34, 1.56, 0.64, 1],
      },
    });
    const updatedKf = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!
      .adjustmentMaskKeyframes!['adj_1']!.maskX![0];
    expect(updatedKf.easing).toBe('cubic-bezier');
    expect(updatedKf.bezier).toEqual([0.34, 1.56, 0.64, 1]);

    // Disarming stopwatch clears adj_1 maskX lane cleanly
    store.toggleAdjustmentMaskStopwatch(clipA.id, 'adj_1', 'maskX');
    const afterDisarm = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!;
    expect(afterDisarm.adjustmentMaskKeyframes?.['adj_1']?.maskX).toBeUndefined();
    expect(afterDisarm.adjustmentMaskKeyframes?.['adj_1']?.maskOpacity).toHaveLength(1);
  });

  it('preserves Photo Studio transform when ripping or cutting a detached Video-mode clip', () => {
    const store = useEditorStore.getState();

    // 1. Place layer_a at a distinct Photo Studio framing (scaled + rotated + offset)
    store.updateLayerTransform('layer_a', (t) => ({
      ...t,
      x: 1340,
      y: 910,
      scaleX: 1.35,
      scaleY: 1.2,
      rotation: 0.42,
    }));
    const originalPhotoTransform = {
      ...useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.transform,
    };

    // 2. Switch to Video Mode and detach clipA to a totally different Video pose + animation
    store.setWorkspaceMode('video');
    const clipA = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;
    store.updateVideoTransformInteractive('layer_a', (t) => ({
      ...t,
      x: 600,
      y: 420,
      scaleX: 0.7,
      scaleY: 0.7,
      rotation: -0.3,
    }));
    store.setVideoChannelValue({
      clipId: clipA.id,
      channel: 'x',
      tick: 0,
      value: 500,
      forceKeyframe: true,
      easing: 'linear',
    });
    store.setVideoChannelValue({
      clipId: clipA.id,
      channel: 'x',
      tick: 3000,
      value: 1100,
      forceKeyframe: true,
      easing: 'linear',
    });
    store.setPlayheadTick(1500);

    const beforeRipVideo = evaluateVideoFrameAtTick(
      useEditorStore.getState().document,
      1500
    ).videoClips.find((v) => v.clip.id === clipA.id)!;
    expect(beforeRipVideo.clip.syncTransformWithPhoto).toBe(false);
    expect(beforeRipVideo.transform.x).toBeCloseTo(800, 1);

    // 3. Rip vertically right through Video center x = 800
    store.selectLayers(['layer_a']);
    store.applyRipStrokes([
      [
        [800, 0],
        [800, 1080],
      ],
    ]);

    const afterRip = useEditorStore.getState().document;
    const rippedLayers = afterRip.layers.filter((l) => l.id !== 'layer_b');
    expect(rippedLayers).toHaveLength(2);

    // Verify Photo Studio layout is 100% preserved for every fragment!
    const probeSourcePts: Array<[number, number]> = [
      [150, 120],
      [450, 280],
    ];
    for (const frag of rippedLayers) {
      expect(frag.transform.scaleX).toBeCloseTo(originalPhotoTransform.scaleX, 6);
      expect(frag.transform.scaleY).toBeCloseTo(originalPhotoTransform.scaleY, 6);
      expect(frag.transform.rotation).toBeCloseTo(originalPhotoTransform.rotation, 6);
      for (const pt of probeSourcePts) {
        const expectedPhoto = sourceToCanvas(pt, originalPhotoTransform);
        const actualPhoto = sourceToCanvas(pt, frag.transform);
        expect(actualPhoto[0]).toBeCloseTo(expectedPhoto[0], 4);
        expect(actualPhoto[1]).toBeCloseTo(expectedPhoto[1], 4);
      }
    }

    // Verify Video clips stay detached and inherit Video-space pose + X keyframes
    const rippedClips = afterRip.timeline!.videoClips.filter((c) => c.layerId !== 'layer_b');
    expect(rippedClips).toHaveLength(2);
    for (const rc of rippedClips) {
      expect(rc.syncTransformWithPhoto).toBe(false);
      expect(rc.videoTransform?.scaleX).toBeCloseTo(0.7, 5);
      expect(rc.videoTransform?.rotation).toBeCloseTo(-0.3, 5);
      expect(rc.keyframes.x).toHaveLength(2);
    }

    // 4. Undo rip, then test closed-loop cut (punch-and-split) on detached clip
    store.undo();
    store.selectLayers(['layer_a']);
    store.applyClosedLoopCut(
      [
        [740, 360],
        [860, 360],
        [860, 480],
        [740, 480],
      ],
      'punch-and-split'
    );

    const afterCut = useEditorStore.getState().document;
    const cutLayers = afterCut.layers.filter((l) => l.id !== 'layer_b');
    expect(cutLayers.length).toBeGreaterThanOrEqual(2);
    for (const cl of cutLayers) {
      expect(cl.transform.scaleX).toBeCloseTo(originalPhotoTransform.scaleX, 6);
      expect(cl.transform.scaleY).toBeCloseTo(originalPhotoTransform.scaleY, 6);
      expect(cl.transform.rotation).toBeCloseTo(originalPhotoTransform.rotation, 6);
      const expectedPhoto = sourceToCanvas([300, 200], originalPhotoTransform);
      const actualPhoto = sourceToCanvas([300, 200], cl.transform);
      expect(actualPhoto[0]).toBeCloseTo(expectedPhoto[0], 4);
      expect(actualPhoto[1]).toBeCloseTo(expectedPhoto[1], 4);
    }

    // 5. Contrast: ripping a SYNCED clip (`syncTransformWithPhoto === true`) in Video Mode updates Photo framing cleanly
    const layerB = useEditorStore
      .getState()
      .document.layers.find((l) => l.id === 'layer_b')!;
    const clipB = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.layerId === 'layer_b')!;
    expect(clipB.syncTransformWithPhoto).toBe(true);
    const evalB = evaluateVideoFrameAtTick(
      useEditorStore.getState().document,
      1500
    ).videoClips.find((v) => v.clip.id === clipB.id)!;
    store.selectLayers(['layer_b']);
    store.applyRipStrokes([
      [
        [evalB.transform.x, 0],
        [evalB.transform.x, 1080],
      ],
    ]);
    const syncedRippedClips = useEditorStore
      .getState()
      .document.timeline!.videoClips.filter(
        (c) =>
          c.trackId === clipB.trackId ||
          useEditorStore
            .getState()
            .document.layers.find((l) => l.id === c.layerId)
            ?.name.startsWith(layerB.name)
      );
    expect(syncedRippedClips.length).toBeGreaterThanOrEqual(2);
    for (const sc of syncedRippedClips) {
      expect(sc.syncTransformWithPhoto).toBe(true);
    }
  });

  it('maintains zero cumulative playback clock drift across 144Hz and 90Hz displays, scrubbing, and loop wraps', () => {
    let nowMs = 1000;
    const rafRef: { current: FrameRequestCallback | null } = { current: null };
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;

    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafRef.current = cb;
      return 1;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {
      rafRef.current = null;
    }) as typeof cancelAnimationFrame;

    try {
      const store = useEditorStore.getState();
      store.setWorkspaceMode('video');
      store.updateSequenceSettings({ durationTicks: 1800 }); // 3 seconds

      // Simulate 144Hz display for exactly 1000ms (144 frames * 1000/144 ms)
      store.setPlayheadTick(0);
      store.play();
      for (let i = 1; i <= 144; i++) {
        nowMs = 1000 + (i * 1000) / 144;
        rafRef.current?.(nowMs);
      }
      expect(useEditorStore.getState().playheadTick).toBe(600);

      // Simulate mid-playback scrub re-anchoring to tick 1200, then 500ms at 90Hz (45 frames * 1000/90 ms)
      store.setPlayheadTick(1200);
      const scrubStartMs = nowMs;
      for (let i = 1; i <= 45; i++) {
        nowMs = scrubStartMs + (i * 1000) / 90;
        rafRef.current?.(nowMs);
      }
      expect(useEditorStore.getState().playheadTick).toBe(1500);

      // Advance another 500ms past duration=1800 -> loop wrap re-anchors cleanly to 0
      nowMs += 500;
      rafRef.current?.(nowMs);
      expect(useEditorStore.getState().playheadTick).toBe(0);

      // Advance 250ms after loop wrap -> tick 150
      nowMs += 250;
      rafRef.current?.(nowMs);
      expect(useEditorStore.getState().playheadTick).toBe(150);

      store.pause();
    } finally {
      useEditorStore.getState().pause();
      perfSpy.mockRestore();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  it('round-trips audio rubberband Y <-> gain coordinates accurately across [0..2]', () => {
    for (const gain of [0, 0.25, 0.5, 1.0, 1.5, 2.0]) {
      const localY = audioGainToLocalY(gain);
      expect(localYToAudioGain(localY)).toBeCloseTo(gain, 2);
    }
    expect(localYToAudioGain(-50)).toBe(2);
    expect(localYToAudioGain(500)).toBe(0);
  });

  it('prunes orphaned adjustmentMaskKeyframes and selectedKeyframe atomically when deleting an Adjustment Mask', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    const doc = useEditorStore.getState().document;
    const clipA = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;

    useEditorStore.setState({
      document: {
        ...doc,
        layers: doc.layers.map((l) =>
          l.id === 'layer_a'
            ? {
                ...l,
                adjustmentMasks: [
                  {
                    id: 'adj_temp',
                    name: 'Temp Mask',
                    maskId: 'mask_adj_temp',
                    enabled: true,
                    inverted: false,
                    opacity: 1,
                    feather: 0,
                    develop: { ...createDefaultColorAdjustments(), exposure: 0.8 },
                  },
                ],
              }
            : l
        ),
      },
    });

    store.setAdjustmentMaskChannelValue({
      clipId: clipA.id,
      adjustmentMaskId: 'adj_temp',
      channel: 'maskX',
      tick: 300,
      value: 90,
    });
    const kfId = useEditorStore
      .getState()
      .document.timeline!.videoClips.find((c) => c.id === clipA.id)!
      .adjustmentMaskKeyframes!['adj_temp']!.maskX![0].id;
    store.setSelectedKeyframe({
      clipKind: 'video',
      clipId: clipA.id,
      channel: 'maskX',
      adjustmentMaskId: 'adj_temp',
      keyframeId: kfId,
    });
    expect(isLayerAnimatedInVideo(useEditorStore.getState().document, 'layer_a')).toBe(true);

    // Delete the adjustment mask -> keyframes, sub-lanes, animation badge, and selectedKeyframe must all clear!
    store.removeAdjustmentMask('layer_a', 'adj_temp');
    const afterDel = useEditorStore.getState();
    const updatedClip = afterDel.document.timeline!.videoClips.find((c) => c.id === clipA.id)!;
    expect(updatedClip.adjustmentMaskKeyframes).toBeUndefined();
    expect(afterDel.selectedKeyframe).toBeNull();
    expect(isLayerAnimatedInVideo(afterDel.document, 'layer_a')).toBe(false);
    const expanded = buildTimelineRowLayout(
      afterDel.document.timeline!,
      [clipA.trackId],
      afterDel.document.layers
    );
    expect(expanded.rows.some((r) => r.kind === 'kf-lane' && r.adjustmentMaskId === 'adj_temp')).toBe(false);

    // Undo restores both the adjustment mask and its animated keyframes atomically
    store.undo();
    const restored = useEditorStore.getState().document;
    expect(restored.layers.find((l) => l.id === 'layer_a')!.adjustmentMasks).toHaveLength(1);
    expect(
      restored.timeline!.videoClips.find((c) => c.id === clipA.id)!
        .adjustmentMaskKeyframes?.['adj_temp']?.maskX
    ).toHaveLength(1);
  });

  it('clears stale selectedLayerIds when selecting an audio clip, avoids colliding keyframe ticks, and filters dropped files', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    const doc = useEditorStore.getState().document;
    const audioClip: AudioClip = {
      id: 'aclip_only',
      trackId: 'track_a1',
      assetId: 'asset_a1',
      name: 'Music Bed',
      inTick: 0,
      outTick: 2400,
      sourceInTick: 0,
      speed: 1,
      gain: 1,
      fadeInTicks: 0,
      fadeOutTicks: 0,
      keyframes: {},
    };
    useEditorStore.setState({
      document: {
        ...doc,
        timeline: { ...doc.timeline!, audioClips: [audioClip] },
      },
      selectedLayerIds: ['layer_a'],
    });

    // Selecting audio-only clip must clear stale video selectedLayerIds so MotionInspector switches to Audio Inspector
    store.selectClips(['aclip_only']);
    expect(useEditorStore.getState().selectedClipIds).toEqual(['aclip_only']);
    expect(useEditorStore.getState().selectedLayerIds).toEqual([]);

    // Non-colliding keyframe tick resolver steps around occupied neighbor ticks instead of overwriting them
    const occupied = new Set([600, 1200]);
    expect(resolveNonCollidingKeyframeTick(1200, occupied, 0, 2400)).toBe(1201);
    expect(resolveNonCollidingKeyframeTick(900, occupied, 0, 2400)).toBe(900);
    expect(resolveNonCollidingKeyframeTick(2400, new Set([2400]), 0, 2400)).toBe(2399);

    // Timeline file drop filter accepts image/RAW/video/audio by MIME or extension and rejects non-media files
    expect(isSupportedTimelineDropFile(new File([], 'clip.mp4', { type: 'video/mp4' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'beat.wav', { type: '' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'photo.png', { type: 'image/png' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'iphone_proraw.dng', { type: '' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'canon_r5.CR3', { type: '' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'nikon_z8.nef', { type: 'image/tiff' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'sony_a7.arw', { type: '' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'fuji_xt5.raf', { type: '' }))).toBe(true);
    expect(isSupportedTimelineDropFile(new File([], 'notes.txt', { type: 'text/plain' }))).toBe(false);
    expect(isSupportedTimelineDropFile(new File([], 'doc.pdf', { type: 'application/pdf' }))).toBe(false);
  });

  it('supports extended multi-hour timelines, anchored Premiere zoom invariance, Fit toggle, vertical track zoom, adaptive ruler & shortcuts guide', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');
    store.setTimelineViewportWidth(1000);

    // 1. Extend sequence well past old 600s cap (e.g. 3600s = 1 hour + 30s extend)
    store.updateSequenceSettings({ durationTicks: 3600 * TICKS_PER_SECOND });
    expect(useEditorStore.getState().document.timeline!.durationTicks).toBe(
      3600 * TICKS_PER_SECOND
    );
    store.extendTimelineDuration(30);
    expect(useEditorStore.getState().document.timeline!.durationTicks).toBe(
      3630 * TICKS_PER_SECOND
    );

    // 2. Logarithmic zoom slider round-trips cleanly across [0.05..1200] px/s
    for (const z of [MIN_TIMELINE_ZOOM, 0.5, 5, 48, 96, 300, MAX_TIMELINE_ZOOM]) {
      const s = timelineZoomToSlider(z);
      expect(sliderToTimelineZoom(s)).toBeCloseTo(z, 3);
    }

    // 3. Cursor-anchored zoom maintains exact mathematical invariance: (tAnchor - s2) * z2 === anchorPx
    store.setTimelineZoomAndScroll(50, 100); // visible window [100s, 120s]
    const anchorPx = 400; // time under cursor = 100 + 400/50 = 108s
    const anchorTimeSec = 100 + anchorPx / 50;
    store.zoomTimelineByFactor(2.0, anchorPx); // zoom -> 100 px/s
    const afterCursorZoom = useEditorStore.getState();
    expect(afterCursorZoom.timelineZoomPxPerSec).toBeCloseTo(100, 6);
    expect((anchorTimeSec - afterCursorZoom.timelineScrollSec) * afterCursorZoom.timelineZoomPxPerSec).toBeCloseTo(
      anchorPx,
      6
    );

    // 4. Playhead-anchored keyboard zoom keeps visible playhead pinned at exact pixel
    store.setPlayheadTick(110 * TICKS_PER_SECOND); // pixel = (110 - 104) * 100 = 600px
    const playheadPxBefore =
      (110 - useEditorStore.getState().timelineScrollSec) *
      useEditorStore.getState().timelineZoomPxPerSec;
    store.zoomTimelineByFactor(1.5);
    const afterKeyZoom = useEditorStore.getState();
    const playheadPxAfter =
      (110 - afterKeyZoom.timelineScrollSec) * afterKeyZoom.timelineZoomPxPerSec;
    expect(playheadPxAfter).toBeCloseTo(playheadPxBefore, 5);

    // 5. Premiere Fit-to-Sequence toggle (\) fits 1-hour sequence and toggles back cleanly
    const beforeFitZoom = afterKeyZoom.timelineZoomPxPerSec;
    const beforeFitScroll = afterKeyZoom.timelineScrollSec;
    store.toggleFitTimelineToSequence();
    const fitted = useEditorStore.getState();
    expect(fitted.timelineScrollSec).toBe(0);
    expect(fitted.timelineZoomPxPerSec).toBeCloseTo((1000 * 0.94) / 3630, 5);
    store.toggleFitTimelineToSequence();
    const restored = useEditorStore.getState();
    expect(restored.timelineZoomPxPerSec).toBeCloseTo(beforeFitZoom, 5);
    expect(restored.timelineScrollSec).toBeCloseTo(beforeFitScroll, 5);

    // 6. Vertical Video / Audio / All track height zoom + pixel-locked layout
    store.resetTimelineTrackHeights();
    expect(useEditorStore.getState().timelineVideoTrackHeight).toBe(DEFAULT_VIDEO_TRACK_HEIGHT);
    expect(useEditorStore.getState().timelineAudioTrackHeight).toBe(DEFAULT_AUDIO_TRACK_HEIGHT);

    store.adjustTimelineTrackHeight('audio', 28);
    expect(useEditorStore.getState().timelineAudioTrackHeight).toBe(DEFAULT_AUDIO_TRACK_HEIGHT + 28);
    expect(useEditorStore.getState().timelineVideoTrackHeight).toBe(DEFAULT_VIDEO_TRACK_HEIGHT);

    store.adjustTimelineTrackHeight('video', 20);
    expect(useEditorStore.getState().timelineVideoTrackHeight).toBe(DEFAULT_VIDEO_TRACK_HEIGHT + 20);

    const layout = buildTimelineRowLayout(
      useEditorStore.getState().document.timeline!,
      [],
      useEditorStore.getState().document.layers,
      {
        video: useEditorStore.getState().timelineVideoTrackHeight,
        audio: useEditorStore.getState().timelineAudioTrackHeight,
      }
    );
    const vTrackRow = layout.rows.find((r) => r.kind === 'track' && r.track.kind === 'video');
    const aTrackRow = layout.rows.find((r) => r.kind === 'track' && r.track.kind === 'audio');
    expect(vTrackRow?.height).toBe(DEFAULT_VIDEO_TRACK_HEIGHT + 20);
    expect(aTrackRow?.height).toBe(DEFAULT_AUDIO_TRACK_HEIGHT + 28);

    // 7. Adaptive ruler never overlaps labels across [0.05..1200] px/s
    for (const z of [0.05, 0.25, 1, 5, 24, 96, 300, 600, 1200]) {
      const { majorStepTicks } = computeTimelineRulerSteps(z, 30);
      const pxSpacing = (majorStepTicks / TICKS_PER_SECOND) * z;
      expect(pxSpacing).toBeGreaterThanOrEqual(76 - 1e-6);
    }

    // 8. Adobe-style Shortcuts Help Guide modal hidden by default & toggles cleanly
    expect(useEditorStore.getState().isShortcutsHelpOpen).toBe(false);
    store.toggleShortcutsHelp();
    expect(useEditorStore.getState().isShortcutsHelpOpen).toBe(true);
    store.setShortcutsHelpOpen(false);
    expect(useEditorStore.getState().isShortcutsHelpOpen).toBe(false);
  });

  it('links Video Sequence dimensions to Photo Artboard by default, supports custom framing modes, and bulk-syncs clips with Undo/Redo', () => {
    const store = useEditorStore.getState();
    const initialDoc = useEditorStore.getState().document;

    // 1. Default project matches Photo Artboard (1920x1440) with matchCanvasDimensions = true
    expect(initialDoc.canvas).toMatchObject({ width: 1920, height: 1440 });
    expect(initialDoc.timeline!.width).toBe(1920);
    expect(initialDoc.timeline!.height).toBe(1440);
    expect(initialDoc.timeline!.matchCanvasDimensions).toBe(true);
    expect(initialDoc.timeline!.photoFitMode).toBe('contain');

    // 2. Resizing Photo Artboard automatically updates linked Video Sequence (clamped even)
    store.setCanvasDimensions(1081, 1351);
    let doc = useEditorStore.getState().document;
    expect(doc.canvas).toMatchObject({ width: 1081, height: 1351 });
    expect(doc.timeline!.width).toBe(1082);
    expect(doc.timeline!.height).toBe(1352);
    expect(doc.timeline!.matchCanvasDimensions).toBe(true);

    // Undo atomically restores BOTH Photo Artboard and linked Video Sequence
    store.undo();
    doc = useEditorStore.getState().document;
    expect(doc.canvas).toMatchObject({ width: 1920, height: 1440 });
    expect(doc.timeline!.width).toBe(1920);
    expect(doc.timeline!.height).toBe(1440);

    // 3. Picking an explicit Video Sequence size unlinks matchCanvasDimensions & honors photoFitMode
    store.updateLayerTransform('layer_a', (t) => ({ ...t, x: 1360, y: 520, scaleX: 1, scaleY: 1 }));
    store.updateSequenceSettings({ width: 1080, height: 1920, matchCanvasDimensions: false });
    doc = useEditorStore.getState().document;
    expect(doc.timeline!.matchCanvasDimensions).toBe(false);
    expect(doc.timeline!.width).toBe(1080);
    expect(doc.timeline!.height).toBe(1920);

    // In 'contain' mode (s = 1080/1920 = 0.5625), layer_a scales proportionally to stay inside 9:16 frame
    let evA = evaluateVideoFrameAtTick(doc, 0).videoClips.find((v) => v.layer.id === 'layer_a')!;
    expect(evA.transform.scaleX).toBeCloseTo(0.5625, 6);
    expect(evA.transform.x).toBeCloseTo(540 + 400 * 0.5625, 6);

    // Switching photoFitMode to 'cover' (s = 1920/1440 = 4/3) & 'native' (s = 1) updates framing cleanly
    store.updateSequenceSettings({ photoFitMode: 'cover' });
    evA = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0).videoClips.find(
      (v) => v.layer.id === 'layer_a'
    )!;
    expect(evA.transform.scaleX).toBeCloseTo(1920 / 1440, 6);

    store.updateSequenceSettings({ photoFitMode: 'native' });
    evA = evaluateVideoFrameAtTick(useEditorStore.getState().document, 0).videoClips.find(
      (v) => v.layer.id === 'layer_a'
    )!;
    expect(evA.transform.scaleX).toBeCloseTo(1, 6);

    // 4. Detach both clips in Video Mode, then 1-click Sync All Clips from Photo + Undo
    store.setWorkspaceMode('video');
    store.updateVideoTransformInteractive('layer_a', (t) => ({ ...t, x: 200 }));
    store.updateVideoTransformInteractive('layer_b', (t) => ({ ...t, x: 300 }));
    expect(
      useEditorStore.getState().document.timeline!.videoClips.every((c) => !c.syncTransformWithPhoto)
    ).toBe(true);

    store.syncAllClipsFromPhoto();
    expect(
      useEditorStore.getState().document.timeline!.videoClips.every((c) => c.syncTransformWithPhoto)
    ).toBe(true);

    store.undo();
    expect(
      useEditorStore.getState().document.timeline!.videoClips.every((c) => !c.syncTransformWithPhoto)
    ).toBe(true);
  });

  it('supports interactive non-destructive Crop & Straighten, Reset Crop, Rotate 90°, Align, Fit, Nudge, Exact Size & mode-aware Flip', () => {
    const store = useEditorStore.getState();
    store.selectLayers(['layer_a']);
    store.updateLayerTransform('layer_a', (t) => ({
      ...t,
      x: 960,
      y: 720,
      scaleX: 0.8,
      scaleY: 0.8,
      rotation: 0.2,
    }));

    const beforeLayer = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    const probeBefore = sourceToCanvas([250, 180], beforeLayer.transform);

    // 1. Begin crop session -> lock 1:1 -> set rect -> apply -> verify zero-jump pixel invariance
    store.beginCropSession('layer_a');
    expect(useEditorStore.getState().activeCropSession?.layerId).toBe('layer_a');
    store.setCropAspectPreset('1:1');
    const sessionAfterAspect = useEditorStore.getState().activeCropSession!;
    expect(sessionAfterAspect.rect.width).toBeCloseTo(sessionAfterAspect.rect.height, 4);

    store.updateCropSessionRect({ x: 100, y: 50, width: 300, height: 300 });
    store.commitCropSession();
    expect(useEditorStore.getState().activeCropSession).toBeNull();

    const croppedLayer = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    expect(croppedLayer.mask.outer).toEqual([
      [100, 50],
      [400, 50],
      [400, 350],
      [100, 350],
    ]);
    const probeAfter = sourceToCanvas([250, 180], croppedLayer.transform);
    expect(probeAfter[0]).toBeCloseTo(probeBefore[0], 6);
    expect(probeAfter[1]).toBeCloseTo(probeBefore[1], 6);

    // Reset Crop restores full 600x400 mask non-destructively and Undo re-applies crop
    store.resetLayerCrop('layer_a');
    const resetLayer = useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!;
    expect(resetLayer.mask.outer).toEqual([
      [0, 0],
      [600, 0],
      [600, 400],
      [0, 400],
    ]);
    store.undo();
    expect(
      useEditorStore.getState().document.layers.find((l) => l.id === 'layer_a')!.mask.outer
    ).toEqual([
      [100, 50],
      [400, 50],
      [400, 350],
      [100, 350],
    ]);

    // 2. Rotate 90° CW/CCW, Exact W×H, Align, Fit, and Keyboard Nudging in Photo Mode
    const rotBefore = useEditorStore.getState().document.layers[0].transform.rotation;
    store.rotateSelectedLayers90('cw');
    expect(useEditorStore.getState().document.layers[0].transform.rotation).toBeCloseTo(
      rotBefore + Math.PI / 2,
      6
    );
    store.rotateSelectedLayers90('ccw');
    expect(useEditorStore.getState().document.layers[0].transform.rotation).toBeCloseTo(
      rotBefore,
      6
    );

    // Exact rendered width on 300x300 cropped layer -> 450px locked => scaleX = 1.5, scaleY = 1.5
    store.setLayerTargetDimension('layer_a', 'width', 450, true);
    expect(useEditorStore.getState().document.layers[0].transform.scaleX).toBeCloseTo(1.5, 5);
    expect(useEditorStore.getState().document.layers[0].transform.scaleY).toBeCloseTo(1.5, 5);

    // Nudge +10px X, -5px Y
    const xBeforeNudge = useEditorStore.getState().document.layers[0].transform.x;
    const yBeforeNudge = useEditorStore.getState().document.layers[0].transform.y;
    store.nudgeSelectedLayers(10, -5);
    expect(useEditorStore.getState().document.layers[0].transform.x).toBeCloseTo(xBeforeNudge + 10, 6);
    expect(useEditorStore.getState().document.layers[0].transform.y).toBeCloseTo(yBeforeNudge - 5, 6);

    // Align center-h & center-v, Fit to Frame, and Reset Develop
    store.alignSelectedLayersToFrame('center-h');
    store.alignSelectedLayersToFrame('center-v');
    expect(useEditorStore.getState().document.layers[0].transform.x).toBeCloseTo(960, 4);
    expect(useEditorStore.getState().document.layers[0].transform.y).toBeCloseTo(720, 4);

    store.fitSelectedLayersToFrame('reset');
    expect(useEditorStore.getState().document.layers[0].transform.rotation).toBe(0);

    // 3. Mode-aware Flip H works on detached Video clip without touching Photo layer
    store.setWorkspaceMode('video');
    store.updateVideoTransformInteractive('layer_a', (t) => ({ ...t, x: 700 }));
    expect(useEditorStore.getState().document.layers[0].transform.flipX).toBe(false);
    store.flipSelectedLayers('x');
    const afterVideoFlipDoc = useEditorStore.getState().document;
    expect(afterVideoFlipDoc.layers[0].transform.flipX).toBe(false); // Photo untouched!
    const clipAfterFlip = afterVideoFlipDoc.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;
    expect(clipAfterFlip.videoTransform?.flipX).toBe(true);

    // 4. Reset All Develop restores neutral adjustments
    store.setLayerColor('layer_a', { exposure: 1.2, contrast: 35, brightness: 18 });
    expect(useEditorStore.getState().document.layers[0].appearance.color.exposure).toBe(1.2);
    expect(useEditorStore.getState().document.layers[0].appearance.color.brightness).toBe(18);
    store.resetLayerDevelop('layer_a');
    expect(useEditorStore.getState().document.layers[0].appearance.color).toEqual(
      createDefaultColorAdjustments()
    );
  });

  it('snaps Photo Artboard and Video Frames (fixed-duration clip & full still image) as new layers with atomic Undo/Redo', async () => {
    const origDocument = globalThis.document;
    const origImage = globalThis.Image;
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;

    let blobCounter = 0;
    const blobDimensions = new Map<string, { w: number; h: number }>();

    class MockCanvas {
      width = 0;
      height = 0;
      getContext() {
        const self = this;
        return {
          canvas: self,
          save() {},
          restore() {},
          scale() {},
          translate() {},
          rotate() {},
          setTransform() {},
          clearRect() {},
          fillRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          quadraticCurveTo() {},
          bezierCurveTo() {},
          arc() {},
          rect() {},
          closePath() {},
          clip() {},
          fill() {},
          stroke() {},
          setLineDash() {},
          drawImage() {},
          createPattern() {
            return null;
          },
          createImageData(w: number, h: number) {
            return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
          },
          getImageData(_x: number, _y: number, w: number, h: number) {
            return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
          },
          putImageData() {},
          fillStyle: '#000',
          strokeStyle: '#000',
          lineWidth: 1,
          lineJoin: 'round',
          lineCap: 'round',
          shadowColor: 'transparent',
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
          filter: 'none',
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
        };
      }
      toDataURL() {
        return 'data:image/webp;base64,MOCK';
      }
      toBlob(cb: (b: Blob | null) => void, type = 'image/png') {
        const payload = `SNAP_${this.width}x${this.height}_${++blobCounter}`;
        const blob = new Blob([payload], { type });
        cb(blob);
      }
    }

    (globalThis as unknown as { document: unknown }).document = {
      createElement(tag: string) {
        if (tag === 'canvas') return new MockCanvas();
        throw new Error(`Unexpected tag: ${tag}`);
      },
    };

    const urlToBlob = new Map<string, Blob>();
    const revokedUrls: string[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:mock_${urlToBlob.size + 1}`;
      urlToBlob.set(url, blob);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    class MockImage {
      decoding = 'async';
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(val: string) {
        const b = urlToBlob.get(val);
        void b?.text().then((txt) => {
          const m = /SNAP_(\d+)x(\d+)_/.exec(txt);
          const dims = m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 600, h: 400 };
          blobDimensions.set(val, dims);
          this.naturalWidth = dims.w;
          this.naturalHeight = dims.h;
          this.onload?.();
        });
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = MockImage;

    try {
      const store = useEditorStore.getState();
      const doc = useEditorStore.getState().document;
      const mockRuntimeA = {
        id: 'asset_a',
        kind: 'image' as const,
        blob: new Blob(['A']),
        objectUrl: 'blob:a',
        image: new MockCanvas() as unknown as HTMLImageElement,
        posterCanvas: new MockCanvas() as unknown as HTMLCanvasElement,
        width: 600,
        height: 400,
        thumbUrl: '',
      };
      useEditorStore.setState({
        document: {
          ...doc,
          canvas: {
            width: 1920,
            height: 1440,
            background: { pluginId: 'solid', params: { color: '#f2ede2' } },
          },
        },
        assets: new Map([['asset_a', mockRuntimeA]]),
        snapshotClipDurationSec: 3,
        snapshotIncludeBackdrop: true,
        lastSnapshotFlashAt: 0,
      });

      // 1. Photo Mode: Snap full artboard -> exact 1920x1440 layer added on top & selected
      const photoSnap = await store.snapArtboardToLayer({ includeBackground: true });
      expect(photoSnap).not.toBeNull();
      expect(photoSnap!.width).toBe(1920);
      expect(photoSnap!.height).toBe(1440);

      let curState = useEditorStore.getState();
      const topPhotoLayer = curState.document.layers[curState.document.layers.length - 1];
      expect(topPhotoLayer.id).toBe(photoSnap!.layerId);
      expect(topPhotoLayer.name).toBe('Snapshot 1');
      expect(topPhotoLayer.edgeStyle.styleId).toBe('clean');
      expect(topPhotoLayer.appearance.shadow.enabled).toBe(false);
      expect(topPhotoLayer.appearance.paperGrain).toBe(0);
      expect(topPhotoLayer.transform.scaleX).toBeCloseTo(1, 6);
      expect(topPhotoLayer.transform.scaleY).toBeCloseTo(1, 6);
      expect(curState.selectedLayerIds).toEqual([photoSnap!.layerId]);
      expect(curState.lastSnapshotFlashAt).toBeGreaterThan(0);

      // 2. Single Undo removes snapshot layer & clip atomically
      store.undo();
      expect(
        useEditorStore.getState().document.layers.some((l) => l.id === photoSnap!.layerId)
      ).toBe(false);

      // 3. Guard: transparent backdrop + no visible layers returns null with warning toast
      const emptyDoc = useEditorStore.getState().document;
      useEditorStore.setState({
        document: {
          ...emptyDoc,
          canvas: {
            ...emptyDoc.canvas,
            background: { pluginId: 'transparent', params: {} },
          },
          layers: emptyDoc.layers.map((l) => ({ ...l, visible: false })),
        },
        toasts: [],
      });
      const blankAttempt = await store.snapArtboardToLayer({ includeBackground: false });
      expect(blankAttempt).toBeNull();
      expect(useEditorStore.getState().toasts.some((t) => t.tone === 'warning')).toBe(true);

      // Restore visibility & solid backdrop for Video Mode tests
      useEditorStore.setState({
        document: {
          ...emptyDoc,
          canvas: {
            ...emptyDoc.canvas,
            background: { pluginId: 'solid', params: { color: '#f2ede2' } },
          },
          layers: emptyDoc.layers.map((l) => ({ ...l, visible: true })),
        },
      });

      // 4. Video Mode: mismatched 9:16 sequence (1080x1920) vs 4:3 Photo Artboard (1920x1440)
      store.setWorkspaceMode('video');
      store.updateSequenceSettings({
        width: 1080,
        height: 1920,
        matchCanvasDimensions: false,
      });
      store.setSnapshotClipDurationSec(2.5);
      store.setPlayheadTick(1200); // 00:02:00 at 30fps

      // Snap fixed-duration 2.5s freeze clip at playhead
      const clipSnap = await store.snapArtboardToLayer({
        videoPlacement: 'clip',
        includeBackground: true,
      });
      expect(clipSnap).not.toBeNull();
      expect(clipSnap!.width).toBe(1080);
      expect(clipSnap!.height).toBe(1920);

      curState = useEditorStore.getState();
      const clipLayer = curState.document.layers.find((l) => l.id === clipSnap!.layerId)!;
      const freezeClip = curState.document.timeline!.videoClips.find(
        (c) => c.id === clipSnap!.clipId
      )!;
      expect(clipLayer.name).toBe('Frame 00:02:00');
      // Fixed duration = 2.5s * 600 = 1500 ticks -> [1200, 2700)
      expect(freezeClip.inTick).toBe(1200);
      expect(freezeClip.outTick).toBe(2700);
      // Mismatched Video/Photo sizes -> detached exact 1:1 Video framing + contained Photo framing (scale 0.75)
      expect(freezeClip.syncTransformWithPhoto).toBe(false);
      expect(freezeClip.videoTransform?.x).toBeCloseTo(540, 5);
      expect(freezeClip.videoTransform?.y).toBeCloseTo(960, 5);
      expect(freezeClip.videoTransform?.scaleX).toBeCloseTo(1, 5);
      expect(clipLayer.transform.scaleX).toBeCloseTo(0.75, 5);
      expect(clipLayer.transform.scaleY).toBeCloseTo(0.75, 5);

      // 5. Video Mode: Snap Still Image (full sequence [0, durationTicks])
      const stillSnap = await store.snapArtboardToLayer({
        videoPlacement: 'still',
        includeBackground: false,
      });
      expect(stillSnap).not.toBeNull();
      curState = useEditorStore.getState();
      const stillLayer = curState.document.layers.find((l) => l.id === stillSnap!.layerId)!;
      const stillClip = curState.document.timeline!.videoClips.find(
        (c) => c.id === stillSnap!.clipId
      )!;
      expect(stillLayer.name).toBe('Still 00:02:00 (Layers)');
      expect(stillClip.inTick).toBe(0);
      expect(stillClip.outTick).toBe(curState.document.timeline!.durationTicks);

      // Undo removes the still snap cleanly while keeping the freeze clip
      store.undo();
      expect(
        useEditorStore.getState().document.layers.some((l) => l.id === stillSnap!.layerId)
      ).toBe(false);
      expect(
        useEditorStore.getState().document.layers.some((l) => l.id === clipSnap!.layerId)
      ).toBe(true);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { Image: unknown }).Image = origImage;
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
    }
  });

  it('keeps Craft Layers safe when deleting tracks or clips (Premiere Project Bin vs Timeline) with placement & Undo/Redo', () => {
    const store = useEditorStore.getState();
    store.setWorkspaceMode('video');

    const initialDoc = useEditorStore.getState().document;
    const clipB = initialDoc.timeline!.videoClips.find((c) => c.layerId === 'layer_b')!;
    const trackV2 = initialDoc.timeline!.tracks.find((t) => t.id === clipB.trackId)!;

    // 1. Locking V2 blocks deletion
    store.updateTimelineTrack(trackV2.id, { locked: true });
    store.removeTimelineTrack(trackV2.id);
    expect(
      useEditorStore.getState().document.timeline!.tracks.some((t) => t.id === trackV2.id)
    ).toBe(true);

    // 2. Unlocking and deleting V2 removes the track & clip from timeline but keeps layer_b in doc.layers!
    store.updateTimelineTrack(trackV2.id, { locked: false });
    store.removeTimelineTrack(trackV2.id);
    let state = useEditorStore.getState();
    expect(state.document.timeline!.tracks.some((t) => t.id === trackV2.id)).toBe(false);
    expect(state.document.timeline!.videoClips.some((c) => c.layerId === 'layer_b')).toBe(false);
    expect(state.document.layers.some((l) => l.id === 'layer_b')).toBe(true);
    expect(state.document.timeline!.unplacedLayerIds).toContain('layer_b');

    // 3. Switching Photo <-> Video mode must NOT resurrect layer_b onto the timeline
    store.setWorkspaceMode('photo');
    store.setWorkspaceMode('video');
    state = useEditorStore.getState();
    expect(state.document.timeline!.videoClips.some((c) => c.layerId === 'layer_b')).toBe(false);
    expect(state.document.layers.some((l) => l.id === 'layer_b')).toBe(true);

    // 4. Selecting an off-timeline layer clears stale selectedClipIds
    const clipA = state.document.timeline!.videoClips.find((c) => c.layerId === 'layer_a')!;
    store.selectClips([clipA.id]);
    expect(useEditorStore.getState().selectedClipIds).toEqual([clipA.id]);
    store.selectLayers(['layer_b']);
    expect(useEditorStore.getState().selectedLayerIds).toEqual(['layer_b']);
    expect(useEditorStore.getState().selectedClipIds).toEqual([]);

    // 5. Duplicating an off-timeline layer keeps the duplicate off-timeline
    store.duplicateSelectedLayer();
    state = useEditorStore.getState();
    const dupId = state.selectedLayerIds[0];
    expect(dupId).not.toBe('layer_b');
    expect(state.document.timeline!.videoClips.some((c) => c.layerId === dupId)).toBe(false);
    expect(state.document.timeline!.unplacedLayerIds).toContain(dupId);
    store.undo(); // Undo duplicate

    // 6. Placing layer_b back onto timeline at playhead (1200 ticks = 2s) creates clip & selects it
    store.setPlayheadTick(1200);
    const placedClipId = store.placeLayerOnTimeline('layer_b');
    expect(placedClipId).toBeTruthy();
    state = useEditorStore.getState();
    const placedClip = state.document.timeline!.videoClips.find((c) => c.id === placedClipId)!;
    expect(placedClip.layerId).toBe('layer_b');
    expect(placedClip.inTick).toBe(1200);
    expect(state.selectedClipIds).toEqual([placedClipId]);
    expect(state.document.timeline!.unplacedLayerIds).toBeUndefined();

    // 7. Lift-deleting selected clip removes it from timeline while keeping layer_b in Craft Layers & clearing selection
    store.deleteSelectedClips();
    state = useEditorStore.getState();
    expect(state.document.timeline!.videoClips.some((c) => c.id === placedClipId)).toBe(false);
    expect(state.document.layers.some((l) => l.id === 'layer_b')).toBe(true);
    expect(state.selectedClipIds).toEqual([]);
    expect(state.selectedLayerIds).toEqual([]);

    // 8. Undo restores placed clip, Undo again unplaces it, Undo again restores original V2 track & clip!
    store.undo();
    expect(
      useEditorStore.getState().document.timeline!.videoClips.some((c) => c.id === placedClipId)
    ).toBe(true);
    store.undo();
    expect(
      useEditorStore.getState().document.timeline!.videoClips.some((c) => c.layerId === 'layer_b')
    ).toBe(false);
    store.undo();
    state = useEditorStore.getState();
    expect(state.document.timeline!.tracks.some((t) => t.id === trackV2.id)).toBe(true);
    expect(state.document.timeline!.videoClips.some((c) => c.id === clipB.id)).toBe(true);
  });

  afterEach(() => {
    useEditorStore.getState().pause();
  });
});


