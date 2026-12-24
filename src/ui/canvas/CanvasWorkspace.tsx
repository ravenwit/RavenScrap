import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Dices,
  Eraser,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  ImagePlus,
  Paintbrush,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { toolRegistry } from '@core/registries/registry';
import { renderViewportFrame } from '@engine/renderer/compositor';
import { WorkspacePointerController } from '@engine/viewport/pointerController';
import { ToolRail } from '@ui/toolbar/ToolRail';
import { useEditorStore } from '@ui/store/useEditorStore';

const QUICK_BRUSH_STYLES = [
  { id: 'soft-round', label: 'Soft' },
  { id: 'hard-round', label: 'Hard' },
  { id: 'chalk', label: 'Chalk' },
  { id: 'watercolor', label: 'Wash' },
  { id: 'stipple', label: 'Stipple' },
] as const;

export const CanvasWorkspace: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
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
  const brushRenderTick = useEditorStore((s) => s.brushRenderTick);
  const showMaskOverlay = useEditorStore((s) => s.showMaskOverlay);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  const activeStroke = useEditorStore((s) => s.activeStroke);
  const queuedRipStrokes = useEditorStore((s) => s.queuedRipStrokes);
  const dragStart = useEditorStore((s) => s.dragStart);
  const dragCurrent = useEditorStore((s) => s.dragCurrent);
  const hoverCanvasPt = useEditorStore((s) => s.hoverCanvasPt);
  const altPressed = useEditorStore((s) => s.altPressed);
  const viewportSize = useEditorStore((s) => s.viewportSize);

  const setViewportSize = useEditorStore((s) => s.setViewportSize);
  const importPhotoFiles = useEditorStore((s) => s.importPhotoFiles);
  const loadSampleStarterPhotos = useEditorStore((s) => s.loadSampleStarterPhotos);
  const executeQueuedMultiRip = useEditorStore((s) => s.executeQueuedMultiRip);
  const clearQueuedMultiRip = useEditorStore((s) => s.clearQueuedMultiRip);
  const flipSelectedLayers = useEditorStore((s) => s.flipSelectedLayers);
  const duplicateSelectedLayer = useEditorStore((s) => s.duplicateSelectedLayer);
  const deleteSelectedLayers = useEditorStore((s) => s.deleteSelectedLayers);
  const rerollLayerEdgeSeed = useEditorStore((s) => s.rerollLayerEdgeSeed);
  const setToolParam = useEditorStore((s) => s.setToolParam);
  const toggleMaskOverlay = useEditorStore((s) => s.toggleMaskOverlay);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setTransientGesture = useEditorStore((s) => s.setTransientGesture);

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
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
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

    const raf = requestAnimationFrame(() => {
      renderViewportFrame({
        ctx,
        cssWidth,
        cssHeight,
        dpr,
        document: doc,
        camera,
        assets,
        masks,
        cache: useEditorStore.getState().fragmentCache,
        liveBrushSession,
        showMaskOverlay,
        activeMaskTarget,
        selectedLayerIds,
        activeToolId,
        toolParams: toolParamsById[activeToolId] ?? {},
        activeStroke,
        queuedStrokes: queuedRipStrokes,
        dragStart,
        dragCurrent,
        hoverCanvasPt,
        altPressed,
      });
    });

    return () => cancelAnimationFrame(raf);
  }, [
    doc,
    camera,
    assets,
    masks,
    liveBrushSession,
    brushRenderTick,
    showMaskOverlay,
    activeMaskTarget,
    selectedLayerIds,
    activeToolId,
    toolParamsById,
    activeStroke,
    queuedRipStrokes,
    dragStart,
    dragCurrent,
    hoverCanvasPt,
    altPressed,
    viewportSize,
  ]);

  const activeTool = toolRegistry.get(activeToolId);
  const ripMode = String((toolParamsById['rip-line'] ?? {}).ripMode ?? 'single');
  const isMultiRipActive = activeToolId === 'rip-line' && ripMode === 'multi';
  const isBrushActive = activeToolId === 'mask-brush';
  const brushParams = toolParamsById['mask-brush'] ?? {};
  const primarySelectedId =
    selectedLayerIds.length === 1 ? selectedLayerIds[0] : null;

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
        const files = Array.from(e.dataTransfer.files).filter((f) =>
          f.type.startsWith('image/')
        );
        if (files.length > 0) {
          importPhotoFiles(files);
        }
      }}
    >
      <canvas
        ref={canvasRef}
        className="workspace-canvas"
        style={{ cursor: activeTool?.cursor ?? 'default' }}
      />

      {isDragOver && (
        <div className="dropzone-overlay">Drop photos onto the craft table</div>
      )}

      {doc.layers.length === 0 && (
        <div className="empty-welcome-card">
          <h2>Welcome to RavenScrap</h2>
          <p>
            Import your own photos (or drop them anywhere on the table), then draw
            rip lines or freehand cutouts to tear, mask, grade, and layer scraps together.
          </p>
          <input
            ref={filePickerRef}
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
          <div className="welcome-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => filePickerRef.current?.click()}
            >
              <ImagePlus size={15} />
              <span>Import Photos</span>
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

      {/* Contextual Action Pill stacked cleanly above the Figma UI3 Floating Tool Dock */}
      <div className="figma-bottom-hud">
        {(isMultiRipActive || isBrushActive || primarySelectedId) &&
          doc.layers.length > 0 && (
            <div className="floating-context-bar">
              {isMultiRipActive ? (
                <>
                  <span style={{ fontSize: 11.5, color: '#fde68a', padding: '0 4px' }}>
                    {queuedRipStrokes.length === 0
                      ? 'Sketch multiple tear lines, then tap Rip'
                      : `${queuedRipStrokes.length} tear line(s) ready`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={queuedRipStrokes.length === 0}
                    onClick={executeQueuedMultiRip}
                  >
                    <Scissors size={13} />
                    <span>Rip All ({queuedRipStrokes.length})</span>
                  </button>
                  {queuedRipStrokes.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Clear queued tear lines"
                      onClick={clearQueuedMultiRip}
                    >
                      <X size={13} />
                    </button>
                  )}
                </>
              ) : isBrushActive ? (
                <>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      brushParams.brushMode !== 'erase' ? 'btn-primary' : ''
                    }`}
                    title="Paint Mask (+)"
                    onClick={() => setToolParam('mask-brush', 'brushMode', 'paint')}
                  >
                    <Paintbrush size={12} />
                    <span>+</span>
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      brushParams.brushMode === 'erase' ? 'btn-primary' : ''
                    }`}
                    title="Erase Mask (-)"
                    onClick={() => setToolParam('mask-brush', 'brushMode', 'erase')}
                  >
                    <Eraser size={12} />
                    <span>-</span>
                  </button>

                  {QUICK_BRUSH_STYLES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      className={`mini-chip ${
                        (brushParams.brushStyle ?? 'soft-round') === st.id
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => setToolParam('mask-brush', 'brushStyle', st.id)}
                    >
                      {st.label}
                    </button>
                  ))}

                  <button
                    type="button"
                    className={`btn btn-sm ${showMaskOverlay ? 'btn-ruby-active' : ''}`}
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
              ) : (
                primarySelectedId && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Re-roll organic tear pattern seed"
                      onClick={() => rerollLayerEdgeSeed(primarySelectedId)}
                    >
                      <Dices size={13} />
                      <span>Re-roll Edge</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Flip Horizontal"
                      onClick={() => flipSelectedLayers('x')}
                    >
                      <FlipHorizontal2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Flip Vertical"
                      onClick={() => flipSelectedLayers('y')}
                    >
                      <FlipVertical2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Duplicate Piece (Cmd/Ctrl+D)"
                      onClick={duplicateSelectedLayer}
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      title="Delete Piece (Backspace)"
                      onClick={deleteSelectedLayers}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )
              )}
            </div>
          )}

        {/* Figma UI3 Floating Bottom Tool Dock */}
        <ToolRail />
      </div>
    </main>
  );
};
