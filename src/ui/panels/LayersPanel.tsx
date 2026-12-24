import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Trash2,
  Unlock,
} from 'lucide-react';
import { edgeStyleRegistry } from '@core/registries/registry';
import { useEditorStore } from '@ui/store/useEditorStore';

export const LayersPanel: React.FC = () => {
  const layers = useEditorStore((s) => s.document.layers);
  const assets = useEditorStore((s) => s.assets);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);

  const selectLayers = useEditorStore((s) => s.selectLayers);
  const toggleLayerVisibility = useEditorStore((s) => s.toggleLayerVisibility);
  const toggleLayerLock = useEditorStore((s) => s.toggleLayerLock);
  const reorderLayer = useEditorStore((s) => s.reorderLayer);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);

  // Display top-most z-layer at top of panel (like Photoshop)
  const displayOrder = layers
    .map((layer, docIndex) => ({ layer, docIndex }))
    .reverse();

  return (
    <section className="layers-dock" aria-label="Layers Stack">
      <div className="layers-header">
        <span>Layers ({layers.length})</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className="icon-toggle"
            title="Duplicate Selected Layer"
            disabled={selectedLayerIds.length === 0}
            onClick={duplicateSelectedLayer}
          >
            <Copy size={13} />
          </button>
          <button
            className="icon-toggle"
            title="Delete Selected Layer"
            disabled={selectedLayerIds.length === 0}
            onClick={deleteSelectedLayers}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <div className="layers-list">
        {displayOrder.length === 0 && (
          <div
            style={{
              padding: '22px 12px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              fontSize: 12,
            }}
          >
            No photo fragments yet. Add photos to start tearing!
          </div>
        )}

        {displayOrder.map(({ layer, docIndex }) => {
          const isSelected = selectedLayerIds.includes(layer.id);
          const asset = assets.get(layer.assetId);
          const edgeName =
            edgeStyleRegistry.get(layer.edgeStyle.styleId)?.name ??
            layer.edgeStyle.styleId;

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
                  {edgeName} · {Math.round(layer.appearance.opacity * 100)}%
                  {(layer.layerMask || (layer.adjustmentMasks?.length ?? 0) > 0) && (
                    <span style={{ color: '#f59e0b', marginLeft: 5 }}>
                      · {(layer.layerMask ? 1 : 0) + (layer.adjustmentMasks?.length ?? 0)} mask
                      {(layer.layerMask ? 1 : 0) + (layer.adjustmentMasks?.length ?? 0) > 1
                        ? 's'
                        : ''}
                    </span>
                  )}
                </div>
              </div>

              <div
                className="layer-actions"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  className="icon-toggle"
                  title="Bring Forward"
                  disabled={docIndex >= layers.length - 1}
                  onClick={() => reorderLayer(docIndex, docIndex + 1)}
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  className="icon-toggle"
                  title="Send Backward"
                  disabled={docIndex <= 0}
                  onClick={() => reorderLayer(docIndex, docIndex - 1)}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  className="icon-toggle"
                  title={layer.locked ? 'Unlock Layer' : 'Lock Layer'}
                  onClick={() => toggleLayerLock(layer.id)}
                >
                  {layer.locked ? (
                    <Lock size={13} color="#f59e0b" />
                  ) : (
                    <Unlock size={13} />
                  )}
                </button>
                <button
                  className="icon-toggle"
                  title={layer.visible ? 'Hide Layer' : 'Show Layer'}
                  onClick={() => toggleLayerVisibility(layer.id)}
                >
                  {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
