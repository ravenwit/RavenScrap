import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Film,
  Folder,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  ImagePlus,
  Layers,
  Lock,
  Plus,
  Trash2,
  Ungroup,
  Unlock,
} from 'lucide-react';
import {
  buildLayerStackBlocks,
  isGroupVisibleInMode,
} from '@core/document/groups';
import type { FragmentLayer, LayerGroup } from '@core/document/types';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import {
  ALL_MEDIA_ACCEPT,
  isRawMimeType,
} from '@core/media/rawFormats';
import { edgeStyleRegistry } from '@core/registries/registry';
import { isLayerAnimatedInVideo } from '@core/timeline/evaluator';
import { getLayerCutoutThumbnail } from '@engine/mask/maskShapeEngine';
import { useEditorStore } from '@ui/store/useEditorStore';
import { LAYER_DRAG_MIME } from '@ui/timeline/TimelineCanvas';

const GROUP_DRAG_MIME = 'application/x-ravenscrap-layer-group';

export const LayersPanel: React.FC = () => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);
  const [dragOverRoot, setDragOverRoot] = useState(false);

  const doc = useEditorStore((s) => s.document);
  const layers = doc.layers;
  const assets = useEditorStore((s) => s.assets);
  const masks = useEditorStore((s) => s.masks);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const selectedGroupIds = useEditorStore((s) => s.selectedGroupIds);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const isBusy = useEditorStore((s) => s.isBusy);
  const snapshotClipDurationSec = useEditorStore((s) => s.snapshotClipDurationSec);
  useEditorStore((s) => s.brushRenderTick);

  const selectLayers = useEditorStore((s) => s.selectLayers);
  const selectGroup = useEditorStore((s) => s.selectGroup);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setWorkspaceMode = useEditorStore((s) => s.setWorkspaceMode);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const snapArtboardToLayer = useEditorStore((s) => s.snapArtboardToLayer);
  const toggleLayerVisibility = useEditorStore((s) => s.toggleLayerVisibility);
  const toggleLayerLock = useEditorStore((s) => s.toggleLayerLock);
  const reorderLayerDirection = useEditorStore((s) => s.reorderLayerDirection);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);
  const placeLayerOnTimeline = useEditorStore((s) => s.placeLayerOnTimeline);
  const setDraggingLayerId = useEditorStore((s) => s.setDraggingLayerId);

  const groupSelectedLayers = useEditorStore((s) => s.groupSelectedLayers);
  const ungroupLayers = useEditorStore((s) => s.ungroupLayers);
  const toggleGroupVisibility = useEditorStore((s) => s.toggleGroupVisibility);
  const toggleGroupLock = useEditorStore((s) => s.toggleGroupLock);
  const toggleGroupCollapsed = useEditorStore((s) => s.toggleGroupCollapsed);
  const renameGroup = useEditorStore((s) => s.renameGroup);
  const reorderGroup = useEditorStore((s) => s.reorderGroup);
  const moveLayerToGroup = useEditorStore((s) => s.moveLayerToGroup);
  const removeLayerFromGroup = useEditorStore((s) => s.removeLayerFromGroup);

  const placedLayerIds = useMemo(
    () => new Set(doc.timeline?.videoClips.map((c) => c.layerId) ?? []),
    [doc.timeline?.videoClips]
  );

  // Top-to-bottom stack blocks (top visual layer/group first)
  const displayBlocks = useMemo(
    () => buildLayerStackBlocks(doc).reverse(),
    [doc]
  );

  // Visible layer IDs in top-to-bottom order for Shift+Click range selection
  const visibleOrderedLayerIds = useMemo(() => {
    const ids: string[] = [];
    for (const block of displayBlocks) {
      if (block.kind === 'layer') {
        ids.push(block.layer.id);
      } else if (!block.group.collapsed) {
        const reversed = block.members.slice().reverse();
        for (const m of reversed) ids.push(m.layer.id);
      }
    }
    return ids;
  }, [displayBlocks]);

  const hasSingleGroupSelected = selectedGroupIds.length === 1;

  const handleLayerRowClick = (
    e: React.MouseEvent,
    layerId: string,
    isSelected: boolean
  ) => {
    if (e.shiftKey && selectedLayerIds.length > 0) {
      const anchorId = selectedLayerIds[selectedLayerIds.length - 1];
      const aIdx = visibleOrderedLayerIds.indexOf(anchorId);
      const bIdx = visibleOrderedLayerIds.indexOf(layerId);
      if (aIdx >= 0 && bIdx >= 0) {
        const start = Math.min(aIdx, bIdx);
        const end = Math.max(aIdx, bIdx);
        const rangeIds = visibleOrderedLayerIds.slice(start, end + 1);
        const merged = Array.from(new Set([...selectedLayerIds, ...rangeIds]));
        selectLayers(merged);
        return;
      }
    }
    if (e.metaKey || e.ctrlKey) {
      if (isSelected) {
        selectLayers(selectedLayerIds.filter((id) => id !== layerId));
      } else {
        selectLayers([...selectedLayerIds, layerId]);
      }
      return;
    }
    selectLayers([layerId]);
  };

  const startEditingGroupName = (group: LayerGroup) => {
    setEditingGroupId(group.id);
    setGroupNameDraft(group.name);
  };

  const commitGroupName = (groupId: string) => {
    const trimmed = groupNameDraft.trim();
    if (trimmed) {
      renameGroup(groupId, trimmed);
    }
    setEditingGroupId(null);
  };

  const renderLayerRow = (
    layer: FragmentLayer,
    options: {
      parentGroup?: LayerGroup;
      canMoveUp: boolean;
      canMoveDown: boolean;
    }
  ) => {
    const { parentGroup, canMoveUp, canMoveDown } = options;
    const isSelected = selectedLayerIds.includes(layer.id);
    const asset = assets.get(layer.assetId);
    const assetMeta = doc.assets[layer.assetId];
    const isRawLayer = Boolean(
      asset?.isRaw || assetMeta?.isRaw || isRawMimeType(assetMeta?.mimeType)
    );
    const isRawDeveloping = Boolean(asset?.isRawDeveloping);
    const rawCamera = asset?.rawCameraName ?? assetMeta?.rawCameraName;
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

    const isOwnVisible =
      workspaceMode === 'video' ? layer.visibleInVideo !== false : layer.visible;
    const isGroupVisible = parentGroup
      ? isGroupVisibleInMode(parentGroup, workspaceMode)
      : true;
    const isEffectiveVisible = isOwnVisible && isGroupVisible;
    const isInheritedHidden = isOwnVisible && !isGroupVisible;
    const isInheritedLocked = !layer.locked && Boolean(parentGroup?.locked);

    return (
      <div
        key={layer.id}
        className={`layer-item ${isSelected ? 'selected' : ''} ${
          isOffTimeline ? 'unplaced' : ''
        } ${parentGroup ? 'in-group' : ''} ${
          isInheritedHidden ? 'inherited-hidden' : ''
        }`}
        draggable
        title={
          workspaceMode === 'video'
            ? isOffTimeline
              ? 'Off Timeline — click + or drag onto Timeline to place, or drag onto a group folder'
              : 'Drag onto Timeline to place a clip, or drag onto a group folder'
            : parentGroup
              ? 'Drag out of folder to ungroup, or onto another group folder'
              : 'Drag onto a group folder to organize'
        }
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData(GROUP_DRAG_MIME, layer.id);
          e.dataTransfer.setData('text/plain', layer.name);
          if (workspaceMode === 'video') {
            e.dataTransfer.setData(LAYER_DRAG_MIME, layer.id);
            e.dataTransfer.effectAllowed = 'copyMove';
            setDraggingLayerId(layer.id);
          } else {
            e.dataTransfer.effectAllowed = 'move';
          }
        }}
        onDragEnd={() => {
          setDraggingLayerId(null);
          setDragOverGroupId(null);
          setDragOverRoot(false);
        }}
        onClick={(e) => {
          e.stopPropagation();
          handleLayerRowClick(e, layer.id, isSelected);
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
            style={{ opacity: isEffectiveVisible && !isOffTimeline ? 1 : 0.5 }}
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
            {isRawLayer && (
              <span
                className={`layer-tag-pill ${isRawDeveloping ? 'raw-developing' : 'raw'}`}
                onClick={(e) => {
                  e.stopPropagation();
                  selectLayers([layer.id]);
                  setInspectorTab('develop');
                }}
                title={
                  isRawDeveloping
                    ? `Developing 16-bit Scene-Linear Smart Preview${rawCamera ? ` (${rawCamera})` : ''}…`
                    : `16-bit Scene-Linear Camera RAW${rawCamera ? ` · ${rawCamera}` : ''} — click to open Develop`
                }
              >
                {isRawDeveloping ? 'RAW · Developing…' : 'RAW'}
              </span>
            )}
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

        <div className="layer-actions" onClick={(e) => e.stopPropagation()}>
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
          {parentGroup && (
            <button
              type="button"
              className="icon-toggle"
              aria-label={`Remove ${layer.name} from ${parentGroup.name}`}
              title={`Remove from "${parentGroup.name}"`}
              onClick={() => removeLayerFromGroup(layer.id)}
            >
              <FolderOutput size={12} />
            </button>
          )}
          <button
            type="button"
            className="icon-toggle"
            title={parentGroup ? 'Move Up Inside Group' : 'Bring Forward'}
            disabled={!canMoveUp}
            onClick={() => reorderLayerDirection(layer.id, 'up')}
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            title={parentGroup ? 'Move Down Inside Group' : 'Send Backward'}
            disabled={!canMoveDown}
            onClick={() => reorderLayerDirection(layer.id, 'down')}
          >
            <ArrowDown size={12} />
          </button>
          <button
            type="button"
            className={`icon-toggle ${isInheritedLocked ? 'inherited-state' : ''}`}
            title={
              layer.locked
                ? 'Unlock Layer'
                : isInheritedLocked
                  ? `Locked by "${parentGroup?.name}" — click to also lock individually`
                  : 'Lock Layer'
            }
            onClick={() => toggleLayerLock(layer.id)}
          >
            {layer.locked ? (
              <Lock size={12} color="#f59e0b" />
            ) : isInheritedLocked ? (
              <Lock size={12} color="#f59e0b" opacity={0.5} />
            ) : (
              <Unlock size={12} />
            )}
          </button>
          <button
            type="button"
            className={`icon-toggle ${isInheritedHidden ? 'inherited-state' : ''}`}
            title={
              isInheritedHidden
                ? `Hidden by "${parentGroup?.name}" — click to toggle layer's own visibility`
                : workspaceMode === 'video'
                  ? isOwnVisible
                    ? 'Hide in Video Mode'
                    : 'Show in Video Mode'
                  : isOwnVisible
                    ? 'Hide in Photo Mode'
                    : 'Show in Photo Mode'
            }
            onClick={() => toggleLayerVisibility(layer.id)}
          >
            {isOwnVisible ? (
              <Eye size={12} opacity={isInheritedHidden ? 0.42 : 1} />
            ) : (
              <EyeOff size={12} />
            )}
          </button>
        </div>
      </div>
    );
  };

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
            accept={ALL_MEDIA_ACCEPT}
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
            title="Import Photo, Camera RAW, Video, or Audio Media"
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
            aria-label="Group Selected Layers"
            title="Group Selected Layers (Cmd/Ctrl+G)"
            disabled={selectedLayerIds.length === 0}
            onClick={() => groupSelectedLayers()}
          >
            <FolderPlus size={13} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            title={
              hasSingleGroupSelected
                ? 'Duplicate Selected Group (Cmd/Ctrl+D)'
                : 'Duplicate Selected Layer (Cmd/Ctrl+D)'
            }
            disabled={selectedLayerIds.length === 0}
            onClick={duplicateSelectedLayer}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="icon-toggle"
            title={
              hasSingleGroupSelected
                ? 'Delete Selected Group from Project (Photo & Video)'
                : 'Delete Selected Layer from Project (Photo & Video)'
            }
            disabled={selectedLayerIds.length === 0}
            onClick={deleteSelectedLayers}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* Pure block scroll viewport — zero flex-shrink collapse! */}
      <div
        className={`layers-scroll-viewport ${dragOverRoot ? 'drop-eject-target' : ''}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(GROUP_DRAG_MIME)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDragOverRoot(true);
          setDragOverGroupId(null);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) {
            setDragOverRoot(false);
          }
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes(GROUP_DRAG_MIME)) return;
          e.preventDefault();
          const draggedLayerId = e.dataTransfer.getData(GROUP_DRAG_MIME);
          setDragOverRoot(false);
          setDragOverGroupId(null);
          if (draggedLayerId) {
            const dragged = doc.layers.find((l) => l.id === draggedLayerId);
            if (dragged?.groupId) {
              removeLayerFromGroup(draggedLayerId);
            }
          }
        }}
      >
        {displayBlocks.length === 0 ? (
          <div className="layers-empty-hint">
            No scraps yet. Click <strong>Add Photos</strong> or drop images/videos onto the canvas.
          </div>
        ) : (
          <div className="layers-block-list">
            {displayBlocks.map((block, blockDisplayIdx) => {
              const canMoveBlockUp = blockDisplayIdx > 0;
              const canMoveBlockDown = blockDisplayIdx < displayBlocks.length - 1;

              if (block.kind === 'layer') {
                return renderLayerRow(block.layer, {
                  canMoveUp: canMoveBlockUp,
                  canMoveDown: canMoveBlockDown,
                });
              }

              const { group } = block;
              const isGroupSelected = selectedGroupIds.includes(group.id);
              const isGroupVisible = isGroupVisibleInMode(group, workspaceMode);
              const isDropTarget = dragOverGroupId === group.id;
              const groupDisplayLayers = block.members
                .map((m) => m.layer)
                .reverse();

              return (
                <div
                  key={group.id}
                  className={`layer-group-block ${isGroupSelected ? 'selected' : ''} ${
                    isDropTarget ? 'drop-target' : ''
                  }`}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(GROUP_DRAG_MIME)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    setDragOverGroupId(group.id);
                    setDragOverRoot(false);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOverGroupId((cur) => (cur === group.id ? null : cur));
                    }
                  }}
                  onDrop={(e) => {
                    if (!e.dataTransfer.types.includes(GROUP_DRAG_MIME)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const draggedLayerId = e.dataTransfer.getData(GROUP_DRAG_MIME);
                    setDragOverGroupId(null);
                    setDragOverRoot(false);
                    if (draggedLayerId) {
                      moveLayerToGroup(draggedLayerId, group.id);
                    }
                  }}
                >
                  <div
                    className={`layer-group-header ${isGroupSelected ? 'selected' : ''} ${
                      isDropTarget ? 'drop-target' : ''
                    }`}
                    onClick={() => selectGroup(group.id)}
                  >
                    <button
                      type="button"
                      className="icon-toggle group-chevron-btn"
                      aria-label={group.collapsed ? `Expand ${group.name}` : `Collapse ${group.name}`}
                      title={group.collapsed ? 'Expand Group' : 'Collapse Group'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleGroupCollapsed(group.id);
                      }}
                    >
                      {group.collapsed ? (
                        <ChevronRight size={13} />
                      ) : (
                        <ChevronDown size={13} />
                      )}
                    </button>

                    <span
                      className={`group-folder-icon ${isGroupSelected ? 'selected' : ''}`}
                      style={{ opacity: isGroupVisible ? 1 : 0.45 }}
                    >
                      {group.collapsed ? (
                        <Folder size={14} />
                      ) : (
                        <FolderOpen size={14} />
                      )}
                    </span>

                    <div className="layer-group-meta">
                      {editingGroupId === group.id ? (
                        <input
                          className="group-inline-name"
                          value={groupNameDraft}
                          autoFocus
                          aria-label="Rename Layer Group"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setGroupNameDraft(e.target.value)}
                          onBlur={() => commitGroupName(group.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitGroupName(group.id);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditingGroupId(null);
                            }
                          }}
                        />
                      ) : (
                        <div
                          className="layer-group-name"
                          style={{ opacity: isGroupVisible ? 1 : 0.5 }}
                          title="Double-click to rename group"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            startEditingGroupName(group);
                          }}
                        >
                          {group.name}
                        </div>
                      )}
                      <span
                        className="group-count-pill"
                        title={`${block.members.length} layers in group`}
                      >
                        {block.members.length}
                      </span>
                    </div>

                    <div
                      className="layer-actions group-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="icon-toggle"
                        title="Bring Group Forward"
                        disabled={!canMoveBlockUp}
                        onClick={() => reorderGroup(group.id, 'up')}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        title="Send Group Backward"
                        disabled={!canMoveBlockDown}
                        onClick={() => reorderGroup(group.id, 'down')}
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label={`Ungroup ${group.name}`}
                        title="Ungroup (Cmd/Ctrl+Shift+G)"
                        onClick={() => ungroupLayers(group.id)}
                      >
                        <Ungroup size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        title={group.locked ? 'Unlock Group' : 'Lock Group'}
                        onClick={() => toggleGroupLock(group.id)}
                      >
                        {group.locked ? (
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
                            ? isGroupVisible
                              ? 'Hide Group in Video Mode'
                              : 'Show Group in Video Mode'
                            : isGroupVisible
                              ? 'Hide Group in Photo Mode'
                              : 'Show Group in Photo Mode'
                        }
                        onClick={() => toggleGroupVisibility(group.id)}
                      >
                        {isGroupVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                      </button>
                    </div>
                  </div>

                  {!group.collapsed && (
                    <div className="layer-group-children">
                      {groupDisplayLayers.map((childLayer, childIdx) =>
                        renderLayerRow(childLayer, {
                          parentGroup: group,
                          canMoveUp: childIdx > 0,
                          canMoveDown: childIdx < groupDisplayLayers.length - 1,
                        })
                      )}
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

