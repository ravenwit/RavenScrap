import React, { useMemo, useRef, useState } from 'react';
import type { KeyframeEasing } from '@core/document/types';
import {
  DEFAULT_BEZIER,
  EASING_PRESETS,
  clampAudioBezierTuple,
  clampBezierTuple,
  getAudioEasingPresets,
  sampleSpeedCurve,
  type CubicBezierTuple,
} from '@core/timeline/keyframes';

interface EasingCurveEditorProps {
  easing: KeyframeEasing;
  bezier?: CubicBezierTuple;
  onChange: (easing: KeyframeEasing, bezier?: CubicBezierTuple) => void;
  mode?: 'video' | 'audio';
  fromValue?: number;
  toValue?: number;
  fromTimeLabel?: string;
  toTimeLabel?: string;
  fromValueLabel?: string;
  toValueLabel?: string;
  durationSec?: number;
  segmentRole?: 'outgoing' | 'incoming';
}

const SVG_W = 240;
const SVG_H = 148;
const PAD_X = 22;
const PAD_Y = 24;
const PLOT_W = SVG_W - PAD_X * 2;
const PLOT_H = SVG_H - PAD_Y * 2;

function toSvgX(x: number): number {
  return PAD_X + x * PLOT_W;
}

function toSvgY(y: number): number {
  return PAD_Y + (1 - y) * PLOT_H;
}

function fromSvgPoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  clampYToUnit: boolean
): [number, number] {
  const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * SVG_W;
  const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * SVG_H;
  const x = Math.max(0, Math.min(1, (sx - PAD_X) / PLOT_W));
  const rawY = 1 - (sy - PAD_Y) / PLOT_H;
  const y = clampYToUnit
    ? Math.max(0, Math.min(1, rawY))
    : Math.max(-0.6, Math.min(1.8, rawY));
  return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
}

export const EasingCurveEditor: React.FC<EasingCurveEditorProps> = ({
  easing,
  bezier,
  onChange,
  mode = 'video',
  fromValue,
  toValue,
  fromTimeLabel,
  toTimeLabel,
  fromValueLabel,
  toValueLabel,
  durationSec,
  segmentRole,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draggingHandle, setDraggingHandle] = useState<'p1' | 'p2' | null>(null);
  const [viewMode, setViewMode] = useState<'value' | 'speed'>('value');

  const isAudio = mode === 'audio';
  const isFalling =
    isAudio &&
    fromValue !== undefined &&
    toValue !== undefined &&
    toValue < fromValue - 1e-4;
  const isFlat =
    isAudio &&
    fromValue !== undefined &&
    toValue !== undefined &&
    Math.abs(toValue - fromValue) <= 1e-4;

  const safeBezier = useMemo(
    () =>
      isAudio
        ? clampAudioBezierTuple(bezier ?? DEFAULT_BEZIER)
        : clampBezierTuple(bezier ?? DEFAULT_BEZIER),
    [bezier, isAudio]
  );
  const [x1, y1, x2, y2] = safeBezier;

  // Exact Bernstein mirror for falling segments: 1 - B_y(s) has control heights (1 - y1, 1 - y2)
  const yStartVis = isFalling ? 1 : 0;
  const yEndVis = isFalling ? 0 : 1;
  const visY1 = isFalling ? 1 - y1 : y1;
  const visY2 = isFalling ? 1 - y2 : y2;

  const presets = useMemo(
    () =>
      isAudio
        ? getAudioEasingPresets(isFalling ? 'falling' : 'rising')
        : EASING_PRESETS,
    [isAudio, isFalling]
  );

  const samples = useMemo(() => sampleSpeedCurve(safeBezier, 36), [safeBezier]);

  const valuePathD = useMemo(() => {
    if (easing === 'hold') {
      return `M ${toSvgX(0)} ${toSvgY(yStartVis)} L ${toSvgX(1)} ${toSvgY(yStartVis)} L ${toSvgX(1)} ${toSvgY(yEndVis)}`;
    }
    if (easing === 'linear') {
      return `M ${toSvgX(0)} ${toSvgY(yStartVis)} L ${toSvgX(1)} ${toSvgY(yEndVis)}`;
    }
    return `M ${toSvgX(0)} ${toSvgY(yStartVis)} C ${toSvgX(x1)} ${toSvgY(visY1)}, ${toSvgX(x2)} ${toSvgY(visY2)}, ${toSvgX(1)} ${toSvgY(yEndVis)}`;
  }, [easing, x1, visY1, x2, visY2, yStartVis, yEndVis]);

  const audioAreaPathD = useMemo(() => {
    if (!isAudio) return '';
    return `${valuePathD} L ${toSvgX(1)} ${toSvgY(0)} L ${toSvgX(0)} ${toSvgY(0)} Z`;
  }, [isAudio, valuePathD]);

  const speedAreaPathD = useMemo(() => {
    if (easing === 'hold') {
      return `M ${toSvgX(0)} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(0)}`;
    }
    if (easing === 'linear') {
      const yMid = toSvgY(0.35);
      return `M ${toSvgX(0)} ${toSvgY(0)} L ${toSvgX(0)} ${yMid} L ${toSvgX(1)} ${yMid} L ${toSvgX(1)} ${toSvgY(0)} Z`;
    }
    const maxSpd = Math.max(
      2.5,
      ...samples.map((s) => Math.min(8, Math.abs(s.speed)))
    );
    const pts = samples.map((s) => {
      const norm = Math.max(0, Math.min(1, Math.abs(s.speed) / maxSpd));
      return `${toSvgX(s.u).toFixed(1)} ${toSvgY(norm).toFixed(1)}`;
    });
    return `M ${toSvgX(0)} ${toSvgY(0)} L ${pts.join(' L ')} L ${toSvgX(1)} ${toSvgY(0)} Z`;
  }, [easing, samples]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingHandle || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const [nx, visNy] = fromSvgPoint(e.clientX, e.clientY, rect, isAudio);
    const ny = isFalling ? Math.round((1 - visNy) * 100) / 100 : visNy;
    const next: CubicBezierTuple =
      draggingHandle === 'p1' ? [nx, ny, x2, y2] : [x1, y1, nx, ny];
    onChange('cubic-bezier', next);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingHandle) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setDraggingHandle(null);
    }
  };

  const hasSegmentBanner = Boolean(fromTimeLabel && toTimeLabel);

  return (
    <div className="easing-editor-card">
      <div className="easing-editor-top">
        <span className="easing-title">
          {isAudio
            ? isFalling
              ? 'Fade-Out / Drop Curve'
              : 'Fade-In / Rise Curve'
            : 'Bezier & Speed Graph'}
        </span>
        {!isAudio && (
          <div className="seg-pill-bar cols-2" style={{ width: 112 }}>
            <button
              type="button"
              className={`seg-pill ${viewMode === 'value' ? 'active' : ''}`}
              onClick={() => setViewMode('value')}
            >
              Curve
            </button>
            <button
              type="button"
              className={`seg-pill ${viewMode === 'speed' ? 'active' : ''}`}
              onClick={() => setViewMode('speed')}
            >
              Speed
            </button>
          </div>
        )}
        {isAudio && segmentRole && (
          <span className="easing-role-badge">
            {segmentRole === 'incoming' ? 'Incoming' : 'Outgoing'}
          </span>
        )}
      </div>

      {hasSegmentBanner && (
        <div className="easing-segment-summary">
          <span>
            {fromTimeLabel}
            {fromValueLabel ? ` (${fromValueLabel})` : ''} → {toTimeLabel}
            {toValueLabel ? ` (${toValueLabel})` : ''}
          </span>
          {durationSec !== undefined && (
            <span className="easing-segment-dur">{durationSec.toFixed(2)}s</span>
          )}
        </div>
      )}

      {isFlat && (
        <div className="easing-flat-hint">
          Start and end gains are equal ({fromValueLabel ?? 'same'}) — adjust one keyframe to hear this curve.
        </div>
      )}

      <svg
        ref={svgRef}
        className="easing-svg"
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {/* Plot Grid */}
        <rect
          x={PAD_X}
          y={PAD_Y}
          width={PLOT_W}
          height={PLOT_H}
          fill="#121216"
          stroke="rgba(255,255,255,0.1)"
          rx={4}
        />
        {[0.25, 0.5, 0.75].map((f) => (
          <React.Fragment key={f}>
            <line
              x1={toSvgX(f)}
              y1={PAD_Y}
              x2={toSvgX(f)}
              y2={PAD_Y + PLOT_H}
              stroke="rgba(255,255,255,0.05)"
            />
            <line
              x1={PAD_X}
              y1={toSvgY(f)}
              x2={PAD_X + PLOT_W}
              y2={toSvgY(f)}
              stroke="rgba(255,255,255,0.05)"
            />
          </React.Fragment>
        ))}

        {/* Linear reference diagonal */}
        <line
          x1={toSvgX(0)}
          y1={toSvgY(yStartVis)}
          x2={toSvgX(1)}
          y2={toSvgY(yEndVis)}
          stroke="rgba(255,255,255,0.15)"
          strokeDasharray="3 3"
        />

        {/* Audio shaded volume envelope OR Video Velocity Speed Graph */}
        {isAudio ? (
          <path
            d={audioAreaPathD}
            fill="rgba(52, 211, 153, 0.16)"
            stroke="none"
          />
        ) : (
          <path
            d={speedAreaPathD}
            fill={viewMode === 'speed' ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.1)'}
            stroke={viewMode === 'speed' ? '#38bdf8' : 'rgba(56, 189, 248, 0.35)'}
            strokeWidth={viewMode === 'speed' ? 2 : 1}
          />
        )}

        {/* Value Easing Curve */}
        <path
          d={valuePathD}
          fill="none"
          stroke={
            isAudio
              ? '#fde047'
              : viewMode === 'value'
                ? '#f59e0b'
                : 'rgba(245, 158, 11, 0.45)'
          }
          strokeWidth={isAudio || viewMode === 'value' ? 2.4 : 1.3}
          strokeLinecap="round"
        />

        {/* Draggable Bezier Tangent Handles */}
        {easing === 'cubic-bezier' && (
          <>
            <line
              x1={toSvgX(0)}
              y1={toSvgY(yStartVis)}
              x2={toSvgX(x1)}
              y2={toSvgY(visY1)}
              stroke="rgba(245, 158, 11, 0.72)"
              strokeWidth={1.2}
            />
            <line
              x1={toSvgX(1)}
              y1={toSvgY(yEndVis)}
              x2={toSvgX(x2)}
              y2={toSvgY(visY2)}
              stroke="rgba(56, 189, 248, 0.72)"
              strokeWidth={1.2}
            />
            <circle
              cx={toSvgX(x1)}
              cy={toSvgY(visY1)}
              r={6}
              fill="#f59e0b"
              stroke="#141417"
              strokeWidth={2}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                svgRef.current?.setPointerCapture(e.pointerId);
                setDraggingHandle('p1');
              }}
            />
            <circle
              cx={toSvgX(x2)}
              cy={toSvgY(visY2)}
              r={6}
              fill="#38bdf8"
              stroke="#141417"
              strokeWidth={2}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                svgRef.current?.setPointerCapture(e.pointerId);
                setDraggingHandle('p2');
              }}
            />
          </>
        )}

        {/* Fixed endpoints */}
        <circle cx={toSvgX(0)} cy={toSvgY(yStartVis)} r={3.5} fill="#e4e4e7" />
        <circle cx={toSvgX(1)} cy={toSvgY(yEndVis)} r={3.5} fill="#e4e4e7" />

        {/* Audio endpoint value annotations */}
        {isAudio && fromValueLabel && (
          <text
            x={PAD_X + 2}
            y={isFalling ? PAD_Y - 7 : SVG_H - 7}
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            {fromValueLabel}
          </text>
        )}
        {isAudio && toValueLabel && (
          <text
            x={PAD_X + PLOT_W - 2}
            y={isFalling ? SVG_H - 7 : PAD_Y - 7}
            textAnchor="end"
            fill="#a1a1aa"
            fontSize={9}
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            {toValueLabel}
          </text>
        )}
      </svg>

      {easing === 'cubic-bezier' && (
        <div className="easing-coords-readout">
          cubic-bezier({x1.toFixed(2)}, {y1.toFixed(2)}, {x2.toFixed(2)}, {y2.toFixed(2)})
        </div>
      )}

      <div className="easing-preset-grid">
        {presets.map((preset) => {
          const isMatch =
            preset.easing === easing &&
            (preset.easing !== 'cubic-bezier' ||
              (preset.bezier &&
                Math.abs(preset.bezier[0] - x1) < 0.03 &&
                Math.abs(preset.bezier[1] - y1) < 0.03 &&
                Math.abs(preset.bezier[2] - x2) < 0.03 &&
                Math.abs(preset.bezier[3] - y2) < 0.03));
          return (
            <button
              key={preset.id}
              type="button"
              className={`mini-chip ${isMatch ? 'active' : ''}`}
              onClick={() => onChange(preset.easing, preset.bezier)}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
