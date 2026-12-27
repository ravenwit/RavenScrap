import React, { useMemo, useRef, useState } from 'react';
import type { KeyframeEasing } from '@core/document/types';
import {
  DEFAULT_BEZIER,
  EASING_PRESETS,
  clampBezierTuple,
  sampleSpeedCurve,
  type CubicBezierTuple,
} from '@core/timeline/keyframes';

interface EasingCurveEditorProps {
  easing: KeyframeEasing;
  bezier?: CubicBezierTuple;
  onChange: (easing: KeyframeEasing, bezier?: CubicBezierTuple) => void;
}

const SVG_W = 240;
const SVG_H = 148;
const PAD_X = 22;
const PAD_Y = 26;
const PLOT_W = SVG_W - PAD_X * 2;
const PLOT_H = SVG_H - PAD_Y * 2;

function toSvgX(x: number): number {
  return PAD_X + x * PLOT_W;
}

function toSvgY(y: number): number {
  return PAD_Y + (1 - y) * PLOT_H;
}

function fromSvgPoint(clientX: number, clientY: number, rect: DOMRect): [number, number] {
  const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * SVG_W;
  const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * SVG_H;
  const x = Math.max(0, Math.min(1, (sx - PAD_X) / PLOT_W));
  const y = Math.max(-0.6, Math.min(1.8, 1 - (sy - PAD_Y) / PLOT_H));
  return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
}

export const EasingCurveEditor: React.FC<EasingCurveEditorProps> = ({
  easing,
  bezier,
  onChange,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draggingHandle, setDraggingHandle] = useState<'p1' | 'p2' | null>(null);
  const [viewMode, setViewMode] = useState<'value' | 'speed'>('value');

  const safeBezier = useMemo(
    () => clampBezierTuple(bezier ?? DEFAULT_BEZIER),
    [bezier]
  );
  const [x1, y1, x2, y2] = safeBezier;

  const samples = useMemo(() => sampleSpeedCurve(safeBezier, 36), [safeBezier]);

  const valuePathD = useMemo(() => {
    if (easing === 'hold') {
      return `M ${toSvgX(0)} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(1)}`;
    }
    if (easing === 'linear') {
      return `M ${toSvgX(0)} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(1)}`;
    }
    return `M ${toSvgX(0)} ${toSvgY(0)} C ${toSvgX(x1)} ${toSvgY(y1)}, ${toSvgX(x2)} ${toSvgY(y2)}, ${toSvgX(1)} ${toSvgY(1)}`;
  }, [easing, x1, y1, x2, y2]);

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
    const [nx, ny] = fromSvgPoint(e.clientX, e.clientY, rect);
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

  return (
    <div className="easing-editor-card">
      <div className="easing-editor-top">
        <span className="easing-title">Bezier & Speed Graph</span>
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
      </div>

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
          y1={toSvgY(0)}
          x2={toSvgX(1)}
          y2={toSvgY(1)}
          stroke="rgba(255,255,255,0.14)"
          strokeDasharray="3 3"
        />

        {/* Velocity Speed Graph Underlay / Main Graph */}
        <path
          d={speedAreaPathD}
          fill={viewMode === 'speed' ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.1)'}
          stroke={viewMode === 'speed' ? '#38bdf8' : 'rgba(56, 189, 248, 0.35)'}
          strokeWidth={viewMode === 'speed' ? 2 : 1}
        />

        {/* Value Easing Curve */}
        <path
          d={valuePathD}
          fill="none"
          stroke={viewMode === 'value' ? '#f59e0b' : 'rgba(245, 158, 11, 0.45)'}
          strokeWidth={viewMode === 'value' ? 2.4 : 1.3}
          strokeLinecap="round"
        />

        {/* Draggable Bezier Tangent Handles */}
        {easing === 'cubic-bezier' && (
          <>
            <line
              x1={toSvgX(0)}
              y1={toSvgY(0)}
              x2={toSvgX(x1)}
              y2={toSvgY(y1)}
              stroke="rgba(245, 158, 11, 0.65)"
              strokeWidth={1.2}
            />
            <line
              x1={toSvgX(1)}
              y1={toSvgY(1)}
              x2={toSvgX(x2)}
              y2={toSvgY(y2)}
              stroke="rgba(56, 189, 248, 0.65)"
              strokeWidth={1.2}
            />
            <circle
              cx={toSvgX(x1)}
              cy={toSvgY(y1)}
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
              cy={toSvgY(y2)}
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
        <circle cx={toSvgX(0)} cy={toSvgY(0)} r={3.5} fill="#e4e4e7" />
        <circle cx={toSvgX(1)} cy={toSvgY(1)} r={3.5} fill="#e4e4e7" />
      </svg>

      {easing === 'cubic-bezier' && (
        <div className="easing-coords-readout">
          cubic-bezier({x1.toFixed(2)}, {y1.toFixed(2)}, {x2.toFixed(2)}, {y2.toFixed(2)})
        </div>
      )}

      <div className="easing-preset-grid">
        {EASING_PRESETS.map((preset) => {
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
