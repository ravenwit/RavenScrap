import React, { useMemo, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Copy,
  Eye,
  EyeOff,
  Film,
  ImagePlus,
  Layers,
  Lock,
  Plus,
  Trash2,
  Unlock,
} from 'lucide-react';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import { edgeStyleRegistry } from '@core/registries/registry';
import { isLayerAnimatedInVideo } from '@core/timeline/evaluator';
import { getLayerCutoutThumbnail } from '@engine/mask/maskShapeEngine';
import { useEditorStore } from '@ui/store/useEditorStore';
import { LAYER_DRAG_MIME } from '@ui/timeline/TimelineCanvas';

export const LayersPanel: React.FC = () => {
  const fileRef = useRef<HTMLInputElement>(null);

  const doc = useEditorStore((s) => s.document);
  const layers = doc.layers;
  const assets = useEditorStore((s) => s.assets);
  const masks = useEditorStore((s) => s.masks);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const isBusy = useEditorStore((s) => s.isBusy);
  const snapshotClipDurationSec = useEditorStore((s) => s.snapshotClipDurationSec);
  useEditorStore((s) => s.brushRenderTick);

  const selectLayers = useEditorStore((s) => s.selectLayers);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setWorkspaceMode = useEditorStore((s) => s.setWorkspaceMode);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const snapArtboardToLayer = useEditorStore((s) => s.snapArtboardToLayer);
  const toggleLayerVisibility = useEditorStore((s) => s.toggleLayerVisibility);
  const toggleLayerLock = useEditorStore((s) => s.toggleLayerLock);
  const reorderLayer = useEditorStore((s) => s.reorderLayer);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);
  const placeLayerOnTimeline = useEditorStore((s) => s.placeLayerOnTimeline);
  const setDraggingLayerId = useEditorStore((s) => s.setDraggingLayerId);

  const placedLayerIds = useMemo(
    () => new Set(doc.timeline?.videoClips.map((c) => c.layerId) ?? []),
    [doc.timeline?.videoClips]
  );

  const displayOrder = layers
    .map((layer, docIndex) => ({ layer, docIndex }))
    .reverse();

  return (
    <div className="left-layers-panel" aria-label="Layers Stack">
      <div className="sidebar-panel-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Layers size={13} />
          <span>{workspaceMode === 'video' ? 'Craft Layers' : 'Layers'}</span>
          <span className="count-badge">{layers.length}</span>
        </div>

        <div style={{ display: 'flex', gap: 3 }}>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*,audio/*"
            multiple
            hidden
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              if (list.length > 0) void importMediaFiles(list);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="icon-toggle"
            title="Import Photo, Video, or Audio Media"
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlus size={13} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            disabled={isBusy}
            aria-label={
              workspaceMode === 'video'
                ? 'Snap Current Video Frame to New Layer'
                : 'Snap Current Artboard to New Layer'
            }
            title={
              workspaceMode === 'video'
                ? `Snap Current Video Frame (${snapshotClipDurationSec}s clip) to Layer (Cmd/Ctrl+Shift+E) · Shift+Click for Full Still · Alt+Click for Transparent PNG`
                : 'Snap Current Artboard as New Image Layer (Cmd/Ctrl+Shift+E) · Alt+Click for Transparent Layers Only'
            }
            onClick={(e) => {
              void snapArtboardToLayer({
                includeBackground: e.altKey ? false : undefined,
                videoPlacement:
                  workspaceMode === 'video'
                    ? e.shiftKey
                      ? 'still'
                      : 'clip'
                    : 'still',
              });
            }}
          >
            <Camera size={13} />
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
            title="Delete Selected Layer from Project (Photo & Video)"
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
            No scraps yet. Click <strong>Add Photos</strong> or drop images/videos onto the canvas.
          </div>
        ) : (
          <div className="layers-block-list">
            {displayOrder.map(({ layer, docIndex }) => {
              const isSelected = selectedLayerIds.includes(layer.id);
              const asset = assets.get(layer.assetId);
              const thumbSrc = getLayerCutoutThumbnail(layer, asset, masks);
              const edgeName =
                edgeStyleRegistry.get(layer.edgeStyle.styleId)?.name ??
                layer.edgeStyle.styleId;
              const maskTotal =
                (layer.layerMask ? 1 : 0) + (layer.adjustmentMasks?.length ?? 0);
              const hasDevEdits = !isNeutralDevelopSettings(layer.appearance.color);
              const isVideoLayer = layer.mediaKind === 'video';
              const isAnimated = isLayerAnimatedInVideo(doc, layer.id);
              const isOnTimeline = placedLayerIds.has(layer.id);
              const isOffTimeline = workspaceMode === 'video' && !isOnTimeline;
              const isVisibleNow =
                workspaceMode === 'video'
                  ? layer.visibleInVideo !== false
                  : layer.visible;

              return (
                <div
                  key={layer.id}
                  className={`layer-item ${isSelected ? 'selected' : ''} ${
                    isOffTimeline ? 'unplaced' : ''
                  }`}
                  draggable={workspaceMode === 'video'}
                  title={
                    workspaceMode === 'video'
                      ? isOffTimeline
                        ? 'Off Timeline — click + or drag onto Timeline to place'
                        : 'Drag onto Timeline to place a clip instance'
                      : undefined
                  }
                  onDragStart={(e) => {
                    if (workspaceMode !== 'video') return;
                    e.dataTransfer.setData(LAYER_DRAG_MIME, layer.id);
                    e.dataTransfer.setData('text/plain', layer.name);
                    e.dataTransfer.effectAllowed = 'copy';
                    setDraggingLayerId(layer.id);
                  }}
                  onDragEnd={() => setDraggingLayerId(null)}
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
                  {thumbSrc ? (
                    <img
                      className="layer-thumb"
                      src={thumbSrc}
                      alt={layer.name}
                      draggable={false}
                    />
                  ) : (
                    <div className="layer-thumb" />
                  )}

                  <div className="layer-meta">
                    <div
                      className="layer-name"
                      style={{ opacity: isVisibleNow && !isOffTimeline ? 1 : 0.55 }}
                    >
                      {isVideoLayer && (
                        <Film
                          size={10}
                          style={{ marginRight: 4, verticalAlign: 'middle', color: '#38bdf8' }}
                        />
                      )}
                      {layer.name}
                    </div>
                    <div className="layer-sub">
                      <span>{edgeName}</span>
                      {isOffTimeline && (
                        <span
                          className="layer-tag-pill off-timeline"
                          onClick={(e) => {
                            e.stopPropagation();
                            placeLayerOnTimeline(layer.id);
                          }}
                          title="Not on timeline (kept safely in Photo Studio) — click to add at playhead or drag onto a track"
                        >
                          Off Timeline
                        </span>
                      )}
                      {isAnimated && (
                        <span
                          className="layer-tag-pill animated"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectLayers([layer.id]);
                            setWorkspaceMode('video');
                            setInspectorTab('motion');
                          }}
                          title="Animated in Video Motion Studio — click to open Motion Controls"
                        >
                          ◆ Animated
                        </span>
                      )}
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
                    {isOffTimeline && (
                      <button
                        type="button"
                        className="icon-toggle add-to-timeline-btn"
                        aria-label={`Add ${layer.name} to Timeline`}
                        title="Add to Timeline at Playhead (or drag layer onto any track)"
                        onClick={() => placeLayerOnTimeline(layer.id)}
                      >
                        <Plus size={12} />
                      </button>
                    )}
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
                      title={
                        workspaceMode === 'video'
                          ? isVisibleNow
                            ? 'Hide in Video Mode'
                            : 'Show in Video Mode'
                          : isVisibleNow
                            ? 'Hide in Photo Mode'
                            : 'Show in Photo Mode'
                      }
                      onClick={() => toggleLayerVisibility(layer.id)}
                    >
                      {isVisibleNow ? <Eye size={12} /> : <EyeOff size={12} />}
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
