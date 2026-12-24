import { create } from 'zustand';
import {
  createDefaultAppearance,
  createDefaultColorAdjustments,
  createDefaultEdgeStyle,
  createEmptyDocument,
  createFullPhotoLayer,
  normalizeColorAdjustments,
  type AdjustmentMaskLayer,
  type BlendMode,
  type ColorAdjustments,
  type FragmentLayer,
  type ImageAssetMeta,
  type Point2D,
  type ProjectDocument,
  type ShadowConfig,
  type Transform2D,
} from '@core/document/types';
import {
  applyCommandWithHistory,
  createHistoryState,
  redoCommand,
  undoCommand,
  type DocumentCommand,
  type HistoryState,
} from '@core/commands/history';
import {
  createAddPhotosCommand,
  createDeleteLayersCommand,
  createDocumentPatchCommand,
  createDuplicateLayerCommand,
  createReorderLayersCommand,
  createUpdateCanvasCommand,
  createUpdateLayerCommand,
} from '@core/commands/commands';
import {
  performClosedLoopCutout,
  performRipSplit,
  type CutoutMode,
} from '@core/geometry/cutAndRip';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import {
  backgroundRegistry,
  edgeStyleRegistry,
  getDefaultParams,
  toolRegistry,
} from '@core/registries/registry';
import {
  FragmentBitmapCache,
  LiveBrushPreviewSession,
  type LoadedAssetRuntime,
} from '@engine/renderer/fragmentCache';
import {
  hitTestLayers,
  renderFullResolutionExport,
  type ViewportCamera,
} from '@engine/renderer/compositor';
import {
  computeBlobHash,
  hydrateRuntimeAssetFromBlob,
  loadLastActiveProjectFromDb,
  persistAssetBlob,
  prepareImportedPhoto,
  saveActiveProjectToDb,
} from '@engine/storage/indexedDbStore';
import {
  cloneMaskCanvas,
  createBlankMaskRuntime,
  encodeMaskToPngBlob,
  fillMaskRuntime,
  hydrateMaskRuntimeFromImage,
  renderMaskThumbnail,
  type MaskRuntime,
} from '@engine/storage/maskStorage';
import { parseProjectZipArchive } from '@plugins/exporters/exporters';

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning';
}

export type ActiveMaskTarget =
  | { kind: 'global' }
  | { kind: 'layer-mask' }
  | { kind: 'adjustment-mask'; id: string };

export type InspectorTabId = 'craft' | 'develop' | 'masks';

export interface EditorStoreState {
  document: ProjectDocument;
  history: HistoryState;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  fragmentCache: FragmentBitmapCache;

  selectedLayerIds: string[];
  activeToolId: string;
  toolParamsById: Record<string, Record<string, unknown>>;
  inspectorTab: InspectorTabId;

  // Masking & Brush workflow state
  activeMaskTarget: ActiveMaskTarget;
  showMaskOverlay: boolean;
  liveBrushSession: LiveBrushPreviewSession | null;
  brushRenderTick: number;

  camera: ViewportCamera;
  viewportSize: { width: number; height: number };

  // Interactive stroke/gesture transient state
  activeStroke: Point2D[];
  queuedRipStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;
  hoverCanvasPt: Point2D | null;
  altPressed: boolean;

  isExportModalOpen: boolean;
  isBusy: boolean;
  autoSaveStatus: 'saved' | 'saving' | 'error';
  toasts: ToastNotice[];

  // Lifecycle & workspace
  initWorkspace: () => Promise<void>;
  pushToast: (message: string, tone?: ToastNotice['tone']) => void;
  dismissToast: (id: string) => void;

  setViewportSize: (width: number, height: number) => void;
  setCamera: (camera: Partial<ViewportCamera>) => void;
  fitCanvasToViewport: (viewportW?: number, viewportH?: number) => void;

  setInspectorTab: (tab: InspectorTabId) => void;
  setActiveTool: (toolId: string) => void;
  setToolParam: (toolId: string, key: string, value: unknown) => void;
  adjustBrushSize: (deltaFactor: number) => void;
  toggleBrushPaintErase: () => void;

  selectLayers: (ids: string[]) => void;
  dispatchCommand: (cmd: DocumentCommand) => void;
  undo: () => void;
  redo: () => void;

  importPhotoFiles: (files: File[] | Blob[], names?: string[]) => Promise<void>;
  loadSampleStarterPhotos: () => Promise<void>;
  newProject: (name?: string, width?: number, height?: number) => void;
  importProjectArchive: (file: Blob) => Promise<void>;

  // Layer & fragment operations
  updateLayerTransform: (
    layerId: string,
    updater: (t: Transform2D) => Transform2D,
    coalesceKey?: string
  ) => void;
  flipSelectedLayers: (axis: 'x' | 'y') => void;
  setLayerEdgeStyle: (layerId: string, styleId: string) => void;
  setLayerEdgeParam: (
    layerId: string,
    key: string,
    value: unknown,
    coalesceKey?: string
  ) => void;
  rerollLayerEdgeSeed: (layerId: string) => void;

  setLayerOpacity: (layerId: string, opacity: number, coalesceKey?: string) => void;
  setLayerBlendMode: (layerId: string, blendMode: BlendMode) => void;
  setLayerPaperGrain: (layerId: string, grain: number, coalesceKey?: string) => void;
  setLayerShadow: (
    layerId: string,
    patch: Partial<ShadowConfig>,
    coalesceKey?: string
  ) => void;

  /**
   * Unified Develop updater: modifies EITHER the selected layer's global `appearance.color`
   * OR the currently selected Local Adjustment Mask's `develop` settings!
   */
  updateActiveDevelop: (
    layerId: string,
    updater: (prev: ColorAdjustments) => ColorAdjustments,
    label?: string,
    coalesceKey?: string
  ) => void;
  setLayerColor: (
    layerId: string,
    patch: Partial<ColorAdjustments>,
    coalesceKey?: string
  ) => void;

  // Masking & Brush operations
  setActiveMaskTarget: (target: ActiveMaskTarget) => void;
  setShowMaskOverlay: (show: boolean) => void;
  toggleMaskOverlay: () => void;
  ensureLayerTransparencyMask: (layerId: string) => MaskRuntime | null;
  removeLayerTransparencyMask: (layerId: string) => void;
  updateLayerTransparencyMaskProps: (
    layerId: string,
    patch: Partial<{ enabled: boolean; inverted: boolean; feather: number }>,
    coalesceKey?: string
  ) => void;
  addAdjustmentMask: (layerId: string, name?: string) => AdjustmentMaskLayer | null;
  removeAdjustmentMask: (layerId: string, adjMaskId: string) => void;
  updateAdjustmentMaskProps: (
    layerId: string,
    adjMaskId: string,
    patch: Partial<Pick<AdjustmentMaskLayer, 'name' | 'enabled' | 'inverted' | 'opacity' | 'feather'>>,
    coalesceKey?: string
  ) => void;
  fillOrClearMask: (maskId: string, fillWhite: boolean) => void;

  beginBrushSession: (layerId: string) => {
    layer: FragmentLayer;
    mask: MaskRuntime;
    beforeCanvas: HTMLCanvasElement;
  } | null;
  notifyBrushDab: () => void;
  commitBrushSession: (
    mask: MaskRuntime,
    beforeCanvas: HTMLCanvasElement
  ) => Promise<void>;

  toggleLayerVisibility: (layerId: string) => void;
  toggleLayerLock: (layerId: string) => void;
  renameLayer: (layerId: string, name: string) => void;
  duplicateSelectedLayer: () => void;
  deleteSelectedLayers: () => void;
  reorderLayer: (fromIndex: number, toIndex: number) => void;

  // Canvas config
  setCanvasDimensions: (width: number, height: number) => void;
  setCanvasBackgroundPlugin: (pluginId: string) => void;
  setCanvasBackgroundParam: (
    key: string,
    value: unknown,
    coalesceKey?: string
  ) => void;

  // Cutting & Ripping execution
  setTransientGesture: (patch: {
    activeStroke?: Point2D[];
    queuedRipStrokes?: Point2D[][];
    dragStart?: Point2D | null;
    dragCurrent?: Point2D | null;
    hoverCanvasPt?: Point2D | null;
    altPressed?: boolean;
  }) => void;
  applyClosedLoopCut: (canvasLoop: Point2D[], mode: CutoutMode) => void;
  applyRipStrokes: (strokes: Point2D[][]) => void;
  executeQueuedMultiRip: () => void;
  clearQueuedMultiRip: () => void;

  setExportModalOpen: (open: boolean) => void;
  renderExportCanvas: (
    maxDimension: number,
    allowTransparency: boolean
  ) => Promise<HTMLCanvasElement>;
}

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleAutoSave(
  getDoc: () => ProjectDocument,
  onStatus: (s: 'saved' | 'saving' | 'error') => void,
  onWarn: (msg: string) => void
): void {
  onStatus('saving');
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(async () => {
    try {
      await saveActiveProjectToDb(getDoc());
      onStatus('saved');
    } catch {
      onStatus('error');
      onWarn('Browser local storage quota reached. Export a .ravenscrap.zip backup to be safe.');
    }
  }, 850);
}

function buildInitialToolParams(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const tool of toolRegistry.list()) {
    out[tool.id] = getDefaultParams(tool.paramsSchema);
  }
  return out;
}

function normalizeRestoredDocument(doc: ProjectDocument): ProjectDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => ({
      ...l,
      appearance: {
        ...l.appearance,
        color: normalizeColorAdjustments(l.appearance?.color),
      },
      adjustmentMasks: (l.adjustmentMasks ?? []).map((am) => ({
        ...am,
        develop: normalizeColorAdjustments(am.develop),
      })),
    })),
  };
}

async function hydrateMasksFromLoadedAssets(
  doc: ProjectDocument,
  runtimes: Map<string, LoadedAssetRuntime>
): Promise<Map<string, MaskRuntime>> {
  const maskMap = new Map<string, MaskRuntime>();

  // Determine parent photo natural dimensions for each maskId
  const maskParentDims = new Map<string, { w: number; h: number }>();
  for (const layer of doc.layers) {
    const parentAsset = doc.assets[layer.assetId];
    if (!parentAsset) continue;
    if (layer.layerMask) {
      maskParentDims.set(layer.layerMask.maskId, {
        w: parentAsset.width,
        h: parentAsset.height,
      });
    }
    for (const am of layer.adjustmentMasks ?? []) {
      maskParentDims.set(am.maskId, {
        w: parentAsset.width,
        h: parentAsset.height,
      });
    }
  }

  for (const [assetId, meta] of Object.entries(doc.assets)) {
    if (!meta.isMaskAsset && !maskParentDims.has(assetId)) continue;
    const runtime = runtimes.get(assetId);
    if (!runtime) continue;
    const dims = maskParentDims.get(assetId) ?? { w: meta.width, h: meta.height };
    const mr = await hydrateMaskRuntimeFromImage(assetId, runtime.image, dims.w, dims.h);
    maskMap.set(assetId, mr);
  }

  return maskMap;
}

async function persistMaskRuntimeAsAsset(
  mask: MaskRuntime,
  getState: () => EditorStoreState,
  setState: (partial: Partial<EditorStoreState> | ((s: EditorStoreState) => Partial<EditorStoreState>)) => void
): Promise<void> {
  try {
    const blob = await encodeMaskToPngBlob(mask);
    const hash = await computeBlobHash(blob);
    const meta: ImageAssetMeta = {
      id: mask.id,
      name: `Mask ${mask.id}`,
      mimeType: 'image/png',
      width: mask.width,
      height: mask.height,
      hash,
      isMaskAsset: true,
    };
    await persistAssetBlob(hash, 'image/png', blob);
    const runtime = await hydrateRuntimeAssetFromBlob(meta, blob);

    setState((s) => {
      const nextAssets = new Map(s.assets);
      const prev = nextAssets.get(mask.id);
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      nextAssets.set(mask.id, runtime);
      return {
        assets: nextAssets,
        document: {
          ...s.document,
          assets: {
            ...s.document.assets,
            [mask.id]: meta,
          },
        },
      };
    });

    scheduleAutoSave(
      () => getState().document,
      (st) => setState({ autoSaveStatus: st }),
      (msg) => getState().pushToast(msg, 'warning')
    );
  } catch {
    // Non-fatal in low-quota environments
  }
}

async function createSamplePhotoBlob(
  theme: 'sunset' | 'botanical' | 'city'
): Promise<{ blob: Blob; name: string }> {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 900;
  const ctx = c.getContext('2d')!;

  if (theme === 'sunset') {
    const grad = ctx.createLinearGradient(0, 0, 0, 900);
    grad.addColorStop(0, '#1e1b4b');
    grad.addColorStop(0.45, '#be185d');
    grad.addColorStop(0.78, '#f97316');
    grad.addColorStop(1, '#fde047');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1200, 900);

    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(620, 470, 145, 0, Math.PI * 2);
    ctx.fill();

    const ridges = [
      { y: 540, color: '#4c1d95', amp: 95, phase: 0.4 },
      { y: 650, color: '#311042', amp: 70, phase: 1.9 },
      { y: 760, color: '#13071e', amp: 45, phase: 3.5 },
    ];
    for (const r of ridges) {
      ctx.fillStyle = r.color;
      ctx.beginPath();
      ctx.moveTo(0, 900);
      for (let x = 0; x <= 1200; x += 30) {
        const y =
          r.y -
          Math.sin(x * 0.006 + r.phase) * r.amp -
          Math.cos(x * 0.017 - r.phase) * (r.amp * 0.4);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(1200, 900);
      ctx.closePath();
      ctx.fill();
    }
  } else if (theme === 'botanical') {
    const grad = ctx.createLinearGradient(0, 0, 1200, 900);
    grad.addColorStop(0, '#064e3b');
    grad.addColorStop(0.55, '#0f766e');
    grad.addColorStop(1, '#115e59');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1200, 900);

    for (let i = 0; i < 9; i++) {
      const cx = 160 + (i % 3) * 420 + ((i * 37) % 80);
      const cy = 180 + Math.floor(i / 3) * 280;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i - 4) * 0.36);
      ctx.fillStyle = i % 2 === 0 ? '#34d399' : '#a7f3d0';
      ctx.globalAlpha = 0.84;
      ctx.beginPath();
      ctx.ellipse(0, 0, 155, 68, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#065f46';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-140, 0);
      ctx.lineTo(140, 0);
      ctx.stroke();
      ctx.restore();
    }
  } else {
    const grad = ctx.createLinearGradient(0, 0, 1200, 900);
    grad.addColorStop(0, '#0c4a6e');
    grad.addColorStop(0.5, '#0284c7');
    grad.addColorStop(1, '#bae6fd');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1200, 900);

    const blocks = [
      { x: 80, y: 310, w: 340, h: 590, c: '#ea580c' },
      { x: 370, y: 210, w: 360, h: 690, c: '#f59e0b' },
      { x: 690, y: 360, w: 430, h: 540, c: '#e11d48' },
    ];
    for (const b of blocks) {
      ctx.fillStyle = b.c;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      for (let wx = b.x + 42; wx < b.x + b.w - 60; wx += 95) {
        for (let wy = b.y + 55; wy < 850; wy += 125) {
          ctx.beginPath();
          ctx.roundRect(wx, wy, 52, 82, [26, 26, 0, 0]);
          ctx.fill();
        }
      }
    }
  }

  const blob = await new Promise<Blob>((resolve) =>
    c.toBlob((b) => resolve(b!), 'image/jpeg', 0.92)
  );
  c.width = 0;
  c.height = 0;

  const titles = {
    sunset: 'Alpine Dusk.jpg',
    botanical: 'Emerald Botanicals.jpg',
    city: 'Terracotta Facades.jpg',
  };
  return { blob, name: titles[theme] };
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  document: createEmptyDocument(),
  history: createHistoryState(60),
  assets: new Map(),
  masks: new Map(),
  fragmentCache: new FragmentBitmapCache(),

  selectedLayerIds: [],
  activeToolId: 'select-transform',
  toolParamsById: {},
  inspectorTab: 'craft',

  activeMaskTarget: { kind: 'global' },
  showMaskOverlay: false,
  liveBrushSession: null,
  brushRenderTick: 0,

  camera: { panX: 80, panY: 60, zoom: 0.48 },
  viewportSize: { width: 1000, height: 750 },

  activeStroke: [],
  queuedRipStrokes: [],
  dragStart: null,
  dragCurrent: null,
  hoverCanvasPt: null,
  altPressed: false,

  isExportModalOpen: false,
  isBusy: false,
  autoSaveStatus: 'saved',
  toasts: [],

  async initWorkspace() {
    set({ toolParamsById: buildInitialToolParams() });
    try {
      const restored = await loadLastActiveProjectFromDb();
      if (restored && restored.document) {
        const normDoc = normalizeRestoredDocument(restored.document);
        const maskMap = await hydrateMasksFromLoadedAssets(normDoc, restored.runtimes);
        set({
          document: normDoc,
          assets: restored.runtimes,
          masks: maskMap,
          selectedLayerIds:
            normDoc.layers.length > 0
              ? [normDoc.layers[normDoc.layers.length - 1].id]
              : [],
        });
        get().fitCanvasToViewport();
        if (normDoc.layers.length > 0) {
          get().pushToast('Restored your last local RavenScrap project', 'info');
        }
      }
    } catch {
      // Fresh session fallback
    }
  },

  pushToast(message, tone = 'info') {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, tone }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  setViewportSize(width, height) {
    const prev = get().viewportSize;
    set({ viewportSize: { width, height } });
    if (Math.abs(prev.width - 1000) < 1 && Math.abs(prev.height - 750) < 1) {
      get().fitCanvasToViewport(width, height);
    }
  },

  setCamera(patch) {
    set((s) => ({
      camera: { ...s.camera, ...patch },
    }));
  },

  fitCanvasToViewport(viewportW, viewportH) {
    const { document: doc, viewportSize } = get();
    const vw = viewportW ?? viewportSize.width;
    const vh = viewportH ?? viewportSize.height;
    if (vw <= 10 || vh <= 10) return;

    const pad = 72;
    const zoom = Math.min(
      1.5,
      Math.max(
        0.1,
        Math.min((vw - pad * 2) / doc.canvas.width, (vh - pad * 2) / doc.canvas.height)
      )
    );
    const panX = (vw - doc.canvas.width * zoom) * 0.5;
    const panY = (vh - doc.canvas.height * zoom) * 0.5;
    set({ camera: { panX, panY, zoom } });
  },

  setInspectorTab(tab) {
    set({ inspectorTab: tab });
  },

  setActiveTool(toolId) {
    const toolMap = get().toolParamsById;
    const tool = toolRegistry.get(toolId);
    const updatedMap =
      tool && !toolMap[toolId]
        ? { ...toolMap, [toolId]: getDefaultParams(tool.paramsSchema) }
        : toolMap;
    set((s) => ({
      activeToolId: toolId,
      toolParamsById: updatedMap,
      inspectorTab: toolId === 'mask-brush' ? 'masks' : s.inspectorTab,
      activeStroke: [],
      queuedRipStrokes: [],
      dragStart: null,
      dragCurrent: null,
    }));
  },

  setToolParam(toolId, key, value) {
    set((s) => ({
      toolParamsById: {
        ...s.toolParamsById,
        [toolId]: {
          ...(s.toolParamsById[toolId] ?? {}),
          [key]: value,
        },
      },
    }));
  },

  adjustBrushSize(deltaFactor) {
    const params = get().toolParamsById['mask-brush'] ?? {};
    const cur = Number(params.size ?? 72);
    const next = Math.min(400, Math.max(6, Math.round(cur * deltaFactor)));
    get().setToolParam('mask-brush', 'size', next);
  },

  toggleBrushPaintErase() {
    const params = get().toolParamsById['mask-brush'] ?? {};
    const cur = String(params.brushMode ?? 'paint');
    get().setToolParam('mask-brush', 'brushMode', cur === 'paint' ? 'erase' : 'paint');
  },

  selectLayers(ids) {
    const prevPrimary = get().selectedLayerIds[get().selectedLayerIds.length - 1];
    const nextPrimary = ids[ids.length - 1];
    set((s) => ({
      selectedLayerIds: ids,
      activeMaskTarget:
        prevPrimary === nextPrimary ? s.activeMaskTarget : { kind: 'global' },
    }));
  },

  dispatchCommand(cmd) {
    const { document: doc, history, fragmentCache } = get();
    const result = applyCommandWithHistory(doc, history, cmd);
    const activeIds = new Set(result.doc.layers.map((l) => l.id));
    fragmentCache.pruneRemovedLayers(activeIds);

    set((s) => ({
      document: result.doc,
      history: result.history,
      selectedLayerIds: s.selectedLayerIds.filter((id) => activeIds.has(id)),
    }));

    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  undo() {
    const { document: doc, history, fragmentCache } = get();
    const res = undoCommand(doc, history);
    if (!res.undone) return;
    const activeIds = new Set(res.doc.layers.map((l) => l.id));
    fragmentCache.pruneRemovedLayers(activeIds);
    set((s) => ({
      document: res.doc,
      history: res.history,
      brushRenderTick: s.brushRenderTick + 1,
      selectedLayerIds: s.selectedLayerIds.filter((id) => activeIds.has(id)),
    }));
    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  redo() {
    const { document: doc, history } = get();
    const res = redoCommand(doc, history);
    if (!res.redone) return;
    set((s) => ({
      document: res.doc,
      history: res.history,
      brushRenderTick: s.brushRenderTick + 1,
    }));
    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  async importPhotoFiles(files, names) {
    if (files.length === 0) return;
    set({ isBusy: true });
    try {
      const nextAssetsMap = new Map(get().assets);
      const newMetas: ImageAssetMeta[] = [];
      const newLayers: FragmentLayer[] = [];
      let downscaledCount = 0;

      const doc = get().document;
      const existingCount = doc.layers.length;

      for (let i = 0; i < files.length; i++) {
        const blob = files[i];
        const rawName =
          names?.[i] ?? (blob instanceof File ? blob.name : `Photo ${i + 1}`);
        const prepared = await prepareImportedPhoto(blob, rawName, 4096);
        if (prepared.wasDownscaled) downscaledCount++;

        nextAssetsMap.set(prepared.meta.id, prepared.runtime);
        newMetas.push(prepared.meta);

        try {
          await persistAssetBlob(
            prepared.meta.hash,
            prepared.meta.mimeType,
            prepared.runtime.blob
          );
        } catch {
          // Quota warning handled on project save
        }

        const layerId = `layer_${Date.now().toString(36)}_${i}_${Math.random()
          .toString(36)
          .slice(2, 6)}`;
        newLayers.push(
          createFullPhotoLayer({
            id: layerId,
            name: prepared.meta.name,
            asset: prepared.meta,
            canvasWidth: doc.canvas.width,
            canvasHeight: doc.canvas.height,
            offsetIndex: existingCount + i,
          })
        );
      }

      set({ assets: nextAssetsMap });
      const cmd = createAddPhotosCommand(get().document, newMetas, newLayers);
      get().dispatchCommand(cmd);
      set({
        selectedLayerIds: newLayers.length > 0 ? [newLayers[newLayers.length - 1].id] : [],
        activeMaskTarget: { kind: 'global' },
      });

      if (downscaledCount > 0) {
        get().pushToast(
          `Optimized ${downscaledCount} ultra-large photo(s) to 4K max side for smooth editing`,
          'info'
        );
      } else {
        get().pushToast(
          newLayers.length === 1
            ? `Added "${newLayers[0].name}"`
            : `Added ${newLayers.length} photos to the craft table`,
          'success'
        );
      }
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : 'Could not decode one or more image files',
        'warning'
      );
    } finally {
      set({ isBusy: false });
    }
  },

  async loadSampleStarterPhotos() {
    set({ isBusy: true });
    try {
      const samples = await Promise.all([
        createSamplePhotoBlob('sunset'),
        createSamplePhotoBlob('botanical'),
        createSamplePhotoBlob('city'),
      ]);
      await get().importPhotoFiles(
        samples.map((s) => s.blob),
        samples.map((s) => s.name)
      );
    } finally {
      set({ isBusy: false });
    }
  },

  newProject(name = 'Untitled RavenScrap', width = 1920, height = 1440) {
    get().fragmentCache.clear();
    const fresh = createEmptyDocument(name);
    fresh.canvas.width = width;
    fresh.canvas.height = height;
    set({
      document: fresh,
      history: createHistoryState(60),
      masks: new Map(),
      selectedLayerIds: [],
      activeMaskTarget: { kind: 'global' },
      activeStroke: [],
      queuedRipStrokes: [],
    });
    get().fitCanvasToViewport();
    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  async importProjectArchive(file) {
    set({ isBusy: true });
    try {
      const { document: rawDoc, assetBlobs } = await parseProjectZipArchive(file);
      const importedDoc = normalizeRestoredDocument(rawDoc);
      const nextRuntimes = new Map<string, LoadedAssetRuntime>();

      for (const [assetId, meta] of Object.entries(importedDoc.assets)) {
        const blob = assetBlobs.get(assetId);
        if (!blob) continue;
        const runtime = await hydrateRuntimeAssetFromBlob(meta, blob);
        nextRuntimes.set(assetId, runtime);
        try {
          await persistAssetBlob(meta.hash, meta.mimeType, blob);
        } catch {
          // Non-fatal if browser quota reached
        }
      }

      const maskMap = await hydrateMasksFromLoadedAssets(importedDoc, nextRuntimes);

      get().fragmentCache.clear();
      set({
        document: importedDoc,
        history: createHistoryState(60),
        assets: nextRuntimes,
        masks: maskMap,
        selectedLayerIds:
          importedDoc.layers.length > 0
            ? [importedDoc.layers[importedDoc.layers.length - 1].id]
            : [],
        activeMaskTarget: { kind: 'global' },
        activeStroke: [],
        queuedRipStrokes: [],
      });
      get().fitCanvasToViewport();
      await saveActiveProjectToDb(importedDoc);
      get().pushToast(`Opened project "${importedDoc.name}"`, 'success');
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : 'Failed to read .ravenscrap.zip archive',
        'warning'
      );
    } finally {
      set({ isBusy: false });
    }
  },

  updateLayerTransform(layerId, updater, coalesceKey) {
    const doc = get().document;
    const cmd = createUpdateLayerCommand(
      doc,
      layerId,
      (l) => ({ ...l, transform: updater(l.transform) }),
      'Transform Piece',
      coalesceKey
    );
    get().dispatchCommand(cmd);
  },

  flipSelectedLayers(axis) {
    const { document: doc, selectedLayerIds } = get();
    if (selectedLayerIds.length === 0) return;
    const setIds = new Set(selectedLayerIds);
    const afterLayers = doc.layers.map((l) =>
      setIds.has(l.id) && !l.locked
        ? {
            ...l,
            transform: {
              ...l.transform,
              flipX: axis === 'x' ? !l.transform.flipX : l.transform.flipX,
              flipY: axis === 'y' ? !l.transform.flipY : l.transform.flipY,
            },
          }
        : l
    );
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: axis === 'x' ? 'Flip Horizontal' : 'Flip Vertical',
        beforeDoc: doc,
        afterDoc: { ...doc, layers: afterLayers },
      })
    );
  },

  setLayerEdgeStyle(layerId, styleId) {
    const plugin = edgeStyleRegistry.get(styleId);
    if (!plugin) return;
    const defaults = getDefaultParams(plugin.paramsSchema);
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          edgeStyle: {
            styleId,
            seed: l.edgeStyle.seed || createDefaultEdgeStyle().seed,
            params: { ...defaults },
          },
        }),
        `Set Edge Style: ${plugin.name}`
      )
    );
  },

  setLayerEdgeParam(layerId, key, value, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          edgeStyle: {
            ...l.edgeStyle,
            params: {
              ...l.edgeStyle.params,
              [key]: value,
            },
          },
        }),
        `Adjust Edge ${key}`,
        coalesceKey
      )
    );
  },

  rerollLayerEdgeSeed(layerId) {
    const doc = get().document;
    const freshSeed = Math.floor(Math.random() * 0x7fffffff) || 42;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          edgeStyle: { ...l.edgeStyle, seed: freshSeed },
        }),
        'Re-roll Tear Pattern'
      )
    );
  },

  setLayerOpacity(layerId, opacity, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: {
            ...(l.appearance ?? createDefaultAppearance()),
            opacity: Math.max(0, Math.min(1, opacity)),
          },
        }),
        'Adjust Opacity',
        coalesceKey
      )
    );
  },

  setLayerBlendMode(layerId, blendMode) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: { ...l.appearance, blendMode },
        }),
        `Blend Mode: ${blendMode}`
      )
    );
  },

  setLayerPaperGrain(layerId, grain, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: { ...l.appearance, paperGrain: grain },
        }),
        'Adjust Paper Grain',
        coalesceKey
      )
    );
  },

  setLayerShadow(layerId, patch, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: {
            ...l.appearance,
            shadow: { ...l.appearance.shadow, ...patch },
          },
        }),
        'Adjust Drop Shadow',
        coalesceKey
      )
    );
  },

  updateActiveDevelop(layerId, updater, label = 'Adjust Develop', coalesceKey) {
    const { document: doc, activeMaskTarget } = get();

    if (activeMaskTarget.kind === 'adjustment-mask') {
      const maskId = activeMaskTarget.id;
      get().dispatchCommand(
        createUpdateLayerCommand(
          doc,
          layerId,
          (l) => ({
            ...l,
            adjustmentMasks: (l.adjustmentMasks ?? []).map((am) =>
              am.id === maskId
                ? { ...am, develop: updater(normalizeColorAdjustments(am.develop)) }
                : am
            ),
          }),
          `${label} (Mask)`,
          coalesceKey ? `${coalesceKey}:mask:${maskId}` : undefined
        )
      );
      return;
    }

    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: {
            ...l.appearance,
            color: updater(normalizeColorAdjustments(l.appearance.color)),
          },
        }),
        label,
        coalesceKey
      )
    );
  },

  setLayerColor(layerId, patch, coalesceKey) {
    get().updateActiveDevelop(
      layerId,
      (prev) => normalizeColorAdjustments({ ...prev, ...patch }),
      'Adjust Color Tone',
      coalesceKey
    );
  },

  // --- Masking & Brush Workflow ---

  setActiveMaskTarget(target) {
    set({ activeMaskTarget: target });
    if (target.kind === 'layer-mask') {
      // Layer transparency mask starts white (visible), so erasing hides/blends parts intuitively
      get().setToolParam('mask-brush', 'brushMode', 'erase');
    } else if (target.kind === 'adjustment-mask') {
      // Local adjustment mask starts black (empty), so painting reveals the adjustment
      get().setToolParam('mask-brush', 'brushMode', 'paint');
    }
  },

  setShowMaskOverlay(show) {
    set({ showMaskOverlay: show });
  },

  toggleMaskOverlay() {
    set((s) => ({ showMaskOverlay: !s.showMaskOverlay }));
  },

  ensureLayerTransparencyMask(layerId) {
    const { document: doc, assets, masks } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return null;

    if (layer.layerMask) {
      const existing = masks.get(layer.layerMask.maskId);
      if (existing) {
        get().setActiveMaskTarget({ kind: 'layer-mask' });
        get().setActiveTool('mask-brush');
        return existing;
      }
    }

    const parentAsset = assets.get(layer.assetId);
    const srcW = parentAsset?.width ?? doc.assets[layer.assetId]?.width ?? 1024;
    const srcH = parentAsset?.height ?? doc.assets[layer.assetId]?.height ?? 1024;
    const maskId = `mask_lm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const mr = createBlankMaskRuntime({
      id: maskId,
      sourceWidth: srcW,
      sourceHeight: srcH,
      fillWhite: true, // 100% visible initially; brush with '-' erases non-destructively!
    });

    const nextMasks = new Map(masks);
    nextMasks.set(maskId, mr);
    set({ masks: nextMasks });

    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          layerMask: {
            maskId,
            enabled: true,
            inverted: false,
            feather: 0,
          },
        }),
        'Add Layer Transparency Mask'
      )
    );

    get().setActiveMaskTarget({ kind: 'layer-mask' });
    get().setActiveTool('mask-brush');
    void persistMaskRuntimeAsAsset(mr, get, set);
    return mr;
  },

  removeLayerTransparencyMask(layerId) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({ ...l, layerMask: undefined }),
        'Delete Layer Mask'
      )
    );
    if (get().activeMaskTarget.kind === 'layer-mask') {
      set({ activeMaskTarget: { kind: 'global' } });
    }
  },

  updateLayerTransparencyMaskProps(layerId, patch, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) =>
          l.layerMask
            ? { ...l, layerMask: { ...l.layerMask, ...patch } }
            : l,
        'Update Layer Mask',
        coalesceKey
      )
    );
  },

  addAdjustmentMask(layerId, name) {
    const { document: doc, assets, masks } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return null;

    const parentAsset = assets.get(layer.assetId);
    const srcW = parentAsset?.width ?? doc.assets[layer.assetId]?.width ?? 1024;
    const srcH = parentAsset?.height ?? doc.assets[layer.assetId]?.height ?? 1024;

    const count = (layer.adjustmentMasks ?? []).length + 1;
    const adjId = `adj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const maskId = `mask_${adjId}`;

    const mr = createBlankMaskRuntime({
      id: maskId,
      sourceWidth: srcW,
      sourceHeight: srcH,
      fillWhite: false, // Empty black mask ready to brush onto!
    });

    const nextMasks = new Map(masks);
    nextMasks.set(maskId, mr);

    const newAdj: AdjustmentMaskLayer = {
      id: adjId,
      name: name ?? `Mask ${count}`,
      maskId,
      enabled: true,
      inverted: false,
      opacity: 1,
      feather: 0,
      develop: createDefaultColorAdjustments(),
    };

    // Smart UX: show Ruby Overlay automatically when creating a fresh neutral adjustment mask
    // so the user immediately sees their brush strokes on the photo!
    set({ masks: nextMasks, showMaskOverlay: true });

    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          adjustmentMasks: [...(l.adjustmentMasks ?? []), newAdj],
        }),
        `Add ${newAdj.name}`
      )
    );

    get().setActiveMaskTarget({ kind: 'adjustment-mask', id: adjId });
    get().setActiveTool('mask-brush');
    void persistMaskRuntimeAsAsset(mr, get, set);
    return newAdj;
  },

  removeAdjustmentMask(layerId, adjMaskId) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          adjustmentMasks: (l.adjustmentMasks ?? []).filter((m) => m.id !== adjMaskId),
        }),
        'Delete Adjustment Mask'
      )
    );
    const curTarget = get().activeMaskTarget;
    if (curTarget.kind === 'adjustment-mask' && curTarget.id === adjMaskId) {
      set({ activeMaskTarget: { kind: 'global' } });
    }
  },

  updateAdjustmentMaskProps(layerId, adjMaskId, patch, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          adjustmentMasks: (l.adjustmentMasks ?? []).map((am) =>
            am.id === adjMaskId ? { ...am, ...patch } : am
          ),
        }),
        'Update Adjustment Mask',
        coalesceKey
      )
    );
  },

  fillOrClearMask(maskId, fillWhite) {
    const mr = get().masks.get(maskId);
    if (!mr) return;
    const beforeCanvas = cloneMaskCanvas(mr.canvas);
    fillMaskRuntime(mr, fillWhite);
    void get().commitBrushSession(mr, beforeCanvas);
  },

  beginBrushSession(layerId) {
    const state = get();
    let layer = state.document.layers.find((l) => l.id === layerId);
    if (!layer || layer.locked || !layer.visible) return null;

    let target = state.activeMaskTarget;

    // Smart auto-target: if user starts brushing while on 'global', either select the last
    // adjustment mask / layer mask, or create "Mask 1" automatically!
    if (target.kind === 'global') {
      const existingAdj = layer.adjustmentMasks ?? [];
      if (existingAdj.length > 0) {
        target = { kind: 'adjustment-mask', id: existingAdj[existingAdj.length - 1].id };
        state.setActiveMaskTarget(target);
      } else if (layer.layerMask) {
        target = { kind: 'layer-mask' };
        state.setActiveMaskTarget(target);
      } else {
        const created = state.addAdjustmentMask(layerId);
        if (!created) return null;
        target = { kind: 'adjustment-mask', id: created.id };
        layer = get().document.layers.find((l) => l.id === layerId)!;
      }
    }

    const latestMasks = get().masks;
    let maskRuntime: MaskRuntime | undefined;

    if (target.kind === 'layer-mask') {
      if (!layer.layerMask) {
        maskRuntime = state.ensureLayerTransparencyMask(layerId) ?? undefined;
        layer = get().document.layers.find((l) => l.id === layerId)!;
      } else {
        maskRuntime = latestMasks.get(layer.layerMask.maskId);
      }
    } else if (target.kind === 'adjustment-mask') {
      const am = (layer.adjustmentMasks ?? []).find((m) => m.id === target.id);
      if (am) {
        maskRuntime = latestMasks.get(am.maskId);
        if (isNeutralDevelopSettings(am.develop) && !get().showMaskOverlay) {
          set({ showMaskOverlay: true });
        }
      }
    }

    if (!maskRuntime) return null;
    const asset = get().assets.get(layer.assetId);
    if (!asset) return null;

    const beforeCanvas = cloneMaskCanvas(maskRuntime.canvas);

    try {
      const dpr = typeof window !== 'undefined' ? Math.min(2.5, window.devicePixelRatio || 1) : 1;
      const session = new LiveBrushPreviewSession({
        layer,
        asset,
        masks: get().masks,
        targetKind: target.kind === 'layer-mask' ? 'layer-mask' : 'adjustment-mask',
        adjustmentMaskId: target.kind === 'adjustment-mask' ? target.id : undefined,
        viewportZoom: get().camera.zoom,
        dpr,
      });
      set({ liveBrushSession: session });
    } catch {
      set({ liveBrushSession: null });
    }

    return { layer, mask: maskRuntime, beforeCanvas };
  },

  notifyBrushDab() {
    set((s) => ({ brushRenderTick: s.brushRenderTick + 1 }));
  },

  async commitBrushSession(mask, beforeCanvas) {
    const activeSession = get().liveBrushSession;
    if (activeSession) {
      activeSession.dispose();
      set({ liveBrushSession: null });
    }

    mask.thumbUrl = renderMaskThumbnail(mask.canvas);
    const afterCanvas = cloneMaskCanvas(mask.canvas);

    const restoreCanvasToMask = (snap: HTMLCanvasElement) => {
      const ctx = mask.canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, mask.width, mask.height);
      ctx.drawImage(snap, 0, 0);
      mask.version++;
      mask.thumbUrl = renderMaskThumbnail(mask.canvas);
      void persistMaskRuntimeAsAsset(mask, get, set);
    };

    const brushCmd: DocumentCommand = {
      id: `brush_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: 'Paint Brush Mask',
      timestamp: Date.now(),
      execute(doc) {
        restoreCanvasToMask(afterCanvas);
        return { ...doc, updatedAt: Date.now() };
      },
      undo(doc) {
        restoreCanvasToMask(beforeCanvas);
        return { ...doc, updatedAt: Date.now() };
      },
    };

    // Push into Undo history cleanly (afterCanvas is already on mask, so record + persist!)
    const { document: doc, history } = get();
    const nextPast = [...history.past, brushCmd];
    if (nextPast.length > history.maxSteps) {
      nextPast.splice(0, nextPast.length - history.maxSteps);
    }
    set((s) => ({
      history: { ...history, past: nextPast, future: [] },
      brushRenderTick: s.brushRenderTick + 1,
      document: { ...doc, updatedAt: Date.now() },
    }));

    await persistMaskRuntimeAsAsset(mask, get, set);
  },

  toggleLayerVisibility(layerId) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({ ...l, visible: !l.visible }),
        'Toggle Layer Visibility'
      )
    );
  },

  toggleLayerLock(layerId) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({ ...l, locked: !l.locked }),
        'Toggle Layer Lock'
      )
    );
  },

  renameLayer(layerId, name) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(doc, layerId, (l) => ({ ...l, name }), 'Rename Layer')
    );
  },

  duplicateSelectedLayer() {
    const { document: doc, selectedLayerIds } = get();
    if (selectedLayerIds.length === 0) return;
    const targetId = selectedLayerIds[selectedLayerIds.length - 1];
    const newId = `layer_dup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    get().dispatchCommand(createDuplicateLayerCommand(doc, targetId, newId));
    set({ selectedLayerIds: [newId], activeMaskTarget: { kind: 'global' } });
  },

  deleteSelectedLayers() {
    const { document: doc, selectedLayerIds } = get();
    if (selectedLayerIds.length === 0) return;
    const unlockedIds = doc.layers
      .filter((l) => selectedLayerIds.includes(l.id) && !l.locked)
      .map((l) => l.id);
    if (unlockedIds.length === 0) return;
    get().dispatchCommand(createDeleteLayersCommand(doc, unlockedIds));
  },

  reorderLayer(fromIndex, toIndex) {
    const doc = get().document;
    get().dispatchCommand(createReorderLayersCommand(doc, fromIndex, toIndex));
  },

  setCanvasDimensions(width, height) {
    const safeW = Math.min(4096, Math.max(320, Math.round(width)));
    const safeH = Math.min(4096, Math.max(320, Math.round(height)));
    get().dispatchCommand(
      createUpdateCanvasCommand(
        get().document,
        (c) => ({ ...c, width: safeW, height: safeH }),
        `Resize Canvas (${safeW}×${safeH})`
      )
    );
    get().fitCanvasToViewport();
  },

  setCanvasBackgroundPlugin(pluginId) {
    const plugin = backgroundRegistry.get(pluginId);
    if (!plugin) return;
    const defaults = getDefaultParams(plugin.paramsSchema);
    get().dispatchCommand(
      createUpdateCanvasCommand(
        get().document,
        (c) => ({
          ...c,
          background: { pluginId, params: defaults },
        }),
        `Background: ${plugin.name}`
      )
    );
  },

  setCanvasBackgroundParam(key, value, coalesceKey) {
    get().dispatchCommand(
      createUpdateCanvasCommand(
        get().document,
        (c) => ({
          ...c,
          background: {
            ...c.background,
            params: { ...c.background.params, [key]: value },
          },
        }),
        'Adjust Background',
        coalesceKey
      )
    );
  },

  setTransientGesture(patch) {
    set((s) => ({ ...s, ...patch }));
  },

  applyClosedLoopCut(canvasLoop, mode) {
    const { document: doc, selectedLayerIds, camera } = get();
    if (canvasLoop.length < 3) return;

    let candidateLayers = doc.layers.filter(
      (l) => selectedLayerIds.includes(l.id) && l.visible && !l.locked
    );

    if (candidateLayers.length === 0) {
      const midX = canvasLoop.reduce((s, p) => s + p[0], 0) / canvasLoop.length;
      const midY = canvasLoop.reduce((s, p) => s + p[1], 0) / canvasLoop.length;
      const hit =
        hitTestLayers(doc, [midX, midY]) ??
        canvasLoop.map((pt) => hitTestLayers(doc, pt)).find(Boolean) ??
        null;
      if (hit) candidateLayers = [hit];
    }

    if (candidateLayers.length === 0) {
      get().pushToast('Draw over an unlocked photo piece to cut it', 'info');
      return;
    }

    const eps = 1.4 / Math.max(0.1, camera.zoom);
    let anyCut = false;
    let workingLayers = doc.layers.slice();
    const newSelection: string[] = [];

    for (const target of candidateLayers) {
      const idx = workingLayers.findIndex((l) => l.id === target.id);
      if (idx === -1) continue;
      const res = performClosedLoopCutout({
        layer: target,
        canvasLoop,
        mode,
        simplifyEpsilonCanvas: eps,
      });
      if (res.didCut) {
        anyCut = true;
        workingLayers = [
          ...workingLayers.slice(0, idx),
          ...res.replacementLayers,
          ...workingLayers.slice(idx + 1),
        ];
        newSelection.push(...res.selectedIds);
      }
    }

    if (!anyCut) {
      get().pushToast('Cut path did not overlap the target photo piece', 'info');
      return;
    }

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Cut Out Piece',
        beforeDoc: doc,
        afterDoc: { ...doc, layers: workingLayers },
      })
    );
    set({ selectedLayerIds: newSelection, activeMaskTarget: { kind: 'global' } });
  },

  applyRipStrokes(strokes) {
    const { document: doc, selectedLayerIds, toolParamsById, camera } = get();
    if (strokes.length === 0) return;

    const ripParams = toolParamsById['rip-line'] ?? {};
    const scope = String(ripParams.targetScope ?? 'selected-or-top');
    const nudgeDist = Number(ripParams.nudgeDistance ?? 8);
    const eps = 1.4 / Math.max(0.1, camera.zoom);

    let targets: FragmentLayer[] = [];

    if (scope === 'all-hit') {
      targets = doc.layers.filter((l) => l.visible && !l.locked);
    } else {
      const selectedUnlocked = doc.layers.filter(
        (l) => selectedLayerIds.includes(l.id) && l.visible && !l.locked
      );
      if (selectedUnlocked.length > 0) {
        targets = selectedUnlocked;
      }
      if (targets.length === 0) {
        for (const stroke of strokes) {
          for (let i = 0; i < stroke.length; i += Math.max(1, Math.floor(stroke.length / 16))) {
            const hit = hitTestLayers(doc, stroke[i]);
            if (hit) {
              targets = [hit];
              break;
            }
          }
          if (targets.length > 0) break;
        }
      }
    }

    let workingLayers = doc.layers.slice();
    let totalFragmentsCreated = 0;
    const nextSelected: string[] = [];

    const trySplitTargets = (candidates: FragmentLayer[]): boolean => {
      let splitAny = false;
      for (const target of candidates) {
        const idx = workingLayers.findIndex((l) => l.id === target.id);
        if (idx === -1) continue;
        const res = performRipSplit({
          layer: target,
          canvasTearLines: strokes,
          nudgeDistanceCanvas: nudgeDist,
          simplifyEpsilonCanvas: eps,
        });
        if (res.didSplit) {
          splitAny = true;
          totalFragmentsCreated += res.fragments.length;
          workingLayers = [
            ...workingLayers.slice(0, idx),
            ...res.fragments,
            ...workingLayers.slice(idx + 1),
          ];
          nextSelected.push(...res.fragments.map((f) => f.id));
        }
      }
      return splitAny;
    };

    let didSplit = trySplitTargets(targets);

    if (!didSplit && scope !== 'all-hit') {
      const otherUnlocked = doc.layers
        .slice()
        .reverse()
        .filter((l) => l.visible && !l.locked && !targets.some((t) => t.id === l.id));
      for (const candidate of otherUnlocked) {
        if (trySplitTargets([candidate])) {
          didSplit = true;
          break;
        }
      }
    }

    if (!didSplit) {
      get().pushToast(
        'Draw the rip line all the way across a photo piece from edge to edge',
        'info'
      );
      return;
    }

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Rip Into ${totalFragmentsCreated} Fragments`,
        beforeDoc: doc,
        afterDoc: { ...doc, layers: workingLayers },
      })
    );
    set({ selectedLayerIds: nextSelected, activeMaskTarget: { kind: 'global' } });
    get().pushToast(`Ripped into ${totalFragmentsCreated} movable fragments`, 'success');
  },

  executeQueuedMultiRip() {
    const queued = get().queuedRipStrokes;
    if (queued.length === 0) return;
    set({ queuedRipStrokes: [], activeStroke: [] });
    get().applyRipStrokes(queued);
  },

  clearQueuedMultiRip() {
    set({ queuedRipStrokes: [], activeStroke: [] });
  },

  setExportModalOpen(open) {
    set({ isExportModalOpen: open });
  },

  async renderExportCanvas(maxDimension, allowTransparency) {
    const { document: doc, assets, masks } = get();
    return renderFullResolutionExport({
      document: doc,
      assets,
      masks,
      maxDimension,
      allowTransparency,
    });
  },
}));
