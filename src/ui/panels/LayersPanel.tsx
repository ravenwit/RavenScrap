import React, { useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  ImagePlus,
  Layers,
  Lock,
  Trash2,
  Unlock,
} from 'lucide-react';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import { edgeStyleRegistry } from '@core/registries/registry';
import { useEditorStore } from '@ui/store/useEditorStore';

export const LayersPanel: React.FC = () => {
  const fileRef = useRef<HTMLInputElement>(null);

  const layers = useEditorStore((s) => s.document.layers);
  const assets = useEditorStore((s) => s.assets);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);

  const selectLayers = useEditorStore((s) => s.selectLayers);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const importPhotoFiles = useEditorStore((s) => s.importPhotoFiles);
  const toggleLayerVisibility = useEditorStore((s) => s.toggleLayerVisibility);
  const toggleLayerLock = useEditorStore((s) => s.toggleLayerLock);
  const reorderLayer = useEditorStore((s) => s.reorderLayer);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);

  const displayOrder = layers
    .map((layer, docIndex) => ({ layer, docIndex }))
    .reverse();

  return (
    <div className="left-layers-panel" aria-label="Layers Stack">
      <div className="sidebar-panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Layers size={13} />
          <span>Layers</span>
          <span className="count-badge">{layers.length}</span>
        </div>

        <div style={{ display: 'flex', gap: 3 }}>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              if (list.length > 0) importPhotoFiles(list);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="icon-toggle"
            title="Import Photo Scraps"
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlus size={13} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            title="Duplicate Selected Layer (Cmd/Ctrl+D)"
            disabled={selectedLayerIds.length === 0}
            onClick={duplicateSelectedLayer}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            title="Delete Selected Layer (Backspace)"
            disabled={selectedLayerIds.length === 0}
            onClick={deleteSelectedLayers}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* Pure block scroll viewport — zero flex-shrink collapse! */}
      <div className="layers-scroll-viewport">
        {displayOrder.length === 0 ? (
          <div className="layers-empty-hint">
            No photo scraps yet. Click <strong>Add Photos</strong> or drop images onto the canvas.
          </div>
        ) : (
          <div className="layers-block-list">
            {displayOrder.map(({ layer, docIndex }) => {
              const isSelected = selectedLayerIds.includes(layer.id);
              const asset = assets.get(layer.assetId);
              const edgeName =
                edgeStyleRegistry.get(layer.edgeStyle.styleId)?.name ??
                layer.edgeStyle.styleId;
              const maskTotal =
                (layer.layerMask ? 1 : 0) + (layer.adjustmentMasks?.length ?? 0);
              const hasDevEdits = !isNeutralDevelopSettings(layer.appearance.color);

              return (
                <div
                  key={layer.id}
                  className={`layer-item ${isSelected ? 'selected' : ''}`}
                  onClick={(e) => {
                    if (e.shiftKey || e.metaKey || e.ctrlKey) {
                      if (isSelected) {
                        selectLayers(selectedLayerIds.filter((id) => id !== layer.id));
                      } else {
                        selectLayers([...selectedLayerIds, layer.id]);
                      }
                    } else {
                      selectLayers([layer.id]);
                    }
                  }}
                >
                  {asset?.thumbUrl ? (
                    <img
                      className="layer-thumb"
                      src={asset.thumbUrl}
                      alt={layer.name}
                      draggable={false}
                    />
                  ) : (
                    <div className="layer-thumb" />
                  )}

                  <div className="layer-meta">
                    <div
                      className="layer-name"
                      style={{ opacity: layer.visible ? 1 : 0.45 }}
                    >
                      {layer.name}
                    </div>
                    <div className="layer-sub">
                      <span>{edgeName}</span>
                      {hasDevEdits && (
                        <span
                          className="layer-tag-pill"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectLayers([layer.id]);
                            setInspectorTab('develop');
                          }}
                          title="Jump to Develop settings"
                        >
                          Dev
                        </span>
                      )}
                      {maskTotal > 0 && (
                        <span
                          className="layer-tag-pill mask"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectLayers([layer.id]);
                            setInspectorTab('masks');
                          }}
                          title="Jump to Masks"
                        >
                          {maskTotal}M
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className="layer-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="icon-toggle"
                      title="Bring Forward"
                      disabled={docIndex >= layers.length - 1}
                      onClick={() => reorderLayer(docIndex, docIndex + 1)}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title="Send Backward"
                      disabled={docIndex <= 0}
                      onClick={() => reorderLayer(docIndex, docIndex - 1)}
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title={layer.locked ? 'Unlock' : 'Lock'}
                      onClick={() => toggleLayerLock(layer.id)}
                    >
                      {layer.locked ? (
                        <Lock size={12} color="#f59e0b" />
                      ) : (
                        <Unlock size={12} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title={layer.visible ? 'Hide' : 'Show'}
                      onClick={() => toggleLayerVisibility(layer.id)}
                    >
                      {layer.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
