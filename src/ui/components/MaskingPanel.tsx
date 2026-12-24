import React from 'react';
import {
  Contrast,
  Eraser,
  Eye,
  EyeOff,
  Layers,
  Paintbrush,
  Plus,
  Sliders,
  Trash2,
} from 'lucide-react';
import type { FragmentLayer } from '@core/document/types';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import { toolRegistry } from '@core/registries/registry';
import { SchemaParamControls } from './SchemaParamControls';
import { StudioSlider } from './StudioSlider';
import { useEditorStore } from '@ui/store/useEditorStore';

interface MaskingPanelProps {
  layer: FragmentLayer;
}

export const MaskingPanel: React.FC<MaskingPanelProps> = ({ layer }) => {
  const masks = useEditorStore((s) => s.masks);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
  const showMaskOverlay = useEditorStore((s) => s.showMaskOverlay);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  useEditorStore((s) => s.brushRenderTick);

  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setToolParam = useEditorStore((s) => s.setToolParam);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setActiveMaskTarget = useEditorStore((s) => s.setActiveMaskTarget);
  const toggleMaskOverlay = useEditorStore((s) => s.toggleMaskOverlay);

  const ensureLayerTransparencyMask = useEditorStore((s) => s.ensureLayerTransparencyMask);
  const removeLayerTransparencyMask = useEditorStore((s) => s.removeLayerTransparencyMask);
  const updateLayerTransparencyMaskProps = useEditorStore(
    (s) => s.updateLayerTransparencyMaskProps
  );

  const addAdjustmentMask = useEditorStore((s) => s.addAdjustmentMask);
  const removeAdjustmentMask = useEditorStore((s) => s.removeAdjustmentMask);
  const updateAdjustmentMaskProps = useEditorStore((s) => s.updateAdjustmentMaskProps);
  const fillOrClearMask = useEditorStore((s) => s.fillOrClearMask);

  const brushTool = toolRegistry.get('mask-brush');
  const brushParams = toolParamsById['mask-brush'] ?? {};
  const adjMasks = layer.adjustmentMasks ?? [];
  const layerMaskRuntime = layer.layerMask ? masks.get(layer.layerMask.maskId) : undefined;

  return (
    <div className="inspector-block-list">
      {/* 1. Brush Settings & Ruby Overlay */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Mask Brush (B)</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className={`btn btn-sm ${showMaskOverlay ? 'btn-ruby-active' : ''}`}
              title="Show/Hide Ruby Red Mask Overlay (Shortcut: O)"
              onClick={toggleMaskOverlay}
            >
              <Eye size={12} />
              <span>Ruby</span>
            </button>
            {activeToolId !== 'mask-brush' && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setActiveTool('mask-brush')}
              >
                <Paintbrush size={12} />
                <span>Activate</span>
              </button>
            )}
          </div>
        </div>

        <div className="seg-pill-bar" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={`seg-pill ${brushParams.brushMode !== 'erase' ? 'active' : ''}`}
            onClick={() => {
              setActiveTool('mask-brush');
              setToolParam('mask-brush', 'brushMode', 'paint');
            }}
          >
            <Paintbrush size={12} />
            <span>Paint (+)</span>
          </button>
          <button
            type="button"
            className={`seg-pill ${brushParams.brushMode === 'erase' ? 'active' : ''}`}
            onClick={() => {
              setActiveTool('mask-brush');
              setToolParam('mask-brush', 'brushMode', 'erase');
            }}
          >
            <Eraser size={12} />
            <span>Erase (-)</span>
          </button>
        </div>

        {brushTool && (
          <SchemaParamControls
            schema={brushTool.paramsSchema.filter((f) => f.key !== 'brushMode')}
            values={brushParams}
            coalescePrefix="tool:mask-brush"
            onChange={(k, v) => setToolParam('mask-brush', k, v)}
          />
        )}
      </div>

      {/* 2. Photoshop Layer Blend / Transparency Mask */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Layer Cut / Blend Mask</span>
        </div>

        {!layer.layerMask ? (
          <div>
            <p className="figma-helper-text">
              Non-destructively brush away or soften parts of this photo scrap with Chalk, Watercolor, or Soft Airbrush.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: '100%' }}
              onClick={() => ensureLayerTransparencyMask(layer.id)}
            >
              <Layers size={13} />
              <span>Add Layer Blend Mask</span>
            </button>
          </div>
        ) : (
          <div>
            <div
              className={`mask-card ${activeMaskTarget.kind === 'layer-mask' ? 'selected' : ''}`}
              onClick={() => {
                setActiveMaskTarget({ kind: 'layer-mask' });
                setActiveTool('mask-brush');
              }}
            >
              {layerMaskRuntime?.thumbUrl ? (
                <img
                  src={layerMaskRuntime.thumbUrl}
                  alt="Layer Mask"
                  className="mask-thumb"
                />
              ) : (
                <div className="mask-thumb" />
              )}

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Transparency Mask</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  Erase (-) hides · Paint (+) restores
                </div>
              </div>

              <button
                type="button"
                className="icon-toggle"
                title="Invert Layer Mask"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerTransparencyMaskProps(layer.id, {
                    inverted: !layer.layerMask!.inverted,
                  });
                }}
              >
                <Contrast size={13} />
              </button>
              <button
                type="button"
                className="icon-toggle"
                title={layer.layerMask.enabled ? 'Disable Mask' : 'Enable Mask'}
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerTransparencyMaskProps(layer.id, {
                    enabled: !layer.layerMask!.enabled,
                  });
                }}
              >
                {layer.layerMask.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button
                type="button"
                className="icon-toggle"
                title="Delete Layer Mask"
                onClick={(e) => {
                  e.stopPropagation();
                  removeLayerTransparencyMask(layer.id);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>

            {activeMaskTarget.kind === 'layer-mask' && (
              <div style={{ marginTop: 10 }}>
                <StudioSlider
                  label="Mask Feather"
                  value={layer.layerMask.feather}
                  min={0}
                  max={25}
                  step={1}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) =>
                    updateLayerTransparencyMaskProps(
                      layer.id,
                      { feather: v },
                      `lmFeather:${layer.id}`
                    )
                  }
                />
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => fillOrClearMask(layer.layerMask!.maskId, true)}
                  >
                    Reveal All
                  </button>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => fillOrClearMask(layer.layerMask!.maskId, false)}
                  >
                    Hide All
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Stackable Local Adjustment Masks */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Local Adjustment Masks ({adjMasks.length})</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => addAdjustmentMask(layer.id)}
          >
            <Plus size={13} />
            <span>New Mask</span>
          </button>
        </div>

        {adjMasks.length === 0 ? (
          <p className="figma-helper-text" style={{ marginBottom: 0 }}>
            Create named brush masks to apply selective Curves, Tone, HSL, Color Grading, or Dehaze to specific regions.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {adjMasks.map((am) => {
              const mr = masks.get(am.maskId);
              const isSelected =
                activeMaskTarget.kind === 'adjustment-mask' &&
                activeMaskTarget.id === am.id;
              const hasEdits = !isNeutralDevelopSettings(am.develop);

              return (
                <div
                  key={am.id}
                  className={`mask-card-wrap ${isSelected ? 'selected' : ''}`}
                >
                  <div
                    className="mask-card"
                    onClick={() => {
                      setActiveMaskTarget({ kind: 'adjustment-mask', id: am.id });
                      setActiveTool('mask-brush');
                    }}
                  >
                    {mr?.thumbUrl ? (
                      <img src={mr.thumbUrl} alt={am.name} className="mask-thumb" />
                    ) : (
                      <div className="mask-thumb" />
                    )}

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <input
                          className="mask-inline-name"
                          value={am.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            updateAdjustmentMaskProps(layer.id, am.id, {
                              name: e.target.value,
                            })
                          }
                        />
                        {hasEdits && <span className="mod-dot" />}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        {hasEdits ? 'Edited' : 'Paint region'} · {Math.round(am.opacity * 100)}%
                      </div>
                    </div>

                    <button
                      type="button"
                      className="icon-toggle"
                      title="Invert Mask"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateAdjustmentMaskProps(layer.id, am.id, {
                          inverted: !am.inverted,
                        });
                      }}
                    >
                      <Contrast size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title={am.enabled ? 'Hide Mask Effect' : 'Show Mask Effect'}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateAdjustmentMaskProps(layer.id, am.id, {
                          enabled: !am.enabled,
                        });
                      }}
                    >
                      {am.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title="Delete Adjustment Mask"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeAdjustmentMask(layer.id, am.id);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {isSelected && (
                    <div className="mask-card-expanded">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ width: '100%', marginBottom: 10 }}
                        onClick={() => setInspectorTab('develop')}
                      >
                        <Sliders size={13} />
                        <span>Adjust Tone, Curves & Color →</span>
                      </button>

                      <StudioSlider
                        label="Mask Strength"
                        value={Math.round(am.opacity * 100)}
                        min={0}
                        max={100}
                        defaultValue={100}
                        unit="%"
                        onChange={(v) =>
                          updateAdjustmentMaskProps(
                            layer.id,
                            am.id,
                            { opacity: v / 100 },
                            `amOp:${am.id}`
                          )
                        }
                      />

                      <StudioSlider
                        label="Mask Feather"
                        value={am.feather}
                        min={0}
                        max={25}
                        defaultValue={0}
                        unit="px"
                        onChange={(v) =>
                          updateAdjustmentMaskProps(
                            layer.id,
                            am.id,
                            { feather: v },
                            `amFeat:${am.id}`
                          )
                        }
                      />

                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button
                          type="button"
                          className="mini-chip"
                          onClick={() => fillOrClearMask(am.maskId, false)}
                        >
                          Clear Mask
                        </button>
                        <button
                          type="button"
                          className="mini-chip"
                          onClick={() => fillOrClearMask(am.maskId, true)}
                        >
                          Fill 100%
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
