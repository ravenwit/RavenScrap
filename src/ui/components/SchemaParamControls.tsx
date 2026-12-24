import React from 'react';
import type { ParamField } from '@core/registries/registry';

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
    <div>
      {schema.map((field) => {
        const current = values[field.key] ?? field.defaultValue;

        if (field.type === 'number') {
          const numVal = Number(current);
          return (
            <div className="control-row" key={field.key}>
              <div className="control-label-line">
                <span>{field.label}</span>
                <span className="control-val">
                  {Number.isInteger(field.step ?? 1) ? numVal : numVal.toFixed(2)}
                  {field.unit ?? ''}
                </span>
              </div>
              <input
                type="range"
                min={field.min ?? 0}
                max={field.max ?? 100}
                step={field.step ?? 1}
                value={numVal}
                onChange={(e) =>
                  onChange(
                    field.key,
                    Number(e.target.value),
                    `${coalescePrefix}:${field.key}`
                  )
                }
              />
            </div>
          );
        }

        if (field.type === 'color') {
          return (
            <div className="control-row" key={field.key}>
              <div className="inline-toggle">
                <span className="control-label-line">{field.label}</span>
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
              </div>
            </div>
          );
        }

        if (field.type === 'boolean') {
          return (
            <div className="control-row" key={field.key}>
              <label className="inline-toggle">
                <span className="control-label-line">{field.label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(current)}
                  onChange={(e) => onChange(field.key, e.target.checked)}
                />
              </label>
            </div>
          );
        }

        if (field.type === 'select') {
          return (
            <div className="control-row" key={field.key}>
              <div className="control-label-line">
                <span>{field.label}</span>
              </div>
              <select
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
