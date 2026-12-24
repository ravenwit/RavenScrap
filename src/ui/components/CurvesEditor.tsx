import React, { useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Point2D, ToneCurveSettings } from '@core/document/types';
import {
  applyParametricOffsets,
  createMonotoneSplineEvaluator,
  CURVE_PRESETS,
  isIdentityPointCurve,
  sanitizeCurvePoints,
  type ImageHistogram,
} from '@core/imaging/curves';

type ChannelKey = 'master' | 'r' | 'g' | 'b';

interface CurvesEditorProps {
  curves: ToneCurveSettings;
  histogram: ImageHistogram | null;
  coalescePrefix: string;
  onChange: (next: ToneCurveSettings, coalesceKey?: string) => void;
}

const CHANNEL_META: { id: ChannelKey; label: string; color: string }[] = [
  { id: 'master', label: 'RGB', color: '#f4f3ef' },
  { id: 'r', label: 'R', color: '#f87171' },
  { id: 'g', label: 'G', color: '#4ade80' },
  { id: 'b', label: 'B', color: '#60a5fa' },
];

export const CurvesEditor: React.FC<CurvesEditorProps> = ({
  curves,
  histogram,
  coalescePrefix,
  onChange,
}) => {
  const [channel, setChannel] = useState<ChannelKey>('master');
  const [showParametric, setShowParametric] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const sessionRef = useRef<string>('');

  const W = 244;
  const H = 184;

  const activePoints = useMemo(
    () => sanitizeCurvePoints(curves[channel]),
    [curves, channel]
  );

  const buildSvgPolyline = (ch: ChannelKey): string => {
    const ev = createMonotoneSplineEvaluator(curves[ch]);
    const steps = 64;
    const coords: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      let y = ev(x);
      if (ch === 'master') {
        y = applyParametricOffsets(y, curves);
      }
      const sx = (x * W).toFixed(1);
      const sy = ((1 - y) * H).toFixed(1);
      coords.push(`${sx},${sy}`);
    }
    return coords.join(' ');
  };

  const histogramPath = useMemo(() => {
    if (!histogram) return '';
    const bins =
      channel === 'r'
        ? histogram.r
        : channel === 'g'
          ? histogram.g
          : channel === 'b'
            ? histogram.b
            : histogram.luma;
    const pts: string[] = [`0,${H}`];
    for (let i = 0; i < 256; i += 2) {
      const x = ((i / 255) * W).toFixed(1);
      const y = (H - bins[i] * (H * 0.82)).toFixed(1);
      pts.push(`${x},${y}`);
    }
    pts.push(`${W},${H}`);
    return pts.join(' ');
  }, [histogram, channel]);

  const eventToNormPoint = (e: React.PointerEvent): Point2D => {
    const rect = svgRef.current!.getBoundingClientRect();
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
    return [nx, ny];
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!svgRef.current) return;
    svgRef.current.setPointerCapture(e.pointerId);
    sessionRef.current = `${coalescePrefix}:curve:${channel}:${Date.now()}`;
    const [nx, ny] = eventToNormPoint(e);

    // Hit-test existing control points within 12px
    let hitIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < activePoints.length; i++) {
      const dx = (activePoints[i][0] - nx) * W;
      const dy = (activePoints[i][1] - ny) * H;
      const d = Math.hypot(dx, dy);
      if (d <= 13 && d < bestDist) {
        bestDist = d;
        hitIdx = i;
      }
    }

    if (hitIdx !== -1) {
      setDraggingIdx(hitIdx);
      return;
    }

    // Insert new control point (cap at 14 points for clean splines)
    if (activePoints.length >= 14) return;
    const nextPts = sanitizeCurvePoints([...activePoints, [nx, ny]]);
    let insertedIdx = nextPts.findIndex(
      (p) => Math.abs(p[0] - nx) < 1e-3 && Math.abs(p[1] - ny) < 1e-3
    );
    if (insertedIdx === -1) insertedIdx = 0;

    setDraggingIdx(insertedIdx);
    onChange({ ...curves, [channel]: nextPts }, sessionRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (draggingIdx === null || !svgRef.current) return;
    const [nx, ny] = eventToNormPoint(e);
    const pts = activePoints.slice();
    if (draggingIdx < 0 || draggingIdx >= pts.length) return;

    // Constrain X between neighboring points so index never flips mid-drag!
    const minX = draggingIdx === 0 ? 0 : pts[draggingIdx - 1][0] + 0.015;
    const maxX =
      draggingIdx === pts.length - 1 ? 1 : pts[draggingIdx + 1][0] - 0.015;
    const clampedX = Math.min(maxX, Math.max(minX, nx));
    pts[draggingIdx] = [clampedX, ny];

    onChange({ ...curves, [channel]: pts }, sessionRef.current);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (svgRef.current?.hasPointerCapture(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    setDraggingIdx(null);
  };

  const handlePointDoubleClick = (idx: number) => {
    // Keep at least 2 endpoints
    if (activePoints.length <= 2 || idx === 0 || idx === activePoints.length - 1) {
      return;
    }
    const nextPts = activePoints.filter((_, i) => i !== idx);
    onChange({ ...curves, [channel]: nextPts });
  };

  const resetCurrentChannel = () => {
    if (channel === 'master') {
      onChange({
        ...curves,
        master: [
          [0, 0],
          [1, 1],
        ],
        parametricHighlights: 0,
        parametricLights: 0,
        parametricDarks: 0,
        parametricShadows: 0,
      });
    } else {
      onChange({
        ...curves,
        [channel]: [
          [0, 0],
          [1, 1],
        ],
      });
    }
  };

  const activeMeta = CHANNEL_META.find((c) => c.id === channel)!;

  return (
    <div className="curves-widget">
      {/* Channel Selector Pills + Reset */}
      <div className="curve-channel-bar">
        <div style={{ display: 'flex', gap: 4 }}>
          {CHANNEL_META.map((ch) => {
            const modified =
              !isIdentityPointCurve(curves[ch.id]) ||
              (ch.id === 'master' &&
                (Math.abs(curves.parametricHighlights) >= 0.5 ||
                  Math.abs(curves.parametricLights) >= 0.5 ||
                  Math.abs(curves.parametricDarks) >= 0.5 ||
                  Math.abs(curves.parametricShadows) >= 0.5));
            return (
              <button
                key={ch.id}
                type="button"
                className={`curve-ch-pill ${channel === ch.id ? 'active' : ''}`}
                style={{
                  borderColor: channel === ch.id ? ch.color : undefined,
                  color: channel === ch.id ? ch.color : undefined,
                }}
                onClick={() => setChannel(ch.id)}
              >
                <span>{ch.label}</span>
                {modified && (
                  <span
                    className="mod-dot"
                    style={{ background: ch.color }}
                  />
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="icon-toggle"
          title={`Reset ${activeMeta.label} Curve`}
          onClick={resetCurrentChannel}
        >
          <RotateCcw size={12} />
        </button>
      </div>

      {/* Interactive Spline & Histogram Box */}
      <div className="curve-graph-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="curve-svg"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          {/* Quarter-tone Lightroom grid */}
          {[0.25, 0.5, 0.75].map((g) => (
            <React.Fragment key={g}>
              <line
                x1={g * W}
                y1={0}
                x2={g * W}
                y2={H}
                stroke="rgba(255,255,255,0.07)"
                strokeWidth="1"
              />
              <line
                x1={0}
                y1={g * H}
                x2={W}
                y2={g * H}
                stroke="rgba(255,255,255,0.07)"
                strokeWidth="1"
              />
            </React.Fragment>
          ))}

          {/* Diagonal baseline */}
          <line
            x1={0}
            y1={H}
            x2={W}
            y2={0}
            stroke="rgba(255,255,255,0.16)"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          {/* Live Histogram Backdrop */}
          {histogramPath && (
            <polygon
              points={histogramPath}
              fill={
                channel === 'master'
                  ? 'rgba(255, 255, 255, 0.11)'
                  : `${activeMeta.color}22`
              }
            />
          )}

          {/* Ghost inactive channel curves */}
          {CHANNEL_META.filter(
            (c) => c.id !== channel && !isIdentityPointCurve(curves[c.id])
          ).map((c) => (
            <polyline
              key={c.id}
              fill="none"
              stroke={c.color}
              strokeOpacity={0.35}
              strokeWidth="1.3"
              points={buildSvgPolyline(c.id)}
            />
          ))}

          {/* Active spline curve */}
          <polyline
            fill="none"
            stroke={activeMeta.color}
            strokeWidth="2.2"
            points={buildSvgPolyline(channel)}
          />

          {/* Draggable Control Nodes */}
          {activePoints.map(([px, py], idx) => (
            <circle
              key={idx}
              cx={px * W}
              cy={(1 - py) * H}
              r={draggingIdx === idx ? 5.8 : 4.5}
              fill={draggingIdx === idx ? activeMeta.color : '#18181c'}
              stroke={activeMeta.color}
              strokeWidth="2"
              style={{ cursor: 'grab' }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                handlePointDoubleClick(idx);
              }}
            />
          ))}
        </svg>
        <div className="curve-hint">
          Click to add point · Drag to bend · Double-click point to remove
        </div>
      </div>

      {/* Quick Curve Presets + Parametric Toggle */}
      <div className="curve-preset-row">
        {(
          Object.keys(CURVE_PRESETS) as Array<keyof typeof CURVE_PRESETS>
        ).map((key) => (
          <button
            key={key}
            type="button"
            className="mini-chip"
            onClick={() =>
              onChange({
                ...curves,
                [channel]: CURVE_PRESETS[key].points.map((p) => [p[0], p[1]]),
              })
            }
          >
            {key === 's-contrast'
              ? 'S-Curve'
              : key === 'matte-fade'
                ? 'Matte'
                : key === 'bright-pop'
                  ? 'Airy'
                  : CURVE_PRESETS[key].label.split(' ')[0]}
          </button>
        ))}
        <button
          type="button"
          className={`mini-chip ${showParametric ? 'active' : ''}`}
          onClick={() => setShowParametric((v) => !v)}
        >
          Regions {showParametric ? '▴' : '▾'}
        </button>
      </div>

      {/* Lightroom Parametric Region Sliders */}
      {showParametric && (
        <div style={{ marginTop: 8 }}>
          {(
            [
              ['parametricHighlights', 'Highlights'],
              ['parametricLights', 'Lights'],
              ['parametricDarks', 'Darks'],
              ['parametricShadows', 'Shadows'],
            ] as const
          ).map(([field, label]) => (
            <div className="control-row compact" key={field}>
              <div
                className="control-label-line"
                onDoubleClick={() => onChange({ ...curves, [field]: 0 })}
                title="Double-click to reset to 0"
              >
                <span>{label}</span>
                <span className="control-val">{curves[field]}</span>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={curves[field]}
                onChange={(e) =>
                  onChange(
                    { ...curves, [field]: Number(e.target.value) },
                    `${coalescePrefix}:${field}`
                  )
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
