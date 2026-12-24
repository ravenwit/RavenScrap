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
  // Subscribe to brushRenderTick so B&W mask thumbnails refresh immediately after strokes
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 1. Compact Brush Settings & Ruby Overlay Toggle */}
      <div className="panel-section">
        <div className="section-header" style={{ marginBottom: 8 }}>
          <span>Mask Brush (B)</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className={`btn btn-sm ${showMaskOverlay ? 'btn-ruby-active' : ''}`}
              title="Show/Hide Ruby Red Mask Overlay (Shortcut: O)"
              onClick={toggleMaskOverlay}
            >
              <Eye size={12} />
              <span>Overlay</span>
            </button>
            {activeToolId !== 'mask-brush' && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setActiveTool('mask-brush')}
              >
                <Paintbrush size={12} />
                <span>Brush</span>
              </button>
            )}
          </div>
        </div>

        {/* Fast Paint / Erase Segmented Toggle */}
        <div className="seg-pill-bar" style={{ marginBottom: 8 }}>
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

      {/* 2. Photoshop-Style Layer Cut / Blend Transparency Mask */}
      <div className="panel-section">
        <div className="section-header" style={{ marginBottom: 6 }}>
          <span>Photoshop Layer Blend Mask</span>
        </div>

        {!layer.layerMask ? (
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 8, lineHeight: 1.4 }}>
              Non-destructively brush away or feather parts of this photo scrap using Chalk, Watercolor, or Soft Airbrush.
            </div>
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
              <div style={{ marginTop: 8 }}>
                <div className="control-row compact">
                  <div className="control-label-line">
                    <span>Mask Feather</span>
                    <span className="control-val">{layer.layerMask.feather}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={25}
                    step={1}
                    value={layer.layerMask.feather}
                    onChange={(e) =>
                      updateLayerTransparencyMaskProps(
                        layer.id,
                        { feather: Number(e.target.value) },
                        `lmFeather:${layer.id}`
                      )
                    }
                  />
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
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

      {/* 3. Stackable Local Adjustment Masks (Lightroom Masking / Clipped Adjustment Layers) */}
      <div className="panel-section">
        <div className="section-header" style={{ marginBottom: 8 }}>
          <span>Adjustment Masks ({adjMasks.length})</span>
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
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            Add an Adjustment Mask to brush onto specific areas (like skies, faces, or shadows) and apply selective Curves, Tone, HSL, Color Grading, or Dehaze.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                        {hasEdits ? 'Active adjustments' : 'Brush mask, then adjust'} ·{' '}
                        {Math.round(am.opacity * 100)}%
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
                        style={{ width: '100%', marginBottom: 8 }}
                        onClick={() => setInspectorTab('develop')}
                      >
                        <Sliders size={13} />
                        <span>Edit Tone, Curves & Color for "{am.name}" →</span>
                      </button>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div className="control-row compact">
                          <div className="control-label-line">
                            <span>Strength</span>
                            <span className="control-val">
                              {Math.round(am.opacity * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={am.opacity}
                            onChange={(e) =>
                              updateAdjustmentMaskProps(
                                layer.id,
                                am.id,
                                { opacity: Number(e.target.value) },
                                `amOp:${am.id}`
                              )
                            }
                          />
                        </div>

                        <div className="control-row compact">
                          <div className="control-label-line">
                            <span>Feather</span>
                            <span className="control-val">{am.feather}px</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={25}
                            step={1}
                            value={am.feather}
                            onChange={(e) =>
                              updateAdjustmentMaskProps(
                                layer.id,
                                am.id,
                                { feather: Number(e.target.value) },
                                `amFeat:${am.id}`
                              )
                            }
                          />
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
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
