import { create } from 'zustand';
import {
  createDefaultAppearance,
  createDefaultEdgeStyle,
  createEmptyDocument,
  createFullPhotoLayer,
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
import {
  backgroundRegistry,
  edgeStyleRegistry,
  getDefaultParams,
  toolRegistry,
} from '@core/registries/registry';
import {
  FragmentBitmapCache,
  type LoadedAssetRuntime,
} from '@engine/renderer/fragmentCache';
import {
  hitTestLayers,
  renderFullResolutionExport,
  type ViewportCamera,
} from '@engine/renderer/compositor';
import {
  hydrateRuntimeAssetFromBlob,
  loadLastActiveProjectFromDb,
  persistAssetBlob,
  prepareImportedPhoto,
  saveActiveProjectToDb,
} from '@engine/storage/indexedDbStore';
import { parseProjectZipArchive } from '@plugins/exporters/exporters';

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning';
}

export interface EditorStoreState {
  document: ProjectDocument;
  history: HistoryState;
  assets: Map<string, LoadedAssetRuntime>;
  fragmentCache: FragmentBitmapCache;

  selectedLayerIds: string[];
  activeToolId: string;
  toolParamsById: Record<string, Record<string, unknown>>;

  camera: ViewportCamera;
  viewportSize: { width: number; height: number };

  // Interactive stroke/gesture transient state (not saved in Undo history)
  activeStroke: Point2D[];
  queuedRipStrokes: Point2D[][];
  dragStart: Point2D | null;
  dragCurrent: Point2D | null;

  isExportModalOpen: boolean;
  isBusy: boolean;
  autoSaveStatus: 'saved' | 'saving' | 'error';
  toasts: ToastNotice[];

  // Actions
  initWorkspace: () => Promise<void>;
  pushToast: (message: string, tone?: ToastNotice['tone']) => void;
  dismissToast: (id: string) => void;

  setViewportSize: (width: number, height: number) => void;
  setCamera: (camera: Partial<ViewportCamera>) => void;
  fitCanvasToViewport: (viewportW?: number, viewportH?: number) => void;

  setActiveTool: (toolId: string) => void;
  setToolParam: (toolId: string, key: string, value: unknown) => void;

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
  setLayerColor: (
    layerId: string,
    patch: Partial<ColorAdjustments>,
    coalesceKey?: string
  ) => void;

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

    // Glowing sun
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.arc(620, 470, 145, 0, Math.PI * 2);
    ctx.fill();

    // Layered mountain ridges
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
      const cx = 160 + (i % 3) * 420 + (i * 37) % 80;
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

    // Warm Mediterranean terracotta & cobalt architecture blocks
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
  fragmentCache: new FragmentBitmapCache(),

  selectedLayerIds: [],
  activeToolId: 'select-transform',
  toolParamsById: {},

  camera: { panX: 80, panY: 60, zoom: 0.48 },
  viewportSize: { width: 1000, height: 750 },

  activeStroke: [],
  queuedRipStrokes: [],
  dragStart: null,
  dragCurrent: null,

  isExportModalOpen: false,
  isBusy: false,
  autoSaveStatus: 'saved',
  toasts: [],

  async initWorkspace() {
    set({ toolParamsById: buildInitialToolParams() });
    try {
      const restored = await loadLastActiveProjectFromDb();
      if (restored && restored.document) {
        set({
          document: restored.document,
          assets: restored.runtimes,
          selectedLayerIds:
            restored.document.layers.length > 0
              ? [restored.document.layers[restored.document.layers.length - 1].id]
              : [],
        });
        get().fitCanvasToViewport();
        if (restored.document.layers.length > 0) {
          get().pushToast('Restored your last local collage project', 'info');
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

  setActiveTool(toolId) {
    const toolMap = get().toolParamsById;
    const tool = toolRegistry.get(toolId);
    const updatedMap =
      tool && !toolMap[toolId]
        ? { ...toolMap, [toolId]: getDefaultParams(tool.paramsSchema) }
        : toolMap;
    set({
      activeToolId: toolId,
      toolParamsById: updatedMap,
      activeStroke: [],
      queuedRipStrokes: [],
      dragStart: null,
      dragCurrent: null,
    });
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

  selectLayers(ids) {
    set({ selectedLayerIds: ids });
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
    set({
      document: res.doc,
      history: res.history,
    });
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

        // Persist deduplicated asset blob immediately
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
      selectedLayerIds: [],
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
      const { document: importedDoc, assetBlobs } = await parseProjectZipArchive(file);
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

      get().fragmentCache.clear();
      set({
        document: importedDoc,
        history: createHistoryState(60),
        assets: nextRuntimes,
        selectedLayerIds:
          importedDoc.layers.length > 0
            ? [importedDoc.layers[importedDoc.layers.length - 1].id]
            : [],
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

  setLayerColor(layerId, patch, coalesceKey) {
    const doc = get().document;
    get().dispatchCommand(
      createUpdateLayerCommand(
        doc,
        layerId,
        (l) => ({
          ...l,
          appearance: {
            ...l.appearance,
            color: { ...l.appearance.color, ...patch },
          },
        }),
        'Adjust Color Tone',
        coalesceKey
      )
    );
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
    set({ selectedLayerIds: [newId] });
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

    // Target either currently selected unlocked layer(s), or auto-pick topmost layer hit by loop centroid/points
    let candidateLayers = doc.layers.filter(
      (l) => selectedLayerIds.includes(l.id) && l.visible && !l.locked
    );

    if (candidateLayers.length === 0) {
      // Sample loop points + midpoint to find the topmost hit layer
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
    let newSelection: string[] = [];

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
    set({ selectedLayerIds: newSelection });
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
      // Verify if any stroke actually crosses a selected layer; if not, fall back to topmost hit layer along stroke!
      if (selectedUnlocked.length > 0) {
        targets = selectedUnlocked;
      }
      // Also find topmost layer touched along the stroke points if nothing selected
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

    // Friendly UX fallback: if user had Piece A selected, but drew a rip line across Piece B, auto-target Piece B!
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
    set({ selectedLayerIds: nextSelected });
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
    const { document: doc, assets } = get();
    return renderFullResolutionExport({
      document: doc,
      assets,
      maxDimension,
      allowTransparency,
    });
  },
}));
