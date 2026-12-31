import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Copy,
  Crop,
  Dices,
  Eraser,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Folder,
  FolderPlus,
  ImagePlus,
  Link2,
  MousePointer2,
  Paintbrush,
  RotateCcw,
  RotateCw,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react';
import { getGroupById } from '@core/document/groups';
import { CROP_ASPECT_PRESETS } from '@core/geometry/crop';
import { getToolsInGroup, toolRegistry } from '@core/registries/registry';
import { evaluateVideoFrameAtTick } from '@core/timeline/evaluator';
import { renderViewportFrame } from '@engine/renderer/compositor';
import { WorkspacePointerController } from '@engine/viewport/pointerController';
import { TOOL_ICON_MAP, ToolRail } from '@ui/toolbar/ToolRail';
import {
  isCuttingToolId,
  isMaskingToolId,
  useEditorStore,
} from '@ui/store/useEditorStore';

const QUICK_BRUSH_STYLES = [
  { id: 'soft-round', label: 'Soft' },
  { id: 'hard-round', label: 'Hard' },
  { id: 'chalk', label: 'Chalk' },
  { id: 'watercolor', label: 'Wash' },
  { id: 'stipple', label: 'Stipple' },
] as const;

const QUICK_CUT_MODES = [
  { id: 'punch-and-split', label: 'Punch', tip: 'Punch Out & Keep Remainder' },
  { id: 'keep-inside', label: 'Trim', tip: 'Keep Inside Only (Trim)' },
  { id: 'extract-copy', label: 'Copy', tip: 'Extract Copy (Keep Whole Source)' },
] as const;

const QUICK_SHAPE_KINDS = [
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'circle', label: 'Circle' },
  { id: 'rectangle', label: 'Rect' },
  { id: 'heart', label: 'Heart' },
  { id: 'star', label: 'Star' },
  { id: 'triangle', label: 'Tri' },
] as const;

export const CanvasWorkspace: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const controller = useMemo(
    () => new WorkspacePointerController(() => useEditorStore.getState()),
    []
  );

  const doc = useEditorStore((s) => s.document);
  const camera = useEditorStore((s) => s.camera);
  const assets = useEditorStore((s) => s.assets);
  const masks = useEditorStore((s) => s.masks);
  const liveBrushSession = useEditorStore((s) => s.liveBrushSession);
  const activeGradientSession = useEditorStore((s) => s.activeGradientSession);
  const activeCutoutStampSession = useEditorStore(
    (s) => s.activeCutoutStampSession
  );
  const activeCropSession = useEditorStore((s) => s.activeCropSession);
  const compareOriginalLayerId = useEditorStore((s) => s.compareOriginalLayerId);
  const wandFeedback = useEditorStore((s) => s.wandFeedback);
  const brushRenderTick = useEditorStore((s) => s.brushRenderTick);
  const showMaskOverlay = useEditorStore((s) => s.showMaskOverlay);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const selectedGroupIds = useEditorStore((s) => s.selectedGroupIds);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  const activeStroke = useEditorStore((s) => s.activeStroke);
  const queuedRipStrokes = useEditorStore((s) => s.queuedRipStrokes);
  const dragStart = useEditorStore((s) => s.dragStart);
  const dragCurrent = useEditorStore((s) => s.dragCurrent);
  const hoverCanvasPt = useEditorStore((s) => s.hoverCanvasPt);
  const altPressed = useEditorStore((s) => s.altPressed);
  const viewportSize = useEditorStore((s) => s.viewportSize);

  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const lastSnapshotFlashAt = useEditorStore((s) => s.lastSnapshotFlashAt);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const videoRenderTick = useEditorStore((s) => s.videoRenderTick);
  const missingMediaAssetIds = useEditorStore((s) => s.missingMediaAssetIds);

  const setViewportSize = useEditorStore((s) => s.setViewportSize);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const relinkMediaFiles = useEditorStore((s) => s.relinkMediaFiles);
  const loadSampleStarterPhotos = useEditorStore((s) => s.loadSampleStarterPhotos);
  const executeQueuedMultiRip = useEditorStore((s) => s.executeQueuedMultiRip);
  const clearQueuedMultiRip = useEditorStore((s) => s.clearQueuedMultiRip);
  const flipSelectedLayers = useEditorStore((s) => s.flipSelectedLayers);
  const rotateSelectedLayers90 = useEditorStore((s) => s.rotateSelectedLayers90);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);
  const groupSelectedLayers = useEditorStore((s) => s.groupSelectedLayers);
  const ungroupLayers = useEditorStore((s) => s.ungroupLayers);
  const rerollLayerEdgeSeed = useEditorStore((s) => s.rerollLayerEdgeSeed);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setToolParam = useEditorStore((s) => s.setToolParam);
  const toggleMaskOverlay = useEditorStore((s) => s.toggleMaskOverlay);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setTransientGesture = useEditorStore((s) => s.setTransientGesture);
  const clearActiveGradientSession = useEditorStore((s) => s.clearActiveGradientSession);
  const clearActiveCutoutStampSession = useEditorStore(
    (s) => s.clearActiveCutoutStampSession
  );
  const beginCropSession = useEditorStore((s) => s.beginCropSession);
  const setCropAspectPreset = useEditorStore((s) => s.setCropAspectPreset);
  const setCropStraightenDeg = useEditorStore((s) => s.setCropStraightenDeg);
  const setCropUseCleanEdge = useEditorStore((s) => s.setCropUseCleanEdge);
  const commitCropSession = useEditorStore((s) => s.commitCropSession);
  const cancelCropSession = useEditorStore((s) => s.cancelCropSession);
  const resetLayerCrop = useEditorStore((s) => s.resetLayerCrop);

  const evaluatedVideoFrame = useMemo(
    () => (workspaceMode === 'video' ? evaluateVideoFrameAtTick(doc, playheadTick) : null),
    [workspaceMode, doc, playheadTick]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setViewportSize(width, height);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [setViewportSize]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => controller.handleWheel(e, canvas);
    const onPointerDown = (e: PointerEvent) => controller.handlePointerDown(e, canvas);
    const onPointerMove = (e: PointerEvent) => controller.handlePointerMove(e, canvas);
    const onPointerUp = (e: PointerEvent) => controller.handlePointerUp(e, canvas);
    const onPointerLeave = () => controller.handlePointerLeave();

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        useEditorStore.getState().workspaceMode !== 'video'
      ) {
        controller.setSpacePressed(true);
      }
      if (e.key === 'Alt') {
        setTransientGesture({ altPressed: true });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        controller.setSpacePressed(false);
      }
      if (e.key === 'Alt') {
        setTransientGesture({ altPressed: false });
      }
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    return () => {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [controller, setTransientGesture]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const cssWidth = Math.max(1, viewportSize.width);
    const cssHeight = Math.max(1, viewportSize.height);
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const stampSourceLayer = activeCutoutStampSession
      ? doc.layers.find((l) => l.id === activeCutoutStampSession.sourceLayerId)
      : undefined;

    const raf = requestAnimationFrame(() => {
      const store = useEditorStore.getState();
      renderViewportFrame({
        ctx,
        cssWidth,
        cssHeight,
        dpr,
        document: doc,
        camera,
        assets,
        masks,
        cache: store.fragmentCache,
        liveBrushSession,
        showMaskOverlay,
        activeMaskTarget,
        selectedLayerIds,
        selectedGroupIds,
        activeToolId,
        toolParams: toolParamsById[activeToolId] ?? {},
        activeStroke,
        queuedStrokes: queuedRipStrokes,
        dragStart,
        dragCurrent,
        hoverCanvasPt,
        altPressed,
        activeGradientGizmo: activeGradientSession
          ? {
              layerId: activeGradientSession.layerId,
              maskId: activeGradientSession.maskId,
              startCanvas: activeGradientSession.startCanvas,
              endCanvas: activeGradientSession.endCanvas,
              midpoint: activeGradientSession.config.midpoint,
              kind: activeGradientSession.config.kind,
              reversed: activeGradientSession.config.reversed,
              activeHandle: activeGradientSession.activeHandle,
            }
          : null,
        activeCutoutStampGizmo:
          activeCutoutStampSession && stampSourceLayer
            ? {
                targetLayerId: activeCutoutStampSession.targetLayerId,
                sourceLayer: stampSourceLayer,
                stampTransform: activeCutoutStampSession.stampTransform,
              }
            : null,
        activeCropGizmo: activeCropSession
          ? (() => {
              const cropLayer = doc.layers.find((l) => l.id === activeCropSession.layerId);
              if (!cropLayer) return null;
              return {
                layerId: activeCropSession.layerId,
                assetId: cropLayer.assetId,
                assetWidth: activeCropSession.assetWidth,
                assetHeight: activeCropSession.assetHeight,
                liveTransform: {
                  ...activeCropSession.referenceTransform,
                  rotation:
                    activeCropSession.referenceTransform.rotation +
                    (activeCropSession.straightenDeg * Math.PI) / 180,
                },
                rect: activeCropSession.rect,
                straightenDeg: activeCropSession.straightenDeg,
                activeHandle: activeCropSession.activeHandle,
              };
            })()
          : null,
        wandFeedback,
        compareOriginalLayerId,
        workspaceMode,
        evaluatedVideoFrame,
        videoPool: store.videoPool,
        videoEdgeCache: store.videoEdgeCache,
        isPlaying,
        selectedClipIds,
      });
    });

    return () => cancelAnimationFrame(raf);
  }, [
    doc,
    camera,
    assets,
    masks,
    liveBrushSession,
    activeGradientSession,
    activeCutoutStampSession,
    activeCropSession,
    compareOriginalLayerId,
    wandFeedback,
    brushRenderTick,
    showMaskOverlay,
    activeMaskTarget,
    selectedLayerIds,
    selectedGroupIds,
    activeToolId,
    toolParamsById,
    activeStroke,
    queuedRipStrokes,
    dragStart,
    dragCurrent,
    hoverCanvasPt,
    altPressed,
    viewportSize,
    workspaceMode,
    evaluatedVideoFrame,
    isPlaying,
    selectedClipIds,
    videoRenderTick,
  ]);

  const activeTool = toolRegistry.get(activeToolId);
  const cutGroupTools = useMemo(() => getToolsInGroup('cut'), []);
  const maskGroupTools = useMemo(() => getToolsInGroup('mask'), []);

  const isCropActive = activeToolId === 'photo-crop' && Boolean(activeCropSession);
  const isCutGroupActive = isCuttingToolId(activeToolId);
  const isMaskGroupActive = isMaskingToolId(activeToolId);
  const isBrushActive = activeToolId === 'mask-brush';
  const isGradientActive = activeToolId === 'mask-gradient';
  const isObjectMaskActive = activeToolId === 'mask-object';

  const ripParams = toolParamsById['rip-line'] ?? {};
  const freehandParams = toolParamsById['freehand-cut'] ?? {};
  const shapeCutParams = toolParamsById['shape-cut'] ?? {};
  const brushParams = toolParamsById['mask-brush'] ?? {};
  const gradParams = toolParamsById['mask-gradient'] ?? {};
  const objParams = toolParamsById['mask-object'] ?? {};

  const ripMode = String(ripParams.ripMode ?? 'single');
  const selectedGroup =
    selectedGroupIds.length === 1
      ? getGroupById(doc, selectedGroupIds[0])
      : undefined;
  const isCollectiveSelect =
    Boolean(selectedGroup) || selectedLayerIds.length > 1;
  const primarySelectedId =
    !isCollectiveSelect && selectedLayerIds.length === 1
      ? selectedLayerIds[0]
      : null;
  const showSelectHud =
    activeToolId === 'select-transform' &&
    (primarySelectedId !== null || isCollectiveSelect) &&
    doc.layers.length > 0;
  const showContextHud =
    isCropActive || isCutGroupActive || isMaskGroupActive || showSelectHud;
  const isProjectEmpty =
    doc.layers.length === 0 && (doc.timeline?.audioClips.length ?? 0) === 0;

  return (
    <main
      ref={containerRef}
      className="canvas-workspace"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        const files = Array.from(e.dataTransfer.files).filter(
          (f) =>
            f.type.startsWith('image/') ||
            f.type.startsWith('video/') ||
            f.type.startsWith('audio/') ||
            /\.(png|jpe?g|webp|gif|avif|mp4|m4v|mov|webm|mp3|m4a|wav|ogg|aac|flac)$/i.test(
              f.name
            )
        );
        if (files.length > 0) {
          void importMediaFiles(files);
        }
      }}
    >
      <canvas
        ref={canvasRef}
        className="workspace-canvas"
        style={{ cursor: activeTool?.cursor ?? 'default' }}
      />

      {missingMediaAssetIds.length > 0 && (
        <div className="relink-media-banner" role="alert">
          <AlertTriangle size={14} />
          <span>
            {missingMediaAssetIds.length} external media file
            {missingMediaAssetIds.length > 1 ? 's' : ''} offline (Lightweight Relink
            project)
          </span>
          <input
            ref={relinkInputRef}
            type="file"
            accept="video/*,audio/*,image/*"
            multiple
            hidden
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              if (list.length > 0) void relinkMediaFiles(list);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => relinkInputRef.current?.click()}
          >
            <Link2 size={12} />
            <span>Relink Media</span>
          </button>
        </div>
      )}

      {lastSnapshotFlashAt > 0 && (
        <div
          key={lastSnapshotFlashAt}
          className="snapshot-shutter-flash"
          aria-hidden="true"
        />
      )}

      {isDragOver && (
        <div className="dropzone-overlay">
          {workspaceMode === 'video'
            ? 'Drop photos, video clips, or audio tracks into the Video Studio'
            : 'Drop photos or video clips onto the craft table'}
        </div>
      )}

      {isProjectEmpty && (
        <div className="empty-welcome-card">
          <h2>Welcome to RavenScrap</h2>
          <p>
            Import your own photos, video clips, or audio tracks (or drop them anywhere
            on the table) to tear, mask, grade, layer, and animate scraps together.
          </p>
          <input
            ref={filePickerRef}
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
          <div className="welcome-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => filePickerRef.current?.click()}
            >
              <ImagePlus size={15} />
              <span>Import Media</span>
            </button>
            <button
              type="button"
              className="btn"
              onClick={loadSampleStarterPhotos}
            >
              <Sparkles size={15} />
              <span>Load 3 Sample Photos</span>
            </button>
          </div>
        </div>
      )}

      {/* Unified Contextual HUD stacked directly above the 4-slot Floating Tool Dock */}
      <div className="figma-bottom-hud">
        {showContextHud && (
          <div
            className={`floating-context-bar ${
              isCropActive
                ? 'hud-crop'
                : isCutGroupActive
                  ? 'hud-cut'
                  : isMaskGroupActive
                    ? 'hud-mask'
                    : ''
            }`}
            role="toolbar"
            aria-label={
              isCropActive
                ? 'Crop and Straighten controls'
                : isCutGroupActive
                  ? 'Cut tool options'
                  : isMaskGroupActive
                    ? 'Mask tool options'
                    : 'Selected piece quick actions'
            }
          >
            {isCropActive && activeCropSession ? (
              <>
                <div
                  className="crop-aspect-pills"
                  role="group"
                  aria-label="Crop aspect ratio presets"
                >
                  {CROP_ASPECT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`mini-chip ${
                        activeCropSession.aspectPreset === preset.id ? 'active' : ''
                      }`}
                      aria-pressed={activeCropSession.aspectPreset === preset.id}
                      onClick={() => setCropAspectPreset(preset.id)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <span className="hud-sep" />

                <label
                  className="crop-straighten-hud"
                  title="Straighten Angle (-45° to +45°)"
                >
                  <span className="crop-straighten-tag">Angle</span>
                  <input
                    type="range"
                    aria-label="Straighten photo angle in degrees"
                    min={-45}
                    max={45}
                    step={0.5}
                    value={activeCropSession.straightenDeg}
                    onChange={(e) => setCropStraightenDeg(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="crop-straighten-val"
                    title="Click to reset straighten angle to 0°"
                    onClick={() => setCropStraightenDeg(0)}
                  >
                    {activeCropSession.straightenDeg > 0 ? '+' : ''}
                    {activeCropSession.straightenDeg.toFixed(1)}°
                  </button>
                </label>

                <span className="hud-sep" />

                <button
                  type="button"
                  className={`mini-chip ${activeCropSession.useCleanEdge ? 'active' : ''}`}
                  aria-pressed={activeCropSession.useCleanEdge}
                  title="Switch to clean rectangular photo edge on apply"
                  onClick={() => setCropUseCleanEdge(!activeCropSession.useCleanEdge)}
                >
                  Clean Edge
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  title="Reset crop box to full original photo"
                  onClick={() => resetLayerCrop(activeCropSession.layerId)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Reset</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  title="Cancel Crop (Esc)"
                  onClick={cancelCropSession}
                >
                  <X size={12} aria-hidden="true" />
                  <span>Cancel</span>
                </button>

                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  title="Apply Crop (Enter)"
                  onClick={commitCropSession}
                >
                  <Check size={12} aria-hidden="true" />
                  <span>Apply</span>
                </button>
              </>
            ) : isCutGroupActive ? (
              <>
                <div
                  className="hud-subtool-seg seg-cut"
                  role="group"
                  aria-label="Cut sub-tools"
                >
                  {cutGroupTools.map((sub) => {
                    const SubIcon =
                      TOOL_ICON_MAP[sub.iconName] ?? MousePointer2;
                    const active = sub.id === activeToolId;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        className={`hud-subtool-pill ${active ? 'active' : ''}`}
                        title={`${sub.name} (${sub.shortcut})`}
                        onClick={() => setActiveTool(sub.id)}
                      >
                        <SubIcon size={12} strokeWidth={2.2} />
                        <span>{sub.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>

                <span className="hud-sep" />

                {activeToolId === 'rip-line' && (
                  <>
                    {(
                      [
                        { id: 'single', label: 'Single', tip: 'Instant Single Rip' },
                        {
                          id: 'multi',
                          label: 'Multi',
                          tip: 'Multi-Rip (queue multiple tear lines, then shatter together)',
                        },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        title={m.tip}
                        className={`mini-chip ${ripMode === m.id ? 'active' : ''}`}
                        onClick={() => setToolParam('rip-line', 'ripMode', m.id)}
                      >
                        {m.label}
                      </button>
                    ))}

                    {ripMode === 'multi' && (
                      <>
                        <span className="hud-sep" />
                        <span
                          style={{
                            fontSize: 11,
                            color: '#fde68a',
                            padding: '0 3px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {queuedRipStrokes.length === 0
                            ? 'Sketch lines'
                            : `${queuedRipStrokes.length} line${
                                queuedRipStrokes.length > 1 ? 's' : ''
                              }`}
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={queuedRipStrokes.length === 0}
                          onClick={executeQueuedMultiRip}
                        >
                          <Scissors size={12} />
                          <span>Rip All ({queuedRipStrokes.length})</span>
                        </button>
                        {queuedRipStrokes.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            title="Clear queued tear lines"
                            onClick={clearQueuedMultiRip}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </>
                    )}
                  </>
                )}

                {activeToolId === 'freehand-cut' &&
                  QUICK_CUT_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      title={m.tip}
                      className={`mini-chip ${
                        (freehandParams.cutMode ?? 'punch-and-split') === m.id
                          ? 'active'
                          : ''
                      }`}
                      onClick={() =>
                        setToolParam('freehand-cut', 'cutMode', m.id)
                      }
                    >
                      {m.label}
                    </button>
                  ))}

                {activeToolId === 'shape-cut' && (
                  <>
                    {QUICK_SHAPE_KINDS.map((sh) => (
                      <button
                        key={sh.id}
                        type="button"
                        className={`mini-chip ${
                          (shapeCutParams.shapeKind ?? 'ellipse') === sh.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('shape-cut', 'shapeKind', sh.id)
                        }
                      >
                        {sh.label}
                      </button>
                    ))}

                    <span className="hud-sep" />

                    {QUICK_CUT_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        title={m.tip}
                        className={`mini-chip ${
                          (shapeCutParams.cutMode ?? 'punch-and-split') === m.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('shape-cut', 'cutMode', m.id)
                        }
                      >
                        {m.label}
                      </button>
                    ))}
                  </>
                )}
              </>
            ) : isMaskGroupActive ? (
              <>
                <div
                  className="hud-subtool-seg seg-mask"
                  role="group"
                  aria-label="Mask sub-tools"
                >
                  {maskGroupTools.map((sub) => {
                    const SubIcon =
                      TOOL_ICON_MAP[sub.iconName] ?? MousePointer2;
                    const active = sub.id === activeToolId;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        className={`hud-subtool-pill ${active ? 'active' : ''}`}
                        title={`${sub.name} (${sub.shortcut})`}
                        onClick={() => setActiveTool(sub.id)}
                      >
                        <SubIcon size={12} strokeWidth={2.2} />
                        <span>{sub.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>

                <span className="hud-sep" />

                {isBrushActive && (
                  <>
                    <button
                      type="button"
                      className={`btn btn-sm ${
                        brushParams.brushMode !== 'erase' ? 'btn-mask-active' : ''
                      }`}
                      title="Paint Mask (+)"
                      onClick={() =>
                        setToolParam('mask-brush', 'brushMode', 'paint')
                      }
                    >
                      <Paintbrush size={12} />
                      <span>+</span>
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${
                        brushParams.brushMode === 'erase' ? 'btn-mask-active' : ''
                      }`}
                      title="Erase Mask (-)"
                      onClick={() =>
                        setToolParam('mask-brush', 'brushMode', 'erase')
                      }
                    >
                      <Eraser size={12} />
                      <span>-</span>
                    </button>

                    {QUICK_BRUSH_STYLES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`mini-chip chip-mask ${
                          (brushParams.brushStyle ?? 'soft-round') === st.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('mask-brush', 'brushStyle', st.id)
                        }
                      >
                        {st.label}
                      </button>
                    ))}
                  </>
                )}

                {isGradientActive && (
                  <>
                    {(
                      [
                        { id: 'linear', label: 'Linear' },
                        { id: 'radial', label: 'Radial' },
                        { id: 'reflected', label: 'Band' },
                      ] as const
                    ).map((k) => (
                      <button
                        key={k.id}
                        type="button"
                        className={`mini-chip chip-mask ${
                          (gradParams.gradientKind ?? 'linear') === k.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('mask-gradient', 'gradientKind', k.id)
                        }
                      >
                        {k.label}
                      </button>
                    ))}

                    <span className="hud-sep" />

                    {(
                      [
                        { id: 'add', label: '+ Reveal' },
                        { id: 'subtract', label: '− Fade' },
                        { id: 'replace', label: 'Replace' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`mini-chip chip-mask ${
                          (gradParams.gradientMode ?? 'add') === m.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('mask-gradient', 'gradientMode', m.id)
                        }
                      >
                        {m.label}
                      </button>
                    ))}

                    <button
                      type="button"
                      className={`btn btn-sm ${
                        gradParams.reversed ? 'btn-mask-active' : ''
                      }`}
                      title="Reverse Gradient Direction (X)"
                      onClick={() =>
                        setToolParam(
                          'mask-gradient',
                          'reversed',
                          !Boolean(gradParams.reversed)
                        )
                      }
                    >
                      <ArrowLeftRight size={12} />
                    </button>

                    {activeGradientSession && (
                      <button
                        type="button"
                        className="btn btn-sm btn-mask-primary"
                        title="Bake active gradient handles (Enter)"
                        onClick={clearActiveGradientSession}
                      >
                        <Check size={12} />
                        <span>Done</span>
                      </button>
                    )}
                  </>
                )}

                {isObjectMaskActive && (
                  <>
                    {(
                      [
                        { id: 'cutout', label: 'Cutouts' },
                        { id: 'wand', label: 'Wand' },
                        { id: 'lasso', label: 'Lasso' },
                        { id: 'shape', label: 'Shape' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`mini-chip chip-mask ${
                          (objParams.objectMethod ?? 'cutout') === m.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('mask-object', 'objectMethod', m.id)
                        }
                      >
                        {m.label}
                      </button>
                    ))}

                    <span className="hud-sep" />

                    {(
                      [
                        { id: 'replace', label: 'Replace' },
                        { id: 'add', label: '+ Add' },
                        { id: 'subtract', label: '− Punch' },
                        { id: 'intersect', label: '∩ Clip' },
                      ] as const
                    ).map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        className={`mini-chip chip-mask ${
                          (objParams.booleanMode ?? 'replace') === b.id
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setToolParam('mask-object', 'booleanMode', b.id)
                        }
                      >
                        {b.label}
                      </button>
                    ))}

                    {activeCutoutStampSession && (
                      <button
                        type="button"
                        className="btn btn-sm btn-mask-primary"
                        title="Bake active cutout stamp handles (Enter)"
                        onClick={clearActiveCutoutStampSession}
                      >
                        <Check size={12} />
                        <span>Done</span>
                      </button>
                    )}
                  </>
                )}

                <span className="hud-sep" />

                <button
                  type="button"
                  className={`btn btn-sm ${
                    showMaskOverlay ? 'btn-ruby-active' : ''
                  }`}
                  title="Toggle Ruby Red Mask Overlay (O)"
                  onClick={toggleMaskOverlay}
                >
                  <Eye size={12} />
                </button>

                {activeMaskTarget.kind === 'adjustment-mask' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Adjust Tone, Curves & Color for this mask"
                    onClick={() => setInspectorTab('develop')}
                  >
                    <Sliders size={12} />
                    <span>Develop</span>
                  </button>
                )}
              </>
            ) : selectedGroup ? (
              <>
                <span className="hud-group-badge" title={`Selected Group (${selectedLayerIds.length} layers)`}>
                  <Folder size={12} aria-hidden="true" />
                  <span>{selectedGroup.name}</span>
                </span>
                <span className="hud-sep" />
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Rotate Group 90 degrees counter-clockwise"
                  title="Rotate Group 90° CCW"
                  onClick={() => rotateSelectedLayers90('ccw')}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Rotate Group 90 degrees clockwise"
                  title="Rotate Group 90° CW"
                  onClick={() => rotateSelectedLayers90('cw')}
                >
                  <RotateCw size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Flip Group Horizontal"
                  title="Flip Group Horizontal"
                  onClick={() => flipSelectedLayers('x')}
                >
                  <FlipHorizontal2 size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Flip Group Vertical"
                  title="Flip Group Vertical"
                  onClick={() => flipSelectedLayers('y')}
                >
                  <FlipVertical2 size={13} aria-hidden="true" />
                </button>
                <span className="hud-sep" />
                <button
                  type="button"
                  className="btn btn-sm"
                  title="Ungroup Layers (Cmd/Ctrl+Shift+G)"
                  onClick={() => ungroupLayers(selectedGroup.id)}
                >
                  <Ungroup size={13} aria-hidden="true" />
                  <span>Ungroup</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Duplicate Group"
                  title="Duplicate Group (Cmd/Ctrl+D)"
                  onClick={duplicateSelectedLayer}
                >
                  <Copy size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  aria-label="Delete Group"
                  title="Delete Group (Backspace)"
                  onClick={deleteSelectedLayers}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </>
            ) : isCollectiveSelect ? (
              <>
                <span className="hud-group-badge">
                  <span>{selectedLayerIds.length} selected</span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  title="Group Selected Layers (Cmd/Ctrl+G)"
                  onClick={() => groupSelectedLayers()}
                >
                  <FolderPlus size={13} aria-hidden="true" />
                  <span>Group</span>
                </button>
                <span className="hud-sep" />
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Rotate Selection 90 degrees counter-clockwise"
                  title="Rotate 90° CCW"
                  onClick={() => rotateSelectedLayers90('ccw')}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Rotate Selection 90 degrees clockwise"
                  title="Rotate 90° CW"
                  onClick={() => rotateSelectedLayers90('cw')}
                >
                  <RotateCw size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Flip Selection Horizontal"
                  title="Flip Horizontal"
                  onClick={() => flipSelectedLayers('x')}
                >
                  <FlipHorizontal2 size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label="Flip Selection Vertical"
                  title="Flip Vertical"
                  onClick={() => flipSelectedLayers('y')}
                >
                  <FlipVertical2 size={13} aria-hidden="true" />
                </button>
                <span className="hud-sep" />
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  aria-label="Delete Selected Pieces"
                  title="Delete Selected (Backspace)"
                  onClick={deleteSelectedLayers}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </>
            ) : (
              primarySelectedId && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Crop & Straighten Photo (K)"
                    onClick={() => beginCropSession(primarySelectedId)}
                  >
                    <Crop size={13} aria-hidden="true" />
                    <span>Crop</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Rotate 90 degrees counter-clockwise"
                    title="Rotate 90° CCW"
                    onClick={() => rotateSelectedLayers90('ccw')}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Rotate 90 degrees clockwise"
                    title="Rotate 90° CW"
                    onClick={() => rotateSelectedLayers90('cw')}
                  >
                    <RotateCw size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Flip Horizontal"
                    title="Flip Horizontal"
                    onClick={() => flipSelectedLayers('x')}
                  >
                    <FlipHorizontal2 size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Flip Vertical"
                    title="Flip Vertical"
                    onClick={() => flipSelectedLayers('y')}
                  >
                    <FlipVertical2 size={13} aria-hidden="true" />
                  </button>
                  <span className="hud-sep" />
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Re-roll organic tear pattern seed"
                    onClick={() => rerollLayerEdgeSeed(primarySelectedId)}
                  >
                    <Dices size={13} aria-hidden="true" />
                    <span>Re-roll Edge</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Duplicate Piece"
                    title="Duplicate Piece (Cmd/Ctrl+D)"
                    onClick={duplicateSelectedLayer}
                  >
                    <Copy size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label="Delete Piece"
                    title="Delete Piece (Backspace)"
                    onClick={deleteSelectedLayers}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </>
              )
            )}
          </div>
        )}

        {/* Figma UI3 4-Slot Floating Bottom Tool Dock */}
        <ToolRail />
      </div>
    </main>
  );
};
