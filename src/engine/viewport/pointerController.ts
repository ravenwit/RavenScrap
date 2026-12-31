import type { FragmentLayer, Point2D, Transform2D } from '@core/document/types';
import {
  getGroupById,
  getGroupMemberIds,
  isLayerEffectivelyLocked,
  isLayerEffectivelyVisible,
} from '@core/document/groups';
import {
  resizeCropRectByHandle,
  resolveCropAspectRatio,
  type CropHandleId,
  type CropRectSource,
} from '@core/geometry/crop';
import { buildPresetShapeLoop, type CutoutMode, type PresetShapeKind } from '@core/geometry/cutAndRip';
import {
  computeSelectionOBB,
  pointInOBB,
  rotateGroupTransforms,
  scaleGroupTransformsNonUniform,
  scaleGroupTransformsUniform,
  translateGroupTransforms,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import { canvasToSource, distance, pointInPolygon } from '@core/geometry/polygon';
import {
  stampBrushDabOnMask,
  stampBrushSegmentOnMask,
  type BrushStrokeConfig,
  type BrushStyleId,
} from '@engine/brush/brushEngine';
import {
  projectMidpointOnAxis,
  snapGradientEndpoint,
  type GradientGizmoHandle,
} from '@engine/mask/maskGradientEngine';
import type {
  MagicWandFloodSession,
  MaskBooleanMode,
} from '@engine/mask/maskShapeEngine';
import { evaluateVideoFrameAtTick } from '@core/timeline/evaluator';
import {
  hitTestCropHandles,
  hitTestGizmoHandles,
  hitTestLayers,
  hitTestOBBGizmoHandles,
  hitTestVideoClips,
  type GizmoHandleType,
  type ViewportCamera,
} from '@engine/renderer/compositor';
import type { MaskRuntime } from '@engine/storage/maskStorage';
import type {
  ActiveCutoutStampSession,
  ActiveGradientSession,
  EditorStoreState,
} from '@ui/store/useEditorStore';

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
      startScreen: Point2D;
      startCanvas: Point2D;
      initialTransform: Transform2D;
      isTouch: boolean;
      hasMoved: boolean;
    }
  | {
      kind: 'move-group';
      groupId?: string;
      sessionKey: string;
      startScreen: Point2D;
      startCanvas: Point2D;
      initialTransforms: Record<string, Transform2D>;
      isTouch: boolean;
      hasMoved: boolean;
    }
  | {
      kind: 'crop-handle';
      handle: CropHandleId;
      initialRect: CropRectSource;
      startSrc: Point2D;
      liveTransform: Transform2D;
      assetWidth: number;
      assetHeight: number;
      aspectRatio: number | null;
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
      kind: 'group-gizmo-handle';
      groupId?: string;
      handle: GizmoHandleType;
      sessionKey: string;
      initialTransforms: Record<string, Transform2D>;
      initialGroupRotation: number;
      anchorCanvas: Point2D;
      startCanvas: Point2D;
      startRadius: number;
      startAngle: number;
    }
  | {
      kind: 'move-stamp';
      mask: MaskRuntime;
      stepBeforeCanvas: HTMLCanvasElement;
      stepBeforeSession: ActiveCutoutStampSession;
      startCanvas: Point2D;
      initialTransform: Transform2D;
    }
  | {
      kind: 'stamp-gizmo-handle';
      mask: MaskRuntime;
      handle: GizmoHandleType;
      stepBeforeCanvas: HTMLCanvasElement;
      stepBeforeSession: ActiveCutoutStampSession;
      initialTransform: Transform2D;
      anchorCanvas: Point2D;
      startCanvas: Point2D;
      startRadius: number;
      startAngle: number;
    }
  | {
      kind: 'draw-stroke';
      toolId: 'rip-line' | 'freehand-cut' | 'mask-object-lasso';
      points: Point2D[];
      altKey: boolean;
    }
  | {
      kind: 'draw-shape';
      forMask: boolean;
      altKey: boolean;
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
    }
  | {
      kind: 'drag-gradient';
      mask: MaskRuntime;
      handle: GradientGizmoHandle | 'new';
      stepBeforeCanvas: HTMLCanvasElement;
      stepBeforeSession: ActiveGradientSession | null;
      initialStartCanvas: Point2D;
      initialEndCanvas: Point2D;
      startScreenPt: Point2D;
      hasMoved: boolean;
    }
  | {
      kind: 'wand-mask';
      mask: MaskRuntime;
      beforeCanvas: HTMLCanvasElement;
      wandSession: MagicWandFloodSession;
      seedScreen: Point2D;
      seedCanvas: Point2D;
      initialTolerance: number;
      currentTolerance: number;
      mode: MaskBooleanMode;
      featherMaskPx: number;
    };

export class WorkspacePointerController {
  private getState: () => EditorStoreState;
  private activePointers = new Map<number, { pt: Point2D; pointerType: string }>();
  private mode: InteractionMode = { kind: 'idle' };
  private spacePressed = false;
  private penActive = false;
  private lastClickInfo: { time: number; layerId: string; screenPt: Point2D } | null = null;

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

      // If a 1-finger mask gesture accidentally fired ms before finger 2 touched, revert mask cleanly!
      if (this.mode.kind === 'paint-mask') {
        const mCtx = this.mode.mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, this.mode.mask.width, this.mode.mask.height);
          mCtx.drawImage(this.mode.beforeCanvas, 0, 0);
          this.mode.mask.version++;
        }
        state.liveBrushSession?.dispose();
      } else if (this.mode.kind === 'drag-gradient') {
        const mCtx = this.mode.mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, this.mode.mask.width, this.mode.mask.height);
          mCtx.drawImage(this.mode.stepBeforeCanvas, 0, 0);
          this.mode.mask.version++;
        }
        state.clearActiveGradientSession();
      } else if (
        this.mode.kind === 'move-stamp' ||
        this.mode.kind === 'stamp-gizmo-handle'
      ) {
        const mCtx = this.mode.mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, this.mode.mask.width, this.mode.mask.height);
          mCtx.drawImage(this.mode.stepBeforeCanvas, 0, 0);
          this.mode.mask.version++;
        }
        state.liveBrushSession?.dispose();
      } else if (this.mode.kind === 'wand-mask') {
        const mCtx = this.mode.mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, this.mode.mask.width, this.mode.mask.height);
          mCtx.drawImage(this.mode.beforeCanvas, 0, 0);
          this.mode.mask.version++;
        }
        this.mode.wandSession.dispose();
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

    const isVideoMode = state.workspaceMode === 'video';
    const evalVideoFrame = isVideoMode
      ? evaluateVideoFrameAtTick(state.document, state.playheadTick)
      : null;

    const resolveEffectiveTransform = (layer: FragmentLayer): Transform2D => {
      if (isVideoMode && evalVideoFrame) {
        const ev = evalVideoFrame.videoClips.find((v) => v.layer.id === layer.id);
        if (ev) return ev.transform;
      }
      return layer.transform;
    };

    const resolveTargetMaskLayerId = (): string | null => {
      let targetLayerId =
        state.selectedLayerIds.length > 0
          ? state.selectedLayerIds[state.selectedLayerIds.length - 1]
          : null;
      if (!targetLayerId) {
        const hit =
          isVideoMode && evalVideoFrame
            ? hitTestVideoClips(evalVideoFrame, canvasPt, false, state.document)?.layer ?? null
            : hitTestLayers(state.document, canvasPt, false);
        if (hit) {
          state.selectLayers([hit.id]);
          targetLayerId = hit.id;
        }
      }
      return targetLayerId;
    };

    if (toolId === 'mask-brush') {
      const targetLayerId = resolveTargetMaskLayerId();
      if (!targetLayerId) {
        state.pushToast('Select or brush over an unlocked piece', 'info');
        return;
      }

      const sessionInfo = state.beginBrushSession(targetLayerId);
      if (!sessionInfo) return;

      const { layer, mask, beforeCanvas } = sessionInfo;
      const effectiveTransform = resolveEffectiveTransform(layer);
      const effectiveLayer: FragmentLayer = { ...layer, transform: effectiveTransform };
      const brushParams = this.getState().toolParamsById['mask-brush'] ?? {};
      const sizeCanvas = Number(brushParams.size ?? 72);
      const scaleAvg = Math.max(
        0.05,
        (effectiveTransform.scaleX + effectiveTransform.scaleY) * 0.5
      );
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

      const sourcePt = canvasToSource(canvasPt, effectiveTransform);
      stampBrushDabOnMask(mask, sourcePt, config, 0);
      state.notifyBrushDab();

      this.mode = {
        kind: 'paint-mask',
        layer: effectiveLayer,
        mask,
        beforeCanvas,
        config,
        lastSourcePt: sourcePt,
        dabState: { carryDist: 0, dabCount: 1 },
      };
      return;
    }

    if (toolId === 'mask-gradient') {
      const targetLayerId = resolveTargetMaskLayerId();
      if (!targetLayerId) {
        state.pushToast('Select or drag across a photo piece to add a gradient mask', 'info');
        return;
      }

      const hitRadius = (isTouch ? 24 : 12) / Math.max(0.05, state.camera.zoom);
      const gradInfo = state.beginOrResumeGradientSession(
        targetLayerId,
        canvasPt,
        hitRadius
      );
      if (!gradInfo) return;

      this.mode = {
        kind: 'drag-gradient',
        mask: gradInfo.mask,
        handle: gradInfo.handle,
        stepBeforeCanvas: gradInfo.stepBeforeCanvas,
        stepBeforeSession: gradInfo.stepBeforeSession,
        initialStartCanvas: gradInfo.initialStartCanvas,
        initialEndCanvas: gradInfo.initialEndCanvas,
        startScreenPt: screenPt,
        hasMoved: gradInfo.handle !== 'new',
      };
      return;
    }

    if (toolId === 'mask-object') {
      const objParams = state.toolParamsById['mask-object'] ?? {};
      const method = String(objParams.objectMethod ?? 'cutout');

      if (method === 'cutout') {
        const stampSess = state.activeCutoutStampSession;
        if (stampSess) {
          const srcLayer = state.document.layers.find(
            (l) => l.id === stampSess.sourceLayerId
          );
          if (srcLayer) {
            const proxyLayer: FragmentLayer = {
              ...srcLayer,
              visible: true,
              locked: false,
              transform: stampSess.stampTransform,
            };
            const handle = hitTestGizmoHandles(
              proxyLayer,
              canvasPt,
              state.camera.zoom,
              isTouch
            );
            if (handle) {
              const dragInfo = state.beginCutoutStampTransformDrag();
              if (dragInfo) {
                const anchorCanvas: Point2D = [
                  dragInfo.initialStampTransform.x,
                  dragInfo.initialStampTransform.y,
                ];
                const dx = canvasPt[0] - anchorCanvas[0];
                const dy = canvasPt[1] - anchorCanvas[1];
                this.mode = {
                  kind: 'stamp-gizmo-handle',
                  mask: dragInfo.mask,
                  handle,
                  stepBeforeCanvas: dragInfo.stepBeforeCanvas,
                  stepBeforeSession: dragInfo.stepBeforeSession,
                  initialTransform: { ...dragInfo.initialStampTransform },
                  anchorCanvas,
                  startCanvas: canvasPt,
                  startRadius: Math.max(
                    8 / state.camera.zoom,
                    Math.hypot(dx, dy)
                  ),
                  startAngle: Math.atan2(dy, dx),
                };
                return;
              }
            }

            const srcPt = canvasToSource(canvasPt, stampSess.stampTransform);
            if (pointInPolygon(srcPt, srcLayer.mask)) {
              const dragInfo = state.beginCutoutStampTransformDrag();
              if (dragInfo) {
                this.mode = {
                  kind: 'move-stamp',
                  mask: dragInfo.mask,
                  stepBeforeCanvas: dragInfo.stepBeforeCanvas,
                  stepBeforeSession: dragInfo.stepBeforeSession,
                  startCanvas: canvasPt,
                  initialTransform: { ...dragInfo.initialStampTransform },
                };
                return;
              }
            }
          }
        }

        // Clicked outside active stamp gizmo: allow direct 1-click stamping from any cutout on canvas!
        const picked =
          isVideoMode && evalVideoFrame
            ? hitTestVideoClips(evalVideoFrame, canvasPt, true, state.document)?.layer ?? null
            : hitTestLayers(state.document, canvasPt, true);
        const targetLayerId =
          state.selectedLayerIds.length > 0
            ? state.selectedLayerIds[state.selectedLayerIds.length - 1]
            : null;

        if (picked && targetLayerId) {
          const rawBool = String(
            objParams.booleanMode ?? 'replace'
          ) as MaskBooleanMode;
          const effectiveMode: MaskBooleanMode = e.altKey
            ? rawBool === 'subtract'
              ? 'add'
              : 'subtract'
            : rawBool;
          state.applyLayerSilhouetteToMask({
            targetLayerId,
            sourceLayerId: picked.id,
            mode: effectiveMode,
            featherCanvasPx: Number(objParams.feather ?? 1),
          });
        } else if (
          picked &&
          !targetLayerId &&
          !isLayerEffectivelyLocked(state.document, picked)
        ) {
          state.selectLayers([picked.id]);
          state.pushToast(
            `Selected "${picked.name}" — now pick a cutout in the Cutouts list (or click one on canvas) to mask it`,
            'info'
          );
        } else if (stampSess) {
          state.clearActiveCutoutStampSession();
        }
        return;
      }

      if (method === 'lasso') {
        const pts: Point2D[] = [canvasPt];
        this.mode = {
          kind: 'draw-stroke',
          toolId: 'mask-object-lasso',
          points: pts,
          altKey: e.altKey,
        };
        state.setTransientGesture({ activeStroke: pts });
        return;
      }

      if (method === 'shape') {
        this.mode = {
          kind: 'draw-shape',
          forMask: true,
          altKey: e.altKey,
          startCanvas: canvasPt,
          currentCanvas: canvasPt,
        };
        state.setTransientGesture({
          dragStart: canvasPt,
          dragCurrent: canvasPt,
        });
        return;
      }

      // Magic Object Wand click / live tolerance scrub
      let targetLayerId =
        state.selectedLayerIds.length > 0
          ? state.selectedLayerIds[state.selectedLayerIds.length - 1]
          : null;
      const hitUnderCursor =
        isVideoMode && evalVideoFrame
          ? hitTestVideoClips(evalVideoFrame, canvasPt, false, state.document)?.layer ?? null
          : hitTestLayers(state.document, canvasPt, false);
      const selectedLayer = targetLayerId
        ? state.document.layers.find((l) => l.id === targetLayerId)
        : undefined;
      const insideSelected = Boolean(
        selectedLayer &&
          isLayerEffectivelyVisible(
            state.document,
            selectedLayer,
            isVideoMode ? 'video' : 'photo'
          ) &&
          !isLayerEffectivelyLocked(state.document, selectedLayer) &&
          pointInPolygon(
            canvasToSource(canvasPt, resolveEffectiveTransform(selectedLayer)),
            selectedLayer.mask
          )
      );

      if ((!targetLayerId || !insideSelected) && hitUnderCursor) {
        state.selectLayers([hitUnderCursor.id]);
        targetLayerId = hitUnderCursor.id;
      }

      if (!targetLayerId) {
        state.pushToast('Click on an object inside an unlocked photo piece', 'info');
        return;
      }

      const wandInfo = state.beginMagicWandSession(targetLayerId, canvasPt, e.altKey);
      if (!wandInfo) return;

      this.mode = {
        kind: 'wand-mask',
        mask: wandInfo.mask,
        beforeCanvas: wandInfo.beforeCanvas,
        wandSession: wandInfo.wandSession,
        seedScreen: screenPt,
        seedCanvas: canvasPt,
        initialTolerance: wandInfo.initialTolerance,
        currentTolerance: wandInfo.initialTolerance,
        mode: wandInfo.mode,
        featherMaskPx: wandInfo.featherMaskPx,
      };
      return;
    }

    if (toolId === 'photo-crop') {
      const cropSess = state.activeCropSession;
      if (cropSess) {
        const liveTransform: Transform2D = {
          ...cropSess.referenceTransform,
          rotation:
            cropSess.referenceTransform.rotation +
            (cropSess.straightenDeg * Math.PI) / 180,
        };
        const hitHandle = hitTestCropHandles(
          {
            layerId: cropSess.layerId,
            assetId: '',
            assetWidth: cropSess.assetWidth,
            assetHeight: cropSess.assetHeight,
            liveTransform,
            rect: cropSess.rect,
            straightenDeg: cropSess.straightenDeg,
            activeHandle: cropSess.activeHandle,
          },
          canvasPt,
          state.camera.zoom,
          isTouch
        );
        if (hitHandle) {
          state.setCropActiveHandle(hitHandle);
          this.mode = {
            kind: 'crop-handle',
            handle: hitHandle,
            initialRect: { ...cropSess.rect },
            startSrc: canvasToSource(canvasPt, liveTransform),
            liveTransform,
            assetWidth: cropSess.assetWidth,
            assetHeight: cropSess.assetHeight,
            aspectRatio: resolveCropAspectRatio(
              cropSess.aspectPreset,
              cropSess.assetWidth,
              cropSess.assetHeight
            ),
          };
          return;
        }
      }

      // Clicking outside active crop box onto another photo switches crop target cleanly
      const hitTarget =
        isVideoMode && evalVideoFrame
          ? hitTestVideoClips(evalVideoFrame, canvasPt, false, state.document)?.layer ?? null
          : hitTestLayers(state.document, canvasPt, false);
      if (hitTarget) {
        if (cropSess && cropSess.layerId !== hitTarget.id) {
          state.commitCropSession();
        }
        state.beginCropSession(hitTarget.id);
      } else if (!cropSess) {
        state.pushToast('Click on an unlocked photo or video piece to crop it', 'info');
      }
      return;
    }

    if (toolId === 'select-transform') {
      const collectUnlockedEntries = (ids: readonly string[]): TransformTargetEntry[] => {
        const setIds = new Set(ids);
        if (isVideoMode && evalVideoFrame) {
          return evalVideoFrame.videoClips
            .filter(
              (ev) =>
                setIds.has(ev.layer.id) &&
                !isLayerEffectivelyLocked(state.document, ev.layer) &&
                !ev.track.locked
            )
            .map((ev) => ({
              id: ev.layer.id,
              mask: ev.layer.mask,
              transform: ev.transform,
            }));
        }
        return state.document.layers
          .filter(
            (l) =>
              setIds.has(l.id) &&
              isLayerEffectivelyVisible(state.document, l, 'photo') &&
              !isLayerEffectivelyLocked(state.document, l)
          )
          .map((l) => ({
            id: l.id,
            mask: l.mask,
            transform: l.transform,
          }));
      };

      const activeSelectedGroup =
        state.selectedGroupIds.length === 1
          ? getGroupById(state.document, state.selectedGroupIds[0])
          : undefined;
      const useGroupGizmo =
        Boolean(activeSelectedGroup) || state.selectedLayerIds.length > 1;
      const activeUnlockedEntries = useGroupGizmo
        ? collectUnlockedEntries(state.selectedLayerIds)
        : [];
      const activeGroupOBB =
        useGroupGizmo && activeUnlockedEntries.length > 0
          ? computeSelectionOBB(activeUnlockedEntries, activeSelectedGroup?.rotation ?? 0)
          : null;

      // 1. Hit-test active transform gizmo handles FIRST
      if (useGroupGizmo && activeGroupOBB) {
        const handle = hitTestOBBGizmoHandles(
          activeGroupOBB,
          canvasPt,
          state.camera.zoom,
          isTouch
        );
        if (handle) {
          const initialTransforms: Record<string, Transform2D> = {};
          for (const entry of activeUnlockedEntries) {
            initialTransforms[entry.id] = { ...entry.transform };
          }
          const anchorCanvas: Point2D = [
            activeGroupOBB.center[0],
            activeGroupOBB.center[1],
          ];
          const dx = canvasPt[0] - anchorCanvas[0];
          const dy = canvasPt[1] - anchorCanvas[1];
          this.mode = {
            kind: 'group-gizmo-handle',
            groupId: activeSelectedGroup?.id,
            handle,
            sessionKey: `ggizmo:${activeSelectedGroup?.id ?? 'multi'}:${Date.now()}`,
            initialTransforms,
            initialGroupRotation: activeSelectedGroup?.rotation ?? 0,
            anchorCanvas,
            startCanvas: canvasPt,
            startRadius: Math.max(8 / state.camera.zoom, Math.hypot(dx, dy)),
            startAngle: Math.atan2(dy, dx),
          };
          return;
        }
      } else if (!useGroupGizmo && state.selectedLayerIds.length === 1) {
        const selected = state.document.layers.find(
          (l) => l.id === state.selectedLayerIds[0]
        );
        const evSelected =
          isVideoMode && evalVideoFrame
            ? evalVideoFrame.videoClips.find((v) => v.layer.id === selected?.id)
            : undefined;
        const canManipulate = isVideoMode
          ? Boolean(
              evSelected &&
                !isLayerEffectivelyLocked(state.document, evSelected.layer) &&
                !evSelected.track.locked
            )
          : Boolean(
              selected &&
                isLayerEffectivelyVisible(state.document, selected, 'photo') &&
                !isLayerEffectivelyLocked(state.document, selected)
            );

        if (selected && canManipulate) {
          const activeTransform = evSelected ? evSelected.transform : selected.transform;
          const handle = hitTestGizmoHandles(
            selected,
            canvasPt,
            state.camera.zoom,
            isTouch,
            activeTransform,
            isVideoMode
          );
          if (handle) {
            const anchorCanvas: Point2D = [activeTransform.x, activeTransform.y];
            const dx = canvasPt[0] - anchorCanvas[0];
            const dy = canvasPt[1] - anchorCanvas[1];
            this.mode = {
              kind: 'gizmo-handle',
              layerId: selected.id,
              handle,
              sessionKey: `gizmo:${selected.id}:${Date.now()}`,
              initialTransform: { ...activeTransform },
              anchorCanvas,
              startCanvas: canvasPt,
              startRadius: Math.max(8 / state.camera.zoom, Math.hypot(dx, dy)),
              startAngle: Math.atan2(dy, dx),
            };
            return;
          }
        }
      }

      // 2. Hit-test top-most unlocked visible piece on canvas
      const hitEv =
        isVideoMode && evalVideoFrame
          ? hitTestVideoClips(evalVideoFrame, canvasPt, false, state.document)
          : null;
      const hitLayer = isVideoMode
        ? hitEv?.layer ?? null
        : hitTestLayers(state.document, canvasPt, false);

      const now = Date.now();
      const isDoubleClick = Boolean(
        hitLayer &&
          this.lastClickInfo &&
          this.lastClickInfo.layerId === hitLayer.id &&
          now - this.lastClickInfo.time <= 360 &&
          distance(screenPt, this.lastClickInfo.screenPt) <= 10
      );
      this.lastClickInfo = hitLayer
        ? { time: now, layerId: hitLayer.id, screenPt }
        : null;

      if (hitLayer) {
        const directSelectChild = isDoubleClick || e.metaKey || e.ctrlKey;
        const hitGroup = hitLayer.groupId
          ? getGroupById(state.document, hitLayer.groupId)
          : undefined;

        const alreadyEditingChildInSameGroup = Boolean(
          hitGroup &&
            state.selectedGroupIds.length === 0 &&
            state.selectedLayerIds.length === 1 &&
            state.document.layers.find((l) => l.id === state.selectedLayerIds[0])?.groupId ===
              hitGroup.id
        );

        // Shift+Click toggles piece (or its group) in multi-selection
        if (e.shiftKey) {
          const toggleIds =
            hitGroup && !directSelectChild
              ? getGroupMemberIds(state.document, hitGroup.id)
              : [hitLayer.id];
          const allSelected = toggleIds.every((id) => state.selectedLayerIds.includes(id));
          const nextIds = allSelected
            ? state.selectedLayerIds.filter((id) => !toggleIds.includes(id))
            : Array.from(new Set([...state.selectedLayerIds, ...toggleIds]));
          state.selectLayers(nextIds);
          this.mode = { kind: 'idle' };
          return;
        }

        // Single-click on a grouped scrap selects and drags the entire Group (Photoshop / Figma feel)
        if (hitGroup && !directSelectChild && !alreadyEditingChildInSameGroup) {
          state.selectGroup(hitGroup.id);
          const groupMembers = collectUnlockedEntries(
            getGroupMemberIds(state.document, hitGroup.id)
          );
          if (groupMembers.length > 0) {
            const initialTransforms: Record<string, Transform2D> = {};
            for (const entry of groupMembers) {
              initialTransforms[entry.id] = { ...entry.transform };
            }
            this.mode = {
              kind: 'move-group',
              groupId: hitGroup.id,
              sessionKey: `gmove:${hitGroup.id}:${Date.now()}`,
              startScreen: screenPt,
              startCanvas: canvasPt,
              initialTransforms,
              isTouch,
              hasMoved: false,
            };
          } else {
            this.mode = { kind: 'idle' };
          }
          return;
        }

        // Dragging an already multi-selected piece moves the entire multi-selection together
        if (
          !directSelectChild &&
          state.selectedLayerIds.length > 1 &&
          state.selectedLayerIds.includes(hitLayer.id)
        ) {
          const entries = collectUnlockedEntries(state.selectedLayerIds);
          if (entries.length > 1) {
            const initialTransforms: Record<string, Transform2D> = {};
            for (const entry of entries) {
              initialTransforms[entry.id] = { ...entry.transform };
            }
            this.mode = {
              kind: 'move-group',
              groupId: activeSelectedGroup?.id,
              sessionKey: `mmove:${Date.now()}`,
              startScreen: screenPt,
              startCanvas: canvasPt,
              initialTransforms,
              isTouch,
              hasMoved: false,
            };
            return;
          }
        }

        // Individual layer click (ungrouped, double-click, Cmd/Ctrl+click, or sibling inside open group)
        if (isVideoMode && hitEv) {
          state.selectClips([hitEv.clip.id]);
          this.mode = {
            kind: 'move-layer',
            layerId: hitEv.layer.id,
            sessionKey: `vmove:${hitEv.clip.id}:${Date.now()}`,
            startScreen: screenPt,
            startCanvas: canvasPt,
            initialTransform: { ...hitEv.transform },
            isTouch,
            hasMoved: false,
          };
        } else {
          state.selectLayers([hitLayer.id]);
          this.mode = {
            kind: 'move-layer',
            layerId: hitLayer.id,
            sessionKey: `move:${hitLayer.id}:${Date.now()}`,
            startScreen: screenPt,
            startCanvas: canvasPt,
            initialTransform: { ...hitLayer.transform },
            isTouch,
            hasMoved: false,
          };
        }
        return;
      }

      // 3. Clicked empty space inside active Group/Multi-Selection OBB -> drag the group smoothly!
      if (useGroupGizmo && activeGroupOBB && pointInOBB(canvasPt, activeGroupOBB)) {
        const initialTransforms: Record<string, Transform2D> = {};
        for (const entry of activeUnlockedEntries) {
          initialTransforms[entry.id] = { ...entry.transform };
        }
        this.mode = {
          kind: 'move-group',
          groupId: activeSelectedGroup?.id,
          sessionKey: `gmove:${activeSelectedGroup?.id ?? 'multi'}:${Date.now()}`,
          startScreen: screenPt,
          startCanvas: canvasPt,
          initialTransforms,
          isTouch,
          hasMoved: false,
        };
        return;
      }

      state.selectLayers([]);
      if (isVideoMode) {
        state.selectClips([]);
      }
      this.mode = { kind: 'idle' };
      return;
    }

    if (toolId === 'rip-line' || toolId === 'freehand-cut') {
      const pts: Point2D[] = [canvasPt];
      this.mode = {
        kind: 'draw-stroke',
        toolId,
        points: pts,
        altKey: e.altKey,
      };
      state.setTransientGesture({ activeStroke: pts });
      return;
    }

    if (toolId === 'shape-cut') {
      this.mode = {
        kind: 'draw-shape',
        forMask: false,
        altKey: e.altKey,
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

    if (
      state.activeToolId === 'mask-brush' ||
      state.activeToolId === 'mask-object' ||
      state.activeToolId === 'mask-gradient'
    ) {
      state.setTransientGesture({ hoverCanvasPt: canvasPt, altPressed: e.altKey });
    }

    const tracked = this.activePointers.get(e.pointerId);
    if (!tracked) {
      if (state.activeToolId === 'photo-crop' && state.activeCropSession) {
        const cropSess = state.activeCropSession;
        const liveTransform: Transform2D = {
          ...cropSess.referenceTransform,
          rotation:
            cropSess.referenceTransform.rotation +
            (cropSess.straightenDeg * Math.PI) / 180,
        };
        const hovered = hitTestCropHandles(
          {
            layerId: cropSess.layerId,
            assetId: '',
            assetWidth: cropSess.assetWidth,
            assetHeight: cropSess.assetHeight,
            liveTransform,
            rect: cropSess.rect,
            straightenDeg: cropSess.straightenDeg,
            activeHandle: cropSess.activeHandle,
          },
          canvasPt,
          state.camera.zoom,
          false
        );
        if (hovered !== cropSess.activeHandle) {
          state.setCropActiveHandle(hovered);
        }
      }
      return;
    }
    tracked.pt = screenPt;

    if (this.mode.kind === 'crop-handle') {
      const pointerSrc = canvasToSource(canvasPt, this.mode.liveTransform);
      const nextRect = resizeCropRectByHandle({
        initialRect: this.mode.initialRect,
        handle: this.mode.handle,
        pointerSrc,
        startSrc: this.mode.startSrc,
        assetWidth: this.mode.assetWidth,
        assetHeight: this.mode.assetHeight,
        aspectRatio: this.mode.aspectRatio,
      });
      state.updateCropSessionRect(nextRect, this.mode.handle);
      return;
    }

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

    if (this.mode.kind === 'drag-gradient') {
      const { handle, initialStartCanvas, initialEndCanvas, startScreenPt } = this.mode;
      if (!this.mode.hasMoved && distance(screenPt, startScreenPt) >= 4) {
        this.mode.hasMoved = true;
      }
      if (!this.mode.hasMoved) return;

      if (handle === 'new' || handle === 'end') {
        const nextEnd = e.shiftKey
          ? snapGradientEndpoint(initialStartCanvas, canvasPt)
          : canvasPt;
        state.updateLiveGradientDrag({
          startCanvas: initialStartCanvas,
          endCanvas: nextEnd,
          activeHandle: 'end',
        });
      } else if (handle === 'start') {
        const nextStart = e.shiftKey
          ? snapGradientEndpoint(initialEndCanvas, canvasPt)
          : canvasPt;
        state.updateLiveGradientDrag({
          startCanvas: nextStart,
          endCanvas: initialEndCanvas,
          activeHandle: 'start',
        });
      } else if (handle === 'midpoint') {
        const nextMid = projectMidpointOnAxis(
          initialStartCanvas,
          initialEndCanvas,
          canvasPt
        );
        state.updateLiveGradientDrag({
          startCanvas: initialStartCanvas,
          endCanvas: initialEndCanvas,
          midpoint: nextMid,
          activeHandle: 'midpoint',
        });
      }
      return;
    }

    if (this.mode.kind === 'wand-mask') {
      const dxScreen = screenPt[0] - this.mode.seedScreen[0];
      let nextTol = this.mode.initialTolerance;
      if (dxScreen > 5) {
        nextTol = Math.min(100, Math.max(2, this.mode.initialTolerance + (dxScreen - 5) * 0.35));
      } else if (dxScreen < -5) {
        nextTol = Math.min(100, Math.max(2, this.mode.initialTolerance + (dxScreen + 5) * 0.35));
      }
      this.mode.currentTolerance = nextTol;

      state.updateMagicWandDrag({
        mask: this.mode.mask,
        beforeCanvas: this.mode.beforeCanvas,
        wandSession: this.mode.wandSession,
        seedCanvas: this.mode.seedCanvas,
        currentCanvas: canvasPt,
        tolerance: nextTol,
        mode: this.mode.mode,
        featherMaskPx: this.mode.featherMaskPx,
      });
      return;
    }

    const applyModeTransform = (
      layerId: string,
      updater: (t: Transform2D) => Transform2D,
      sessionKey: string
    ) => {
      if (state.workspaceMode === 'video') {
        state.updateVideoTransformInteractive(layerId, updater, sessionKey);
      } else {
        state.updateLayerTransform(layerId, updater, sessionKey);
      }
    };

    if (this.mode.kind === 'move-layer') {
      if (!this.mode.hasMoved) {
        const deadzone = this.mode.isTouch ? 6 : 3;
        if (distance(screenPt, this.mode.startScreen) < deadzone) {
          return;
        }
        this.mode.hasMoved = true;
      }
      const dx = canvasPt[0] - this.mode.startCanvas[0];
      const dy = canvasPt[1] - this.mode.startCanvas[1];
      const init = this.mode.initialTransform;
      applyModeTransform(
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
        applyModeTransform(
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
        applyModeTransform(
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

        applyModeTransform(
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

    if (this.mode.kind === 'move-group') {
      if (!this.mode.hasMoved) {
        const deadzone = this.mode.isTouch ? 6 : 3;
        if (distance(screenPt, this.mode.startScreen) < deadzone) {
          return;
        }
        this.mode.hasMoved = true;
      }
      const dx = canvasPt[0] - this.mode.startCanvas[0];
      const dy = canvasPt[1] - this.mode.startCanvas[1];
      const nextMap = translateGroupTransforms(this.mode.initialTransforms, dx, dy);
      state.transformSelectionInteractive(nextMap, {
        label: 'Move Group',
        coalesceKey: this.mode.sessionKey,
      });
      return;
    }

    if (this.mode.kind === 'group-gizmo-handle') {
      const {
        groupId,
        handle,
        sessionKey,
        initialTransforms,
        initialGroupRotation,
        anchorCanvas,
        startCanvas,
        startRadius,
        startAngle,
      } = this.mode;
      const dx = canvasPt[0] - anchorCanvas[0];
      const dy = canvasPt[1] - anchorCanvas[1];

      if (handle === 'rotate') {
        const currentAngle = Math.atan2(dy, dx);
        let delta = currentAngle - startAngle;
        if (e.shiftKey) {
          const snap = Math.PI / 12;
          const snappedRot = Math.round((initialGroupRotation + delta) / snap) * snap;
          delta = snappedRot - initialGroupRotation;
        }
        const nextMap = rotateGroupTransforms(initialTransforms, anchorCanvas, delta);
        state.transformSelectionInteractive(nextMap, {
          label: 'Rotate Group',
          coalesceKey: sessionKey,
          groupId,
          nextGroupRotation: groupId ? initialGroupRotation + delta : undefined,
        });
        return;
      }

      const selectParams = state.toolParamsById['select-transform'] ?? {};
      const lockAspect = e.shiftKey
        ? !Boolean(selectParams.lockAspect ?? true)
        : Boolean(selectParams.lockAspect ?? true);

      if (lockAspect) {
        const curRadius = Math.hypot(dx, dy);
        const ratio = Math.max(0.04, curRadius / startRadius);
        const nextMap = scaleGroupTransformsUniform(initialTransforms, anchorCanvas, ratio);
        state.transformSelectionInteractive(nextMap, {
          label: 'Scale Group',
          coalesceKey: sessionKey,
        });
      } else {
        const cos = Math.cos(initialGroupRotation);
        const sin = Math.sin(initialGroupRotation);
        const sdx = startCanvas[0] - anchorCanvas[0];
        const sdy = startCanvas[1] - anchorCanvas[1];
        const startLocalX = Math.abs(sdx * cos + sdy * sin);
        const startLocalY = Math.abs(-sdx * sin + sdy * cos);
        const curLocalX = Math.abs(dx * cos + dy * sin);
        const curLocalY = Math.abs(-dx * sin + dy * cos);

        const ratioX = startLocalX > 4 ? Math.max(0.05, curLocalX / startLocalX) : 1;
        const ratioY = startLocalY > 4 ? Math.max(0.05, curLocalY / startLocalY) : 1;

        const nextMap = scaleGroupTransformsNonUniform(
          initialTransforms,
          anchorCanvas,
          ratioX,
          ratioY,
          initialGroupRotation
        );
        state.transformSelectionInteractive(nextMap, {
          label: 'Scale Group',
          coalesceKey: sessionKey,
        });
      }
      return;
    }

    if (this.mode.kind === 'move-stamp') {
      const dx = canvasPt[0] - this.mode.startCanvas[0];
      const dy = canvasPt[1] - this.mode.startCanvas[1];
      const init = this.mode.initialTransform;
      state.updateCutoutStampTransformLive((t) => ({
        ...t,
        x: init.x + dx,
        y: init.y + dy,
      }));
      return;
    }

    if (this.mode.kind === 'stamp-gizmo-handle') {
      const {
        handle,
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
        state.updateCutoutStampTransformLive((t) => ({
          ...t,
          rotation: nextRot,
        }));
        return;
      }

      const lockAspect = !e.shiftKey;
      if (lockAspect) {
        const curRadius = Math.hypot(dx, dy);
        const ratio = Math.max(0.04, curRadius / startRadius);
        const nextSx = Math.min(16, Math.max(0.03, initialTransform.scaleX * ratio));
        const nextSy = Math.min(16, Math.max(0.03, initialTransform.scaleY * ratio));
        state.updateCutoutStampTransformLive((t) => ({
          ...t,
          scaleX: nextSx,
          scaleY: nextSy,
        }));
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

        state.updateCutoutStampTransformLive((t) => ({
          ...t,
          scaleX: Math.min(16, Math.max(0.03, initialTransform.scaleX * ratioX)),
          scaleY: Math.min(16, Math.max(0.03, initialTransform.scaleY * ratioY)),
        }));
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

    if (this.mode.kind === 'crop-handle') {
      this.mode = { kind: 'idle' };
      state.setCropActiveHandle(null);
      return;
    }

    if (this.mode.kind === 'paint-mask') {
      const { mask, beforeCanvas } = this.mode;
      this.mode = { kind: 'idle' };
      void state.commitBrushSession(mask, beforeCanvas);
      return;
    }

    if (
      this.mode.kind === 'move-stamp' ||
      this.mode.kind === 'stamp-gizmo-handle'
    ) {
      const { stepBeforeCanvas, stepBeforeSession } = this.mode;
      this.mode = { kind: 'idle' };
      void state.commitCutoutStampTransformDrag(
        stepBeforeCanvas,
        stepBeforeSession
      );
      return;
    }

    if (this.mode.kind === 'drag-gradient') {
      const { mask, handle, stepBeforeCanvas, stepBeforeSession, hasMoved } = this.mode;
      this.mode = { kind: 'idle' };

      if (handle === 'new' && !hasMoved) {
        // Click without dragging: restore mask cleanly and dismiss gizmo (or prompt gentle hint)
        const mCtx = mask.canvas.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, mask.width, mask.height);
          mCtx.drawImage(stepBeforeCanvas, 0, 0);
          mask.version++;
        }
        state.clearActiveGradientSession();
        if (!stepBeforeSession) {
          state.pushToast('Drag across the photo to cast a smooth mask gradient', 'info');
        }
        return;
      }

      void state.commitGradientDrag(stepBeforeCanvas, stepBeforeSession);
      return;
    }

    if (this.mode.kind === 'wand-mask') {
      const { mask, beforeCanvas, wandSession, currentTolerance } = this.mode;
      this.mode = { kind: 'idle' };
      void state.commitMagicWandSession(
        mask,
        beforeCanvas,
        wandSession,
        currentTolerance
      );
      return;
    }

    if (this.mode.kind === 'draw-stroke') {
      const pts = this.mode.points;
      const toolId = this.mode.toolId;
      const altKey = this.mode.altKey || e.altKey;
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
      } else if (pts.length >= 3 && toolId === 'mask-object-lasso') {
        state.applyCanvasPolygonToMask(pts, altKey);
      }
      return;
    }

    if (this.mode.kind === 'draw-shape') {
      const { startCanvas, currentCanvas, forMask, altKey } = this.mode;
      this.mode = { kind: 'idle' };
      state.setTransientGesture({ dragStart: null, dragCurrent: null });

      if (forMask) {
        const objParams = state.toolParamsById['mask-object'] ?? {};
        const kind = String(objParams.shapeKind ?? 'ellipse') as PresetShapeKind;
        const loop = buildPresetShapeLoop(kind, startCanvas, currentCanvas);
        if (loop.length >= 3) {
          state.applyCanvasPolygonToMask(loop, altKey || e.altKey);
        }
        return;
      }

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
