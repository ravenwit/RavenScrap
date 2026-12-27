import {
  TICKS_PER_SECOND,
  type FragmentLayer,
  type ProjectDocument,
  type VideoClip,
} from '@core/document/types';
import { createDefaultTimelineDocument } from '@core/document/migrations';
import { resolveClipBaseVideoTransform } from './evaluator';
import { upsertKeyframe } from './keyframes';

export type CollageMotionPresetId =
  | 'drop-in'
  | 'peel'
  | 'torn-pop'
  | 'paper-flutter';

export interface CollageMotionPresetMeta {
  id: CollageMotionPresetId;
  name: string;
  description: string;
  durationSec: number;
}

export const COLLAGE_MOTION_PRESETS: readonly CollageMotionPresetMeta[] = [
  {
    id: 'drop-in',
    name: 'Drop-In',
    description: 'Scrap drops onto the craft table from above with realistic shadow settle.',
    durationSec: 0.75,
  },
  {
    id: 'peel',
    name: 'Peel',
    description: 'Tactile diagonal paper peel-in with gentle rotation & lift.',
    durationSec: 0.9,
  },
  {
    id: 'torn-pop',
    name: 'Torn Pop',
    description: 'Snappy editorial paper-snap scale overshoot with micro-tilt.',
    durationSec: 0.6,
  },
  {
    id: 'paper-flutter',
    name: 'Stop-Motion Flutter',
    description: '8 fps tactile stop-motion wiggle & paper micro-rotation across the clip.',
    durationSec: 2.0,
  },
];

/**
 * Applies a 1-click Collage Motion Preset to `clip`, detaching it cleanly to Video Space
 * so the user's Photo Studio layout stays untouched.
 */
export function applyCollageMotionPreset(
  doc: ProjectDocument,
  clip: VideoClip,
  layer: FragmentLayer,
  presetId: CollageMotionPresetId
): VideoClip {
  const tl = doc.timeline ?? createDefaultTimelineDocument(doc.layers, doc.assets);
  const base = resolveClipBaseVideoTransform(doc, clip, layer);
  const start = clip.inTick;
  const clipSpan = Math.max(20, clip.outTick - clip.inTick);
  const nextKf = { ...clip.keyframes };

  if (presetId === 'drop-in') {
    const dur = Math.min(clipSpan, Math.round(0.75 * TICKS_PER_SECOND));
    const end = start + dur;
    nextKf.y = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.y - tl.height * 0.28,
        easing: 'cubic-bezier',
        bezier: [0.22, 1.18, 0.36, 1.0],
      }),
      { tick: end, value: base.y, easing: 'linear' }
    );
    nextKf.scaleX = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.scaleX * 1.18,
        easing: 'cubic-bezier',
        bezier: [0.16, 1.0, 0.3, 1.0],
      }),
      { tick: end, value: base.scaleX, easing: 'linear' }
    );
    nextKf.scaleY = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.scaleY * 1.18,
        easing: 'cubic-bezier',
        bezier: [0.16, 1.0, 0.3, 1.0],
      }),
      { tick: end, value: base.scaleY, easing: 'linear' }
    );
    nextKf.shadowLift = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: Math.max(28, layer.appearance.shadow.offsetY * 4),
        easing: 'cubic-bezier',
        bezier: [0.16, 1.0, 0.3, 1.0],
      }),
      { tick: end, value: layer.appearance.shadow.offsetY, easing: 'linear' }
    );
    nextKf.shadowBlur = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: Math.max(36, layer.appearance.shadow.blur * 2.4),
        easing: 'cubic-bezier',
        bezier: [0.16, 1.0, 0.3, 1.0],
      }),
      { tick: end, value: layer.appearance.shadow.blur, easing: 'linear' }
    );
    nextKf.opacity = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: 0,
        easing: 'cubic-bezier',
        bezier: [0.2, 0.0, 0.2, 1.0],
      }),
      {
        tick: start + Math.max(10, Math.round(dur * 0.4)),
        value: layer.appearance.opacity,
        easing: 'linear',
      }
    );

    return {
      ...clip,
      syncTransformWithPhoto: false,
      videoTransform: base,
      keyframes: nextKf,
    };
  }

  if (presetId === 'peel') {
    const dur = Math.min(clipSpan, Math.round(0.9 * TICKS_PER_SECOND));
    const end = start + dur;
    nextKf.x = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.x - tl.width * 0.14,
        easing: 'cubic-bezier',
        bezier: [0.22, 1.0, 0.36, 1.0],
      }),
      { tick: end, value: base.x, easing: 'linear' }
    );
    nextKf.y = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.y + tl.height * 0.08,
        easing: 'cubic-bezier',
        bezier: [0.22, 1.0, 0.36, 1.0],
      }),
      { tick: end, value: base.y, easing: 'linear' }
    );
    nextKf.rotation = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.rotation - 0.24,
        easing: 'cubic-bezier',
        bezier: [0.22, 1.12, 0.36, 1.0],
      }),
      { tick: end, value: base.rotation, easing: 'linear' }
    );
    nextKf.scaleX = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: Math.max(0.05, base.scaleX * 0.72),
        easing: 'cubic-bezier',
        bezier: [0.22, 1.0, 0.36, 1.0],
      }),
      { tick: end, value: base.scaleX, easing: 'linear' }
    );
    nextKf.shadowLift = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: 26,
        easing: 'cubic-bezier',
        bezier: [0.22, 1.0, 0.36, 1.0],
      }),
      { tick: end, value: layer.appearance.shadow.offsetY, easing: 'linear' }
    );
    nextKf.opacity = upsertKeyframe(
      upsertKeyframe([], { tick: start, value: 0, easing: 'linear' }),
      {
        tick: start + Math.max(10, Math.round(dur * 0.45)),
        value: layer.appearance.opacity,
        easing: 'linear',
      }
    );

    return {
      ...clip,
      syncTransformWithPhoto: false,
      videoTransform: base,
      keyframes: nextKf,
    };
  }

  if (presetId === 'torn-pop') {
    const dur = Math.min(clipSpan, Math.round(0.6 * TICKS_PER_SECOND));
    const end = start + dur;
    nextKf.scaleX = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: Math.max(0.04, base.scaleX * 0.25),
        easing: 'cubic-bezier',
        bezier: [0.34, 1.48, 0.52, 1.0],
      }),
      { tick: end, value: base.scaleX, easing: 'linear' }
    );
    nextKf.scaleY = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: Math.max(0.04, base.scaleY * 0.25),
        easing: 'cubic-bezier',
        bezier: [0.34, 1.48, 0.52, 1.0],
      }),
      { tick: end, value: base.scaleY, easing: 'linear' }
    );
    nextKf.rotation = upsertKeyframe(
      upsertKeyframe([], {
        tick: start,
        value: base.rotation + 0.14,
        easing: 'cubic-bezier',
        bezier: [0.34, 1.35, 0.52, 1.0],
      }),
      { tick: end, value: base.rotation, easing: 'linear' }
    );
    nextKf.opacity = upsertKeyframe(
      upsertKeyframe([], { tick: start, value: 0, easing: 'linear' }),
      {
        tick: start + Math.max(10, Math.round(dur * 0.25)),
        value: layer.appearance.opacity,
        easing: 'linear',
      }
    );

    return {
      ...clip,
      syncTransformWithPhoto: false,
      videoTransform: base,
      keyframes: nextKf,
    };
  }

  // 'paper-flutter': Stop-Motion Paper Flutter (8 fps tactile micro-wiggle)
  const step = Math.round(TICKS_PER_SECOND / 4); // every 0.25s
  const flutterSteps = Math.max(3, Math.min(16, Math.floor(clipSpan / step)));
  let rotKfs = upsertKeyframe([], {
    tick: start,
    value: base.rotation,
    easing: 'hold',
  });
  let xKfs = upsertKeyframe([], { tick: start, value: base.x, easing: 'hold' });
  let yKfs = upsertKeyframe([], { tick: start, value: base.y, easing: 'hold' });

  const seed = layer.edgeStyle.seed || 17;
  for (let i = 1; i <= flutterSteps; i++) {
    const tick = Math.min(clip.outTick, start + i * step);
    const phase = i * 1.6180339 + (seed % 97);
    const dRot = Math.sin(phase * 2.3) * 0.045;
    const dX = Math.cos(phase * 1.9) * 5.5;
    const dY = Math.sin(phase * 3.1) * 4.5;
    rotKfs = upsertKeyframe(rotKfs, {
      tick,
      value: base.rotation + dRot,
      easing: 'hold',
    });
    xKfs = upsertKeyframe(xKfs, { tick, value: base.x + dX, easing: 'hold' });
    yKfs = upsertKeyframe(yKfs, { tick, value: base.y + dY, easing: 'hold' });
  }

  nextKf.rotation = rotKfs;
  nextKf.x = xKfs;
  nextKf.y = yKfs;

  return {
    ...clip,
    syncTransformWithPhoto: false,
    videoTransform: base,
    stopMotionFps: 8,
    keyframes: nextKf,
  };
}
