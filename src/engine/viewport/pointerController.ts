import type { FragmentLayer, Point2D, Transform2D } from '@core/document/types';
import { buildPresetShapeLoop, type CutoutMode, type PresetShapeKind } from '@core/geometry/cutAndRip';
import { canvasToSource } from '@core/geometry/polygon';
import {
  stampBrushDabOnMask,
  stampBrushSegmentOnMask,
  type BrushStrokeConfig,
  type BrushStyleId,
} from '@engine/brush/brushEngine';
import {
  hitTestGizmoHandles,
  hitTestLayers,
  type GizmoHandleType,
  type ViewportCamera,
} from '@engine/renderer/compositor';
import type { MaskRuntime } from '@engine/storage/maskStorage';
import type { EditorStoreState } from '@ui/store/useEditorStore';

type InteractionMode =
  | { kind: 'idle' }
  | {
      kind: 'pan';
      startScreen: Point2D;
      startPan: Point2D;
    }
  | {
      kind: 'pinch';
      initialMidScreen: Point2D;
      initialDist: number;
      initialCamera: ViewportCamera;
    }
  | {
      kind: 'move-layer';
      layerId: string;
      sessionKey: string;
      startCanvas: Point2D;
      initialTransform: Transform2D;
    }
  | {
      kind: 'gizmo-handle';
      layerId: string;
      handle: GizmoHandleType;
      sessionKey: string;
      initialTransform: Transform2D;
      anchorCanvas: Point2D;
      startCanvas: Point2D;
      startRadius: number;
      startAngle: number;
    }
  | {
      kind: 'draw-stroke';
      toolId: 'rip-line' | 'freehand-cut';
      points: Point2D[];
    }
  | {
      kind: 'draw-shape';
      startCanvas: Point2D;
      currentCanvas: Point2D;
    }
  | {
      kind: 'paint-mask';
      layer: FragmentLayer;
      mask: MaskRuntime;
      beforeCanvas: HTMLCanvasElement;
      config: BrushStrokeConfig;
      lastSourcePt: Point2D;
      dabState: { carryDist: number; dabCount: number };
    };

export class WorkspacePointerController {
  private getState: () => EditorStoreState;
  private activePointers = new Map<number, { pt: Point2D; pointerType: string }>();
  private mode: InteractionMode = { kind: 'idle' };
  private spacePressed = false;
  private penActive = false;

  constructor(getState: () => EditorStoreState) {
    this.getState = getState;
  }

  setSpacePressed(pressed: boolean): void {
    this.spacePressed = pressed;
  }

  private screenToCanvas(screenPt: Point2D): Point2D {
    const { camera } = this.getState();
    return [
      (screenPt[0] - camera.panX) / Math.max(0.05, camera.zoom),
      (screenPt[1] - camera.panY) / Math.max(0.05, camera.zoom),
    ];
  }

  private getLocalCoords(e: PointerEvent | WheelEvent, element: HTMLElement): Point2D {
    const rect = element.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  handlePointerLeave(): void {
    if (this.mode.kind === 'idle') {
      this.getState().setTransientGesture({ hoverCanvasPt: null });
    }
  }

  handleWheel(e: WheelEvent, element: HTMLElement): void {
    e.preventDefault();
    const state = this.getState();
    const screenPt = this.getLocalCoords(e, element);
    const { camera } = state;

    const isTrackpadPan = !e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) > 0;
    if (isTrackpadPan) {
      state.setCamera({
        panX: camera.panX - e.deltaX,
        panY: camera.panY - e.deltaY,
      });
      return;
    }

    const zoomFactor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0018));
    const nextZoom = Math.min(6.0, Math.max(0.08, camera.zoom * zoomFactor));
    const canvasX = (screenPt[0] - camera.panX) / camera.zoom;
    const canvasY = (screenPt[1] - camera.panY) / camera.zoom;

    state.setCamera({
      zoom: nextZoom,
      panX: screenPt[0] - canvasX * nextZoom,
      panY: screenPt[1] - canvasY * nextZoom,
    });
  }

  handlePointerDown(e: PointerEvent, element: HTMLElement): void {
    if (e.pointerType === 'pen') {
      this.penActive = true;
    } else if (e.pointerType === 'touch' && this.penActive) {
      return;
    }

    element.setPointerCapture(e.pointerId);
    const screenPt = this.getLocalCoords(e, element);
    this.activePointers.set(e.pointerId, { pt: screenPt, pointerType: e.pointerType });

    const state = this.getState();

    // Two-finger touch pinch-zoom & pan
    if (this.activePointers.size === 2) {
      const pts = Array.from(this.activePointers.values()).map((v) => v.pt);
      const mid: Point2D = [(pts[0][0] + pts[1][0]) * 0.5, (pts[0][1] + pts[1][1]) * 0.5];
      const dist = Math.max(10, Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]));

      // If a 1-finger brush stroke accidentally fired ms before finger 2 touched, revert mask cleanly!
      if (this.mode.kind === 'paint-mask') {
        const mCtx = this.mode.mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, this.mode.mask.width, this.mode.mask.height);
          mCtx.drawImage(this.mode.beforeCanvas, 0, 0);
          this.mode.mask.version++;
        }
        state.liveBrushSession?.dispose();
      }

      state.setTransientGesture({ activeStroke: [], dragStart: null, dragCurrent: null });
      this.mode = {
        kind: 'pinch',
        initialMidScreen: mid,
        initialDist: dist,
        initialCamera: { ...state.camera },
      };
      return;
    }

    if (this.activePointers.size > 2) return;

    if (e.button === 1 || this.spacePressed || state.activeToolId === 'pan-hand') {
      this.mode = {
        kind: 'pan',
        startScreen: screenPt,
        startPan: [state.camera.panX, state.camera.panY],
      };
      return;
    }

    if (e.button !== 0) return;

    const canvasPt = this.screenToCanvas(screenPt);
    state.setTransientGesture({ hoverCanvasPt: canvasPt, altPressed: e.altKey });
    const isTouch = e.pointerType === 'touch';
    const toolId = state.activeToolId;

    if (toolId === 'mask-brush') {
      // Target currently selected layer, or auto-select the topmost hit layer under the brush!
      let targetLayerId =
        state.selectedLayerIds.length > 0
          ? state.selectedLayerIds[state.selectedLayerIds.length - 1]
          : null;

      if (!targetLayerId) {
        const hit = hitTestLayers(state.document, canvasPt, false);
        if (hit) {
          state.selectLayers([hit.id]);
          targetLayerId = hit.id;
        }
      }

      if (!targetLayerId) {
        state.pushToast('Select or brush over an unlocked photo piece', 'info');
        return;
      }

      const sessionInfo = state.beginBrushSession(targetLayerId);
      if (!sessionInfo) return;

      const { layer, mask, beforeCanvas } = sessionInfo;
      const brushParams = this.getState().toolParamsById['mask-brush'] ?? {};
      const sizeCanvas = Number(brushParams.size ?? 72);
      const scaleAvg = Math.max(0.05, (layer.transform.scaleX + layer.transform.scaleY) * 0.5);
      const radiusSourcePx = Math.max(1.5, (sizeCanvas * 0.5) / scaleAvg);

      const rawMode = String(brushParams.brushMode ?? 'paint') as 'paint' | 'erase';
      const effectiveMode: 'paint' | 'erase' = e.altKey
        ? rawMode === 'paint'
          ? 'erase'
          : 'paint'
        : rawMode;

      const config: BrushStrokeConfig = {
        style: String(brushParams.brushStyle ?? 'soft-round') as BrushStyleId,
        radiusSourcePx,
        hardness: Number(brushParams.hardness ?? 30),
        flow: Number(brushParams.flow ?? 75) / 100,
        mode: effectiveMode,
      };

      const sourcePt = canvasToSource(canvasPt, layer.transform);
      stampBrushDabOnMask(mask, sourcePt, config, 0);
      state.notifyBrushDab();

      this.mode = {
        kind: 'paint-mask',
        layer,
        mask,
        beforeCanvas,
        config,
        lastSourcePt: sourcePt,
        dabState: { carryDist: 0, dabCount: 1 },
      };
      return;
    }

    if (toolId === 'select-transform') {
      if (state.selectedLayerIds.length === 1) {
        const selected = state.document.layers.find(
          (l) => l.id === state.selectedLayerIds[0]
        );
        if (selected && selected.visible && !selected.locked) {
          const handle = hitTestGizmoHandles(
            selected,
            canvasPt,
            state.camera.zoom,
            isTouch
          );
          if (handle) {
            const anchorCanvas: Point2D = [selected.transform.x, selected.transform.y];
            const dx = canvasPt[0] - anchorCanvas[0];
            const dy = canvasPt[1] - anchorCanvas[1];
            this.mode = {
              kind: 'gizmo-handle',
              layerId: selected.id,
              handle,
              sessionKey: `gizmo:${selected.id}:${Date.now()}`,
              initialTransform: { ...selected.transform },
              anchorCanvas,
              startCanvas: canvasPt,
              startRadius: Math.max(8 / state.camera.zoom, Math.hypot(dx, dy)),
              startAngle: Math.atan2(dy, dx),
            };
            return;
          }
        }
      }

      const hit = hitTestLayers(state.document, canvasPt, false);
      if (hit) {
        state.selectLayers([hit.id]);
        this.mode = {
          kind: 'move-layer',
          layerId: hit.id,
          sessionKey: `move:${hit.id}:${Date.now()}`,
          startCanvas: canvasPt,
          initialTransform: { ...hit.transform },
        };
      } else {
        state.selectLayers([]);
        this.mode = { kind: 'idle' };
      }
      return;
    }

    if (toolId === 'rip-line' || toolId === 'freehand-cut') {
      const pts: Point2D[] = [canvasPt];
      this.mode = {
        kind: 'draw-stroke',
        toolId,
        points: pts,
      };
      state.setTransientGesture({ activeStroke: pts });
      return;
    }

    if (toolId === 'shape-cut') {
      this.mode = {
        kind: 'draw-shape',
        startCanvas: canvasPt,
        currentCanvas: canvasPt,
      };
      state.setTransientGesture({
        dragStart: canvasPt,
        dragCurrent: canvasPt,
      });
    }
  }

  handlePointerMove(e: PointerEvent, element: HTMLElement): void {
    const screenPt = this.getLocalCoords(e, element);
    const state = this.getState();
    const canvasPt = this.screenToCanvas(screenPt);

    if (state.activeToolId === 'mask-brush') {
      state.setTransientGesture({ hoverCanvasPt: canvasPt, altPressed: e.altKey });
    }

    const tracked = this.activePointers.get(e.pointerId);
    if (!tracked) return;
    tracked.pt = screenPt;

    if (this.mode.kind === 'pinch' && this.activePointers.size >= 2) {
      const pts = Array.from(this.activePointers.values()).map((v) => v.pt);
      const mid: Point2D = [(pts[0][0] + pts[1][0]) * 0.5, (pts[0][1] + pts[1][1]) * 0.5];
      const dist = Math.max(10, Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]));

      const { initialCamera, initialMidScreen, initialDist } = this.mode;
      const nextZoom = Math.min(
        6.0,
        Math.max(0.08, initialCamera.zoom * (dist / initialDist))
      );
      const anchorCanvasX = (initialMidScreen[0] - initialCamera.panX) / initialCamera.zoom;
      const anchorCanvasY = (initialMidScreen[1] - initialCamera.panY) / initialCamera.zoom;

      state.setCamera({
        zoom: nextZoom,
        panX: mid[0] - anchorCanvasX * nextZoom,
        panY: mid[1] - anchorCanvasY * nextZoom,
      });
      return;
    }

    if (this.mode.kind === 'pan') {
      const dx = screenPt[0] - this.mode.startScreen[0];
      const dy = screenPt[1] - this.mode.startScreen[1];
      state.setCamera({
        panX: this.mode.startPan[0] + dx,
        panY: this.mode.startPan[1] + dy,
      });
      return;
    }

    if (this.mode.kind === 'paint-mask') {
      const sourcePt = canvasToSource(canvasPt, this.mode.layer.transform);
      stampBrushSegmentOnMask(
        this.mode.mask,
        this.mode.lastSourcePt,
        sourcePt,
        this.mode.config,
        this.mode.dabState
      );
      this.mode.lastSourcePt = sourcePt;
      state.notifyBrushDab();
      return;
    }

    if (this.mode.kind === 'move-layer') {
      const dx = canvasPt[0] - this.mode.startCanvas[0];
      const dy = canvasPt[1] - this.mode.startCanvas[1];
      const init = this.mode.initialTransform;
      state.updateLayerTransform(
        this.mode.layerId,
        (t) => ({
          ...t,
          x: init.x + dx,
          y: init.y + dy,
        }),
        this.mode.sessionKey
      );
      return;
    }

    if (this.mode.kind === 'gizmo-handle') {
      const {
        layerId,
        handle,
        sessionKey,
        initialTransform,
        anchorCanvas,
        startCanvas,
        startRadius,
        startAngle,
      } = this.mode;
      const dx = canvasPt[0] - anchorCanvas[0];
      const dy = canvasPt[1] - anchorCanvas[1];

      if (handle === 'rotate') {
        const currentAngle = Math.atan2(dy, dx);
        let nextRot = initialTransform.rotation + (currentAngle - startAngle);
        if (e.shiftKey) {
          const snap = Math.PI / 12;
          nextRot = Math.round(nextRot / snap) * snap;
        }
        state.updateLayerTransform(
          layerId,
          (t) => ({ ...t, rotation: nextRot }),
          sessionKey
        );
        return;
      }

      const selectParams = state.toolParamsById['select-transform'] ?? {};
      const lockAspect = e.shiftKey
        ? !Boolean(selectParams.lockAspect ?? true)
        : Boolean(selectParams.lockAspect ?? true);

      if (lockAspect) {
        const curRadius = Math.hypot(dx, dy);
        const ratio = Math.max(0.04, curRadius / startRadius);
        const nextSx = Math.min(16, Math.max(0.03, initialTransform.scaleX * ratio));
        const nextSy = Math.min(16, Math.max(0.03, initialTransform.scaleY * ratio));
        state.updateLayerTransform(
          layerId,
          (t) => ({ ...t, scaleX: nextSx, scaleY: nextSy }),
          sessionKey
        );
      } else {
        const cos = Math.cos(initialTransform.rotation);
        const sin = Math.sin(initialTransform.rotation);
        const sdx = startCanvas[0] - anchorCanvas[0];
        const sdy = startCanvas[1] - anchorCanvas[1];
        const startLocalX = Math.abs(sdx * cos + sdy * sin);
        const startLocalY = Math.abs(-sdx * sin + sdy * cos);
        const curLocalX = Math.abs(dx * cos + dy * sin);
        const curLocalY = Math.abs(-dx * sin + dy * cos);

        const ratioX = startLocalX > 4 ? Math.max(0.05, curLocalX / startLocalX) : 1;
        const ratioY = startLocalY > 4 ? Math.max(0.05, curLocalY / startLocalY) : 1;

        state.updateLayerTransform(
          layerId,
          (t) => ({
            ...t,
            scaleX: Math.min(16, Math.max(0.03, initialTransform.scaleX * ratioX)),
            scaleY: Math.min(16, Math.max(0.03, initialTransform.scaleY * ratioY)),
          }),
          sessionKey
        );
      }
      return;
    }

    if (this.mode.kind === 'draw-stroke') {
      const pts = this.mode.points;
      const last = pts[pts.length - 1];
      const minStep = 2.2 / Math.max(0.1, state.camera.zoom);
      if (!last || Math.hypot(canvasPt[0] - last[0], canvasPt[1] - last[1]) >= minStep) {
        const nextPts = [...pts, canvasPt];
        this.mode.points = nextPts;
        state.setTransientGesture({ activeStroke: nextPts });
      }
      return;
    }

    if (this.mode.kind === 'draw-shape') {
      this.mode.currentCanvas = canvasPt;
      state.setTransientGesture({ dragCurrent: canvasPt });
    }
  }

  handlePointerUp(e: PointerEvent, element: HTMLElement): void {
    if (element.hasPointerCapture(e.pointerId)) {
      element.releasePointerCapture(e.pointerId);
    }
    this.activePointers.delete(e.pointerId);
    if (e.pointerType === 'pen') {
      this.penActive = false;
    }

    const state = this.getState();

    if (this.mode.kind === 'paint-mask') {
      const { mask, beforeCanvas } = this.mode;
      this.mode = { kind: 'idle' };
      void state.commitBrushSession(mask, beforeCanvas);
      return;
    }

    if (this.mode.kind === 'draw-stroke') {
      const pts = this.mode.points;
      const toolId = this.mode.toolId;
      this.mode = { kind: 'idle' };
      state.setTransientGesture({ activeStroke: [] });

      if (pts.length >= 2 && toolId === 'rip-line') {
        const ripParams = state.toolParamsById['rip-line'] ?? {};
        const ripMode = String(ripParams.ripMode ?? 'single');
        if (ripMode === 'multi') {
          state.setTransientGesture({
            queuedRipStrokes: [...state.queuedRipStrokes, pts],
          });
        } else {
          state.applyRipStrokes([pts]);
        }
      } else if (pts.length >= 3 && toolId === 'freehand-cut') {
        const cutParams = state.toolParamsById['freehand-cut'] ?? {};
        const cutMode = String(cutParams.cutMode ?? 'punch-and-split') as CutoutMode;
        state.applyClosedLoopCut(pts, cutMode);
      }
      return;
    }

    if (this.mode.kind === 'draw-shape') {
      const { startCanvas, currentCanvas } = this.mode;
      this.mode = { kind: 'idle' };
      state.setTransientGesture({ dragStart: null, dragCurrent: null });

      const shapeParams = state.toolParamsById['shape-cut'] ?? {};
      const kind = String(shapeParams.shapeKind ?? 'ellipse') as PresetShapeKind;
      const cutMode = String(shapeParams.cutMode ?? 'punch-and-split') as CutoutMode;
      const loop = buildPresetShapeLoop(kind, startCanvas, currentCanvas);
      if (loop.length >= 3) {
        state.applyClosedLoopCut(loop, cutMode);
      }
      return;
    }

    if (this.activePointers.size === 0) {
      this.mode = { kind: 'idle' };
    }
  }
}
