import React, { useRef, useState } from 'react';
import type {
  ColorGradingSettings,
  ColorWheelZone,
  HslBandId,
  HslMixerSettings,
} from '@core/document/types';

const HSL_BAND_UI: { id: HslBandId; label: string; swatch: string }[] = [
  { id: 'red', label: 'Red', swatch: '#ef4444' },
  { id: 'orange', label: 'Orange', swatch: '#f97316' },
  { id: 'yellow', label: 'Yellow', swatch: '#eab308' },
  { id: 'green', label: 'Green', swatch: '#22c55e' },
  { id: 'aqua', label: 'Aqua', swatch: '#06b6d4' },
  { id: 'blue', label: 'Blue', swatch: '#3b82f6' },
  { id: 'purple', label: 'Purple', swatch: '#a855f7' },
  { id: 'magenta', label: 'Magenta', swatch: '#ec4899' },
];

interface HslMixerWidgetProps {
  hsl: HslMixerSettings;
  coalescePrefix: string;
  onChange: (next: HslMixerSettings, coalesceKey?: string) => void;
}

export const HslMixerWidget: React.FC<HslMixerWidgetProps> = ({
  hsl,
  coalescePrefix,
  onChange,
}) => {
  const [selectedBand, setSelectedBand] = useState<HslBandId>('red');
  const active = hsl[selectedBand];
  const meta = HSL_BAND_UI.find((b) => b.id === selectedBand)!;

  const updateBandField = (
    field: 'hue' | 'saturation' | 'luminance',
    val: number
  ) => {
    onChange(
      {
        ...hsl,
        [selectedBand]: {
          ...hsl[selectedBand],
          [field]: val,
        },
      },
      `${coalescePrefix}:hsl:${selectedBand}:${field}`
    );
  };

  return (
    <div>
      {/* 8 Color Swatch Dots */}
      <div className="hsl-dot-row">
        {HSL_BAND_UI.map((b) => {
          const bandVal = hsl[b.id];
          const isModified =
            Math.abs(bandVal.hue) >= 0.5 ||
            Math.abs(bandVal.saturation) >= 0.5 ||
            Math.abs(bandVal.luminance) >= 0.5;
          const isSelected = b.id === selectedBand;
          return (
            <button
              key={b.id}
              type="button"
              className={`hsl-dot-btn ${isSelected ? 'selected' : ''}`}
              title={`${b.label} Band`}
              onClick={() => setSelectedBand(b.id)}
            >
              <span
                className="hsl-dot-core"
                style={{ background: b.swatch }}
              />
              {isModified && <span className="hsl-dot-ring" />}
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 11.5,
          marginBottom: 6,
          color: meta.swatch,
          fontWeight: 600,
        }}
      >
        <span>{meta.label} Channel</span>
        <button
          type="button"
          className="mini-text-btn"
          onClick={() =>
            onChange({
              ...hsl,
              [selectedBand]: { hue: 0, saturation: 0, luminance: 0 },
            })
          }
        >
          Reset {meta.label}
        </button>
      </div>

      {(
        [
          ['hue', 'Hue Shift'],
          ['saturation', 'Saturation'],
          ['luminance', 'Luminance'],
        ] as const
      ).map(([field, label]) => (
        <div className="control-row compact" key={field}>
          <div
            className="control-label-line"
            onDoubleClick={() => updateBandField(field, 0)}
            title="Double-click to reset to 0"
          >
            <span>{label}</span>
            <span className="control-val">
              {active[field] > 0 ? `+${active[field]}` : active[field]}
            </span>
          </div>
          <input
            type="range"
            min={-100}
            max={100}
            step={1}
            value={active[field]}
            onChange={(e) => updateBandField(field, Number(e.target.value))}
          />
        </div>
      ))}
    </div>
  );
};

// --- 3-Way Color Grading Wheels (Shadows / Midtones / Highlights) ---

interface MiniColorWheelProps {
  label: string;
  zone: ColorWheelZone;
  isActive: boolean;
  onSelect: () => void;
  onChange: (next: ColorWheelZone, coalesceKey?: string) => void;
  coalesceKey: string;
}

const MiniColorWheel: React.FC<MiniColorWheelProps> = ({
  label,
  zone,
  isActive,
  onSelect,
  onChange,
  coalesceKey,
}) => {
  const wheelRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const size = 76;
  const radius = size * 0.5;

  const updateFromPointer = (e: React.PointerEvent) => {
    if (!wheelRef.current) return;
    const rect = wheelRef.current.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width * 0.5);
    const dy = e.clientY - (rect.top + rect.height * 0.5);
    const maxR = rect.width * 0.5 - 4;
    const dist = Math.hypot(dx, dy);
    const sat = Math.min(100, Math.round((dist / Math.max(1, maxR)) * 100));
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    onChange(
      { ...zone, hue: Math.round(deg), saturation: sat },
      coalesceKey
    );
  };

  const rad = (zone.hue * Math.PI) / 180;
  const puckDist = (zone.saturation / 100) * (radius - 5);
  const puckX = radius + Math.cos(rad) * puckDist;
  const puckY = radius + Math.sin(rad) * puckDist;

  return (
    <div className={`grade-wheel-col ${isActive ? 'active' : ''}`} onClick={onSelect}>
      <div className="grade-wheel-title">{label}</div>
      <div
        ref={wheelRef}
        className="grade-wheel-disc"
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          e.stopPropagation();
          onSelect();
          wheelRef.current?.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          updateFromPointer(e);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) updateFromPointer(e);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          if (wheelRef.current?.hasPointerCapture(e.pointerId)) {
            wheelRef.current.releasePointerCapture(e.pointerId);
          }
        }}
        onDoubleClick={() =>
          onChange({ ...zone, saturation: 0, luminance: 0 })
        }
        title="Drag to tint hue/saturation · Double-click wheel to reset"
      >
        <span
          className="grade-wheel-puck"
          style={{
            left: puckX,
            top: puckY,
            background:
              zone.saturation > 2
                ? `hsl(${zone.hue}, 85%, 55%)`
                : '#f4f3ef',
          }}
        />
      </div>
      <span className="grade-wheel-sub">
        {zone.saturation > 0 ? `${zone.hue}° · ${zone.saturation}%` : 'Neutral'}
      </span>
    </div>
  );
};

interface ColorGradingWidgetProps {
  grading: ColorGradingSettings;
  coalescePrefix: string;
  onChange: (next: ColorGradingSettings, coalesceKey?: string) => void;
}

export const ColorGradingWidget: React.FC<ColorGradingWidgetProps> = ({
  grading,
  coalescePrefix,
  onChange,
}) => {
  const [activeZone, setActiveZone] = useState<'shadows' | 'midtones' | 'highlights'>('shadows');
  const current = grading[activeZone];

  return (
    <div>
      {/* 3 Compact Side-by-Side Colorist Wheels */}
      <div className="grade-wheels-row">
        <MiniColorWheel
          label="Shadows"
          zone={grading.shadows}
          isActive={activeZone === 'shadows'}
          onSelect={() => setActiveZone('shadows')}
          coalesceKey={`${coalescePrefix}:grade:shadows`}
          onChange={(z, ck) => onChange({ ...grading, shadows: z }, ck)}
        />
        <MiniColorWheel
          label="Midtones"
          zone={grading.midtones}
          isActive={activeZone === 'midtones'}
          onSelect={() => setActiveZone('midtones')}
          coalesceKey={`${coalescePrefix}:grade:midtones`}
          onChange={(z, ck) => onChange({ ...grading, midtones: z }, ck)}
        />
        <MiniColorWheel
          label="Highlights"
          zone={grading.highlights}
          isActive={activeZone === 'highlights'}
          onSelect={() => setActiveZone('highlights')}
          coalesceKey={`${coalescePrefix}:grade:highlights`}
          onChange={(z, ck) => onChange({ ...grading, highlights: z }, ck)}
        />
      </div>

      {/* Selected Wheel Fine Controls */}
      <div className="control-row compact">
        <div
          className="control-label-line"
          onDoubleClick={() =>
            onChange({
              ...grading,
              [activeZone]: { ...current, luminance: 0 },
            })
          }
        >
          <span style={{ textTransform: 'capitalize' }}>
            {activeZone} Luminance
          </span>
          <span className="control-val">{current.luminance}</span>
        </div>
        <input
          type="range"
          min={-100}
          max={100}
          step={1}
          value={current.luminance}
          onChange={(e) =>
            onChange(
              {
                ...grading,
                [activeZone]: { ...current, luminance: Number(e.target.value) },
              },
              `${coalescePrefix}:gradeLum:${activeZone}`
            )
          }
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div className="control-row compact">
          <div
            className="control-label-line"
            onDoubleClick={() => onChange({ ...grading, blending: 50 })}
          >
            <span>Blending</span>
            <span className="control-val">{grading.blending}</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={grading.blending}
            onChange={(e) =>
              onChange(
                { ...grading, blending: Number(e.target.value) },
                `${coalescePrefix}:gradeBlend`
              )
            }
          />
        </div>

        <div className="control-row compact">
          <div
            className="control-label-line"
            onDoubleClick={() => onChange({ ...grading, balance: 0 })}
          >
            <span>Balance</span>
            <span className="control-val">{grading.balance}</span>
          </div>
          <input
            type="range"
            min={-100}
            max={100}
            step={1}
            value={grading.balance}
            onChange={(e) =>
              onChange(
                { ...grading, balance: Number(e.target.value) },
                `${coalescePrefix}:gradeBal`
              )
            }
          />
        </div>
      </div>
    </div>
  );
};
