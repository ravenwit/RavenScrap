import React from 'react';
import type { ParamField } from '@core/registries/registry';
import { StudioSlider } from './StudioSlider';

interface SchemaParamControlsProps {
  schema: ParamField[];
  values: Record<string, unknown>;
  coalescePrefix?: string;
  onChange: (key: string, value: unknown, coalesceKey?: string) => void;
}

export const SchemaParamControls: React.FC<SchemaParamControlsProps> = ({
  schema,
  values,
  coalescePrefix = 'param',
  onChange,
}) => {
  if (schema.length === 0) return null;

  return (
    <div className="schema-controls-stack">
      {schema.map((field) => {
        const current = values[field.key] ?? field.defaultValue;

        if (field.type === 'number') {
          const numVal = Number(current);
          const defNum = Number(field.defaultValue);
          return (
            <StudioSlider
              key={field.key}
              label={field.label}
              value={numVal}
              min={field.min ?? 0}
              max={field.max ?? 100}
              step={field.step ?? 1}
              defaultValue={defNum}
              unit={field.unit ?? ''}
              onChange={(v) =>
                onChange(field.key, v, `${coalescePrefix}:${field.key}`)
              }
              onReset={() => onChange(field.key, defNum)}
            />
          );
        }

        if (field.type === 'color') {
          return (
            <div className="figma-field-row" key={field.key}>
              <span className="figma-field-label">{field.label}</span>
              <label className="figma-color-pill">
                <input
                  className="color-swatch-input"
                  type="color"
                  value={String(current)}
                  onChange={(e) =>
                    onChange(
                      field.key,
                      e.target.value,
                      `${coalescePrefix}:${field.key}`
                    )
                  }
                />
                <span className="figma-color-hex">
                  {String(current).toUpperCase()}
                </span>
              </label>
            </div>
          );
        }

        if (field.type === 'boolean') {
          const checked = Boolean(current);
          return (
            <div className="figma-field-row" key={field.key}>
              <span className="figma-field-label">{field.label}</span>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                className={`figma-switch ${checked ? 'on' : ''}`}
                onClick={() => onChange(field.key, !checked)}
              >
                <span className="figma-switch-thumb" />
              </button>
            </div>
          );
        }

        if (field.type === 'select') {
          return (
            <div className="figma-select-group" key={field.key}>
              <span className="figma-field-label">{field.label}</span>
              <select
                className="figma-select"
                value={String(current)}
                onChange={(e) => onChange(field.key, e.target.value)}
              >
                {(field.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
};
