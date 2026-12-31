import { describe, expect, it } from 'vitest';
import {
  TICKS_PER_SECOND,
  createDefaultColorAdjustments,
  createEmptyDocument,
  createFullPhotoLayer,
  type AudioFadeCurve,
  type MediaAssetMeta,
  type ProjectDocument,
} from '@core/document/types';
import {
  hydrateProjectDocument,
  syncTimelineWithLayers,
} from '@core/document/migrations';
import {
  applyCommandWithHistory,
  createHistoryState,
  redoCommand,
  undoCommand,
} from '@core/commands/history';
import {
  createApplyMotionPresetCommand,
  createEditKeyframeCommand,
  createPushClipToPhotoCommand,
  createRazorSplitCommand,
  createSetAdjustmentMaskChannelCommand,
  createSetAudioVolumeKeyframeCommand,
  createSetVideoChannelValueCommand,
  createSyncAllClipsFromPhotoCommand,
  createSyncClipFromPhotoCommand,
  createToggleAdjustmentMaskStopwatchCommand,
  createTrimClipCommand,
} from '@core/commands/timelineCommands';
import { performRipSplit } from '@core/geometry/cutAndRip';
import { sourceToCanvas } from '@core/geometry/polygon';
import {
  ALLOWED_TIMELINE_FPS,
  MAX_SEQUENCE_DURATION_SECONDS,
  clampSpeed,
  formatTimecode,
  getExportFrameTimingUs,
  mapTimelineTickToSourceTick,
  parseTimecode,
  ticksPerFrame,
  toEvenDimension,
} from '@core/timeline/timebase';
import {
  evaluateAudioFadeCurve,
  evaluateChannel,
  formatGainDb,
  getAudioEasingPresets,
  getKeyframeNeighbors,
  moveKeyframe,
  sampleCubicBezierSpeed,
  solveCubicBezier,
  upsertKeyframe,
} from '@core/timeline/keyframes';
import {
  computePhotoToVideoScale,
  evaluateAudioClipGainAtTick,
  evaluateVideoFrameAtTick,
  isLayerAnimatedInVideo,
  photoTransformToVideoTransform,
  videoTransformToPhotoTransform,
} from '@core/timeline/evaluator';
import {
  DEFAULT_STILL_CLIP_TICKS,
  addTrack,
  computeSnapTick,
  deleteTimelineClips,
  moveVideoClip,
  placeLayerOnTimeline,
  razorSplitAtTick,
  reconcileClipsAfterLayerSplit,
  removeTrack,
  rippleDeleteClip,
  slipVideoClip,
  trimVideoClip,
  unlinkClipPair,
  updateTrack,
} from '@core/timeline/trackOps';

function buildFixtureDoc(): ProjectDocument {
  const doc = createEmptyDocument('Test Reel');
  const photoAsset: MediaAssetMeta = {
    id: 'asset_photo',
    name: 'Portrait',
    kind: 'image',
    mimeType: 'image/jpeg',
    width: 800,
    height: 600,
    hash: 'h_photo_1',
  };
  const videoAsset: MediaAssetMeta = {
    id: 'asset_video',
    name: 'Skate Clip',
    kind: 'video',
    mimeType: 'video/mp4',
    width: 1920,
    height: 1080,
    hash: 'h_video_1',
    durationTicks: 10 * TICKS_PER_SECOND, // 6000 ticks = 10s
    fps: 30,
    hasAudio: true,
  };
  const audioAsset: MediaAssetMeta = {
    id: 'asset_audio',
    name: 'Beat Track',
    kind: 'audio',
    mimeType: 'audio/mpeg',
    width: 0,
    height: 0,
    hash: 'h_audio_1',
    durationTicks: 12 * TICKS_PER_SECOND,
    sampleRate: 48000,
    channels: 2,
  };

  doc.assets[photoAsset.id] = photoAsset;
  doc.assets[videoAsset.id] = videoAsset;
  doc.assets[audioAsset.id] = audioAsset;

  const photoLayer = createFullPhotoLayer({
    id: 'layer_photo',
    name: 'Portrait Scrap',
    asset: photoAsset,
    canvasWidth: doc.canvas.width,
    canvasHeight: doc.canvas.height,
    seed: 101,
  });
  const videoLayer = createFullPhotoLayer({
    id: 'layer_video',
    name: 'Skate Clip',
    asset: videoAsset,
    canvasWidth: doc.canvas.width,
    canvasHeight: doc.canvas.height,
    seed: 202,
  });

  doc.layers.push(photoLayer, videoLayer);

  const hydrated = hydrateProjectDocument(doc);
  const videoClip = hydrated.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;
  const linkedAudioId = 'aclip_linked_1';
  videoClip.linkedAudioClipId = linkedAudioId;
  hydrated.timeline!.audioClips.push({
    id: linkedAudioId,
    trackId: 'track_a1',
    assetId: videoAsset.id,
    name: 'Skate Audio',
    inTick: videoClip.inTick,
    outTick: videoClip.outTick,
    sourceInTick: 0,
    speed: 1,
    linkedVideoClipId: videoClip.id,
    gain: 1,
    fadeInTicks: 0,
    fadeOutTicks: 0,
    keyframes: {},
  });

  return hydrated;
}

describe('Phase 2: Pure Timeline, Keyframes & Track Core', () => {
  describe('1. Drift-Free Integer Timebase & WebCodecs Microsecond Timing', () => {
    it('gives exact integer ticks per frame for every supported FPS', () => {
      const expected: Record<number, number> = {
        12: 50,
        24: 25,
        25: 24,
        30: 20,
        50: 12,
        60: 10,
      };
      for (const fps of ALLOWED_TIMELINE_FPS) {
        expect(ticksPerFrame(fps)).toBe(expected[fps]);
        expect(Number.isInteger(ticksPerFrame(fps))).toBe(true);
        expect(ticksPerFrame(fps) * fps).toBe(TICKS_PER_SECOND);
      }
    });

    it('guarantees zero microsecond drift over 1 second via telescoping timestamps (including 24fps)', () => {
      for (const fps of ALLOWED_TIMELINE_FPS) {
        let sumUs = 0;
        for (let k = 0; k < fps; k++) {
          const { durationUs } = getExportFrameTimingUs(k, fps);
          sumUs += durationUs;
        }
        expect(sumUs).toBe(1_000_000);
      }
    });

    it('formats and round-trips timecodes and enforces even export dimensions', () => {
      const tick = 125 * ticksPerFrame(30); // 4s + 5f
      const tc = formatTimecode(tick, 30);
      expect(tc).toBe('00:04:05');
      expect(parseTimecode(tc, 30)).toBe(tick);
      expect(toEvenDimension(1081)).toBe(1082);
      expect(toEvenDimension(1920)).toBe(1920);
      expect(toEvenDimension(10)).toBe(64);
      expect(clampSpeed(0)).toBe(1);
      expect(clampSpeed(-0.1)).toBe(-0.25);
      expect(clampSpeed(10)).toBe(4);
    });
  });

  describe('2. Cubic Bezier Solver & Channel Evaluator', () => {
    it('solves cubic-bezier endpoints and monotonic curves within 1e-6 precision', () => {
      const curve: [number, number, number, number] = [0.25, 0.1, 0.25, 1.0];
      expect(solveCubicBezier(0, curve)).toBe(0);
      expect(solveCubicBezier(1, curve)).toBe(1);
      // Symmetry check for ease-in-out [0.42, 0, 0.58, 1] at u=0.5 => y=0.5
      expect(Math.abs(solveCubicBezier(0.5, [0.42, 0, 0.58, 1]) - 0.5)).toBeLessThan(1e-6);
      // Verify linear diagonal matches identity
      for (let u = 0; u <= 1; u += 0.1) {
        expect(Math.abs(solveCubicBezier(u, [0.3, 0.3, 0.7, 0.7]) - u)).toBeLessThan(1e-6);
      }
    });

    it('supports organic overshoot (y > 1) and computes positive speed curves', () => {
      const paperSnap: [number, number, number, number] = [0.34, 1.56, 0.64, 1.0];
      const val = solveCubicBezier(0.55, paperSnap);
      expect(val).toBeGreaterThan(1.0);
      const midSpeed = sampleCubicBezierSpeed(0.5, [0.42, 0, 0.58, 1]);
      expect(midSpeed).toBeGreaterThan(1.2);
    });

    it('evaluates linear, hold, bezier, multi-turn radians, and keyframe neighbors cleanly', () => {
      let kfs = upsertKeyframe([], { tick: 0, value: 0, easing: 'linear' });
      kfs = upsertKeyframe(kfs, { tick: 600, value: Math.PI * 4, easing: 'hold' });
      kfs = upsertKeyframe(kfs, { tick: 1200, value: Math.PI * 6, easing: 'linear' });

      // Continuous multi-turn rotation without modulo wrapping
      expect(evaluateChannel(kfs, 300, 0)).toBeCloseTo(Math.PI * 2, 6);
      // Hold segment stays flat until exact next tick
      expect(evaluateChannel(kfs, 1199, 0)).toBeCloseTo(Math.PI * 4, 6);
      expect(evaluateChannel(kfs, 1200, 0)).toBeCloseTo(Math.PI * 6, 6);

      const n = getKeyframeNeighbors(kfs, 600);
      expect(n.prev?.tick).toBe(0);
      expect(n.at?.tick).toBe(600);
      expect(n.next?.tick).toBe(1200);

      const moved = moveKeyframe(kfs, kfs[1].id, 900, 10);
      expect(evaluateChannel(moved, 900, 0)).toBe(10);
    });
  });

  describe('3. Speed, Reverse, Trim & Razor Split Exact Continuity', () => {
    it('guarantees zero frame discontinuity across forward & reverse razor splits', () => {
      const speeds = [0.5, 1, 2, -0.5, -1, -2.5];
      for (const speed of speeds) {
        const doc = buildFixtureDoc();
        const vClip = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;
        vClip.inTick = 600;
        vClip.outTick = 2400; // 3s duration
        vClip.sourceInTick = 400;
        vClip.speed = speed;

        const splitTick = 1400;
        const sourceBefore = mapTimelineTickToSourceTick({
          tick: splitTick,
          inTick: vClip.inTick,
          outTick: vClip.outTick,
          sourceInTick: vClip.sourceInTick,
          speed: vClip.speed,
        });

        const { doc: splitDoc, didSplit } = razorSplitAtTick(doc, splitTick, {
          targetClipIds: [vClip.id],
        });
        expect(didSplit).toBe(true);

        const clipsOnTrack = splitDoc.timeline!.videoClips.filter(
          (c) => c.trackId === vClip.trackId
        );
        expect(clipsOnTrack.length).toBe(2);
        const [left, right] = clipsOnTrack;

        // Independent craft FragmentLayer cloned for post-split ripping/masking/grading
        expect(left.layerId).not.toBe(right.layerId);
        expect(splitDoc.layers.some((l) => l.id === right.layerId)).toBe(true);

        // Exact boundary continuity: s_L(splitTick) === s_R(splitTick) === sourceBefore
        const sLeftAtSplit = mapTimelineTickToSourceTick({
          tick: splitTick,
          inTick: left.inTick,
          outTick: left.outTick,
          sourceInTick: left.sourceInTick,
          speed: left.speed,
        });
        const sRightAtSplit = mapTimelineTickToSourceTick({
          tick: splitTick,
          inTick: right.inTick,
          outTick: right.outTick,
          sourceInTick: right.sourceInTick,
          speed: right.speed,
        });
        expect(Math.abs(sLeftAtSplit - sourceBefore)).toBeLessThanOrEqual(1);
        expect(Math.abs(sRightAtSplit - sourceBefore)).toBeLessThanOrEqual(1);
        expect(Math.abs(sLeftAtSplit - sRightAtSplit)).toBeLessThanOrEqual(1);

        // Linked audio split cleanly and cross-linked Left<->Left, Right<->Right
        expect(left.linkedAudioClipId).toBeDefined();
        expect(right.linkedAudioClipId).toBeDefined();
        expect(left.linkedAudioClipId).not.toBe(right.linkedAudioClipId);
      }
    });

    it('preserves exact source alignment on left/right trims in BOTH forward and reverse speeds', () => {
      for (const speed of [1.5, -1.5]) {
        const doc = buildFixtureDoc();
        const vClip = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;
        vClip.inTick = 600;
        vClip.outTick = 2400;
        vClip.sourceInTick = 600;
        vClip.speed = speed;

        const probeTick = 1500;
        const expectedSource = mapTimelineTickToSourceTick({
          tick: probeTick,
          inTick: vClip.inTick,
          outTick: vClip.outTick,
          sourceInTick: vClip.sourceInTick,
          speed: vClip.speed,
        });

        // Trim In edge right by 300 ticks
        const afterInTrim = trimVideoClip(doc, vClip.id, 'in', 900);
        const trimmedInClip = afterInTrim.timeline!.videoClips.find((c) => c.id === vClip.id)!;
        const sourceAfterInTrim = mapTimelineTickToSourceTick({
          tick: probeTick,
          inTick: trimmedInClip.inTick,
          outTick: trimmedInClip.outTick,
          sourceInTick: trimmedInClip.sourceInTick,
          speed: trimmedInClip.speed,
        });
        expect(Math.abs(sourceAfterInTrim - expectedSource)).toBeLessThanOrEqual(1);

        // Trim Out edge left by 300 ticks
        const afterOutTrim = trimVideoClip(afterInTrim, vClip.id, 'out', 2100);
        const trimmedOutClip = afterOutTrim.timeline!.videoClips.find((c) => c.id === vClip.id)!;
        const sourceAfterOutTrim = mapTimelineTickToSourceTick({
          tick: probeTick,
          inTick: trimmedOutClip.inTick,
          outTick: trimmedOutClip.outTick,
          sourceInTick: trimmedOutClip.sourceInTick,
          speed: trimmedOutClip.speed,
        });
        expect(Math.abs(sourceAfterOutTrim - expectedSource)).toBeLessThanOrEqual(1);
      }
    });

    it('slips sourceInTick without changing timeline span and clamps to media bounds', () => {
      const doc = buildFixtureDoc();
      const vClip = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;
      vClip.inTick = 0;
      vClip.outTick = 1800; // 3s out of 10s
      vClip.sourceInTick = 600;

      const slipped = slipVideoClip(doc, vClip.id, 1200);
      const updated = slipped.timeline!.videoClips.find((c) => c.id === vClip.id)!;
      expect(updated.inTick).toBe(0);
      expect(updated.outTick).toBe(1800);
      expect(updated.sourceInTick).toBe(1800);

      // Clamp against negative slip
      const clampedLow = slipVideoClip(slipped, vClip.id, -99999);
      expect(clampedLow.timeline!.videoClips.find((c) => c.id === vClip.id)!.sourceInTick).toBe(0);
    });
  });

  describe('4. Photo <-> Video Coordinate Bijection, Solo/Mute, Transitions & Rip Inheritance', () => {
    it('round-trips Photo <-> Video proportional bijection across contain/cover/native modes with exact similarity invariance', () => {
      const doc = buildFixtureDoc();
      // Default timeline matches Photo Artboard 1:1 (1920x1440, matchCanvasDimensions = true)
      expect(doc.timeline!.width).toBe(doc.canvas.width);
      expect(doc.timeline!.height).toBe(doc.canvas.height);
      expect(doc.timeline!.matchCanvasDimensions).toBe(true);
      expect(doc.timeline!.photoFitMode).toBe('contain');
      expect(computePhotoToVideoScale(1920, 1440, 1920, 1440, 'contain')).toBe(1);

      // Photo 1920x1440 (center 960, 720) -> Video 1080x1920 (center 540, 960)
      const photoT = {
        x: 1360, // +400px right of Photo center
        y: 520, // -200px above Photo center
        anchorX: 400,
        anchorY: 300,
        scaleX: 0.8,
        scaleY: 0.8,
        rotation: 0.25,
        flipX: false,
        flipY: false,
      };
      const modes = ['contain', 'cover', 'native'] as const;
      const expectedScales = {
        contain: 1080 / 1920, // 0.5625
        cover: 1920 / 1440, // 4/3
        native: 1,
      };

      for (const mode of modes) {
        const s = computePhotoToVideoScale(1920, 1440, 1080, 1920, mode);
        expect(s).toBeCloseTo(expectedScales[mode], 10);

        const videoT = photoTransformToVideoTransform(photoT, 1920, 1440, 1080, 1920, mode);
        expect(videoT.x).toBeCloseTo(540 + 400 * s, 9);
        expect(videoT.y).toBeCloseTo(960 - 200 * s, 9);
        expect(videoT.scaleX).toBeCloseTo(0.8 * s, 9);
        expect(videoT.scaleY).toBeCloseTo(0.8 * s, 9);

        // Similarity invariance on an arbitrary off-anchor source vertex p = [650, 120]
        const pPhoto = sourceToCanvas([650, 120], photoT);
        const pVideo = sourceToCanvas([650, 120], videoT);
        expect(pVideo[0]).toBeCloseTo(540 + (pPhoto[0] - 960) * s, 9);
        expect(pVideo[1]).toBeCloseTo(960 + (pPhoto[1] - 720) * s, 9);

        // Exact round-trip inverse
        const roundTrip = videoTransformToPhotoTransform(videoT, 1920, 1440, 1080, 1920, mode);
        expect(roundTrip.x).toBeCloseTo(photoT.x, 9);
        expect(roundTrip.y).toBeCloseTo(photoT.y, 9);
        expect(roundTrip.scaleX).toBeCloseTo(photoT.scaleX, 9);
        expect(roundTrip.scaleY).toBeCloseTo(photoT.scaleY, 9);
        expect(roundTrip.rotation).toBe(photoT.rotation);
      }

      // Verify Push to Photo and Sync from Photo commands honor photoFitMode
      doc.timeline!.matchCanvasDimensions = false;
      doc.timeline!.width = 1080;
      doc.timeline!.height = 1920;
      doc.timeline!.photoFitMode = 'contain'; // s = 0.5625
      const clip = doc.timeline!.videoClips[0];
      const moveCmd = createSetVideoChannelValueCommand(doc, {
        clipId: clip.id,
        channel: 'x',
        tick: 0,
        value: 640, // +100px right of Video center
      });
      const movedDoc = moveCmd.execute(doc);
      expect(movedDoc.timeline!.videoClips[0].syncTransformWithPhoto).toBe(false);

      const pushCmd = createPushClipToPhotoCommand(movedDoc, clip.id, 0);
      const pushedDoc = pushCmd.execute(movedDoc);
      // In 'contain' mode (s = 9/16), +100px in Video = +100 / 0.5625 = +177.777...px in Photo
      expect(pushedDoc.layers[0].transform.x).toBeCloseTo(960 + 100 / (1080 / 1920), 6);

      // In 'native' mode (s = 1), +100px in Video maps 1:1 to +100px in Photo (1060)
      const nativeDoc: ProjectDocument = {
        ...movedDoc,
        timeline: { ...movedDoc.timeline!, photoFitMode: 'native' },
      };
      const pushedNative = createPushClipToPhotoCommand(nativeDoc, clip.id, 0).execute(nativeDoc);
      expect(pushedNative.layers[0].transform.x).toBeCloseTo(1060, 6);

      const syncCmd = createSyncClipFromPhotoCommand(pushedDoc, clip.id);
      const syncedDoc = syncCmd.execute(pushedDoc);
      expect(syncedDoc.timeline!.videoClips[0].syncTransformWithPhoto).toBe(true);

      // Bulk Sync All Clips command re-syncs all detached clips and restores cleanly on undo
      const bulkSynced = createSyncAllClipsFromPhotoCommand(movedDoc).execute(movedDoc);
      expect(bulkSynced.timeline!.videoClips.every((c) => c.syncTransformWithPhoto)).toBe(true);
    });

    it('evaluates track visibility, solo, mute, fade ramps, transitions, and stop-motion posterize', () => {
      const doc = buildFixtureDoc();
      const v1Clip = doc.timeline!.videoClips[0];
      const v2Clip = doc.timeline!.videoClips[1];
      v1Clip.transitionIn = { kind: 'cross-dissolve', durationTicks: 600 };
      v2Clip.transitionOut = { kind: 'dip-to-black', durationTicks: 600 };
      v2Clip.stopMotionFps = 10; // step = 60 ticks

      const a1Clip = doc.timeline!.audioClips[0];
      a1Clip.fadeInTicks = 600;
      a1Clip.gain = 1.0;

      const fMid = evaluateVideoFrameAtTick(doc, 300);
      expect(fMid.videoClips.length).toBe(2);
      expect(fMid.videoClips[0].opacity).toBeCloseTo(0.5, 4); // 50% cross-dissolve
      expect(fMid.audioClips.length).toBe(1);
      expect(fMid.audioClips[0].gain).toBeCloseTo(0.5, 4); // 50% audio fade-in

      // Stop-motion quantization: tick 330 with 10fps (step 60) quantizes to 300
      const fQuant = evaluateVideoFrameAtTick(doc, 330);
      expect(fQuant.videoClips[1].evaluatedTick).toBe(300);

      // Solo video track 2 hides track 1
      doc.timeline!.tracks[1].solo = true;
      const fSolo = evaluateVideoFrameAtTick(doc, 300);
      expect(fSolo.videoClips.length).toBe(1);
      expect(fSolo.videoClips[0].clip.id).toBe(v2Clip.id);

      // Mute audio track silences audio
      const audioTrack = doc.timeline!.tracks.find((t) => t.kind === 'audio')!;
      audioTrack.muted = true;
      expect(evaluateVideoFrameAtTick(doc, 300).audioClips.length).toBe(0);
    });

    it('reconciles animated video clips with exact anchor re-centering when ripping a layer', () => {
      const doc = buildFixtureDoc();
      const targetLayer = doc.layers[0];
      const clip = doc.timeline!.videoClips.find((c) => c.layerId === targetLayer.id)!;

      // Animate scale & x position in detached Video Mode
      let animatedDoc = createSetVideoChannelValueCommand(doc, {
        clipId: clip.id,
        channel: 'x',
        tick: 0,
        value: 800,
        forceKeyframe: true,
      }).execute(doc);
      animatedDoc = createSetVideoChannelValueCommand(animatedDoc, {
        clipId: clip.id,
        channel: 'x',
        tick: 600,
        value: 1200,
        forceKeyframe: true,
      }).execute(animatedDoc);

      expect(isLayerAnimatedInVideo(animatedDoc, targetLayer.id)).toBe(true);

      // Rip the layer horizontally across its center with 0 nudge to verify exact pixel invariance
      const cPos = sourceToCanvas([400, 300], targetLayer.transform);
      const ripRes = performRipSplit({
        layer: targetLayer,
        canvasTearLines: [
          [
            [cPos[0] - 900, cPos[1]],
            [cPos[0] + 900, cPos[1]],
          ],
        ],
        nudgeDistanceCanvas: 0,
      });
      expect(ripRes.didSplit).toBe(true);
      expect(ripRes.fragments.length).toBe(2);

      // Compare world position of a fixed source point p=[200, 100] at tick=300 BEFORE vs AFTER rip
      const frameBefore = evaluateVideoFrameAtTick(animatedDoc, 300);
      const evalBefore = frameBefore.videoClips.find((v) => v.layer.id === targetLayer.id)!;
      const worldPointBefore = sourceToCanvas([200, 100], evalBefore.transform);

      const idx = animatedDoc.layers.findIndex((l) => l.id === targetLayer.id);
      const docWithNewLayers: ProjectDocument = {
        ...animatedDoc,
        layers: [
          ...animatedDoc.layers.slice(0, idx),
          ...ripRes.fragments,
          ...animatedDoc.layers.slice(idx + 1),
        ],
      };
      const reconciled = reconcileClipsAfterLayerSplit(
        docWithNewLayers,
        targetLayer,
        ripRes.fragments
      );

      const frameAfter = evaluateVideoFrameAtTick(reconciled, 300);
      const fragClips = frameAfter.videoClips.filter((v) =>
        ripRes.fragments.some((f) => f.id === v.layer.id)
      );
      expect(fragClips.length).toBe(2);

      // Both fragments must map source point [200, 100] to the EXACT same Video canvas pixel!
      for (const fc of fragClips) {
        const worldPointAfter = sourceToCanvas([200, 100], fc.transform);
        expect(worldPointAfter[0]).toBeCloseTo(worldPointBefore[0], 4);
        expect(worldPointAfter[1]).toBeCloseTo(worldPointBefore[1], 4);
      }
    });

    it('supports Ripple Delete, Unlink, Snap Magnet, Motion Presets, v1->v2 migration, and coalescing Undo/Redo', () => {
      const doc = buildFixtureDoc();
      const vClip = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;
      // Split at 1800 and ripple-delete first segment
      const split = createRazorSplitCommand(doc, 1800, [vClip.id]);
      const splitDoc = split.command.execute(doc);
      const leftId = vClip.id;
      const rightId = split.createdClipIds[0];

      const rippled = rippleDeleteClip(splitDoc, leftId);
      const shiftedRight = rippled.timeline!.videoClips.find((c) => c.id === rightId)!;
      expect(shiftedRight.inTick).toBe(0);

      // Unlink test
      const unlinked = unlinkClipPair(splitDoc, leftId);
      expect(unlinked.timeline!.videoClips.find((c) => c.id === leftId)!.linkedAudioClipId).toBeUndefined();

      // Move shifts keyframes cleanly
      const presetDoc = createApplyMotionPresetCommand(doc, vClip.id, 'torn-pop').execute(doc);
      const origKfTick = presetDoc.timeline!.videoClips.find((c) => c.id === vClip.id)!.keyframes.scaleX![0].tick;
      const moved = moveVideoClip(presetDoc, vClip.id, 600);
      const movedKfTick = moved.timeline!.videoClips.find((c) => c.id === vClip.id)!.keyframes.scaleX![0].tick;
      expect(movedKfTick).toBe(origKfTick + 600);

      // Snap magnet snaps within threshold
      const snap = computeSnapTick(moved, 625, { thresholdTicks: 40 });
      expect(snap.tick).toBe(600);
      expect(snap.snappedTo).toBe(600);

      // Legacy v1 -> v2 lossless hydration
      const legacyV1: ProjectDocument = {
        ...doc,
        schemaVersion: 1,
        timeline: undefined,
      };
      const hydratedV2 = hydrateProjectDocument(legacyV1);
      expect(hydratedV2.schemaVersion).toBe(2);
      expect(hydratedV2.timeline?.videoClips.length).toBe(2);

      // Coalescing Undo/Redo on timeline trims
      let history = createHistoryState(60);
      const c1 = createTrimClipCommand(doc, 'video', vClip.id, 'out', 4800, 'trim:1');
      const r1 = applyCommandWithHistory(doc, history, c1);
      history = r1.history;
      const c2 = createTrimClipCommand(r1.doc, 'video', vClip.id, 'out', 3600, 'trim:1');
      const r2 = applyCommandWithHistory(r1.doc, history, c2);
      expect(r2.history.past.length).toBe(1); // Coalesced into single undo step!

      const undone = undoCommand(r2.doc, r2.history);
      expect(undone.doc.timeline!.videoClips.find((c) => c.id === vClip.id)!.outTick).toBe(
        vClip.outTick
      );
      const redone = redoCommand(undone.doc, undone.history);
      expect(redone.doc.timeline!.videoClips.find((c) => c.id === vClip.id)!.outTick).toBe(3600);
    });

    it('evaluates animated Adjustment Mask Transforms (X/Y/Scale/Rotation/Opacity) and supports stopwatch & easing commands', () => {
      const doc = buildFixtureDoc();
      const targetLayer = doc.layers[0];
      targetLayer.adjustmentMasks = [
        {
          id: 'adj_warm',
          name: 'Warm Glow',
          maskId: 'mask_adj_warm',
          enabled: true,
          inverted: false,
          opacity: 0.8,
          feather: 4,
          develop: { ...createDefaultColorAdjustments(), exposure: 0.9, temperature: 30 },
        },
      ];

      const clip = doc.timeline!.videoClips.find((c) => c.layerId === targetLayer.id)!;
      // Initially neutral / identity
      const f0 = evaluateVideoFrameAtTick(doc, 0).videoClips.find((v) => v.clip.id === clip.id)!;
      expect(f0.adjustmentMaskTransforms['adj_warm'].isIdentity).toBe(true);
      expect(f0.adjustmentMaskTransforms['adj_warm'].opacity).toBeCloseTo(0.8, 5);
      expect(isLayerAnimatedInVideo(doc, targetLayer.id)).toBe(false);

      // Arm stopwatch on maskX at t=0 (captures default 0) and keyframe maskX=200 at t=600, plus maskOpacity 0.2 -> 1.0
      let d = createToggleAdjustmentMaskStopwatchCommand(
        doc,
        clip.id,
        'adj_warm',
        'maskX',
        0
      ).execute(doc);
      expect(isLayerAnimatedInVideo(d, targetLayer.id)).toBe(true);

      d = createSetAdjustmentMaskChannelCommand(d, {
        clipId: clip.id,
        adjustmentMaskId: 'adj_warm',
        channel: 'maskX',
        tick: 600,
        value: 200,
        easing: 'linear',
      }).execute(d);

      // Change first maskX keyframe easing to linear for exact midpoint check
      const firstKf = d.timeline!.videoClips.find((c) => c.id === clip.id)!
        .adjustmentMaskKeyframes!['adj_warm']!.maskX![0];
      d = createEditKeyframeCommand(d, {
        clipKind: 'video',
        clipId: clip.id,
        channel: 'maskX',
        adjustmentMaskId: 'adj_warm',
        action: { type: 'easing', keyframeId: firstKf.id, easing: 'linear' },
      }).execute(d);

      d = createSetAdjustmentMaskChannelCommand(d, {
        clipId: clip.id,
        adjustmentMaskId: 'adj_warm',
        channel: 'maskOpacity',
        tick: 0,
        value: 0.2,
        easing: 'linear',
      }).execute(d);
      d = createSetAdjustmentMaskChannelCommand(d, {
        clipId: clip.id,
        adjustmentMaskId: 'adj_warm',
        channel: 'maskOpacity',
        tick: 600,
        value: 1.0,
        easing: 'linear',
      }).execute(d);
      d = createSetAdjustmentMaskChannelCommand(d, {
        clipId: clip.id,
        adjustmentMaskId: 'adj_warm',
        channel: 'maskScaleX',
        tick: 0,
        value: 1.5,
      }).execute(d);
      d = createSetAdjustmentMaskChannelCommand(d, {
        clipId: clip.id,
        adjustmentMaskId: 'adj_warm',
        channel: 'maskRotation',
        tick: 0,
        value: Math.PI / 4,
      }).execute(d);

      const midEval = evaluateVideoFrameAtTick(d, 300).videoClips.find(
        (v) => v.clip.id === clip.id
      )!;
      const mt = midEval.adjustmentMaskTransforms['adj_warm'];
      expect(mt.isIdentity).toBe(false);
      expect(mt.x).toBeCloseTo(100, 4);
      expect(mt.opacity).toBeCloseTo(0.6, 4);
      expect(mt.scaleX).toBeCloseTo(1.5, 4);
      expect(mt.rotation).toBeCloseTo(Math.PI / 4, 4);

      // Disarming all stopwatches prunes adjustmentMaskKeyframes back to undefined & identity
      d = createToggleAdjustmentMaskStopwatchCommand(d, clip.id, 'adj_warm', 'maskX', 300).execute(d);
      d = createToggleAdjustmentMaskStopwatchCommand(d, clip.id, 'adj_warm', 'maskOpacity', 300).execute(d);
      d = createToggleAdjustmentMaskStopwatchCommand(d, clip.id, 'adj_warm', 'maskScaleX', 300).execute(d);
      d = createToggleAdjustmentMaskStopwatchCommand(d, clip.id, 'adj_warm', 'maskRotation', 300).execute(d);
      const clearedClip = d.timeline!.videoClips.find((c) => c.id === clip.id)!;
      expect(clearedClip.adjustmentMaskKeyframes).toBeUndefined();
      expect(isLayerAnimatedInVideo(d, targetLayer.id)).toBe(false);
    });
  });

  describe('5. Audio Fade Curves, Direction-Aware Audio Presets, Timecode Extensions & Easing Preservation', () => {
    it('evaluates all 6 AudioFadeCurve shapes monotonically with exact constant-power & fade-out ease symmetry', () => {
      const curves: AudioFadeCurve[] = [
        'linear',
        'constant-power',
        'exponential',
        's-curve',
        'ease-in',
        'ease-out',
      ];
      for (const curve of curves) {
        expect(evaluateAudioFadeCurve(0, 'in', curve)).toBeCloseTo(0, 6);
        expect(evaluateAudioFadeCurve(1, 'in', curve)).toBeCloseTo(1, 6);
        expect(evaluateAudioFadeCurve(0, 'out', curve)).toBeCloseTo(1, 6);
        expect(evaluateAudioFadeCurve(1, 'out', curve)).toBeCloseTo(0, 6);

        let prevIn = -1;
        let prevOut = 2;
        for (let i = 0; i <= 20; i++) {
          const p = i / 20;
          const vIn = evaluateAudioFadeCurve(p, 'in', curve);
          const vOut = evaluateAudioFadeCurve(p, 'out', curve);
          expect(vIn).toBeGreaterThanOrEqual(prevIn - 1e-9);
          expect(vOut).toBeLessThanOrEqual(prevOut + 1e-9);
          prevIn = vIn;
          prevOut = vOut;
        }
      }

      // Constant Power identity: sin^2(pi/2 * p) + cos^2(pi/2 * p) === 1 everywhere
      for (let i = 0; i <= 10; i++) {
        const p = i / 10;
        const gIn = evaluateAudioFadeCurve(p, 'in', 'constant-power');
        const gOut = evaluateAudioFadeCurve(p, 'out', 'constant-power');
        expect(gIn * gIn + gOut * gOut).toBeCloseTo(1.0, 6);
      }

      // Time-axis symmetry on Fade Out: Ease In starts slow (> 0.5 at mid), Ease Out starts fast (< 0.5 at mid)
      expect(evaluateAudioFadeCurve(0.5, 'out', 'ease-in')).toBeGreaterThan(0.6);
      expect(evaluateAudioFadeCurve(0.5, 'out', 'ease-out')).toBeLessThan(0.4);
      expect(evaluateAudioFadeCurve(0.5, 'in', 's-curve')).toBeCloseTo(0.5, 6);
      expect(evaluateAudioFadeCurve(0.5, 'out', 's-curve')).toBeCloseTo(0.5, 6);
    });

    it('fits direction-aware Audio Bezier presets accurately to Constant Power and Exponential dB curves', () => {
      const risingPow = getAudioEasingPresets('rising').find((p) => p.id === 'constant-power')!;
      const fallingPow = getAudioEasingPresets('falling').find((p) => p.id === 'constant-power')!;
      const risingExp = getAudioEasingPresets('rising').find((p) => p.id === 'exponential')!;
      const fallingExp = getAudioEasingPresets('falling').find((p) => p.id === 'exponential')!;

      const expDenom = Math.exp(4) - 1;
      for (const u of [0.25, 0.5, 0.75]) {
        expect(solveCubicBezier(u, risingPow.bezier!)).toBeCloseTo(Math.sin((Math.PI / 2) * u), 2);
        expect(1 - solveCubicBezier(u, fallingPow.bezier!)).toBeCloseTo(
          Math.cos((Math.PI / 2) * u),
          2
        );
        expect(
          Math.abs(solveCubicBezier(u, risingExp.bezier!) - (Math.exp(4 * u) - 1) / expDenom)
        ).toBeLessThan(0.02);
        expect(
          Math.abs(
            1 - solveCubicBezier(u, fallingExp.bezier!) - (Math.exp(4 * (1 - u)) - 1) / expDenom
          )
        ).toBeLessThan(0.02);
      }

      expect(formatGainDb(0)).toBe('-∞ dB');
      expect(formatGainDb(1)).toBe('0.0 dB');
      expect(formatGainDb(0.5)).toBe('-6.0 dB');
      expect(formatGainDb(2)).toBe('+6.0 dB');
    });

    it('parses MM:SS, unit suffixes, and 4-hour timecodes and preserves audio keyframe easing on gain edits', () => {
      expect(parseTimecode('05:30', 30)).toBe(330 * TICKS_PER_SECOND);
      expect(parseTimecode('01:30.5', 30)).toBe(Math.round(90.5 * TICKS_PER_SECOND));
      expect(parseTimecode('15m', 30)).toBe(900 * TICKS_PER_SECOND);
      expect(parseTimecode('1h30m', 30)).toBe(5400 * TICKS_PER_SECOND);
      expect(parseTimecode(`${MAX_SEQUENCE_DURATION_SECONDS}`, 30)).toBe(
        MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND
      );
      expect(formatTimecode(MAX_SEQUENCE_DURATION_SECONDS * TICKS_PER_SECOND, 30)).toBe(
        '04:00:00:00'
      );

      // Updating gain at an existing audio keyframe tick must NOT wipe out its cubic-bezier easing
      const doc = buildFixtureDoc();
      const aClip = doc.timeline!.audioClips[0];
      let d = createSetAudioVolumeKeyframeCommand(doc, aClip.id, 600, 0.2, undefined, {
        easing: 'cubic-bezier',
        bezier: [0.35, 0.55, 0.65, 1.0],
      }).execute(doc);
      d = createSetAudioVolumeKeyframeCommand(d, aClip.id, 600, 0.85).execute(d);

      const updatedKf = d.timeline!.audioClips.find((c) => c.id === aClip.id)!.keyframes.volume![0];
      expect(updatedKf.value).toBeCloseTo(0.85, 6);
      expect(updatedKf.easing).toBe('cubic-bezier');
      expect(updatedKf.bezier).toEqual([0.35, 0.55, 0.65, 1.0]);

      // Verify curved fade integration in evaluateAudioClipGainAtTick
      const curvedClip = {
        ...aClip,
        inTick: 0,
        outTick: 2400,
        gain: 1.0,
        fadeInTicks: 1200,
        fadeInCurve: 'constant-power' as const,
        fadeOutTicks: 0,
        keyframes: {},
      };
      expect(evaluateAudioClipGainAtTick(curvedClip, 600)).toBeCloseTo(Math.SQRT1_2, 4);
    });

    it('decouples removeTrack from doc.layers, protects locked tracks, cleans dangling links, renumbers tracks, and persists unplaced state', () => {
      const doc = buildFixtureDoc();
      // Add a 3rd video track (V3) so we can verify sequential renumbering after deleting V2
      const { doc: withV3 } = addTrack(doc, 'video');
      const v2 = withV3.timeline!.tracks.find((t) => t.name === 'V2')!;
      expect(v2).toBeDefined();

      // Locking V2 must block removeTrack completely
      const lockedDoc = updateTrack(withV3, v2.id, { locked: true });
      const blocked = removeTrack(lockedDoc, v2.id);
      expect(blocked.timeline!.tracks).toHaveLength(withV3.timeline!.tracks.length);

      // Deleting unlocked V2 (which holds layer_video linked to aclip_linked_1) preserves doc.layers!
      const afterRemove = removeTrack(withV3, v2.id);
      expect(afterRemove.layers).toHaveLength(2);
      expect(afterRemove.layers.some((l) => l.id === 'layer_video')).toBe(true);
      expect(afterRemove.timeline!.videoClips.some((c) => c.layerId === 'layer_video')).toBe(false);
      expect(afterRemove.timeline!.unplacedLayerIds).toContain('layer_video');

      // Dangling linkedVideoClipId on A1 audio clip must be cleaned up
      const survivingAudio = afterRemove.timeline!.audioClips.find((a) => a.id === 'aclip_linked_1')!;
      expect(survivingAudio).toBeDefined();
      expect(survivingAudio.linkedVideoClipId).toBeUndefined();

      // Remaining video tracks renumber cleanly to V1, V2 (no duplicate V3 on next addTrack)
      const videoTrackNames = afterRemove.timeline!.tracks
        .filter((t) => t.kind === 'video')
        .map((t) => t.name);
      expect(videoTrackNames).toEqual(['V1', 'V2']);
      const { doc: afterReAdd, track: addedTrack } = addTrack(afterRemove, 'video');
      expect(addedTrack.name).toBe('V3');
      expect(
        afterReAdd.timeline!.tracks.filter((t) => t.kind === 'video').map((t) => t.name)
      ).toEqual(['V1', 'V2', 'V3']);

      // Re-syncing or re-hydrating saved v2 project must NOT resurrect unplaced layer_video
      const resynced = syncTimelineWithLayers(afterRemove);
      expect(resynced.timeline!.videoClips.some((c) => c.layerId === 'layer_video')).toBe(false);
      expect(resynced.timeline!.unplacedLayerIds).toEqual(['layer_video']);

      const rehydrated = hydrateProjectDocument(afterRemove);
      expect(rehydrated.timeline!.videoClips.some((c) => c.layerId === 'layer_video')).toBe(false);
      expect(rehydrated.timeline!.unplacedLayerIds).toEqual(['layer_video']);

      // Placing layer_video back onto a target track at t=1200 with linked audio clears unplacedLayerIds
      const placed = placeLayerOnTimeline(afterRemove, 'layer_video', {
        inTick: 1200,
        trackId: afterRemove.timeline!.tracks.find((t) => t.name === 'V2')!.id,
        includeLinkedAudio: true,
      });
      expect(placed.videoClip).not.toBeNull();
      expect(placed.audioClip).not.toBeNull();
      expect(placed.videoClip!.inTick).toBe(1200);
      expect(placed.videoClip!.outTick).toBe(1200 + 10 * TICKS_PER_SECOND);
      expect(placed.videoClip!.linkedAudioClipId).toBe(placed.audioClip!.id);
      expect(placed.doc.timeline!.durationTicks).toBe(1200 + 10 * TICKS_PER_SECOND);
      expect(placed.doc.timeline!.unplacedLayerIds).toBeUndefined();

      // Placing the same still layer a second time at t=600 produces a unique clip ID & 5s Premiere still duration
      const placedStill = placeLayerOnTimeline(placed.doc, 'layer_photo', { inTick: 600 });
      expect(placedStill.videoClip).not.toBeNull();
      expect(placedStill.videoClip!.inTick).toBe(600);
      expect(placedStill.videoClip!.outTick).toBe(600 + DEFAULT_STILL_CLIP_TICKS);
      expect(
        placedStill.doc.timeline!.videoClips.filter((c) => c.layerId === 'layer_photo')
      ).toHaveLength(2);
    });

    it('preserves doc.layers on Lift Delete (deleteTimelineClips), Ripple Delete, and ripping an off-timeline layer', () => {
      const doc = buildFixtureDoc();
      const vClip = doc.timeline!.videoClips.find((c) => c.layerId === 'layer_video')!;

      // Split into two sequential clips on V2, then Lift Delete the left clip -> leaves a gap & preserves layers
      const split = createRazorSplitCommand(doc, 1800, [vClip.id]);
      const splitDoc = split.command.execute(doc);
      const rightId = split.createdClipIds[0];

      const lifted = deleteTimelineClips(splitDoc, [vClip.id], true);
      expect(lifted.layers).toHaveLength(3); // layer_photo, layer_video, rightLayer all preserved!
      expect(lifted.timeline!.unplacedLayerIds).toContain('layer_video');
      const rightAfterLift = lifted.timeline!.videoClips.find((c) => c.id === rightId)!;
      expect(rightAfterLift.inTick).toBe(1800); // Gap preserved (no ripple!)

      // Ripple delete also preserves doc.layers while closing the gap
      const rippled = rippleDeleteClip(splitDoc, vClip.id, true);
      expect(rippled.layers).toHaveLength(3);
      expect(rippled.timeline!.unplacedLayerIds).toContain('layer_video');
      expect(rippled.timeline!.videoClips.find((c) => c.id === rightId)!.inTick).toBe(0);

      // Ripping an off-timeline layer transfers its unplaced status to torn fragments
      const targetLayer = lifted.layers.find((l) => l.id === 'layer_video')!;
      const cPos = sourceToCanvas(
        [targetLayer.transform.anchorX, targetLayer.transform.anchorY],
        targetLayer.transform
      );
      const ripRes = performRipSplit({
        layer: targetLayer,
        canvasTearLines: [
          [
            [cPos[0], cPos[1] - 900],
            [cPos[0], cPos[1] + 900],
          ],
        ],
        nudgeDistanceCanvas: 0,
      });
      expect(ripRes.didSplit).toBe(true);
      const docWithFragments: ProjectDocument = {
        ...lifted,
        layers: lifted.layers.flatMap((l) =>
          l.id === targetLayer.id ? ripRes.fragments : [l]
        ),
      };
      const reconciled = reconcileClipsAfterLayerSplit(
        docWithFragments,
        targetLayer,
        ripRes.fragments
      );
      const synced = syncTimelineWithLayers(reconciled);
      for (const frag of ripRes.fragments) {
        expect(synced.timeline!.videoClips.some((c) => c.layerId === frag.id)).toBe(false);
        expect(synced.timeline!.unplacedLayerIds).toContain(frag.id);
      }
      expect(synced.timeline!.unplacedLayerIds).not.toContain(targetLayer.id);
    });
  });
});
