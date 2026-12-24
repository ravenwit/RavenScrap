import React, { useRef, useState } from 'react';
import type {
  ColorGradingSettings,
  ColorWheelZone,
  HslBandId,
  HslMixerSettings,
} from '@core/document/types';
import { StudioSlider } from './StudioSlider';

const HSL_BAND_UI: { id: HslBandId; label: string; swatch: string; deg: number }[] = [
  { id: 'red', label: 'Red', swatch: '#ef4444', deg: 0 },
  { id: 'orange', label: 'Orange', swatch: '#f97316', deg: 30 },
  { id: 'yellow', label: 'Yellow', swatch: '#eab308', deg: 54 },
  { id: 'green', label: 'Green', swatch: '#22c55e', deg: 125 },
  { id: 'aqua', label: 'Aqua', swatch: '#06b6d4', deg: 185 },
  { id: 'blue', label: 'Blue', swatch: '#3b82f6', deg: 225 },
  { id: 'purple', label: 'Purple', swatch: '#a855f7', deg: 275 },
  { id: 'magenta', label: 'Magenta', swatch: '#ec4899', deg: 325 },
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

  const hueGrad = `linear-gradient(90deg, hsl(${meta.deg - 36}, 80%, 52%), hsl(${meta.deg}, 85%, 52%), hsl(${meta.deg + 36}, 80%, 52%))`;
  const satGrad = `linear-gradient(90deg, #52525b, ${meta.swatch})`;
  const lumGrad = `linear-gradient(90deg, #18181b, ${meta.swatch}, #f8fafc)`;

  return (
    <div>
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
              <span className="hsl-dot-core" style={{ background: b.swatch }} />
              {isModified && <span className="hsl-dot-ring" />}
            </button>
          );
        })}
      </div>

      <div className="hsl-band-header" style={{ color: meta.swatch }}>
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

      <StudioSlider
        label="Hue Shift"
        value={active.hue}
        min={-100}
        max={100}
        defaultValue={0}
        trackGradient={hueGrad}
        onChange={(v) => updateBandField('hue', v)}
        onReset={() => updateBandField('hue', 0)}
      />
      <StudioSlider
        label="Saturation"
        value={active.saturation}
        min={-100}
        max={100}
        defaultValue={0}
        trackGradient={satGrad}
        onChange={(v) => updateBandField('saturation', v)}
        onReset={() => updateBandField('saturation', 0)}
      />
      <StudioSlider
        label="Luminance"
        value={active.luminance}
        min={-100}
        max={100}
        defaultValue={0}
        trackGradient={lumGrad}
        onChange={(v) => updateBandField('luminance', v)}
        onReset={() => updateBandField('luminance', 0)}
      />
    </div>
  );
};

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
  const size = 78;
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
    onChange({ ...zone, hue: Math.round(deg), saturation: sat }, coalesceKey);
  };

  const rad = (zone.hue * Math.PI) / 180;
  const puckDist = (zone.saturation / 100) * (radius - 5);
  const puckX = radius + Math.cos(rad) * puckDist;
  const puckY = radius + Math.sin(rad) * puckDist;

  return (
    <div
      className={`grade-wheel-col ${isActive ? 'active' : ''}`}
      onClick={onSelect}
    >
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

      <StudioSlider
        label={`${activeZone.charAt(0).toUpperCase() + activeZone.slice(1)} Luminance`}
        value={current.luminance}
        min={-100}
        max={100}
        defaultValue={0}
        onChange={(v) =>
          onChange(
            {
              ...grading,
              [activeZone]: { ...current, luminance: v },
            },
            `${coalescePrefix}:gradeLum:${activeZone}`
          )
        }
        onReset={() =>
          onChange({
            ...grading,
            [activeZone]: { ...current, luminance: 0 },
          })
        }
      />

      <StudioSlider
        label="Zone Blending"
        value={grading.blending}
        min={0}
        max={100}
        defaultValue={50}
        onChange={(v) =>
          onChange(
            { ...grading, blending: v },
            `${coalescePrefix}:gradeBlend`
          )
        }
        onReset={() => onChange({ ...grading, blending: 50 })}
      />

      <StudioSlider
        label="Shadow / Highlight Balance"
        value={grading.balance}
        min={-100}
        max={100}
        defaultValue={0}
        onChange={(v) =>
          onChange(
            { ...grading, balance: v },
            `${coalescePrefix}:gradeBal`
          )
        }
        onReset={() => onChange({ ...grading, balance: 0 })}
      />
    </div>
  );
};
