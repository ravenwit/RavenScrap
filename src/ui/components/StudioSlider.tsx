import React from 'react';

interface StudioSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  formatValue?: (val: number) => string;
  trackGradient?: string;
  onChange: (nextVal: number) => void;
  onReset?: () => void;
}

export const StudioSlider: React.FC<StudioSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  unit = '',
  formatValue,
  trackGradient,
  onChange,
  onReset,
}) => {
  const span = Math.max(1e-6, max - min);
  const clamped = Math.min(max, Math.max(min, value));
  const pct = ((clamped - min) / span) * 100;
  const isBipolar = min < 0 && max > 0 && Math.abs(min + max) < 1e-3;

  let fillLeft = 0;
  let fillWidth = pct;
  if (isBipolar) {
    const zeroPct = ((0 - min) / span) * 100;
    fillLeft = Math.min(zeroPct, pct);
    fillWidth = Math.abs(pct - zeroPct);
  }

  const isChanged = Math.abs(value - defaultValue) >= (step < 1 ? step * 0.4 : 0.5);

  const handleReset = () => {
    if (onReset) onReset();
    else onChange(defaultValue);
  };

  const formatted = formatValue
    ? formatValue(value)
    : `${isBipolar && value > 0 ? '+' : ''}${
        Number.isInteger(step) ? Math.round(value) : value.toFixed(2)
      }${unit}`;

  return (
    <div className="figma-slider-row">
      <div
        className="figma-slider-header"
        onDoubleClick={handleReset}
        title="Double-click to reset"
      >
        <span className={`figma-slider-label ${isChanged ? 'changed' : ''}`}>
          {label}
        </span>
        <button
          type="button"
          className={`figma-slider-val ${isChanged ? 'changed' : ''}`}
          onClick={isChanged ? handleReset : undefined}
          title={isChanged ? `Click to reset (${defaultValue}${unit})` : undefined}
        >
          {formatted}
        </button>
      </div>

      <div className="figma-slider-track-wrap">
        <div
          className="figma-slider-track-bg"
          style={trackGradient ? { background: trackGradient } : undefined}
        >
          {isBipolar && <span className="figma-slider-zero-tick" />}
          {!trackGradient && (
            <div
              className="figma-slider-fill"
              style={{
                left: `${fillLeft}%`,
                width: `${fillWidth}%`,
              }}
            />
          )}
        </div>
        <input
          className="figma-range-input"
          type="range"
          min={min}
          max={max}
          step={step}
          value={clamped}
          onChange={(e) => onChange(Number(e.target.value))}
          onDoubleClick={handleReset}
        />
      </div>
    </div>
  );
};
