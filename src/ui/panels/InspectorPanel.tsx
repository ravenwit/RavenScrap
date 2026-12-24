import React from 'react';
import { Dices, RotateCcw } from 'lucide-react';
import type { BlendMode, ColorAdjustments } from '@core/document/types';
import {
  backgroundRegistry,
  edgeStyleRegistry,
  filterPresetRegistry,
  toolRegistry,
} from '@core/registries/registry';
import { SchemaParamControls } from '@ui/components/SchemaParamControls';
import { useEditorStore } from '@ui/store/useEditorStore';

const BLEND_MODES: { label: string; value: BlendMode }[] = [
  { label: 'Normal', value: 'source-over' },
  { label: 'Multiply', value: 'multiply' },
  { label: 'Screen', value: 'screen' },
  { label: 'Overlay', value: 'overlay' },
  { label: 'Darken', value: 'darken' },
  { label: 'Lighten', value: 'lighten' },
  { label: 'Soft Light', value: 'soft-light' },
  { label: 'Hard Light', value: 'hard-light' },
  { label: 'Color Burn', value: 'color-burn' },
  { label: 'Color Dodge', value: 'color-dodge' },
  { label: 'Difference', value: 'difference' },
  { label: 'Luminosity', value: 'luminosity' },
];

const CANVAS_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '4:3 Artboard (1920×1440)', w: 1920, h: 1440 },
  { label: 'Square 1:1 (2048×2048)', w: 2048, h: 2048 },
  { label: 'Portrait 4:5 (1600×2000)', w: 1600, h: 2000 },
  { label: 'Story / Poster 9:16 (1440×2560)', w: 1440, h: 2560 },
  { label: 'Widescreen 16:9 (2560×1440)', w: 2560, h: 1440 },
];

export const InspectorPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.document);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);

  const setToolParam = useEditorStore((s) => s.setToolParam);
  const setLayerEdgeStyle = useEditorStore((s) => s.setLayerEdgeStyle);
  const setLayerEdgeParam = useEditorStore((s) => s.setLayerEdgeParam);
  const rerollLayerEdgeSeed = useEditorStore((s) => s.rerollLayerEdgeSeed);
  const setLayerOpacity = useEditorStore((s) => s.setLayerOpacity);
  const setLayerBlendMode = useEditorStore((s) => s.setLayerBlendMode);
  const setLayerPaperGrain = useEditorStore((s) => s.setLayerPaperGrain);
  const setLayerShadow = useEditorStore((s) => s.setLayerShadow);
  const setLayerColor = useEditorStore((s) => s.setLayerColor);
  const renameLayer = useEditorStore((s) => s.renameLayer);

  const setCanvasDimensions = useEditorStore((s) => s.setCanvasDimensions);
  const setCanvasBackgroundPlugin = useEditorStore((s) => s.setCanvasBackgroundPlugin);
  const setCanvasBackgroundParam = useEditorStore((s) => s.setCanvasBackgroundParam);

  const activeTool = toolRegistry.get(activeToolId);
  const selectedLayer =
    selectedLayerIds.length > 0
      ? doc.layers.find((l) => l.id === selectedLayerIds[selectedLayerIds.length - 1])
      : undefined;

  const edgeStyles = edgeStyleRegistry.list();
  const activeEdgePlugin = selectedLayer
    ? edgeStyleRegistry.getOrFirst(selectedLayer.edgeStyle.styleId)
    : undefined;

  const backgrounds = backgroundRegistry.list();
  const activeBgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
  const filterPresets = filterPresetRegistry.list();

  return (
    <div className="inspector-scroll">
      {/* 1. Active Tool Settings */}
      {activeTool && (
        <div className="panel-section">
          <div className="section-header">
            <span>Tool · {activeTool.name}</span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: activeTool.paramsSchema.length ? 10 : 0, lineHeight: 1.4 }}>
            {activeTool.description}
          </div>
          <SchemaParamControls
            schema={activeTool.paramsSchema}
            values={toolParamsById[activeTool.id] ?? {}}
            coalescePrefix={`tool:${activeTool.id}`}
            onChange={(key, val) => setToolParam(activeTool.id, key, val)}
          />
        </div>
      )}

      {/* 2. Selected Fragment Controls */}
      {selectedLayer ? (
        <>
          {/* Piece Name & Craft Edge Style */}
          <div className="panel-section">
            <div className="section-header">
              <span>Craft Edge Style</span>
              <button
                className="btn btn-sm"
                title="Generate a new random paper-tear variation"
                onClick={() => rerollLayerEdgeSeed(selectedLayer.id)}
              >
                <Dices size={13} />
                <span>Re-roll</span>
              </button>
            </div>

            <div className="control-row" style={{ marginBottom: 10 }}>
              <input
                className="studio-input"
                value={selectedLayer.name}
                aria-label="Piece Name"
                onChange={(e) => renameLayer(selectedLayer.id, e.target.value)}
              />
            </div>

            <div className="edge-style-grid">
              {edgeStyles.map((style) => (
                <button
                  key={style.id}
                  className={`edge-chip ${
                    selectedLayer.edgeStyle.styleId === style.id ? 'active' : ''
                  }`}
                  title={style.description}
                  onClick={() => setLayerEdgeStyle(selectedLayer.id, style.id)}
                >
                  {style.name}
                </button>
              ))}
            </div>

            {activeEdgePlugin && (
              <SchemaParamControls
                schema={activeEdgePlugin.paramsSchema}
                values={selectedLayer.edgeStyle.params}
                coalescePrefix={`edge:${selectedLayer.id}`}
                onChange={(key, val, cKey) =>
                  setLayerEdgeParam(selectedLayer.id, key, val, cKey)
                }
              />
            )}
          </div>

          {/* Blending, Paper Grain & Drop Shadow */}
          <div className="panel-section">
            <div className="section-header">
              <span>Paper Depth & Blend</span>
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Blend Mode</span>
              </div>
              <select
                value={selectedLayer.appearance.blendMode}
                onChange={(e) =>
                  setLayerBlendMode(selectedLayer.id, e.target.value as BlendMode)
                }
              >
                {BLEND_MODES.map((bm) => (
                  <option key={bm.value} value={bm.value}>
                    {bm.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Opacity</span>
                <span className="control-val">
                  {Math.round(selectedLayer.appearance.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.01}
                value={selectedLayer.appearance.opacity}
                onChange={(e) =>
                  setLayerOpacity(
                    selectedLayer.id,
                    Number(e.target.value),
                    `opacity:${selectedLayer.id}`
                  )
                }
              />
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Paper Surface Grain</span>
                <span className="control-val">
                  {Math.round(selectedLayer.appearance.paperGrain * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.8}
                step={0.02}
                value={selectedLayer.appearance.paperGrain}
                onChange={(e) =>
                  setLayerPaperGrain(
                    selectedLayer.id,
                    Number(e.target.value),
                    `grain:${selectedLayer.id}`
                  )
                }
              />
            </div>

            <div className="control-row">
              <label className="inline-toggle">
                <span className="control-label-line">Elevation Drop Shadow</span>
                <input
                  type="checkbox"
                  checked={selectedLayer.appearance.shadow.enabled}
                  onChange={(e) =>
                    setLayerShadow(selectedLayer.id, { enabled: e.target.checked })
                  }
                />
              </label>
            </div>

            {selectedLayer.appearance.shadow.enabled && (
              <>
                <div className="control-row">
                  <div className="control-label-line">
                    <span>Shadow Softness</span>
                    <span className="control-val">
                      {selectedLayer.appearance.shadow.blur}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={48}
                    step={1}
                    value={selectedLayer.appearance.shadow.blur}
                    onChange={(e) =>
                      setLayerShadow(
                        selectedLayer.id,
                        { blur: Number(e.target.value) },
                        `shBlur:${selectedLayer.id}`
                      )
                    }
                  />
                </div>
                <div className="control-row">
                  <div className="control-label-line">
                    <span>Paper Lift Distance</span>
                    <span className="control-val">
                      {selectedLayer.appearance.shadow.offsetY}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    value={selectedLayer.appearance.shadow.offsetY}
                    onChange={(e) => {
                      const d = Number(e.target.value);
                      setLayerShadow(
                        selectedLayer.id,
                        { offsetY: d, offsetX: Math.round(d * 0.5) },
                        `shLift:${selectedLayer.id}`
                      );
                    }}
                  />
                </div>
              </>
            )}
          </div>

          {/* Color & Tone Adjustments */}
          <div className="panel-section">
            <div className="section-header">
              <span>Color & Tone</span>
              <button
                className="btn btn-sm"
                title="Reset color adjustments"
                onClick={() =>
                  setLayerColor(selectedLayer.id, {
                    brightness: 0,
                    contrast: 0,
                    saturation: 0,
                    preset: 'none',
                  })
                }
              >
                <RotateCcw size={12} />
                <span>Reset</span>
              </button>
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Film Preset</span>
              </div>
              <select
                value={selectedLayer.appearance.color.preset}
                onChange={(e) =>
                  setLayerColor(selectedLayer.id, {
                    preset: e.target.value as ColorAdjustments['preset'],
                  })
                }
              >
                {filterPresets.map((fp) => (
                  <option key={fp.id} value={fp.id}>
                    {fp.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Brightness</span>
                <span className="control-val">
                  {selectedLayer.appearance.color.brightness}
                </span>
              </div>
              <input
                type="range"
                min={-75}
                max={75}
                step={1}
                value={selectedLayer.appearance.color.brightness}
                onChange={(e) =>
                  setLayerColor(
                    selectedLayer.id,
                    { brightness: Number(e.target.value) },
                    `colB:${selectedLayer.id}`
                  )
                }
              />
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Contrast</span>
                <span className="control-val">
                  {selectedLayer.appearance.color.contrast}
                </span>
              </div>
              <input
                type="range"
                min={-75}
                max={75}
                step={1}
                value={selectedLayer.appearance.color.contrast}
                onChange={(e) =>
                  setLayerColor(
                    selectedLayer.id,
                    { contrast: Number(e.target.value) },
                    `colC:${selectedLayer.id}`
                  )
                }
              />
            </div>

            <div className="control-row">
              <div className="control-label-line">
                <span>Saturation</span>
                <span className="control-val">
                  {selectedLayer.appearance.color.saturation}
                </span>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={selectedLayer.appearance.color.saturation}
                onChange={(e) =>
                  setLayerColor(
                    selectedLayer.id,
                    { saturation: Number(e.target.value) },
                    `colS:${selectedLayer.id}`
                  )
                }
              />
            </div>
          </div>
        </>
      ) : (
        /* 3. Canvas Artboard & Background Settings (shown when no piece is selected) */
        <div className="panel-section">
          <div className="section-header">
            <span>Canvas & Backdrop</span>
          </div>

          <div className="control-row">
            <div className="control-label-line">
              <span>Aspect & Size Preset</span>
              <span className="control-val">
                {doc.canvas.width}×{doc.canvas.height}
              </span>
            </div>
            <select
              value={`${doc.canvas.width}x${doc.canvas.height}`}
              onChange={(e) => {
                const [w, h] = e.target.value.split('x').map(Number);
                if (w && h) setCanvasDimensions(w, h);
              }}
            >
              {CANVAS_PRESETS.map((p) => (
                <option key={`${p.w}x${p.h}`} value={`${p.w}x${p.h}`}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="control-row">
            <div className="control-label-line">
              <span>Surface Material</span>
            </div>
            <select
              value={doc.canvas.background.pluginId}
              onChange={(e) => setCanvasBackgroundPlugin(e.target.value)}
            >
              {backgrounds.map((bg) => (
                <option key={bg.id} value={bg.id}>
                  {bg.name}
                </option>
              ))}
            </select>
          </div>

          <SchemaParamControls
            schema={activeBgPlugin.paramsSchema}
            values={doc.canvas.background.params}
            coalescePrefix="canvasBg"
            onChange={(key, val, cKey) =>
              setCanvasBackgroundParam(key, val, cKey)
            }
          />
        </div>
      )}
    </div>
  );
};
