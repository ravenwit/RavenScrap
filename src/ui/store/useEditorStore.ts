import { create } from 'zustand';
import {
  TICKS_PER_SECOND,
  createContainedSnapshotTransform,
  createDefaultAppearance,
  createDefaultColorAdjustments,
  createDefaultEdgeStyle,
  createDefaultTimeline,
  createEmptyDocument,
  createFullPhotoLayer,
  createSnapshotPhotoLayer,
  normalizeColorAdjustments,
  type AdjustmentMaskLayer,
  type AudioClip,
  type BlendMode,
  type ClipTransition,
  type ColorAdjustments,
  type FragmentLayer,
  type ImageAssetMeta,
  type KeyframeEasing,
  type MaskAnimatableChannel,
  type MediaAssetMeta,
  type PhotoToVideoFitMode,
  type Point2D,
  type ProjectDocument,
  type ShadowConfig,
  type TimelineFps,
  type TimelineTrack,
  type Transform2D,
  type VideoAnimatableChannel,
  type VideoClip,
} from '@core/document/types';
import {
  createDefaultTimelineDocument,
  hydrateProjectDocument,
  syncTimelineWithLayers,
} from '@core/document/migrations';
import {
  createGroupFromLayers,
  duplicateGroupInDoc,
  getGroupById,
  getGroupMemberIds,
  isLayerEffectivelyLocked,
  isLayerEffectivelyVisible,
  moveLayerIntoGroup,
  removeLayerFromGroup,
  reorderLayerWithinGroup,
  reorderTopLevelBlock,
  ungroupLayersInDoc,
} from '@core/document/groups';
import {
  applyCommandWithHistory,
  createHistoryState,
  redoCommand,
  undoCommand,
  type DocumentCommand,
  type HistoryState,
} from '@core/commands/history';
import {
  computeNextSnapshotLayerName,
  createAddPhotosCommand,
  createAddSnapshotLayerCommand,
  createDeleteLayersCommand,
  createDocumentPatchCommand,
  createDuplicateLayerCommand,
  createReorderLayersCommand,
  createUpdateCanvasCommand,
  createUpdateLayerCommand,
} from '@core/commands/commands';
import {
  createAddMarkerCommand,
  createAddTrackCommand,
  createApplyMotionPresetCommand,
  createDeleteClipsCommand,
  createEditKeyframeCommand,
  createMoveClipCommand,
  createPlaceLayerOnTimelineCommand,
  createPushClipToPhotoCommand,
  createRazorSplitCommand,
  createRemoveMarkerCommand,
  createRemoveTrackCommand,
  createRippleDeleteClipCommand,
  createSetAdjustmentMaskChannelCommand,
  createSetAudioVolumeKeyframeCommand,
  createSetVideoChannelValueCommand,
  createSetVideoClipTransitionCommand,
  createSlipClipCommand,
  createSyncAllClipsFromPhotoCommand,
  createSyncClipFromPhotoCommand,
  createToggleAdjustmentMaskStopwatchCommand,
  createToggleChannelStopwatchCommand,
  createTrimClipCommand,
  createUnlinkClipCommand,
  createUpdateAudioClipCommand,
  createUpdateSequenceSettingsCommand,
  createUpdateTrackCommand,
  createUpdateVideoClipCommand,
} from '@core/commands/timelineCommands';
import {
  applyCropRectToLayer,
  clampCropRect,
  computeAlignedTransform,
  computeFrameFitTransform,
  computeTransformForTargetSize,
  fitCropRectToAspect,
  getInitialCropRectFromLayer,
  resetLayerCropGeometry,
  resolveCropAspectRatio,
  type AlignFrameAction,
  type CropAspectPresetId,
  type CropHandleId,
  type CropRectSource,
  type FitFrameAction,
} from '@core/geometry/crop';
import {
  alignGroupTransformsToFrame,
  computeSelectionOBB,
  fitGroupTransformsToFrame,
  flipGroupTransforms,
  resizeGroupTransformsForTargetSize,
  rotateGroupTransforms,
  scaleGroupTransformsUniform,
  translateGroupTransforms,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import {
  performClosedLoopCutout,
  performRipSplit,
  type CutoutMode,
} from '@core/geometry/cutAndRip';
import { canvasToSource, sourceToCanvas } from '@core/geometry/polygon';
import {
  computeAutoEnhanceAdjustments,
  isNeutralDevelopSettings,
} from '@core/imaging/developKernel';
import {
  ALL_DEVELOP_MODULES,
  DEVELOP_MODULE_LIST,
  createDevelopClipboard,
  loadDevelopClipboardFromSession,
  mergeDevelopSettings,
  saveDevelopClipboardToSession,
  type DevelopClipboard,
  type DevelopModuleKey,
} from '@core/imaging/developClipboard';
import {
  backgroundRegistry,
  edgeStyleRegistry,
  getDefaultParams,
  getToolsInGroup,
  toolRegistry,
  type ToolGroupId,
  type WandLiveFeedbackOverlay,
} from '@core/registries/registry';
import {
  evaluateVideoFrameAtTick,
  resolveClipBaseVideoTransform,
  videoTransformToPhotoTransform,
} from '@core/timeline/evaluator';
import { upsertKeyframe, type CubicBezierTuple } from '@core/timeline/keyframes';
import type { CollageMotionPresetId } from '@core/timeline/motionPresets';
import {
  formatTimecode,
  snapTickToFrame,
  ticksPerFrame,
  toEvenDimension,
} from '@core/timeline/timebase';
import {
  reconcileClipsAfterLayerSplit,
  type PlaceLayerOnTimelineOptions,
} from '@core/timeline/trackOps';
import {
  hitTestGradientGizmo,
  renderGradientOnMask,
  type GradientGizmoHandle,
  type MaskGradientBlendMode,
  type MaskGradientConfig,
  type MaskGradientKind,
} from '@engine/mask/maskGradientEngine';
import {
  MagicWandFloodSession,
  computeCanvasAlignedStampTransform,
  computeFittedStampTransform,
  computeInitialStampTransform,
  prepareLayerSilhouetteBuffer,
  projectPreparedSilhouetteToMask,
  stampCanvasPolygonOnMask,
  type MaskBooleanMode,
  type PreparedSilhouetteBuffer,
} from '@engine/mask/maskShapeEngine';
import {
  LiveAudioScheduler,
  prepareImportedAudio,
} from '@engine/media/audioEngine';
import {
  isAudioMediaFile,
  isRawImageFile,
  isVideoMediaFile,
} from '@core/media/rawFormats';
import { linearRawCache } from '@engine/media/linearRawCache';
import { decodeRawLinearSmartPreview } from '@engine/media/rawDecoder';
import {
  VideoMediaPool,
  prepareImportedVideo,
} from '@engine/media/videoDecoderRuntime';
import {
  FragmentBitmapCache,
  LiveBrushPreviewSession,
  VideoEdgeStyleCache,
  type LoadedAssetRuntime,
} from '@engine/renderer/fragmentCache';
import {
  hitTestLayers,
  hitTestVideoClips,
  renderFullResolutionExport,
  renderPhotoArtboardSnapshot,
  renderVideoArtboardSnapshot,
  type ViewportCamera,
} from '@engine/renderer/compositor';
import {
  cleanUnusedMedia,
  computeBlobHash,
  ensureRawAssetLinearLoaded,
  getStorageQuotaEstimate,
  hydrateRuntimeAssetFromBlob,
  hydrateRuntimeFromRawSmartPreview,
  loadLastActiveProjectFromDb,
  persistAssetBlob,
  prepareImportedPhoto,
  prepareRawStage1Import,
  prepareRawStage2SmartPreview,
  registerRelinkedBlob,
  saveActiveProjectToDb,
  type StorageQuotaInfo,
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
import {
  MAX_SEQUENCE_DURATION_SECONDS,
  MIN_SEQUENCE_DURATION_SECONDS,
} from '@core/timeline/timebase';

export const MIN_TIMELINE_ZOOM = 0.05; // Fits 4+ hours in an 800px timeline viewport
export const MAX_TIMELINE_ZOOM = 1200; // Frame-level zoom (20px/f @ 60fps, 40px/f @ 30fps)
export const DEFAULT_VIDEO_TRACK_HEIGHT = 46;
export const DEFAULT_AUDIO_TRACK_HEIGHT = 44;
export const MIN_TRACK_HEIGHT = 28;
export const MAX_VIDEO_TRACK_HEIGHT = 140;
export const MAX_AUDIO_TRACK_HEIGHT = 160;

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'warning';
}

export type ActiveMaskTarget =
  | { kind: 'global' }
  | { kind: 'layer-mask' }
  | { kind: 'adjustment-mask'; id: string };

export type WorkspaceMode = 'photo' | 'video';

export type InspectorTabId = 'craft' | 'develop' | 'masks' | 'motion';

export interface SelectedKeyframeRef {
  clipKind: 'video' | 'audio';
  clipId: string;
  channel: VideoAnimatableChannel | 'volume';
  keyframeId: string;
  adjustmentMaskId?: string;
}

export interface ActiveGradientSession {
  sessionId: string;
  layerId: string;
  maskId: string;
  /** Mask canvas state BEFORE this gradient session started, enabling lossless live adjustments. */
  baseBeforeCanvas: HTMLCanvasElement;
  startCanvas: Point2D;
  endCanvas: Point2D;
  config: MaskGradientConfig;
  activeHandle: GradientGizmoHandle | null;
}

export interface ActiveCutoutStampSession {
  sessionId: string;
  targetLayerId: string;
  sourceLayerId: string;
  maskId: string;
  baseBeforeCanvas: HTMLCanvasElement;
  preparedBuffer: PreparedSilhouetteBuffer;
  stampTransform: Transform2D;
  mode: MaskBooleanMode;
  includeCraftEdge: boolean;
  offsetCanvasPx: number;
  featherCanvasPx: number;
}

export function isCuttingToolId(toolId: string): boolean {
  return (
    toolId === 'rip-line' ||
    toolId === 'freehand-cut' ||
    toolId === 'shape-cut'
  );
}

export function isMaskingToolId(toolId: string): boolean {
  return (
    toolId === 'mask-brush' ||
    toolId === 'mask-gradient' ||
    toolId === 'mask-object'
  );
}

const DEFAULT_GROUP_TOOL_IDS: Record<ToolGroupId, string[]> = {
  cut: ['rip-line', 'freehand-cut', 'shape-cut'],
  mask: ['mask-brush', 'mask-gradient', 'mask-object'],
};

function resolveGroupForToolId(toolId: string): ToolGroupId | undefined {
  const plugin = toolRegistry.get(toolId);
  if (plugin?.group) return plugin.group;
  if (isCuttingToolId(toolId)) return 'cut';
  if (isMaskingToolId(toolId)) return 'mask';
  return undefined;
}

function resolveOrderedGroupToolIds(group: ToolGroupId): string[] {
  const registered = getToolsInGroup(group);
  if (registered.length > 0) {
    return registered.map((t) => t.id);
  }
  return DEFAULT_GROUP_TOOL_IDS[group];
}

function buildGradientConfigFromToolParams(
  params: Record<string, unknown>
): MaskGradientConfig {
  return {
    kind: String(params.gradientKind ?? 'linear') as MaskGradientKind,
    mode: String(params.gradientMode ?? 'add') as MaskGradientBlendMode,
    midpoint: Math.min(0.92, Math.max(0.08, Number(params.midpoint ?? 50) / 100)),
    smoothness: Math.min(1, Math.max(0, Number(params.smoothness ?? 100) / 100)),
    opacity: Math.min(1, Math.max(0.05, Number(params.opacity ?? 100) / 100)),
    reversed: Boolean(params.reversed ?? false),
  };
}

export interface ActiveCropSession {
  layerId: string;
  assetWidth: number;
  assetHeight: number;
  /** Layer transform in active workspace coordinates captured when opening Crop mode. */
  referenceTransform: Transform2D;
  initialRect: CropRectSource;
  rect: CropRectSource;
  aspectPreset: CropAspectPresetId;
  straightenDeg: number;
  useCleanEdge: boolean;
  activeHandle: CropHandleId | null;
}

export interface SnapArtboardOptions {
  /** Include canvas backdrop (true) or capture visible layers onto transparent alpha (false). */
  includeBackground?: boolean;
  /** Capture source view ('photo' | 'video'); defaults to current workspaceMode. */
  sourceMode?: WorkspaceMode;
  /**
   * Video-mode timeline placement:
   * - `'clip'` (default in Video Mode): fixed-duration freeze-frame clip starting at playhead.
   * - `'still'`: full-sequence still image layer (`[0, durationTicks]`).
   */
  videoPlacement?: 'clip' | 'still';
  /** Fixed clip duration in seconds when `videoPlacement === 'clip'` (defaults to `snapshotClipDurationSec`). */
  clipDurationSeconds?: number;
}

export interface SnapArtboardResult {
  layerId: string;
  clipId: string;
  assetId: string;
  width: number;
  height: number;
}

export interface EditorStoreState {
  document: ProjectDocument;
  history: HistoryState;
  assets: Map<string, LoadedAssetRuntime>;
  masks: Map<string, MaskRuntime>;
  fragmentCache: FragmentBitmapCache;

  selectedLayerIds: string[];
  selectedGroupIds: string[];
  developClipboard: DevelopClipboard | null;
  activeToolId: string;
  lastToolByGroup: Record<ToolGroupId, string>;
  toolParamsById: Record<string, Record<string, unknown>>;
  inspectorTab: InspectorTabId;

  // Masking, Brush, Live Gradient, Crop & Object Selection workflow state
  activeMaskTarget: ActiveMaskTarget;
  /** Default mask kind created when stamping cutouts/wands while activeMaskTarget === 'global'. */
  preferredNewMaskKind: 'layer-mask' | 'adjustment-mask';
  showMaskOverlay: boolean;
  liveBrushSession: LiveBrushPreviewSession | null;
  activeGradientSession: ActiveGradientSession | null;
  activeCutoutStampSession: ActiveCutoutStampSession | null;
  activeCropSession: ActiveCropSession | null;
  compareOriginalLayerId: string | null;
  wandFeedback: WandLiveFeedbackOverlay | null;
  brushRenderTick: number;
  /** True during live Develop slider drags (caps active layer ROI preview at 512px, settling 100ms after idle). */
  isInteractiveColorPreview: boolean;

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
  activateToolGroup: (group: ToolGroupId) => void;
  cycleToolInGroup: (group: ToolGroupId) => void;
  setToolParam: (toolId: string, key: string, value: unknown) => void;
  adjustBrushSize: (deltaFactor: number) => void;
  toggleBrushPaintErase: () => void;

  selectLayers: (ids: string[]) => void;
  selectGroup: (groupId: string) => void;
  dispatchCommand: (cmd: DocumentCommand) => void;
  undo: () => void;
  redo: () => void;

  importPhotoFiles: (files: File[] | Blob[], names?: string[]) => Promise<void>;
  loadSampleStarterPhotos: () => Promise<void>;
  newProject: (name?: string, width?: number, height?: number) => void;
  importProjectArchive: (file: Blob) => Promise<void>;

  // Layer, Group & fragment operations
  updateLayerTransform: (
    layerId: string,
    updater: (t: Transform2D) => Transform2D,
    coalesceKey?: string
  ) => void;
  transformSelectionInteractive: (
    transformsByLayerId: Record<string, Transform2D>,
    options?: {
      label?: string;
      coalesceKey?: string;
      groupId?: string;
      nextGroupRotation?: number;
    }
  ) => void;
  flipSelectedLayers: (axis: 'x' | 'y') => void;
  rotateSelectedLayers90: (direction: 'cw' | 'ccw') => void;
  alignSelectedLayersToFrame: (action: AlignFrameAction) => void;
  fitSelectedLayersToFrame: (action: FitFrameAction) => void;
  nudgeSelectedLayers: (dx: number, dy: number) => void;
  setLayerTargetDimension: (
    layerId: string,
    axis: 'width' | 'height',
    targetPx: number,
    lockAspect: boolean
  ) => void;
  setSelectionTargetDimension: (
    axis: 'width' | 'height',
    targetPx: number,
    lockAspect: boolean
  ) => void;
  setSelectionCenter: (axis: 'x' | 'y', targetVal: number) => void;
  setSelectionUniformScale: (targetAvgScale: number) => void;
  setSelectionRotationRad: (targetRad: number) => void;

  // Non-destructive interactive Photo Crop & Straighten
  beginCropSession: (layerId?: string) => void;
  updateCropSessionRect: (rect: CropRectSource, activeHandle?: CropHandleId | null) => void;
  setCropActiveHandle: (handle: CropHandleId | null) => void;
  setCropAspectPreset: (preset: CropAspectPresetId) => void;
  setCropStraightenDeg: (deg: number) => void;
  setCropUseCleanEdge: (useCleanEdge: boolean) => void;
  commitCropSession: () => void;
  cancelCropSession: () => void;
  resetLayerCrop: (layerId?: string) => void;

  // Quick Develop helpers & Cross-Target Copy/Paste Develop Settings
  autoEnhanceLayer: (layerId: string) => void;
  resetLayerDevelop: (layerId: string) => void;
  setCompareOriginalLayerId: (layerId: string | null) => void;
  copyDevelopSettings: (options?: {
    layerId?: string;
    adjustmentMaskId?: string | null;
    modules?: DevelopModuleKey[];
  }) => boolean;
  pasteDevelopSettings: (options?: {
    layerId?: string;
    layerIds?: string[];
    adjustmentMaskId?: string | null;
    modules?: DevelopModuleKey[];
  }) => boolean;
  clearDevelopClipboard: () => void;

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

  // Masking, Brush, Gradient & Object Shape operations
  setActiveMaskTarget: (target: ActiveMaskTarget) => void;
  setPreferredNewMaskKind: (kind: 'layer-mask' | 'adjustment-mask') => void;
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

  beginBrushSession: (
    layerId: string,
    preferKindWhenGlobal?: 'layer-mask' | 'adjustment-mask'
  ) => {
    layer: FragmentLayer;
    mask: MaskRuntime;
    beforeCanvas: HTMLCanvasElement;
  } | null;
  notifyBrushDab: () => void;
  commitBrushSession: (
    mask: MaskRuntime,
    beforeCanvas: HTMLCanvasElement
  ) => Promise<void>;

  // Live Photoshop-style Mask Gradient operations
  clearActiveGradientSession: () => void;
  beginOrResumeGradientSession: (
    layerId: string,
    canvasPt: Point2D,
    hitRadiusCanvas: number
  ) => {
    layer: FragmentLayer;
    mask: MaskRuntime;
    handle: GradientGizmoHandle | 'new';
    stepBeforeCanvas: HTMLCanvasElement;
    stepBeforeSession: ActiveGradientSession | null;
    initialStartCanvas: Point2D;
    initialEndCanvas: Point2D;
  } | null;
  updateLiveGradientDrag: (params: {
    startCanvas: Point2D;
    endCanvas: Point2D;
    midpoint?: number;
    activeHandle: GradientGizmoHandle | null;
  }) => void;
  commitGradientDrag: (
    stepBeforeCanvas: HTMLCanvasElement,
    stepBeforeSession: ActiveGradientSession | null
  ) => Promise<void>;

  // Object Wand, Shape Stamp & Interactive Cutout Silhouette Projection
  beginMagicWandSession: (
    layerId: string,
    seedCanvasPt: Point2D,
    altKey: boolean
  ) => {
    layer: FragmentLayer;
    mask: MaskRuntime;
    beforeCanvas: HTMLCanvasElement;
    wandSession: MagicWandFloodSession;
    mode: MaskBooleanMode;
    initialTolerance: number;
    featherMaskPx: number;
  } | null;
  updateMagicWandDrag: (params: {
    mask: MaskRuntime;
    beforeCanvas: HTMLCanvasElement;
    wandSession: MagicWandFloodSession;
    seedCanvas: Point2D;
    currentCanvas: Point2D;
    tolerance: number;
    mode: MaskBooleanMode;
    featherMaskPx: number;
  }) => void;
  commitMagicWandSession: (
    mask: MaskRuntime,
    beforeCanvas: HTMLCanvasElement,
    wandSession: MagicWandFloodSession,
    finalTolerance: number
  ) => Promise<void>;
  applyCanvasPolygonToMask: (
    canvasLoop: Point2D[],
    altKey?: boolean
  ) => void;
  applyLayerSilhouetteToMask: (params: {
    targetLayerId: string;
    sourceLayerId: string;
    mode: MaskBooleanMode;
    includeCraftEdge?: boolean;
    offsetCanvasPx?: number;
    featherCanvasPx?: number;
  }) => void;
  clearActiveCutoutStampSession: () => void;
  beginCutoutStampTransformDrag: () => {
    mask: MaskRuntime;
    stepBeforeCanvas: HTMLCanvasElement;
    stepBeforeSession: ActiveCutoutStampSession;
    initialStampTransform: Transform2D;
  } | null;
  updateCutoutStampTransformLive: (
    updater: (prev: Transform2D) => Transform2D
  ) => void;
  commitCutoutStampTransformDrag: (
    stepBeforeCanvas: HTMLCanvasElement,
    stepBeforeSession: ActiveCutoutStampSession
  ) => Promise<void>;
  updateActiveCutoutStampOptions: (
    patch: Partial<{
      mode: MaskBooleanMode;
      includeCraftEdge: boolean;
      offsetCanvasPx: number;
      featherCanvasPx: number;
      placementPreset: 'fit' | 'canvas';
    }>,
    coalesceKey?: string
  ) => void;

  toggleLayerVisibility: (layerId: string) => void;
  toggleLayerLock: (layerId: string) => void;
  renameLayer: (layerId: string, name: string) => void;
  duplicateSelectedLayer: () => void;
  deleteSelectedLayers: () => void;
  reorderLayer: (fromIndex: number, toIndex: number) => void;
  reorderLayerDirection: (layerId: string, direction: 'up' | 'down') => void;

  // Photoshop-style Layer Groups
  groupSelectedLayers: (explicitLayerIds?: string[]) => string | null;
  ungroupLayers: (groupId?: string) => void;
  toggleGroupVisibility: (groupId: string) => void;
  toggleGroupLock: (groupId: string) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  renameGroup: (groupId: string, name: string) => void;
  reorderGroup: (groupId: string, direction: 'up' | 'down') => void;
  moveLayerToGroup: (layerId: string, targetGroupId: string) => void;
  removeLayerFromGroup: (layerId: string) => void;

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

  isShortcutsHelpOpen: boolean;
  setShortcutsHelpOpen: (open: boolean) => void;
  toggleShortcutsHelp: () => void;

  setExportModalOpen: (open: boolean) => void;
  renderExportCanvas: (
    maxDimension: number,
    allowTransparency: boolean
  ) => Promise<HTMLCanvasElement>;

  // Artboard & Video Frame Snapshot-to-Layer state/actions
  lastSnapshotFlashAt: number;
  snapshotClipDurationSec: number;
  snapshotIncludeBackdrop: boolean;
  setSnapshotClipDurationSec: (seconds: number) => void;
  setSnapshotIncludeBackdrop: (include: boolean) => void;
  snapArtboardToLayer: (options?: SnapArtboardOptions) => Promise<SnapArtboardResult | null>;

  // === Video Motion Studio State ===
  workspaceMode: WorkspaceMode;
  playheadTick: number;
  isPlaying: boolean;
  isLooping: boolean;
  snapEnabled: boolean;
  timelineZoomPxPerSec: number;
  timelineScrollSec: number;
  timelineViewportWidth: number;
  timelineVideoTrackHeight: number;
  timelineAudioTrackHeight: number;
  timelinePrevZoomState: { zoomPxPerSec: number; scrollSec: number } | null;
  selectedClipIds: string[];
  selectedKeyframe: SelectedKeyframeRef | null;
  expandedTrackIds: string[];
  draggingLayerId: string | null;
  storageQuota: StorageQuotaInfo | null;
  missingMediaAssetIds: string[];
  videoRenderTick: number;
  videoPool: VideoMediaPool;
  videoEdgeCache: VideoEdgeStyleCache;
  audioScheduler: LiveAudioScheduler;

  // === Video Motion Studio Actions ===
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setPlayheadTick: (tick: number, snapToFrames?: boolean) => void;
  stepFrames: (deltaFrames: number) => void;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  toggleLoop: () => void;
  toggleSnap: () => void;
  setTimelineViewportWidth: (width: number) => void;
  setTimelineZoom: (
    pxPerSec: number,
    options?: { anchorPx?: number; anchorTick?: number; anchor?: 'playhead' | 'none' }
  ) => void;
  setTimelineZoomAndScroll: (pxPerSec: number, scrollSec: number) => void;
  zoomTimelineByFactor: (factor: number, anchorPx?: number) => void;
  toggleFitTimelineToSequence: () => void;
  adjustTimelineTrackHeight: (target: 'all' | 'video' | 'audio', deltaPx: number) => void;
  resetTimelineTrackHeights: () => void;
  extendTimelineDuration: (deltaSeconds: number) => void;
  setTimelineScroll: (sec: number) => void;
  selectClips: (clipIds: string[]) => void;
  setSelectedKeyframe: (ref: SelectedKeyframeRef | null) => void;
  toggleTrackExpanded: (trackId: string) => void;
  setDraggingLayerId: (layerId: string | null) => void;

  importMediaFiles: (files: File[] | Blob[], names?: string[]) => Promise<void>;
  relinkMediaFiles: (files: File[]) => Promise<void>;
  refreshStorageQuota: () => Promise<void>;
  cleanUnusedStorageMedia: () => Promise<void>;

  updateSequenceSettings: (
    patch: Partial<{
      width: number;
      height: number;
      matchCanvasDimensions: boolean;
      photoFitMode: PhotoToVideoFitMode;
      fps: TimelineFps;
      durationTicks: number;
    }>,
    coalesceKey?: string
  ) => void;
  addTimelineTrack: (kind: 'video' | 'audio') => void;
  removeTimelineTrack: (trackId: string) => void;
  updateTimelineTrack: (
    trackId: string,
    patch: Partial<Pick<TimelineTrack, 'name' | 'muted' | 'solo' | 'locked' | 'visible'>>
  ) => void;

  moveTimelineClip: (
    clipKind: 'video' | 'audio',
    clipId: string,
    newInTick: number,
    newTrackId?: string,
    coalesceKey?: string
  ) => void;
  trimTimelineClip: (
    clipKind: 'video' | 'audio',
    clipId: string,
    edge: 'in' | 'out',
    targetTick: number,
    coalesceKey?: string
  ) => void;
  slipTimelineClip: (
    clipKind: 'video' | 'audio',
    clipId: string,
    deltaSourceTicks: number,
    coalesceKey?: string
  ) => void;
  razorSplitAtPlayhead: () => void;
  deleteSelectedClips: () => void;
  rippleDeleteSelectedClip: () => void;
  placeLayerOnTimeline: (
    layerId: string,
    options?: PlaceLayerOnTimelineOptions
  ) => string | null;
  unlinkSelectedClip: () => void;

  updateVideoClip: (
    clipId: string,
    updater: (clip: VideoClip) => VideoClip,
    label?: string,
    coalesceKey?: string
  ) => void;
  updateAudioClip: (
    clipId: string,
    updater: (clip: AudioClip) => AudioClip,
    label?: string,
    coalesceKey?: string
  ) => void;
  setVideoClipTransition: (
    clipId: string,
    edge: 'in' | 'out',
    transition: ClipTransition | undefined
  ) => void;

  setVideoChannelValue: (params: {
    clipId: string;
    channel: VideoAnimatableChannel;
    tick?: number;
    value: number;
    forceKeyframe?: boolean;
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
    coalesceKey?: string;
  }) => void;
  toggleChannelStopwatch: (
    clipId: string,
    channel: VideoAnimatableChannel,
    tick?: number
  ) => void;
  editKeyframe: (params: {
    clipKind: 'video' | 'audio';
    clipId: string;
    channel: VideoAnimatableChannel | 'volume';
    adjustmentMaskId?: string;
    action:
      | { type: 'remove'; keyframeIdOrTick: string | number }
      | { type: 'move'; keyframeId: string; nextTick: number; nextValue?: number }
      | { type: 'easing'; keyframeId: string; easing: KeyframeEasing; bezier?: CubicBezierTuple };
    coalesceKey?: string;
  }) => void;
  setAdjustmentMaskChannelValue: (params: {
    clipId: string;
    adjustmentMaskId: string;
    channel: MaskAnimatableChannel;
    tick?: number;
    value: number;
    easing?: KeyframeEasing;
    bezier?: CubicBezierTuple;
    coalesceKey?: string;
  }) => void;
  toggleAdjustmentMaskStopwatch: (
    clipId: string,
    adjustmentMaskId: string,
    channel: MaskAnimatableChannel,
    tick?: number
  ) => void;
  setAudioVolumeKeyframe: (
    clipId: string,
    tick: number,
    value: number,
    coalesceKey?: string,
    options?: {
      easing?: KeyframeEasing;
      bezier?: CubicBezierTuple;
    }
  ) => void;
  updateVideoTransformInteractive: (
    layerId: string,
    updater: (t: Transform2D) => Transform2D,
    coalesceKey?: string
  ) => void;

  syncClipFromPhoto: (clipId: string) => void;
  syncAllClipsFromPhoto: () => void;
  pushClipToPhoto: (clipId: string) => void;
  applyMotionPreset: (clipId: string, presetId: CollageMotionPresetId) => void;
  addMarkerAtPlayhead: (label?: string, color?: string) => void;
  removeTimelineMarker: (markerId: string) => void;
}

const DEVELOP_DRAG_SETTLE_MS = 100;

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let colorDragSettleTimer: ReturnType<typeof setTimeout> | null = null;
const maskPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
let playbackRafId: number | null = null;
let playbackOriginMs = 0;
let playbackOriginTick = 0;

function stopPlaybackRaf(): void {
  if (playbackRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(playbackRafId);
  }
  playbackRafId = null;
}

function cancelInteractiveColorDragSettle(getState: () => EditorStoreState): void {
  if (colorDragSettleTimer !== null) {
    clearTimeout(colorDragSettleTimer);
    colorDragSettleTimer = null;
  }
  getState().fragmentCache.setInteractiveColorDrag(false, null);
}

function scheduleInteractiveColorDragSettle(
  layerId: string,
  getState: () => EditorStoreState,
  setState: (
    partial:
      | Partial<EditorStoreState>
      | ((s: EditorStoreState) => Partial<EditorStoreState>)
  ) => void
): void {
  getState().fragmentCache.setInteractiveColorDrag(true, layerId);
  if (!getState().isInteractiveColorPreview) {
    setState({ isInteractiveColorPreview: true });
  }
  if (colorDragSettleTimer !== null) {
    clearTimeout(colorDragSettleTimer);
  }
  colorDragSettleTimer = setTimeout(() => {
    colorDragSettleTimer = null;
    getState().fragmentCache.setInteractiveColorDrag(false, null);
    setState((s) => ({
      isInteractiveColorPreview: false,
      brushRenderTick: s.brushRenderTick + 1,
    }));
  }, DEVELOP_DRAG_SETTLE_MS);
}

function wakeSleepingRawLayers(
  layerIds: readonly string[],
  getState: () => EditorStoreState,
  setState: (
    partial:
      | Partial<EditorStoreState>
      | ((s: EditorStoreState) => Partial<EditorStoreState>)
  ) => void
): void {
  if (layerIds.length === 0) return;
  const state = getState();
  if (state.isPlaying) return;

  const seenAssets = new Set<string>();
  // Prioritize primary (last) selected layers up to 4 concurrent Smart Previews (<= 36 MiB < 48 MiB LRU)
  for (let i = layerIds.length - 1; i >= 0 && seenAssets.size < 4; i--) {
    const layer = state.document.layers.find((l) => l.id === layerIds[i]);
    if (!layer || seenAssets.has(layer.assetId)) continue;
    seenAssets.add(layer.assetId);

    const assetId = layer.assetId;
    const runtime = state.assets.get(assetId);
    const meta = state.document.assets[assetId];
    const hash = runtime?.hash ?? meta?.hash;
    if (!runtime?.isRaw || runtime.isRawDeveloping || !hash || linearRawCache.has(hash)) {
      continue;
    }

    void (async () => {
      let entry = await ensureRawAssetLinearLoaded(hash);
      if (!entry && runtime.rawSourceBlob) {
        try {
          const decoded = await decodeRawLinearSmartPreview(runtime.rawSourceBlob);
          entry = linearRawCache.put(hash, {
            width: decoded.width,
            height: decoded.height,
            f16Rgb: decoded.f16Rgb,
            toneHint: decoded.toneHint,
            cameraName: decoded.cameraName || undefined,
          });
        } catch {
          entry = null;
        }
      }
      if (!entry || getState().isPlaying) return;

      const cur = getState().assets.get(assetId);
      if (!cur || cur.hash !== hash) return;
      setState((s) => {
        const latest = s.assets.get(assetId);
        if (!latest || latest.hash !== hash) return {};
        const nextAssets = new Map(s.assets);
        nextAssets.set(assetId, {
          ...latest,
          rawVersion: (latest.rawVersion ?? 1) + 1,
        });
        return {
          assets: nextAssets,
          brushRenderTick: s.brushRenderTick + 1,
        };
      });
    })();
  }
}

function finalizeRawStage2InBackground(params: {
  file: Blob;
  fileName: string;
  hash: string;
  assetId: string;
  getState: () => EditorStoreState;
  setState: (
    partial:
      | Partial<EditorStoreState>
      | ((s: EditorStoreState) => Partial<EditorStoreState>)
  ) => void;
}): void {
  const { file, fileName, hash, assetId, getState, setState } = params;
  void (async () => {
    try {
      const stage2 = await prepareRawStage2SmartPreview({
        file,
        fileName,
        hash,
      });

      const curState = getState();
      const curMeta = curState.document.assets[assetId];
      if (!curMeta || curMeta.hash !== hash) {
        if (stage2.runtime.objectUrl && typeof URL !== 'undefined') {
          URL.revokeObjectURL(stage2.runtime.objectUrl);
        }
        return;
      }

      if (curState.isPlaying) {
        linearRawCache.sleepAll();
      }

      setState((s) => {
        const latestMeta = s.document.assets[assetId];
        if (!latestMeta || latestMeta.hash !== hash) {
          if (stage2.runtime.objectUrl && typeof URL !== 'undefined') {
            URL.revokeObjectURL(stage2.runtime.objectUrl);
          }
          return {};
        }

        const prevRuntime = s.assets.get(assetId);
        if (
          prevRuntime?.objectUrl &&
          prevRuntime.objectUrl !== stage2.runtime.objectUrl &&
          typeof URL !== 'undefined'
        ) {
          URL.revokeObjectURL(prevRuntime.objectUrl);
        }

        const nextAssets = new Map(s.assets);
        nextAssets.set(assetId, {
          ...stage2.runtime,
          isRawDeveloping: false,
          rawVersion: (prevRuntime?.rawVersion ?? 0) + 1,
        });

        return {
          assets: nextAssets,
          document: {
            ...s.document,
            assets: {
              ...s.document.assets,
              [assetId]: {
                ...stage2.meta,
                name: latestMeta.name || stage2.meta.name,
              },
            },
          },
          brushRenderTick: s.brushRenderTick + 1,
        };
      });

      scheduleAutoSave(
        () => getState().document,
        (st) => setState({ autoSaveStatus: st }),
        (msg) => getState().pushToast(msg, 'warning')
      );
      void getState().refreshStorageQuota();
    } catch (err) {
      setState((s) => {
        const prevRuntime = s.assets.get(assetId);
        if (!prevRuntime || !prevRuntime.isRawDeveloping) return {};
        const nextAssets = new Map(s.assets);
        nextAssets.set(assetId, {
          ...prevRuntime,
          isRawDeveloping: false,
        });
        return { assets: nextAssets };
      });
      getState().pushToast(
        err instanceof Error
          ? err.message
          : 'RAW sensor decode fell back to embedded preview',
        'warning'
      );
    }
  })();
}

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
  return hydrateProjectDocument(doc);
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

function schedulePersistMaskRuntimeAsAsset(
  mask: MaskRuntime,
  getState: () => EditorStoreState,
  setState: (partial: Partial<EditorStoreState> | ((s: EditorStoreState) => Partial<EditorStoreState>)) => void,
  delayMs = 260
): void {
  const prevTimer = maskPersistTimers.get(mask.id);
  if (prevTimer) clearTimeout(prevTimer);
  const timer = setTimeout(() => {
    maskPersistTimers.delete(mask.id);
    void persistMaskRuntimeAsAsset(mask, getState, setState);
  }, delayMs);
  maskPersistTimers.set(mask.id, timer);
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

function resolveUnlockedSelectionEntries(
  doc: ProjectDocument,
  layerIds: readonly string[],
  workspaceMode: WorkspaceMode,
  playheadTick: number
): TransformTargetEntry[] {
  const idSet = new Set(layerIds);
  if (workspaceMode === 'video' && doc.timeline) {
    const evalFrame = evaluateVideoFrameAtTick(doc, playheadTick);
    const evalByLayerId = new Map(
      evalFrame.videoClips.map((ev) => [ev.layer.id, ev])
    );
    const entries: TransformTargetEntry[] = [];
    for (const l of doc.layers) {
      if (!idSet.has(l.id) || isLayerEffectivelyLocked(doc, l)) continue;
      const ev = evalByLayerId.get(l.id);
      if (ev) {
        if (ev.track.locked) continue;
        entries.push({ id: l.id, mask: l.mask, transform: ev.transform });
      } else {
        const clip = doc.timeline.videoClips.find((c) => c.layerId === l.id);
        if (!clip) continue;
        const track = doc.timeline.tracks.find((t) => t.id === clip.trackId);
        if (track?.locked) continue;
        entries.push({
          id: l.id,
          mask: l.mask,
          transform: resolveClipBaseVideoTransform(doc, clip, l),
        });
      }
    }
    return entries;
  }

  return doc.layers
    .filter((l) => idSet.has(l.id) && !isLayerEffectivelyLocked(doc, l))
    .map((l) => ({
      id: l.id,
      mask: l.mask,
      transform: l.transform,
    }));
}

function buildBatchTransformedDocument(
  doc: ProjectDocument,
  workspaceMode: WorkspaceMode,
  playheadTick: number,
  transformsByLayerId: Readonly<Record<string, Transform2D>>,
  groupRotationPatch?: { groupId: string; rotation: number }
): ProjectDocument {
  const nextGroups =
    groupRotationPatch && doc.groups
      ? doc.groups.map((g) =>
          g.id === groupRotationPatch.groupId
            ? { ...g, rotation: groupRotationPatch.rotation }
            : g
        )
      : doc.groups;

  if (workspaceMode === 'video' && doc.timeline) {
    const tl = doc.timeline;
    const evalFrame = evaluateVideoFrameAtTick(doc, playheadTick);
    const evalByClipId = new Map(evalFrame.videoClips.map((ev) => [ev.clip.id, ev]));

    // Map each target layerId to its active clip (or first clip on timeline)
    const targetClipIdByLayerId = new Map<string, string>();
    for (const layerId of Object.keys(transformsByLayerId)) {
      const clip =
        tl.videoClips.find(
          (c) => c.layerId === layerId && playheadTick >= c.inTick && playheadTick < c.outTick
        ) ?? tl.videoClips.find((c) => c.layerId === layerId);
      if (clip) {
        targetClipIdByLayerId.set(layerId, clip.id);
      }
    }

    const layerById = new Map(doc.layers.map((l) => [l.id, l]));
    const nextVideoClips = tl.videoClips.map((clip) => {
      if (targetClipIdByLayerId.get(clip.layerId) !== clip.id) return clip;
      const nextTransform = transformsByLayerId[clip.layerId];
      const layer = layerById.get(clip.layerId);
      if (!nextTransform || !layer || isLayerEffectivelyLocked(doc, layer)) return clip;

      const ev = evalByClipId.get(clip.id);
      const curTransform = ev ? ev.transform : resolveClipBaseVideoTransform(doc, clip, layer);
      const nextKf = { ...clip.keyframes };
      const nextBase: Transform2D = { ...resolveClipBaseVideoTransform(doc, clip, layer) };

      const syncField = (
        field: 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation' | 'anchorX' | 'anchorY'
      ) => {
        const val = nextTransform[field];
        if (Math.abs(val - curTransform[field]) < 1e-6) return;
        if (nextKf[field] && nextKf[field]!.length > 0) {
          nextKf[field] = upsertKeyframe(nextKf[field], {
            tick: playheadTick,
            value: val,
          });
        } else {
          nextBase[field] = val;
        }
      };

      syncField('x');
      syncField('y');
      syncField('scaleX');
      syncField('scaleY');
      syncField('rotation');
      syncField('anchorX');
      syncField('anchorY');
      nextBase.flipX = nextTransform.flipX;
      nextBase.flipY = nextTransform.flipY;

      return {
        ...clip,
        syncTransformWithPhoto: false,
        videoTransform: nextBase,
        keyframes: nextKf,
      };
    });

    return {
      ...doc,
      groups: nextGroups,
      timeline: {
        ...tl,
        videoClips: nextVideoClips,
      },
    };
  }

  const nextLayers = doc.layers.map((l) => {
    const nextT = transformsByLayerId[l.id];
    if (!nextT || isLayerEffectivelyLocked(doc, l)) return l;
    return { ...l, transform: nextT };
  });

  return {
    ...doc,
    layers: nextLayers,
    groups: nextGroups,
  };
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  document: createEmptyDocument(),
  history: createHistoryState(60),
  assets: new Map(),
  masks: new Map(),
  fragmentCache: new FragmentBitmapCache(),

  selectedLayerIds: [],
  selectedGroupIds: [],
  developClipboard: loadDevelopClipboardFromSession(),
  activeToolId: 'select-transform',
  lastToolByGroup: {
    cut: 'rip-line',
    mask: 'mask-brush',
  },
  toolParamsById: {},
  inspectorTab: 'craft',

  activeMaskTarget: { kind: 'global' },
  preferredNewMaskKind: 'layer-mask',
  showMaskOverlay: false,
  liveBrushSession: null,
  activeGradientSession: null,
  activeCutoutStampSession: null,
  activeCropSession: null,
  compareOriginalLayerId: null,
  wandFeedback: null,
  brushRenderTick: 0,
  isInteractiveColorPreview: false,

  camera: { panX: 80, panY: 60, zoom: 0.48 },
  viewportSize: { width: 1000, height: 750 },

  activeStroke: [],
  queuedRipStrokes: [],
  dragStart: null,
  dragCurrent: null,
  hoverCanvasPt: null,
  altPressed: false,

  isShortcutsHelpOpen: false,
  isExportModalOpen: false,
  isBusy: false,
  autoSaveStatus: 'saved',
  toasts: [],

  lastSnapshotFlashAt: 0,
  snapshotClipDurationSec: 3,
  snapshotIncludeBackdrop: true,

  // Video Motion Studio state
  workspaceMode: 'photo',
  playheadTick: 0,
  isPlaying: false,
  isLooping: true,
  snapEnabled: true,
  timelineZoomPxPerSec: 96,
  timelineScrollSec: 0,
  timelineViewportWidth: 800,
  timelineVideoTrackHeight: DEFAULT_VIDEO_TRACK_HEIGHT,
  timelineAudioTrackHeight: DEFAULT_AUDIO_TRACK_HEIGHT,
  timelinePrevZoomState: null,
  selectedClipIds: [],
  selectedKeyframe: null,
  expandedTrackIds: [],
  draggingLayerId: null,
  storageQuota: null,
  missingMediaAssetIds: [],
  videoRenderTick: 0,
  videoPool: new VideoMediaPool(12),
  videoEdgeCache: new VideoEdgeStyleCache(),
  audioScheduler: new LiveAudioScheduler(),

  async initWorkspace() {
    set({ toolParamsById: buildInitialToolParams() });
    get().videoPool.setFrameReadyCallback(() => {
      set((s) => ({ videoRenderTick: s.videoRenderTick + 1 }));
    });
    try {
      const restored = await loadLastActiveProjectFromDb();
      if (restored && restored.document) {
        const normDoc = normalizeRestoredDocument(restored.document);
        const maskMap = await hydrateMasksFromLoadedAssets(normDoc, restored.runtimes);
        const initialSelectedIds =
          normDoc.layers.length > 0
            ? [normDoc.layers[normDoc.layers.length - 1].id]
            : [];
        set({
          document: normDoc,
          assets: restored.runtimes,
          masks: maskMap,
          missingMediaAssetIds: restored.missingAssetIds ?? [],
          selectedLayerIds: initialSelectedIds,
        });
        wakeSleepingRawLayers(initialSelectedIds, get, set);
        get().fitCanvasToViewport();
        if (normDoc.layers.length > 0) {
          get().pushToast('Restored your last local RavenScrap project', 'info');
        }
      }
    } catch {
      // Fresh session fallback
    }
    void get().refreshStorageQuota();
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
    const { document: doc, viewportSize, workspaceMode } = get();
    const vw = viewportW ?? viewportSize.width;
    const vh = viewportH ?? viewportSize.height;
    if (vw <= 10 || vh <= 10) return;

    const frameW =
      workspaceMode === 'video' && doc.timeline ? doc.timeline.width : doc.canvas.width;
    const frameH =
      workspaceMode === 'video' && doc.timeline ? doc.timeline.height : doc.canvas.height;

    const pad = workspaceMode === 'video' ? 56 : 72;
    const zoom = Math.min(
      1.5,
      Math.max(
        0.08,
        Math.min((vw - pad * 2) / Math.max(1, frameW), (vh - pad * 2) / Math.max(1, frameH))
      )
    );
    const panX = (vw - frameW * zoom) * 0.5;
    const panY = (vh - frameH * zoom) * 0.5;
    set({ camera: { panX, panY, zoom } });
  },

  setInspectorTab(tab) {
    set({ inspectorTab: tab });
  },

  setActiveTool(toolId) {
    const toolMap = get().toolParamsById;
    const tool = toolRegistry.get(toolId);
    const group = resolveGroupForToolId(toolId);
    const updatedMap =
      tool && !toolMap[toolId]
        ? { ...toolMap, [toolId]: getDefaultParams(tool.paramsSchema) }
        : toolMap;
    set((s) => ({
      activeToolId: toolId,
      lastToolByGroup: group
        ? { ...s.lastToolByGroup, [group]: toolId }
        : s.lastToolByGroup,
      toolParamsById: updatedMap,
      inspectorTab: isMaskingToolId(toolId) ? 'masks' : s.inspectorTab,
      activeGradientSession:
        toolId === 'mask-gradient' ? s.activeGradientSession : null,
      activeCutoutStampSession:
        toolId === 'mask-object' ? s.activeCutoutStampSession : null,
      activeCropSession: toolId === 'photo-crop' ? s.activeCropSession : null,
      wandFeedback: null,
      activeStroke: [],
      queuedRipStrokes: [],
      dragStart: null,
      dragCurrent: null,
    }));
    if (toolId === 'photo-crop' && !get().activeCropSession) {
      get().beginCropSession();
    }
  },

  activateToolGroup(group) {
    const orderedIds = resolveOrderedGroupToolIds(group);
    const remembered = get().lastToolByGroup[group];
    const targetId = orderedIds.includes(remembered)
      ? remembered
      : orderedIds[0];
    if (targetId) {
      get().setActiveTool(targetId);
    }
  },

  cycleToolInGroup(group) {
    const orderedIds = resolveOrderedGroupToolIds(group);
    if (orderedIds.length === 0) return;
    const { activeToolId, lastToolByGroup } = get();
    const currentIdx = orderedIds.indexOf(activeToolId);
    const rememberedIdx = orderedIds.indexOf(lastToolByGroup[group]);
    const baseIdx =
      currentIdx >= 0 ? currentIdx : rememberedIdx >= 0 ? rememberedIdx : 0;
    const nextId = orderedIds[(baseIdx + 1) % orderedIds.length];
    get().setActiveTool(nextId);
  },

  setToolParam(toolId, key, value) {
    const nextToolParams = {
      ...(get().toolParamsById[toolId] ?? {}),
      [key]: value,
    };
    set((s) => ({
      toolParamsById: {
        ...s.toolParamsById,
        [toolId]: nextToolParams,
      },
      activeCutoutStampSession:
        toolId === 'mask-object' && key === 'objectMethod' && value !== 'cutout'
          ? null
          : s.activeCutoutStampSession,
    }));

    if (
      toolId === 'mask-object' &&
      key === 'booleanMode' &&
      get().activeCutoutStampSession
    ) {
      get().updateActiveCutoutStampOptions(
        { mode: String(value) as MaskBooleanMode },
        `stamp-mode:${get().activeCutoutStampSession!.sessionId}`
      );
      return;
    }

    // Live Photoshop-style Gradient re-evaluation when tweaking style/mode/midpoint/reverse
    const gradSession = get().activeGradientSession;
    if (toolId === 'mask-gradient' && gradSession) {
      const layer = get().document.layers.find((l) => l.id === gradSession.layerId);
      const mask = get().masks.get(gradSession.maskId);
      if (layer && mask) {
        const beforeSnap = cloneMaskCanvas(mask.canvas);
        const beforeSession: ActiveGradientSession = { ...gradSession };
        const nextConfig = buildGradientConfigFromToolParams(nextToolParams);
        const updatedSession: ActiveGradientSession = {
          ...gradSession,
          config: nextConfig,
        };

        renderGradientOnMask({
          mask,
          baseBeforeCanvas: gradSession.baseBeforeCanvas,
          layerTransform: layer.transform,
          startCanvas: gradSession.startCanvas,
          endCanvas: gradSession.endCanvas,
          config: nextConfig,
        });
        mask.thumbUrl = renderMaskThumbnail(mask.canvas);
        const afterSnap = cloneMaskCanvas(mask.canvas);

        const restoreMaskAndSession = (
          snap: HTMLCanvasElement,
          sess: ActiveGradientSession | null
        ) => {
          const ctx = mask.canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, mask.width, mask.height);
            ctx.drawImage(snap, 0, 0);
            mask.version++;
            mask.thumbUrl = renderMaskThumbnail(mask.canvas);
          }
          set({
            activeGradientSession:
              get().activeToolId === 'mask-gradient' ? sess : null,
          });
          schedulePersistMaskRuntimeAsAsset(mask, get, set);
        };

        const buildParamCmd = (
          snapB: HTMLCanvasElement,
          sessB: ActiveGradientSession | null,
          snapA: HTMLCanvasElement,
          sessA: ActiveGradientSession | null,
          ts: number,
          skipFirstExec: boolean
        ): DocumentCommand => {
          let isFirst = skipFirstExec;
          return {
            id: `gradp_${ts.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            label: 'Adjust Mask Gradient',
            coalesceKey: `grad-param:${gradSession.sessionId}:${key}`,
            timestamp: ts,
            execute(doc) {
              if (isFirst) {
                isFirst = false;
              } else {
                restoreMaskAndSession(snapA, sessA);
              }
              return { ...doc, updatedAt: Date.now() };
            },
            undo(doc) {
              restoreMaskAndSession(snapB, sessB);
              return { ...doc, updatedAt: Date.now() };
            },
            merge() {
              // Capture latest mask canvas & session on merge
              const latestSnap = cloneMaskCanvas(mask.canvas);
              const latestSess = get().activeGradientSession
                ? { ...get().activeGradientSession! }
                : sessA;
              return buildParamCmd(
                snapB,
                sessB,
                latestSnap,
                latestSess,
                Date.now(),
                false
              );
            },
          };
        };

        set({ activeGradientSession: updatedSession });
        const cmd = buildParamCmd(
          beforeSnap,
          beforeSession,
          afterSnap,
          updatedSession,
          Date.now(),
          true
        );
        const res = applyCommandWithHistory(get().document, get().history, cmd);
        set((s) => ({
          document: res.doc,
          history: res.history,
          brushRenderTick: s.brushRenderTick + 1,
        }));
        schedulePersistMaskRuntimeAsAsset(mask, get, set);
      }
    }
  },

  adjustBrushSize(deltaFactor) {
    const activeId = get().activeToolId;
    if (activeId === 'mask-object') {
      const params = get().toolParamsById['mask-object'] ?? {};
      const curTol = Number(params.tolerance ?? 24);
      const step = deltaFactor > 1 ? 4 : -4;
      const nextTol = Math.min(100, Math.max(2, Math.round(curTol + step)));
      get().setToolParam('mask-object', 'tolerance', nextTol);
      return;
    }
    const params = get().toolParamsById['mask-brush'] ?? {};
    const cur = Number(params.size ?? 72);
    const next = Math.min(400, Math.max(6, Math.round(cur * deltaFactor)));
    get().setToolParam('mask-brush', 'size', next);
  },

  toggleBrushPaintErase() {
    const activeId = get().activeToolId;
    if (activeId === 'mask-gradient') {
      const params = get().toolParamsById['mask-gradient'] ?? {};
      get().setToolParam('mask-gradient', 'reversed', !Boolean(params.reversed));
      return;
    }
    if (activeId === 'mask-object') {
      const params = get().toolParamsById['mask-object'] ?? {};
      const cur = String(params.booleanMode ?? 'add');
      get().setToolParam(
        'mask-object',
        'booleanMode',
        cur === 'subtract' ? 'add' : 'subtract'
      );
      return;
    }
    const params = get().toolParamsById['mask-brush'] ?? {};
    const cur = String(params.brushMode ?? 'paint');
    get().setToolParam('mask-brush', 'brushMode', cur === 'paint' ? 'erase' : 'paint');
  },

  selectLayers(ids) {
    const prevPrimary = get().selectedLayerIds[get().selectedLayerIds.length - 1];
    const nextPrimary = ids[ids.length - 1];
    const tl = get().document.timeline;
    const idSet = new Set(ids);
    const matchingClipIds = tl
      ? tl.videoClips.filter((c) => idSet.has(c.layerId)).map((c) => c.id)
      : [];
    set((s) => ({
      selectedLayerIds: ids,
      selectedGroupIds: [],
      selectedClipIds: matchingClipIds,
      selectedKeyframe:
        s.selectedKeyframe && matchingClipIds.includes(s.selectedKeyframe.clipId)
          ? s.selectedKeyframe
          : null,
      activeMaskTarget:
        prevPrimary === nextPrimary ? s.activeMaskTarget : { kind: 'global' },
      activeGradientSession:
        prevPrimary === nextPrimary ? s.activeGradientSession : null,
      activeCutoutStampSession:
        prevPrimary === nextPrimary ? s.activeCutoutStampSession : null,
      wandFeedback: null,
    }));
    wakeSleepingRawLayers(ids, get, set);
  },

  selectGroup(groupId) {
    const doc = get().document;
    const group = getGroupById(doc, groupId);
    if (!group) {
      set({ selectedGroupIds: [], selectedLayerIds: [], selectedClipIds: [] });
      return;
    }
    const memberIds = getGroupMemberIds(doc, groupId);
    const idSet = new Set(memberIds);
    const tl = doc.timeline;
    const matchingClipIds = tl
      ? tl.videoClips.filter((c) => idSet.has(c.layerId)).map((c) => c.id)
      : [];
    set({
      selectedGroupIds: [groupId],
      selectedLayerIds: memberIds,
      selectedClipIds: matchingClipIds,
      selectedKeyframe: null,
      activeMaskTarget: { kind: 'global' },
      activeGradientSession: null,
      activeCutoutStampSession: null,
      wandFeedback: null,
    });
    wakeSleepingRawLayers(memberIds, get, set);
  },

  dispatchCommand(cmd) {
    const { document: doc, history, fragmentCache, videoEdgeCache } = get();
    const result = applyCommandWithHistory(doc, history, cmd);
    const activeIds = new Set(result.doc.layers.map((l) => l.id));
    const activeGroupIds = new Set((result.doc.groups ?? []).map((g) => g.id));
    fragmentCache.pruneRemovedLayers(activeIds);
    videoEdgeCache.pruneRemovedLayers(activeIds);

    const validClipIds = new Set<string>([
      ...(result.doc.timeline?.videoClips.map((c) => c.id) ?? []),
      ...(result.doc.timeline?.audioClips.map((a) => a.id) ?? []),
    ]);

    set((s) => {
      const nextGroupIds = s.selectedGroupIds.filter((id) => activeGroupIds.has(id));
      const nextLayerIds =
        nextGroupIds.length === 1
          ? getGroupMemberIds(result.doc, nextGroupIds[0])
          : s.selectedLayerIds.filter((id) => activeIds.has(id));
      return {
        document: result.doc,
        history: result.history,
        selectedGroupIds: nextGroupIds,
        selectedLayerIds: nextLayerIds,
        selectedClipIds: s.selectedClipIds.filter((id) => validClipIds.has(id)),
        selectedKeyframe:
          s.selectedKeyframe && validClipIds.has(s.selectedKeyframe.clipId)
            ? s.selectedKeyframe
            : null,
      };
    });

    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  undo() {
    const { document: doc, history, fragmentCache, videoEdgeCache } = get();
    const res = undoCommand(doc, history);
    if (!res.undone) return;
    const activeIds = new Set(res.doc.layers.map((l) => l.id));
    const activeGroupIds = new Set((res.doc.groups ?? []).map((g) => g.id));
    fragmentCache.pruneRemovedLayers(activeIds);
    videoEdgeCache.pruneRemovedLayers(activeIds);
    const validClipIds = new Set<string>([
      ...(res.doc.timeline?.videoClips.map((c) => c.id) ?? []),
      ...(res.doc.timeline?.audioClips.map((a) => a.id) ?? []),
    ]);
    set((s) => {
      const nextGroupIds = s.selectedGroupIds.filter((id) => activeGroupIds.has(id));
      const nextLayerIds =
        nextGroupIds.length === 1
          ? getGroupMemberIds(res.doc, nextGroupIds[0])
          : s.selectedLayerIds.filter((id) => activeIds.has(id));
      return {
        document: res.doc,
        history: res.history,
        brushRenderTick: s.brushRenderTick + 1,
        selectedGroupIds: nextGroupIds,
        selectedLayerIds: nextLayerIds,
        selectedClipIds: s.selectedClipIds.filter((id) => validClipIds.has(id)),
        selectedKeyframe:
          s.selectedKeyframe && validClipIds.has(s.selectedKeyframe.clipId)
            ? s.selectedKeyframe
            : null,
      };
    });
    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  redo() {
    const { document: doc, history, fragmentCache, videoEdgeCache } = get();
    const res = redoCommand(doc, history);
    if (!res.redone) return;
    const activeIds = new Set(res.doc.layers.map((l) => l.id));
    const activeGroupIds = new Set((res.doc.groups ?? []).map((g) => g.id));
    fragmentCache.pruneRemovedLayers(activeIds);
    videoEdgeCache.pruneRemovedLayers(activeIds);
    const validClipIds = new Set<string>([
      ...(res.doc.timeline?.videoClips.map((c) => c.id) ?? []),
      ...(res.doc.timeline?.audioClips.map((a) => a.id) ?? []),
    ]);
    set((s) => {
      const nextGroupIds = s.selectedGroupIds.filter((id) => activeGroupIds.has(id));
      const nextLayerIds =
        nextGroupIds.length === 1
          ? getGroupMemberIds(res.doc, nextGroupIds[0])
          : s.selectedLayerIds.filter((id) => activeIds.has(id));
      return {
        document: res.doc,
        history: res.history,
        brushRenderTick: s.brushRenderTick + 1,
        selectedGroupIds: nextGroupIds,
        selectedLayerIds: nextLayerIds,
        selectedClipIds: s.selectedClipIds.filter((id) => validClipIds.has(id)),
        selectedKeyframe:
          s.selectedKeyframe && validClipIds.has(s.selectedKeyframe.clipId)
            ? s.selectedKeyframe
            : null,
      };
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
      const pendingRawStage2: Array<{
        file: Blob;
        fileName: string;
        hash: string;
        assetId: string;
      }> = [];
      let downscaledCount = 0;
      let rawCount = 0;

      const doc = get().document;
      const existingCount = doc.layers.length;

      for (let i = 0; i < files.length; i++) {
        const blob = files[i];
        const rawName =
          names?.[i] ?? (blob instanceof File ? blob.name : `Photo ${i + 1}`);

        if (isRawImageFile(blob, rawName)) {
          rawCount++;
          const stage1 = await prepareRawStage1Import(blob, rawName);

          if (stage1.hasQuickPreview) {
            // Stage 1 (<20 ms): Place craft layer immediately via zero-copy embedded preview!
            nextAssetsMap.set(stage1.meta.id, stage1.runtime);
            newMetas.push(stage1.meta);
            pendingRawStage2.push({
              file: blob,
              fileName: rawName,
              hash: stage1.hash,
              assetId: stage1.meta.id,
            });

            const layerId = `layer_${Date.now().toString(36)}_${i}_${Math.random()
              .toString(36)
              .slice(2, 6)}`;
            newLayers.push(
              createFullPhotoLayer({
                id: layerId,
                name: stage1.meta.name,
                asset: stage1.meta,
                canvasWidth: doc.canvas.width,
                canvasHeight: doc.canvas.height,
                offsetIndex: existingCount + i,
              })
            );
            continue;
          }

          // Fallback when RAW contains no embedded preview: run Stage 2 directly
          const stage2 = await prepareRawStage2SmartPreview({
            file: blob,
            fileName: rawName,
            hash: stage1.hash,
          });
          nextAssetsMap.set(stage2.meta.id, stage2.runtime);
          newMetas.push(stage2.meta);

          const layerId = `layer_${Date.now().toString(36)}_${i}_${Math.random()
            .toString(36)
            .slice(2, 6)}`;
          newLayers.push(
            createFullPhotoLayer({
              id: layerId,
              name: stage2.meta.name,
              asset: stage2.meta,
              canvasWidth: doc.canvas.width,
              canvasHeight: doc.canvas.height,
              offsetIndex: existingCount + i,
            })
          );
          continue;
        }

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
      const beforeDoc = get().document;
      const rawAfter = createAddPhotosCommand(beforeDoc, newMetas, newLayers).execute(beforeDoc);
      const syncedAfter = syncTimelineWithLayers(rawAfter);
      get().dispatchCommand(
        createDocumentPatchCommand({
          label:
            newLayers.length === 1
              ? `Add Photo "${newLayers[0].name}"`
              : `Add ${newLayers.length} Photos`,
          beforeDoc,
          afterDoc: syncedAfter,
        })
      );

      const lastLayerId = newLayers.length > 0 ? newLayers[newLayers.length - 1].id : null;
      const matchingClip = lastLayerId
        ? get().document.timeline?.videoClips.find((c) => c.layerId === lastLayerId)
        : undefined;
      set({
        selectedLayerIds: lastLayerId ? [lastLayerId] : [],
        selectedClipIds: matchingClip ? [matchingClip.id] : [],
        activeMaskTarget: { kind: 'global' },
        activeCutoutStampSession: null,
      });

      // Kick off non-blocking Stage 2 WASM Worker 16-bit Float16 Smart Preview development
      for (const job of pendingRawStage2) {
        finalizeRawStage2InBackground({
          ...job,
          getState: get,
          setState: set,
        });
      }

      if (pendingRawStage2.length > 0) {
        get().pushToast(
          newLayers.length === 1
            ? `Placed "${newLayers[0].name}" — developing 16-bit linear RAW in background…`
            : `Placed ${newLayers.length} photos — developing ${pendingRawStage2.length} RAW file(s) in background…`,
          'info'
        );
      } else if (rawCount > 0) {
        get().pushToast(
          newLayers.length === 1
            ? `Developed 16-bit linear RAW "${newLayers[0].name}"`
            : `Added ${newLayers.length} photos (${rawCount} linear RAW)`,
          'success'
        );
      } else if (downscaledCount > 0) {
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
      void get().refreshStorageQuota();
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
    get().pause();
    cancelInteractiveColorDragSettle(get);
    get().fragmentCache.clear();
    get().videoEdgeCache.clear();
    get().videoPool.dispose();
    linearRawCache.sleepAll();
    const fresh = createEmptyDocument(name);
    fresh.canvas.width = width;
    fresh.canvas.height = height;
    fresh.timeline = createDefaultTimeline(10, width, height, 30, true, 'contain');
    set({
      document: fresh,
      history: createHistoryState(60),
      masks: new Map(),
      selectedLayerIds: [],
      selectedGroupIds: [],
      selectedClipIds: [],
      selectedKeyframe: null,
      playheadTick: 0,
      missingMediaAssetIds: [],
      activeMaskTarget: { kind: 'global' },
      activeGradientSession: null,
      activeCutoutStampSession: null,
      activeCropSession: null,
      compareOriginalLayerId: null,
      wandFeedback: null,
      isInteractiveColorPreview: false,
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
    get().pause();
    cancelInteractiveColorDragSettle(get);
    set({ isBusy: true });
    try {
      const { document: rawDoc, assetBlobs, rawPreviews, missingAssetIds } =
        await parseProjectZipArchive(file);
      const importedDoc = normalizeRestoredDocument(rawDoc);
      const nextRuntimes = new Map<string, LoadedAssetRuntime>();
      linearRawCache.sleepAll();

      for (const [assetId, meta] of Object.entries(importedDoc.assets)) {
        const blob = assetBlobs.get(assetId);
        const rawPreview = rawPreviews.get(assetId);

        if (rawPreview) {
          const runtime = await hydrateRuntimeFromRawSmartPreview(
            meta,
            { ...rawPreview, rawSourceBlob: blob },
            { persistPreviewToIdb: true }
          );
          nextRuntimes.set(assetId, runtime);
          if (blob) {
            try {
              await persistAssetBlob(meta.hash, meta.mimeType, blob);
            } catch {
              // Non-fatal if browser quota reached; Smart Preview is already persisted
            }
          }
          continue;
        }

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
      const initialSelectedIds =
        importedDoc.layers.length > 0
          ? [importedDoc.layers[importedDoc.layers.length - 1].id]
          : [];

      get().fragmentCache.clear();
      get().videoEdgeCache.clear();
      get().videoPool.dispose();
      set({
        document: importedDoc,
        history: createHistoryState(60),
        assets: nextRuntimes,
        masks: maskMap,
        missingMediaAssetIds: missingAssetIds,
        playheadTick: 0,
        selectedKeyframe: null,
        selectedGroupIds: [],
        selectedLayerIds: initialSelectedIds,
        selectedClipIds:
          importedDoc.timeline && importedDoc.timeline.videoClips.length > 0
            ? [importedDoc.timeline.videoClips[importedDoc.timeline.videoClips.length - 1].id]
            : [],
        activeMaskTarget: { kind: 'global' },
        activeGradientSession: null,
        activeCutoutStampSession: null,
        activeCropSession: null,
        compareOriginalLayerId: null,
        wandFeedback: null,
        isInteractiveColorPreview: false,
        activeStroke: [],
        queuedRipStrokes: [],
      });
      wakeSleepingRawLayers(initialSelectedIds, get, set);
      get().fitCanvasToViewport();
      await saveActiveProjectToDb(importedDoc);
      void get().refreshStorageQuota();
      if (missingAssetIds.length > 0) {
        get().pushToast(
          `Opened "${importedDoc.name}" — ${missingAssetIds.length} external media file(s) need relinking`,
          'info'
        );
      } else {
        get().pushToast(`Opened project "${importedDoc.name}"`, 'success');
      }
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
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer || isLayerEffectivelyLocked(doc, layer)) return;
    const cmd = createUpdateLayerCommand(
      doc,
      layerId,
      (l) => ({ ...l, transform: updater(l.transform) }),
      'Transform Piece',
      coalesceKey
    );
    get().dispatchCommand(cmd);
  },

  transformSelectionInteractive(transformsByLayerId, options) {
    const { document: doc, workspaceMode, playheadTick } = get();
    if (Object.keys(transformsByLayerId).length === 0) return;

    const groupRotationPatch =
      options?.groupId && options.nextGroupRotation !== undefined
        ? { groupId: options.groupId, rotation: options.nextGroupRotation }
        : undefined;

    const afterDoc = buildBatchTransformedDocument(
      doc,
      workspaceMode,
      playheadTick,
      transformsByLayerId,
      groupRotationPatch
    );

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: options?.label ?? 'Transform Group',
        coalesceKey: options?.coalesceKey,
        beforeDoc: doc,
        afterDoc,
      })
    );
  },

  flipSelectedLayers(axis) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (selectedLayerIds.length === 0) return;

    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;

    // Collective group/multi-layer reflection around shared OBB center
    if (activeGroup || entries.length > 1) {
      const groupAngle = activeGroup?.rotation ?? 0;
      const obb = computeSelectionOBB(entries, groupAngle);
      if (!obb) return;
      const initMap: Record<string, Transform2D> = {};
      for (const e of entries) initMap[e.id] = e.transform;
      const nextMap = flipGroupTransforms(initMap, obb.center, axis);
      get().transformSelectionInteractive(nextMap, {
        label: axis === 'x' ? 'Flip Group Horizontal' : 'Flip Group Vertical',
        groupId: activeGroup?.id,
        nextGroupRotation: activeGroup ? -groupAngle : undefined,
      });
      return;
    }

    const single = entries[0];
    const nextTransform: Transform2D = {
      ...single.transform,
      flipX: axis === 'x' ? !single.transform.flipX : single.transform.flipX,
      flipY: axis === 'y' ? !single.transform.flipY : single.transform.flipY,
    };
    get().transformSelectionInteractive(
      { [single.id]: nextTransform },
      { label: axis === 'x' ? 'Flip Horizontal' : 'Flip Vertical' }
    );
  },

  rotateSelectedLayers90(direction) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (selectedLayerIds.length === 0) return;
    const delta = (direction === 'cw' ? 1 : -1) * (Math.PI / 2);

    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;

    if (activeGroup || entries.length > 1) {
      const groupAngle = activeGroup?.rotation ?? 0;
      const obb = computeSelectionOBB(entries, groupAngle);
      if (!obb) return;
      const initMap: Record<string, Transform2D> = {};
      for (const e of entries) initMap[e.id] = e.transform;
      const nextMap = rotateGroupTransforms(initMap, obb.center, delta);
      get().transformSelectionInteractive(nextMap, {
        label: direction === 'cw' ? 'Rotate Group 90° CW' : 'Rotate Group 90° CCW',
        groupId: activeGroup?.id,
        nextGroupRotation: activeGroup ? groupAngle + delta : undefined,
      });
      return;
    }

    const single = entries[0];
    get().transformSelectionInteractive(
      { [single.id]: { ...single.transform, rotation: single.transform.rotation + delta } },
      { label: direction === 'cw' ? 'Rotate 90° CW' : 'Rotate 90° CCW' }
    );
  },

  alignSelectedLayersToFrame(action) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (selectedLayerIds.length === 0) return;
    const isVideo = workspaceMode === 'video' && Boolean(doc.timeline);
    const frameW = isVideo ? doc.timeline!.width : doc.canvas.width;
    const frameH = isVideo ? doc.timeline!.height : doc.canvas.height;

    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;

    if (selectedGroupIds.length > 0 || entries.length > 1) {
      const nextMap = alignGroupTransformsToFrame(entries, frameW, frameH, action);
      get().transformSelectionInteractive(nextMap, { label: `Align Group ${action}` });
      return;
    }

    const single = entries[0];
    get().transformSelectionInteractive(
      { [single.id]: computeAlignedTransform(single.mask, single.transform, frameW, frameH, action) },
      { label: `Align ${action}` }
    );
  },

  fitSelectedLayersToFrame(action) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (selectedLayerIds.length === 0) return;
    const isVideo = workspaceMode === 'video' && Boolean(doc.timeline);
    const frameW = isVideo ? doc.timeline!.width : doc.canvas.width;
    const frameH = isVideo ? doc.timeline!.height : doc.canvas.height;

    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;

    const labels: Record<FitFrameAction, string> = {
      fit: 'Fit to Frame',
      fill: 'Fill Frame',
      'actual-size': 'Set 100% Scale',
      reset: 'Reset Transform',
    };

    if (activeGroup || entries.length > 1) {
      const { transforms, nextGroupRotation } = fitGroupTransformsToFrame(
        entries,
        frameW,
        frameH,
        action,
        activeGroup?.rotation ?? 0
      );
      get().transformSelectionInteractive(transforms, {
        label: labels[action],
        groupId: activeGroup?.id,
        nextGroupRotation: activeGroup ? nextGroupRotation : undefined,
      });
      return;
    }

    const single = entries[0];
    get().transformSelectionInteractive(
      { [single.id]: computeFrameFitTransform(single.mask, single.transform, frameW, frameH, action) },
      { label: labels[action] }
    );
  },

  nudgeSelectedLayers(dx, dy) {
    const { document: doc, selectedLayerIds, workspaceMode, playheadTick } = get();
    if (selectedLayerIds.length === 0 || (dx === 0 && dy === 0)) return;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;

    const initMap: Record<string, Transform2D> = {};
    for (const e of entries) initMap[e.id] = e.transform;
    const nextMap = translateGroupTransforms(initMap, dx, dy);
    const coalesceKey = `nudge:${workspaceMode}:${entries.map((e) => e.id).join(',')}`;
    get().transformSelectionInteractive(nextMap, {
      label: entries.length > 1 ? 'Nudge Group' : 'Nudge Piece',
      coalesceKey,
    });
  },

  setLayerTargetDimension(layerId, axis, targetPx, lockAspect) {
    const { document: doc, workspaceMode } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer || isLayerEffectivelyLocked(doc, layer)) return;

    if (workspaceMode === 'video' && doc.timeline) {
      get().updateVideoTransformInteractive(
        layerId,
        (t) => computeTransformForTargetSize(layer.mask, t, axis, targetPx, lockAspect),
        `vsize:${layerId}:${axis}`
      );
      return;
    }

    get().updateLayerTransform(
      layerId,
      (t) => computeTransformForTargetSize(layer.mask, t, axis, targetPx, lockAspect),
      `size:${layerId}:${axis}`
    );
  },

  setSelectionTargetDimension(axis, targetPx, lockAspect) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;
    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const nextMap = resizeGroupTransformsForTargetSize(
      entries,
      axis,
      targetPx,
      lockAspect,
      activeGroup?.rotation ?? 0
    );
    get().transformSelectionInteractive(nextMap, {
      label: `Resize Group ${axis}`,
      coalesceKey: `gsize:${activeGroup?.id ?? 'multi'}:${axis}`,
    });
  },

  setSelectionCenter(axis, targetVal) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (!Number.isFinite(targetVal)) return;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;
    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const obb = computeSelectionOBB(entries, activeGroup?.rotation ?? 0);
    if (!obb) return;
    const dx = axis === 'x' ? targetVal - obb.center[0] : 0;
    const dy = axis === 'y' ? targetVal - obb.center[1] : 0;
    const initMap: Record<string, Transform2D> = {};
    for (const e of entries) initMap[e.id] = e.transform;
    const nextMap = translateGroupTransforms(initMap, dx, dy);
    get().transformSelectionInteractive(nextMap, {
      label: `Move Group ${axis.toUpperCase()}`,
      coalesceKey: `gpos:${activeGroup?.id ?? 'multi'}:${axis}`,
    });
  },

  setSelectionUniformScale(targetAvgScale) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (!Number.isFinite(targetAvgScale) || targetAvgScale <= 0) return;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;
    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const obb = computeSelectionOBB(entries, activeGroup?.rotation ?? 0);
    if (!obb) return;

    const avgScale =
      entries.reduce((sum, e) => sum + (e.transform.scaleX + e.transform.scaleY) * 0.5, 0) /
      entries.length;
    if (avgScale <= 1e-6) return;
    const ratio = targetAvgScale / avgScale;

    const initMap: Record<string, Transform2D> = {};
    for (const e of entries) initMap[e.id] = e.transform;
    const nextMap = scaleGroupTransformsUniform(initMap, obb.center, ratio);
    get().transformSelectionInteractive(nextMap, {
      label: 'Scale Group',
      coalesceKey: `gscale:${activeGroup?.id ?? 'multi'}`,
    });
  },

  setSelectionRotationRad(targetRad) {
    const { document: doc, selectedLayerIds, selectedGroupIds, workspaceMode, playheadTick } =
      get();
    if (!Number.isFinite(targetRad)) return;
    const entries = resolveUnlockedSelectionEntries(
      doc,
      selectedLayerIds,
      workspaceMode,
      playheadTick
    );
    if (entries.length === 0) return;
    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const currentRot = activeGroup?.rotation ?? 0;
    const delta = targetRad - currentRot;
    if (Math.abs(delta) < 1e-6) return;

    const obb = computeSelectionOBB(entries, currentRot);
    if (!obb) return;
    const initMap: Record<string, Transform2D> = {};
    for (const e of entries) initMap[e.id] = e.transform;
    const nextMap = rotateGroupTransforms(initMap, obb.center, delta);
    get().transformSelectionInteractive(nextMap, {
      label: 'Rotate Group',
      coalesceKey: `grot:${activeGroup?.id ?? 'multi'}`,
      groupId: activeGroup?.id,
      nextGroupRotation: activeGroup ? targetRad : undefined,
    });
  },

  beginCropSession(explicitLayerId) {
    const {
      document: doc,
      selectedLayerIds,
      assets,
      workspaceMode,
      playheadTick,
    } = get();

    let target: FragmentLayer | undefined;
    if (explicitLayerId) {
      target = doc.layers.find(
        (l) => l.id === explicitLayerId && !isLayerEffectivelyLocked(doc, l)
      );
    }
    if (!target && selectedLayerIds.length > 0) {
      const id = selectedLayerIds[selectedLayerIds.length - 1];
      target = doc.layers.find((l) => l.id === id && !isLayerEffectivelyLocked(doc, l));
    }
    if (!target) {
      for (let i = doc.layers.length - 1; i >= 0; i--) {
        const l = doc.layers[i];
        if (
          !isLayerEffectivelyLocked(doc, l) &&
          isLayerEffectivelyVisible(doc, l, workspaceMode)
        ) {
          target = l;
          break;
        }
      }
    }

    if (!target) {
      get().pushToast('Select or import an unlocked photo to crop', 'info');
      return;
    }

    const meta = doc.assets[target.assetId];
    const runtime = assets.get(target.assetId);
    const assetWidth = Math.max(1, meta?.width ?? runtime?.width ?? 1000);
    const assetHeight = Math.max(1, meta?.height ?? runtime?.height ?? 1000);

    let referenceTransform: Transform2D = { ...target.transform };
    if (workspaceMode === 'video' && doc.timeline) {
      const evFrame = evaluateVideoFrameAtTick(doc, playheadTick);
      const ev = evFrame.videoClips.find((v) => v.layer.id === target!.id);
      if (ev) {
        referenceTransform = { ...ev.transform };
      } else {
        const clip = doc.timeline.videoClips.find((c) => c.layerId === target!.id);
        if (clip) {
          referenceTransform = resolveClipBaseVideoTransform(doc, clip, target);
        }
      }
    }

    const initialRect = getInitialCropRectFromLayer(target, assetWidth, assetHeight);
    get().pause();
    set({
      activeToolId: 'photo-crop',
      selectedLayerIds: [target.id],
      activeCropSession: {
        layerId: target.id,
        assetWidth,
        assetHeight,
        referenceTransform,
        initialRect,
        rect: { ...initialRect },
        aspectPreset: 'free',
        straightenDeg: 0,
        useCleanEdge: false,
        activeHandle: null,
      },
    });
  },

  updateCropSessionRect(rect, activeHandle) {
    set((s) => {
      if (!s.activeCropSession) return {};
      const clamped = clampCropRect(
        rect,
        s.activeCropSession.assetWidth,
        s.activeCropSession.assetHeight
      );
      return {
        activeCropSession: {
          ...s.activeCropSession,
          rect: clamped,
          activeHandle:
            activeHandle !== undefined ? activeHandle : s.activeCropSession.activeHandle,
        },
      };
    });
  },

  setCropActiveHandle(handle) {
    set((s) =>
      s.activeCropSession
        ? { activeCropSession: { ...s.activeCropSession, activeHandle: handle } }
        : {}
    );
  },

  setCropAspectPreset(preset) {
    set((s) => {
      if (!s.activeCropSession) return {};
      const sess = s.activeCropSession;
      const ratio = resolveCropAspectRatio(preset, sess.assetWidth, sess.assetHeight);
      const nextRect = fitCropRectToAspect(
        sess.rect,
        ratio,
        sess.assetWidth,
        sess.assetHeight
      );
      return {
        activeCropSession: {
          ...sess,
          aspectPreset: preset,
          rect: nextRect,
        },
      };
    });
  },

  setCropStraightenDeg(deg) {
    const safe = Math.max(-45, Math.min(45, Number.isFinite(deg) ? deg : 0));
    set((s) =>
      s.activeCropSession
        ? { activeCropSession: { ...s.activeCropSession, straightenDeg: safe } }
        : {}
    );
  },

  setCropUseCleanEdge(useCleanEdge) {
    set((s) =>
      s.activeCropSession
        ? { activeCropSession: { ...s.activeCropSession, useCleanEdge } }
        : {}
    );
  },

  commitCropSession() {
    const { document: doc, activeCropSession: sess, workspaceMode, playheadTick } = get();
    if (!sess) return;

    const target = doc.layers.find((l) => l.id === sess.layerId);
    if (!target) {
      set({ activeCropSession: null, activeToolId: 'select-transform' });
      return;
    }

    const tl = doc.timeline;
    const isVideo = workspaceMode === 'video' && Boolean(tl);
    const activeVideoClip = isVideo
      ? (tl!.videoClips.find(
          (c) =>
            c.layerId === target.id &&
            playheadTick >= c.inTick &&
            playheadTick < c.outTick
        ) ?? tl!.videoClips.find((c) => c.layerId === target.id))
      : undefined;
    const isDetachedVideo = Boolean(activeVideoClip && !activeVideoClip.syncTransformWithPhoto);

    const croppedLayer = applyCropRectToLayer(
      target,
      sess.rect,
      sess.assetWidth,
      sess.assetHeight,
      isDetachedVideo ? 0 : sess.straightenDeg,
      sess.useCleanEdge
    );

    let afterDoc: ProjectDocument = {
      ...doc,
      layers: doc.layers.map((l) => (l.id === target.id ? croppedLayer : l)),
    };

    if (afterDoc.timeline) {
      afterDoc = reconcileClipsAfterLayerSplit(afterDoc, target, [croppedLayer]);

      // Apply straighten angle to detached Video clip without disturbing Photo rotation
      if (isDetachedVideo && activeVideoClip && Math.abs(sess.straightenDeg) > 1e-4 && afterDoc.timeline) {
        const straightenRad = (sess.straightenDeg * Math.PI) / 180;
        afterDoc = {
          ...afterDoc,
          timeline: {
            ...afterDoc.timeline,
            videoClips: afterDoc.timeline.videoClips.map((c) => {
              if (c.id !== activeVideoClip.id) return c;
              const nextKf = { ...c.keyframes };
              if (nextKf.rotation && nextKf.rotation.length > 0) {
                nextKf.rotation = nextKf.rotation.map((k) => ({
                  ...k,
                  value: k.value + straightenRad,
                }));
              }
              return {
                ...c,
                videoTransform: c.videoTransform
                  ? {
                      ...c.videoTransform,
                      rotation: c.videoTransform.rotation + straightenRad,
                    }
                  : c.videoTransform,
                keyframes: nextKf,
              };
            }),
          },
        };
      }
    }

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Crop Photo',
        beforeDoc: doc,
        afterDoc,
      })
    );
    set({ activeCropSession: null, activeToolId: 'select-transform' });
    get().pushToast(
      `Cropped to ${Math.round(sess.rect.width)} × ${Math.round(sess.rect.height)} px`,
      'success'
    );
  },

  cancelCropSession() {
    set((s) => ({
      activeCropSession: null,
      activeToolId: s.activeToolId === 'photo-crop' ? 'select-transform' : s.activeToolId,
    }));
  },

  resetLayerCrop(explicitLayerId) {
    const { document: doc, selectedLayerIds, assets, activeCropSession } = get();
    const targetId =
      explicitLayerId ??
      activeCropSession?.layerId ??
      (selectedLayerIds.length > 0 ? selectedLayerIds[selectedLayerIds.length - 1] : undefined);
    if (!targetId) return;

    const target = doc.layers.find((l) => l.id === targetId);
    if (!target || target.locked) return;

    const meta = doc.assets[target.assetId];
    const runtime = assets.get(target.assetId);
    const assetWidth = Math.max(1, meta?.width ?? runtime?.width ?? 1000);
    const assetHeight = Math.max(1, meta?.height ?? runtime?.height ?? 1000);

    if (activeCropSession && activeCropSession.layerId === target.id) {
      set({
        activeCropSession: {
          ...activeCropSession,
          rect: { x: 0, y: 0, width: assetWidth, height: assetHeight },
          aspectPreset: 'free',
          straightenDeg: 0,
        },
      });
      return;
    }

    const restored = resetLayerCropGeometry(target, assetWidth, assetHeight);
    let afterDoc: ProjectDocument = {
      ...doc,
      layers: doc.layers.map((l) => (l.id === target.id ? restored : l)),
    };
    if (afterDoc.timeline) {
      afterDoc = reconcileClipsAfterLayerSplit(afterDoc, target, [restored]);
    }
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Reset Crop',
        beforeDoc: doc,
        afterDoc,
      })
    );
    get().pushToast('Restored full uncropped photo', 'info');
  },

  autoEnhanceLayer(layerId) {
    const { document: doc, assets } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const asset = assets.get(layer.assetId);
    const sourceEl =
      asset?.posterCanvas ??
      (asset && asset.image.naturalWidth > 0 ? asset.image : null);
    if (!asset || !sourceEl || typeof document === 'undefined') {
      get().pushToast('Could not analyze photo pixels for Auto Enhance', 'warning');
      return;
    }

    const sampleMax = 256;
    const scale = Math.min(1, sampleMax / Math.max(1, asset.width, asset.height));
    const sw = Math.max(1, Math.round(asset.width * scale));
    const sh = Math.max(1, Math.round(asset.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.drawImage(sourceEl, 0, 0, sw, sh);
    const imgData = ctx.getImageData(0, 0, sw, sh);
    canvas.width = 0;
    canvas.height = 0;

    const patch = computeAutoEnhanceAdjustments(imgData.data);
    get().updateActiveDevelop(
      layerId,
      (prev) => ({
        ...prev,
        exposure: patch.exposure,
        contrast: patch.contrast,
        highlights: patch.highlights,
        shadows: patch.shadows,
        whites: patch.whites,
        blacks: patch.blacks,
        vibrance: patch.vibrance,
      }),
      'Auto Enhance Tone'
    );
    get().pushToast('Applied Auto Enhance tone balance', 'success');
  },

  resetLayerDevelop(layerId) {
    get().updateActiveDevelop(
      layerId,
      () => createDefaultColorAdjustments(),
      'Reset All Develop'
    );
    set({ compareOriginalLayerId: null });
    get().pushToast('Reset Develop adjustments', 'info');
  },

  setCompareOriginalLayerId(layerId) {
    set({ compareOriginalLayerId: layerId });
  },

  copyDevelopSettings(options) {
    const { document: doc, selectedLayerIds, activeMaskTarget } = get();
    const targetLayerId =
      options?.layerId ??
      (selectedLayerIds.length > 0 ? selectedLayerIds[selectedLayerIds.length - 1] : undefined);
    if (!targetLayerId) {
      get().pushToast('Select a layer or adjustment mask to copy Develop settings', 'info');
      return false;
    }
    const layer = doc.layers.find((l) => l.id === targetLayerId);
    if (!layer) return false;

    const resolvedMaskId =
      options?.adjustmentMaskId !== undefined
        ? options.adjustmentMaskId
        : activeMaskTarget.kind === 'adjustment-mask'
          ? activeMaskTarget.id
          : null;

    let sourceSettings: ColorAdjustments;
    let sourceLabel: string;
    if (resolvedMaskId) {
      const am = (layer.adjustmentMasks ?? []).find((m) => m.id === resolvedMaskId);
      if (!am) return false;
      sourceSettings = normalizeColorAdjustments(am.develop);
      sourceLabel = `${layer.name} · ${am.name}`;
    } else {
      sourceSettings = normalizeColorAdjustments(layer.appearance.color);
      sourceLabel = layer.name;
    }

    const clipboard = createDevelopClipboard({
      settings: sourceSettings,
      sourceLabel,
      modules: options?.modules,
    });
    set({ developClipboard: clipboard });
    saveDevelopClipboardToSession(clipboard);

    const modScope =
      clipboard.includedModules.length === ALL_DEVELOP_MODULES.length
        ? 'Develop settings'
        : clipboard.includedModules.length === 1
          ? (DEVELOP_MODULE_LIST.find((m) => m.key === clipboard.includedModules[0])?.label ??
              'Develop module')
          : `${clipboard.includedModules.length} Develop modules`;
    get().pushToast(`Copied ${modScope} from "${sourceLabel}"`, 'success');
    return true;
  },

  pasteDevelopSettings(options) {
    const {
      document: doc,
      selectedLayerIds,
      selectedGroupIds,
      activeMaskTarget,
      developClipboard,
    } = get();

    if (!developClipboard) {
      get().pushToast('Copy Develop settings from a layer or mask first', 'info');
      return false;
    }

    const modules: DevelopModuleKey[] =
      options?.modules && options.modules.length > 0
        ? options.modules
        : developClipboard.includedModules;

    if (modules.length === 0) {
      get().pushToast('Choose at least one Develop module to paste', 'info');
      return false;
    }

    // 1. Explicit or active Local Adjustment Mask paste target
    const wantsMaskPaste =
      options?.adjustmentMaskId !== undefined
        ? options.adjustmentMaskId !== null
        : !options?.layerIds &&
          selectedGroupIds.length === 0 &&
          selectedLayerIds.length === 1 &&
          activeMaskTarget.kind === 'adjustment-mask';

    if (wantsMaskPaste) {
      const targetLayerId =
        options?.layerId ??
        (selectedLayerIds.length > 0 ? selectedLayerIds[selectedLayerIds.length - 1] : undefined);
      const maskId =
        options?.adjustmentMaskId ??
        (activeMaskTarget.kind === 'adjustment-mask' ? activeMaskTarget.id : null);
      if (!targetLayerId || !maskId) return false;

      const targetLayer = doc.layers.find((l) => l.id === targetLayerId);
      if (!targetLayer) return false;
      if (isLayerEffectivelyLocked(doc, targetLayer)) {
        get().pushToast(`"${targetLayer.name}" is locked — unlock to paste Develop`, 'warning');
        return false;
      }
      const targetMask = (targetLayer.adjustmentMasks ?? []).find((m) => m.id === maskId);
      if (!targetMask) return false;

      get().dispatchCommand(
        createUpdateLayerCommand(
          doc,
          targetLayer.id,
          (l) => ({
            ...l,
            adjustmentMasks: (l.adjustmentMasks ?? []).map((am) =>
              am.id === maskId
                ? {
                    ...am,
                    develop: mergeDevelopSettings(
                      normalizeColorAdjustments(am.develop),
                      developClipboard.settings,
                      modules
                    ),
                  }
                : am
            ),
          }),
          `Paste Develop to "${targetMask.name}"`
        )
      );
      set((s) => ({
        compareOriginalLayerId:
          s.compareOriginalLayerId === targetLayer.id ? null : s.compareOriginalLayerId,
      }));
      wakeSleepingRawLayers([targetLayer.id], get, set);
      get().pushToast(`Pasted Develop to mask "${targetMask.name}"`, 'success');
      return true;
    }

    // 2. Batch paste (explicit layerIds, selected Group, or multi-selection) or single layer
    const candidateIds =
      options?.layerIds && options.layerIds.length > 0
        ? options.layerIds
        : options?.layerId
          ? [options.layerId]
          : selectedLayerIds;

    if (candidateIds.length === 0) {
      get().pushToast('Select a layer, group, or mask to paste Develop settings', 'info');
      return false;
    }

    const candidateSet = new Set(candidateIds);
    const unlockedTargets = doc.layers.filter(
      (l) => candidateSet.has(l.id) && !isLayerEffectivelyLocked(doc, l)
    );
    if (unlockedTargets.length === 0) {
      get().pushToast('Selected layer(s) are locked — unlock to paste Develop', 'warning');
      return false;
    }

    const unlockedSet = new Set(unlockedTargets.map((l) => l.id));
    const afterLayers = doc.layers.map((l) =>
      unlockedSet.has(l.id)
        ? {
            ...l,
            appearance: {
              ...l.appearance,
              color: mergeDevelopSettings(
                normalizeColorAdjustments(l.appearance.color),
                developClipboard.settings,
                modules
              ),
            },
          }
        : l
    );

    const activeGroup =
      !options?.layerId && !options?.layerIds && selectedGroupIds.length === 1
        ? getGroupById(doc, selectedGroupIds[0])
        : undefined;
    const label =
      unlockedTargets.length === 1
        ? `Paste Develop to "${unlockedTargets[0].name}"`
        : activeGroup
          ? `Paste Develop to "${activeGroup.name}"`
          : `Paste Develop to ${unlockedTargets.length} Layers`;

    get().dispatchCommand(
      createDocumentPatchCommand({
        label,
        beforeDoc: doc,
        afterDoc: { ...doc, layers: afterLayers },
      })
    );
    set((s) => ({
      compareOriginalLayerId:
        s.compareOriginalLayerId && unlockedSet.has(s.compareOriginalLayerId)
          ? null
          : s.compareOriginalLayerId,
    }));
    wakeSleepingRawLayers(unlockedTargets.map((l) => l.id), get, set);
    get().pushToast(
      unlockedTargets.length === 1
        ? `Pasted Develop to "${unlockedTargets[0].name}"`
        : activeGroup
          ? `Pasted Develop to ${unlockedTargets.length} layers in "${activeGroup.name}"`
          : `Pasted Develop to ${unlockedTargets.length} layers`,
      'success'
    );
    return true;
  },

  clearDevelopClipboard() {
    set({ developClipboard: null });
    saveDevelopClipboardToSession(null);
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
    wakeSleepingRawLayers([layerId], get, set);
    if (coalesceKey) {
      scheduleInteractiveColorDragSettle(layerId, get, set);
    }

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

  // --- Masking, Brush, Live Gradient & Object Shape Workflow ---

  setActiveMaskTarget(target) {
    set({
      activeMaskTarget: target,
      activeGradientSession: null,
      activeCutoutStampSession: null,
      wandFeedback: null,
    });
    if (target.kind === 'layer-mask') {
      set({ preferredNewMaskKind: 'layer-mask' });
      // Layer transparency mask starts 100% white (visible): erasing/fading/punching blends non-destructively!
      get().setToolParam('mask-brush', 'brushMode', 'erase');
      get().setToolParam('mask-gradient', 'gradientMode', 'subtract');
      get().setToolParam('mask-object', 'booleanMode', 'replace');
    } else if (target.kind === 'adjustment-mask') {
      set({ preferredNewMaskKind: 'adjustment-mask' });
      // Local adjustment mask starts 0% black (empty): painting/adding reveals the adjustment!
      get().setToolParam('mask-brush', 'brushMode', 'paint');
      get().setToolParam('mask-gradient', 'gradientMode', 'add');
      get().setToolParam('mask-object', 'booleanMode', 'add');
    }
  },

  setPreferredNewMaskKind(kind) {
    set({ preferredNewMaskKind: kind });
  },

  setShowMaskOverlay(show) {
    set({ showMaskOverlay: show });
  },

  toggleMaskOverlay() {
    set((s) => ({ showMaskOverlay: !s.showMaskOverlay }));
  },

  ensureLayerTransparencyMask(layerId) {
    const { document: doc, assets, masks, activeToolId } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return null;

    if (layer.layerMask) {
      const existing = masks.get(layer.layerMask.maskId);
      if (existing) {
        get().setActiveMaskTarget({ kind: 'layer-mask' });
        if (!isMaskingToolId(activeToolId)) {
          get().setActiveTool('mask-brush');
        }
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
      fillWhite: true, // 100% visible initially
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
    if (!isMaskingToolId(get().activeToolId)) {
      get().setActiveTool('mask-brush');
    }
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
      set({
        activeMaskTarget: { kind: 'global' },
        activeGradientSession: null,
        activeCutoutStampSession: null,
      });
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
    const { document: doc, assets, masks, activeToolId } = get();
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
      fillWhite: false, // Empty black mask ready to brush/gradient/select onto!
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
    if (!isMaskingToolId(activeToolId)) {
      get().setActiveTool('mask-brush');
    }
    void persistMaskRuntimeAsAsset(mr, get, set);
    return newAdj;
  },

  removeAdjustmentMask(layerId, adjMaskId) {
    const doc = get().document;
    const nextLayers = doc.layers.map((l) =>
      l.id === layerId
        ? {
            ...l,
            adjustmentMasks: (l.adjustmentMasks ?? []).filter((m) => m.id !== adjMaskId),
          }
        : l
    );
    const nextTimeline = doc.timeline
      ? {
          ...doc.timeline,
          videoClips: doc.timeline.videoClips.map((vc) => {
            if (!vc.adjustmentMaskKeyframes || !(adjMaskId in vc.adjustmentMaskKeyframes)) {
              return vc;
            }
            const nextAdj = { ...vc.adjustmentMaskKeyframes };
            delete nextAdj[adjMaskId];
            return {
              ...vc,
              adjustmentMaskKeyframes:
                Object.keys(nextAdj).length > 0 ? nextAdj : undefined,
            };
          }),
        }
      : doc.timeline;

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Delete Adjustment Mask',
        beforeDoc: doc,
        afterDoc: {
          ...doc,
          layers: nextLayers,
          timeline: nextTimeline,
        },
      })
    );
    const curTarget = get().activeMaskTarget;
    const curSelKf = get().selectedKeyframe;
    if (
      (curTarget.kind === 'adjustment-mask' && curTarget.id === adjMaskId) ||
      curSelKf?.adjustmentMaskId === adjMaskId
    ) {
      set((s) => ({
        activeMaskTarget:
          curTarget.kind === 'adjustment-mask' && curTarget.id === adjMaskId
            ? { kind: 'global' }
            : s.activeMaskTarget,
        activeGradientSession:
          curTarget.kind === 'adjustment-mask' && curTarget.id === adjMaskId
            ? null
            : s.activeGradientSession,
        activeCutoutStampSession:
          curTarget.kind === 'adjustment-mask' && curTarget.id === adjMaskId
            ? null
            : s.activeCutoutStampSession,
        selectedKeyframe:
          s.selectedKeyframe?.adjustmentMaskId === adjMaskId
            ? null
            : s.selectedKeyframe,
      }));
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
    set({ activeGradientSession: null, activeCutoutStampSession: null });
    const beforeCanvas = cloneMaskCanvas(mr.canvas);
    fillMaskRuntime(mr, fillWhite);
    void get().commitBrushSession(mr, beforeCanvas);
  },

  beginBrushSession(layerId, preferKindWhenGlobal) {
    const state = get();
    let layer = state.document.layers.find((l) => l.id === layerId);
    if (
      !layer ||
      isLayerEffectivelyLocked(state.document, layer) ||
      !isLayerEffectivelyVisible(state.document, layer, state.workspaceMode)
    ) {
      return null;
    }

    if (state.activeGradientSession || state.activeCutoutStampSession) {
      set({ activeGradientSession: null, activeCutoutStampSession: null });
    }

    let target = state.activeMaskTarget;

    if (target.kind === 'global') {
      const desiredKind = preferKindWhenGlobal ?? state.preferredNewMaskKind;
      const existingAdj = layer.adjustmentMasks ?? [];

      if (desiredKind === 'layer-mask') {
        if (layer.layerMask) {
          target = { kind: 'layer-mask' };
          state.setActiveMaskTarget(target);
        } else {
          const createdLm = state.ensureLayerTransparencyMask(layerId);
          if (!createdLm) return null;
          target = { kind: 'layer-mask' };
          layer = get().document.layers.find((l) => l.id === layerId)!;
        }
      } else {
        if (existingAdj.length > 0) {
          target = { kind: 'adjustment-mask', id: existingAdj[existingAdj.length - 1].id };
          state.setActiveMaskTarget(target);
        } else {
          const created = state.addAdjustmentMask(layerId);
          if (!created) return null;
          target = { kind: 'adjustment-mask', id: created.id };
          layer = get().document.layers.find((l) => l.id === layerId)!;
        }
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
      set({ activeGradientSession: null, activeCutoutStampSession: null });
      void persistMaskRuntimeAsAsset(mask, get, set);
    };

    const brushCmd: DocumentCommand = {
      id: `brush_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: 'Edit Mask',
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

  clearActiveGradientSession() {
    const live = get().liveBrushSession;
    if (live) live.dispose();
    set({ activeGradientSession: null, liveBrushSession: null });
  },

  beginOrResumeGradientSession(layerId, canvasPt, hitRadiusCanvas) {
    const state = get();
    const existingGrad = state.activeGradientSession;

    // 1. Check if user grabbed an active handle on the current live gradient gizmo!
    if (existingGrad && existingGrad.layerId === layerId) {
      const hitHandle = hitTestGradientGizmo(
        existingGrad.startCanvas,
        existingGrad.endCanvas,
        existingGrad.config.midpoint,
        canvasPt,
        hitRadiusCanvas
      );
      if (hitHandle) {
        const layer = state.document.layers.find((l) => l.id === layerId);
        const mask = state.masks.get(existingGrad.maskId);
        const asset = layer ? state.assets.get(layer.assetId) : undefined;
        if (
          layer &&
          !isLayerEffectivelyLocked(state.document, layer) &&
          isLayerEffectivelyVisible(state.document, layer, state.workspaceMode) &&
          mask &&
          asset
        ) {
          const stepBeforeCanvas = cloneMaskCanvas(mask.canvas);
          const stepBeforeSession: ActiveGradientSession = {
            ...existingGrad,
            activeHandle: null,
          };

          const target = state.activeMaskTarget;
          try {
            const dpr =
              typeof window !== 'undefined'
                ? Math.min(2.5, window.devicePixelRatio || 1)
                : 1;
            const live = new LiveBrushPreviewSession({
              layer,
              asset,
              masks: state.masks,
              targetKind:
                target.kind === 'layer-mask' ? 'layer-mask' : 'adjustment-mask',
              adjustmentMaskId:
                target.kind === 'adjustment-mask' ? target.id : undefined,
              viewportZoom: state.camera.zoom,
              dpr,
            });
            set({
              liveBrushSession: live,
              activeGradientSession: {
                ...existingGrad,
                activeHandle: hitHandle,
              },
            });
          } catch {
            set({
              liveBrushSession: null,
              activeGradientSession: {
                ...existingGrad,
                activeHandle: hitHandle,
              },
            });
          }

          return {
            layer,
            mask,
            handle: hitHandle,
            stepBeforeCanvas,
            stepBeforeSession,
            initialStartCanvas: existingGrad.startCanvas,
            initialEndCanvas: existingGrad.endCanvas,
          };
        }
      }
    }

    // 2. Otherwise start a brand new live gradient session (using beginBrushSession to resolve/create mask + GPU preview!)
    const prevSession = existingGrad ? { ...existingGrad, activeHandle: null } : null;
    const baseSession = get().beginBrushSession(layerId);
    if (!baseSession) return null;

    const { layer, mask, beforeCanvas } = baseSession;
    const gradParams = get().toolParamsById['mask-gradient'] ?? {};
    const config = buildGradientConfigFromToolParams(gradParams);
    const sessionId = `grad_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const newGradSession: ActiveGradientSession = {
      sessionId,
      layerId: layer.id,
      maskId: mask.id,
      baseBeforeCanvas: beforeCanvas,
      startCanvas: canvasPt,
      endCanvas: canvasPt,
      config,
      activeHandle: 'end',
    };

    set({ activeGradientSession: newGradSession });

    return {
      layer,
      mask,
      handle: 'new',
      stepBeforeCanvas: cloneMaskCanvas(beforeCanvas),
      stepBeforeSession: prevSession,
      initialStartCanvas: canvasPt,
      initialEndCanvas: canvasPt,
    };
  },

  updateLiveGradientDrag({ startCanvas, endCanvas, midpoint, activeHandle }) {
    const gradSession = get().activeGradientSession;
    if (!gradSession) return;
    const layer = get().document.layers.find((l) => l.id === gradSession.layerId);
    const mask = get().masks.get(gradSession.maskId);
    if (!layer || !mask) return;

    const nextConfig: MaskGradientConfig =
      midpoint !== undefined
        ? { ...gradSession.config, midpoint }
        : gradSession.config;

    const nextSession: ActiveGradientSession = {
      ...gradSession,
      startCanvas,
      endCanvas,
      config: nextConfig,
      activeHandle,
    };

    renderGradientOnMask({
      mask,
      baseBeforeCanvas: gradSession.baseBeforeCanvas,
      layerTransform: layer.transform,
      startCanvas,
      endCanvas,
      config: nextConfig,
    });

    set((s) => ({
      activeGradientSession: nextSession,
      brushRenderTick: s.brushRenderTick + 1,
      toolParamsById:
        midpoint !== undefined
          ? {
              ...s.toolParamsById,
              'mask-gradient': {
                ...(s.toolParamsById['mask-gradient'] ?? {}),
                midpoint: Math.round(midpoint * 100),
              },
            }
          : s.toolParamsById,
    }));
  },

  async commitGradientDrag(stepBeforeCanvas, stepBeforeSession) {
    const live = get().liveBrushSession;
    if (live) {
      live.dispose();
    }
    const gradSession = get().activeGradientSession;
    if (!gradSession) {
      set({ liveBrushSession: null });
      return;
    }

    const settledSession: ActiveGradientSession = {
      ...gradSession,
      activeHandle: null,
    };
    set({
      liveBrushSession: null,
      activeGradientSession: settledSession,
    });

    const mask = get().masks.get(gradSession.maskId);
    if (!mask) return;

    mask.thumbUrl = renderMaskThumbnail(mask.canvas);
    const afterCanvas = cloneMaskCanvas(mask.canvas);

    const restoreState = (
      snap: HTMLCanvasElement,
      sess: ActiveGradientSession | null
    ) => {
      const ctx = mask.canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, mask.width, mask.height);
        ctx.drawImage(snap, 0, 0);
        mask.version++;
        mask.thumbUrl = renderMaskThumbnail(mask.canvas);
      }
      set({
        activeGradientSession:
          get().activeToolId === 'mask-gradient' ? sess : null,
      });
      void persistMaskRuntimeAsAsset(mask, get, set);
    };

    const gradCmd: DocumentCommand = {
      id: `gradd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: 'Mask Gradient',
      timestamp: Date.now(),
      execute(doc) {
        restoreState(afterCanvas, settledSession);
        return { ...doc, updatedAt: Date.now() };
      },
      undo(doc) {
        restoreState(stepBeforeCanvas, stepBeforeSession);
        return { ...doc, updatedAt: Date.now() };
      },
    };

    const { document: doc, history } = get();
    const nextPast = [...history.past, gradCmd];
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

  beginMagicWandSession(layerId, seedCanvasPt, altKey) {
    // Capture user's chosen booleanMode BEFORE beginBrushSession auto-creates/targets a mask!
    const preObjParams = get().toolParamsById['mask-object'] ?? {};
    const rawBool = String(preObjParams.booleanMode ?? 'replace') as MaskBooleanMode;

    const base = get().beginBrushSession(layerId, get().preferredNewMaskKind);
    if (!base) return null;
    const { layer, mask, beforeCanvas } = base;
    const asset = get().assets.get(layer.assetId);
    if (!asset) return null;

    // Restore user's chosen booleanMode in case setActiveMaskTarget altered it
    if (get().toolParamsById['mask-object']?.booleanMode !== rawBool) {
      set((s) => ({
        toolParamsById: {
          ...s.toolParamsById,
          'mask-object': {
            ...(s.toolParamsById['mask-object'] ?? {}),
            booleanMode: rawBool,
          },
        },
      }));
    }

    const objParams = get().toolParamsById['mask-object'] ?? {};
    const effectiveMode: MaskBooleanMode = altKey
      ? rawBool === 'subtract'
        ? 'add'
        : 'subtract'
      : rawBool;
    const initialTolerance = Number(objParams.tolerance ?? 24);
    const edgeWeight = Number(objParams.edgeAwareness ?? 60) / 100;
    const contiguous = Boolean(objParams.contiguous ?? true);
    const featherCanvasPx = Number(objParams.feather ?? 1);

    const scaleAvg = Math.max(
      0.05,
      (layer.transform.scaleX + layer.transform.scaleY) * 0.5
    );
    const maskPerSource =
      (mask.width / Math.max(1, mask.sourceWidth) +
        mask.height / Math.max(1, mask.sourceHeight)) *
      0.5;
    const featherMaskPx = (featherCanvasPx * maskPerSource) / scaleAvg;

    const seedSourcePt = canvasToSource(seedCanvasPt, layer.transform);
    const wandSession = new MagicWandFloodSession({
      layer,
      asset,
      mask,
      seedSourcePt,
      edgeWeight,
      contiguous,
    });

    wandSession.applyAtTolerance({
      mask,
      baseBeforeCanvas: beforeCanvas,
      tolerance0to100: initialTolerance,
      mode: effectiveMode,
      featherMaskPx,
    });

    set((s) => ({
      wandFeedback: {
        seedCanvas: seedCanvasPt,
        currentCanvas: seedCanvasPt,
        tolerance: initialTolerance,
        mode: effectiveMode,
      },
      brushRenderTick: s.brushRenderTick + 1,
    }));

    return {
      layer,
      mask,
      beforeCanvas,
      wandSession,
      mode: effectiveMode,
      initialTolerance,
      featherMaskPx,
    };
  },

  updateMagicWandDrag({
    mask,
    beforeCanvas,
    wandSession,
    seedCanvas,
    currentCanvas,
    tolerance,
    mode,
    featherMaskPx,
  }) {
    wandSession.applyAtTolerance({
      mask,
      baseBeforeCanvas: beforeCanvas,
      tolerance0to100: tolerance,
      mode,
      featherMaskPx,
    });

    set((s) => ({
      wandFeedback: {
        seedCanvas,
        currentCanvas,
        tolerance,
        mode,
      },
      brushRenderTick: s.brushRenderTick + 1,
    }));
  },

  async commitMagicWandSession(mask, beforeCanvas, wandSession, finalTolerance) {
    wandSession.dispose();
    set((s) => ({
      wandFeedback: null,
      toolParamsById: {
        ...s.toolParamsById,
        'mask-object': {
          ...(s.toolParamsById['mask-object'] ?? {}),
          tolerance: Math.round(finalTolerance),
        },
      },
    }));
    await get().commitBrushSession(mask, beforeCanvas);
  },

  applyCanvasPolygonToMask(canvasLoop, altKey = false) {
    if (canvasLoop.length < 3) return;
    const { document: doc, selectedLayerIds } = get();

    let targetLayerId =
      selectedLayerIds.length > 0
        ? selectedLayerIds[selectedLayerIds.length - 1]
        : null;

    if (!targetLayerId) {
      const midX = canvasLoop.reduce((s, p) => s + p[0], 0) / canvasLoop.length;
      const midY = canvasLoop.reduce((s, p) => s + p[1], 0) / canvasLoop.length;
      const hit =
        hitTestLayers(doc, [midX, midY], false) ??
        canvasLoop.map((pt) => hitTestLayers(doc, pt, false)).find(Boolean) ??
        null;
      if (hit) {
        get().selectLayers([hit.id]);
        targetLayerId = hit.id;
      }
    }

    if (!targetLayerId) {
      get().pushToast('Select or draw over an unlocked photo piece to mask it', 'info');
      return;
    }

    const preObjParams = get().toolParamsById['mask-object'] ?? {};
    const rawBool = String(preObjParams.booleanMode ?? 'replace') as MaskBooleanMode;
    const featherCanvasPx = Number(preObjParams.feather ?? 1);

    const base = get().beginBrushSession(targetLayerId, get().preferredNewMaskKind);
    if (!base) return;
    const { layer, mask, beforeCanvas } = base;

    if (get().toolParamsById['mask-object']?.booleanMode !== rawBool) {
      set((s) => ({
        toolParamsById: {
          ...s.toolParamsById,
          'mask-object': {
            ...(s.toolParamsById['mask-object'] ?? {}),
            booleanMode: rawBool,
          },
        },
      }));
    }

    const effectiveMode: MaskBooleanMode = altKey
      ? rawBool === 'subtract'
        ? 'add'
        : 'subtract'
      : rawBool;

    stampCanvasPolygonOnMask({
      canvasLoop,
      targetLayerTransform: layer.transform,
      targetMask: mask,
      baseBeforeCanvas: beforeCanvas,
      mode: effectiveMode,
      featherCanvasPx,
    });

    void get().commitBrushSession(mask, beforeCanvas);
  },

  applyLayerSilhouetteToMask({
    targetLayerId,
    sourceLayerId,
    mode,
    includeCraftEdge = false,
    offsetCanvasPx = 0,
    featherCanvasPx = 0,
  }) {
    const doc = get().document;
    const sourceLayer = doc.layers.find((l) => l.id === sourceLayerId);
    if (!sourceLayer) return;
    const sourceAsset = get().assets.get(sourceLayer.assetId);
    if (!sourceAsset) return;

    const prevStampSession = get().activeCutoutStampSession;
    const base = get().beginBrushSession(targetLayerId, get().preferredNewMaskKind);
    if (!base) {
      get().pushToast(
        'Unlock and show the target photo piece first before stamping a cutout mask',
        'warning'
      );
      return;
    }
    const { layer: targetLayer, mask: targetMask, beforeCanvas } = base;

    // Dispose immediate brush preview session; LiveBrushPreviewSession spins up during handle drags
    const live = get().liveBrushSession;
    if (live) {
      live.dispose();
    }

    const { transform: stampTransform, wasAutoFitted } =
      computeInitialStampTransform(sourceLayer, targetLayer);

    const preparedBuffer = prepareLayerSilhouetteBuffer({
      sourceLayer,
      sourceAsset,
      targetMaskId: targetMask.id,
      masks: get().masks,
      stampTransform,
      includeCraftEdge,
      offsetCanvasPx,
      featherCanvasPx,
    });

    projectPreparedSilhouetteToMask({
      prepared: preparedBuffer,
      stampTransform,
      targetLayerTransform: targetLayer.transform,
      targetMask,
      baseBeforeCanvas: beforeCanvas,
      mode,
    });

    targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);
    const afterCanvas = cloneMaskCanvas(targetMask.canvas);

    const sessionId = `cstamp_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    const settledSession: ActiveCutoutStampSession = {
      sessionId,
      targetLayerId: targetLayer.id,
      sourceLayerId: sourceLayer.id,
      maskId: targetMask.id,
      baseBeforeCanvas: beforeCanvas,
      preparedBuffer,
      stampTransform,
      mode,
      includeCraftEdge,
      offsetCanvasPx,
      featherCanvasPx,
    };

    const objTool = toolRegistry.get('mask-object');
    const existingObjParams =
      get().toolParamsById['mask-object'] ??
      (objTool ? getDefaultParams(objTool.paramsSchema) : {});

    set((s) => ({
      liveBrushSession: null,
      activeToolId: 'mask-object',
      inspectorTab: 'masks',
      activeGradientSession: null,
      activeCutoutStampSession: settledSession,
      toolParamsById: {
        ...s.toolParamsById,
        'mask-object': {
          ...existingObjParams,
          objectMethod: 'cutout',
          booleanMode: mode,
        },
      },
    }));

    const restoreStampState = (
      snap: HTMLCanvasElement,
      sess: ActiveCutoutStampSession | null
    ) => {
      const ctx = targetMask.canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, targetMask.width, targetMask.height);
        ctx.drawImage(snap, 0, 0);
        targetMask.version++;
        targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);
      }
      set({
        activeCutoutStampSession:
          get().activeToolId === 'mask-object' ? sess : null,
      });
      void persistMaskRuntimeAsAsset(targetMask, get, set);
    };

    const stampCmd: DocumentCommand = {
      id: `stamp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: 'Stamp Cutout Shape Mask',
      timestamp: Date.now(),
      execute(d) {
        restoreStampState(afterCanvas, settledSession);
        return { ...d, updatedAt: Date.now() };
      },
      undo(d) {
        restoreStampState(beforeCanvas, prevStampSession);
        return { ...d, updatedAt: Date.now() };
      },
    };

    const { document: latestDoc, history } = get();
    const nextPast = [...history.past, stampCmd];
    if (nextPast.length > history.maxSteps) {
      nextPast.splice(0, nextPast.length - history.maxSteps);
    }
    set((s) => ({
      history: { ...history, past: nextPast, future: [] },
      brushRenderTick: s.brushRenderTick + 1,
      document: { ...latestDoc, updatedAt: Date.now() },
    }));

    void persistMaskRuntimeAsAsset(targetMask, get, set);

    const actionVerb =
      mode === 'subtract'
        ? 'Punched out'
        : mode === 'intersect'
          ? 'Clipped mask to'
          : mode === 'add'
            ? 'Added shape of'
            : 'Masked to shape of';
    const srcLabel =
      sourceLayer.id === targetLayer.id ? 'Own Cutout / Alpha' : sourceLayer.name;
    get().pushToast(
      wasAutoFitted
        ? `${actionVerb} "${srcLabel}" (centered to fit — drag cyan handles to move/resize)`
        : `${actionVerb} "${srcLabel}" — drag cyan handles on canvas to move/resize`,
      'success'
    );
  },

  clearActiveCutoutStampSession() {
    const live = get().liveBrushSession;
    if (live) live.dispose();
    set({ activeCutoutStampSession: null, liveBrushSession: null });
  },

  beginCutoutStampTransformDrag() {
    const state = get();
    const sess = state.activeCutoutStampSession;
    if (!sess) return null;
    const layer = state.document.layers.find((l) => l.id === sess.targetLayerId);
    const mask = state.masks.get(sess.maskId);
    const asset = layer ? state.assets.get(layer.assetId) : undefined;
    if (
      !layer ||
      isLayerEffectivelyLocked(state.document, layer) ||
      !isLayerEffectivelyVisible(state.document, layer, state.workspaceMode) ||
      !mask ||
      !asset
    ) {
      return null;
    }

    const stepBeforeCanvas = cloneMaskCanvas(mask.canvas);
    const stepBeforeSession: ActiveCutoutStampSession = { ...sess };
    const target = state.activeMaskTarget;

    try {
      const dpr =
        typeof window !== 'undefined'
          ? Math.min(2.5, window.devicePixelRatio || 1)
          : 1;
      const live = new LiveBrushPreviewSession({
        layer,
        asset,
        masks: state.masks,
        targetKind: target.kind === 'layer-mask' ? 'layer-mask' : 'adjustment-mask',
        adjustmentMaskId: target.kind === 'adjustment-mask' ? target.id : undefined,
        viewportZoom: state.camera.zoom,
        dpr,
      });
      set({ liveBrushSession: live });
    } catch {
      set({ liveBrushSession: null });
    }

    return {
      mask,
      stepBeforeCanvas,
      stepBeforeSession,
      initialStampTransform: sess.stampTransform,
    };
  },

  updateCutoutStampTransformLive(updater) {
    const sess = get().activeCutoutStampSession;
    if (!sess) return;
    const targetLayer = get().document.layers.find(
      (l) => l.id === sess.targetLayerId
    );
    const targetMask = get().masks.get(sess.maskId);
    if (!targetLayer || !targetMask) return;

    const nextTransform = updater(sess.stampTransform);
    const nextSession: ActiveCutoutStampSession = {
      ...sess,
      stampTransform: nextTransform,
    };

    projectPreparedSilhouetteToMask({
      prepared: sess.preparedBuffer,
      stampTransform: nextTransform,
      targetLayerTransform: targetLayer.transform,
      targetMask,
      baseBeforeCanvas: sess.baseBeforeCanvas,
      mode: sess.mode,
    });

    set((s) => ({
      activeCutoutStampSession: nextSession,
      brushRenderTick: s.brushRenderTick + 1,
    }));
  },

  async commitCutoutStampTransformDrag(stepBeforeCanvas, stepBeforeSession) {
    const live = get().liveBrushSession;
    if (live) live.dispose();

    const sess = get().activeCutoutStampSession;
    if (!sess) {
      set({ liveBrushSession: null });
      return;
    }

    const settledSession: ActiveCutoutStampSession = { ...sess };
    set({
      liveBrushSession: null,
      activeCutoutStampSession: settledSession,
    });

    const mask = get().masks.get(sess.maskId);
    if (!mask) return;

    mask.thumbUrl = renderMaskThumbnail(mask.canvas);
    const afterCanvas = cloneMaskCanvas(mask.canvas);

    const restoreState = (
      snap: HTMLCanvasElement,
      restoredSess: ActiveCutoutStampSession | null
    ) => {
      const ctx = mask.canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, mask.width, mask.height);
        ctx.drawImage(snap, 0, 0);
        mask.version++;
        mask.thumbUrl = renderMaskThumbnail(mask.canvas);
      }
      set({
        activeCutoutStampSession:
          get().activeToolId === 'mask-object' ? restoredSess : null,
      });
      void persistMaskRuntimeAsAsset(mask, get, set);
    };

    const dragCmd: DocumentCommand = {
      id: `stampd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: 'Transform Cutout Mask',
      timestamp: Date.now(),
      execute(d) {
        restoreState(afterCanvas, settledSession);
        return { ...d, updatedAt: Date.now() };
      },
      undo(d) {
        restoreState(stepBeforeCanvas, stepBeforeSession);
        return { ...d, updatedAt: Date.now() };
      },
    };

    const { document: doc, history } = get();
    const nextPast = [...history.past, dragCmd];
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

  updateActiveCutoutStampOptions(patch, coalesceKey) {
    const sess = get().activeCutoutStampSession;
    if (!sess) return;

    const doc = get().document;
    const targetLayer = doc.layers.find((l) => l.id === sess.targetLayerId);
    const sourceLayer = doc.layers.find((l) => l.id === sess.sourceLayerId);
    const sourceAsset = sourceLayer
      ? get().assets.get(sourceLayer.assetId)
      : undefined;
    const targetMask = get().masks.get(sess.maskId);
    if (!targetLayer || !sourceLayer || !sourceAsset || !targetMask) return;

    const beforeSnap = cloneMaskCanvas(targetMask.canvas);
    const beforeSess: ActiveCutoutStampSession = { ...sess };

    const nextMode = patch.mode ?? sess.mode;
    const nextCraftEdge = patch.includeCraftEdge ?? sess.includeCraftEdge;
    const nextOffset = patch.offsetCanvasPx ?? sess.offsetCanvasPx;
    const nextFeather = patch.featherCanvasPx ?? sess.featherCanvasPx;
    const nextTransform =
      patch.placementPreset === 'fit'
        ? computeFittedStampTransform(sourceLayer, targetLayer)
        : patch.placementPreset === 'canvas'
          ? computeCanvasAlignedStampTransform(sourceLayer)
          : sess.stampTransform;

    const needsBufferRebuild =
      nextCraftEdge !== sess.includeCraftEdge ||
      nextOffset !== sess.offsetCanvasPx ||
      nextFeather !== sess.featherCanvasPx ||
      patch.placementPreset !== undefined;

    const nextPrepared = needsBufferRebuild
      ? prepareLayerSilhouetteBuffer({
          sourceLayer,
          sourceAsset,
          targetMaskId: targetMask.id,
          masks: get().masks,
          stampTransform: nextTransform,
          includeCraftEdge: nextCraftEdge,
          offsetCanvasPx: nextOffset,
          featherCanvasPx: nextFeather,
        })
      : sess.preparedBuffer;

    projectPreparedSilhouetteToMask({
      prepared: nextPrepared,
      stampTransform: nextTransform,
      targetLayerTransform: targetLayer.transform,
      targetMask,
      baseBeforeCanvas: sess.baseBeforeCanvas,
      mode: nextMode,
    });
    targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);
    const afterSnap = cloneMaskCanvas(targetMask.canvas);

    const updatedSess: ActiveCutoutStampSession = {
      ...sess,
      preparedBuffer: nextPrepared,
      stampTransform: nextTransform,
      mode: nextMode,
      includeCraftEdge: nextCraftEdge,
      offsetCanvasPx: nextOffset,
      featherCanvasPx: nextFeather,
    };

    const restoreMaskAndSession = (
      snap: HTMLCanvasElement,
      restoredSess: ActiveCutoutStampSession | null
    ) => {
      const ctx = targetMask.canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, targetMask.width, targetMask.height);
        ctx.drawImage(snap, 0, 0);
        targetMask.version++;
        targetMask.thumbUrl = renderMaskThumbnail(targetMask.canvas);
      }
      set((s) => ({
        activeCutoutStampSession:
          get().activeToolId === 'mask-object' ? restoredSess : null,
        toolParamsById: restoredSess
          ? {
              ...s.toolParamsById,
              'mask-object': {
                ...(s.toolParamsById['mask-object'] ?? {}),
                booleanMode: restoredSess.mode,
              },
            }
          : s.toolParamsById,
      }));
      schedulePersistMaskRuntimeAsAsset(targetMask, get, set);
    };

    const buildOptCmd = (
      snapB: HTMLCanvasElement,
      sessB: ActiveCutoutStampSession | null,
      snapA: HTMLCanvasElement,
      sessA: ActiveCutoutStampSession | null,
      ts: number,
      skipFirstExec: boolean
    ): DocumentCommand => {
      let isFirst = skipFirstExec;
      return {
        id: `stampo_${ts.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        label: 'Adjust Cutout Mask',
        coalesceKey,
        timestamp: ts,
        execute(d) {
          if (isFirst) {
            isFirst = false;
          } else {
            restoreMaskAndSession(snapA, sessA);
          }
          return { ...d, updatedAt: Date.now() };
        },
        undo(d) {
          restoreMaskAndSession(snapB, sessB);
          return { ...d, updatedAt: Date.now() };
        },
        merge() {
          const latestSnap = cloneMaskCanvas(targetMask.canvas);
          const latestSess = get().activeCutoutStampSession
            ? { ...get().activeCutoutStampSession! }
            : sessA;
          return buildOptCmd(
            snapB,
            sessB,
            latestSnap,
            latestSess,
            Date.now(),
            false
          );
        },
      };
    };

    set((s) => ({
      activeCutoutStampSession: updatedSess,
      toolParamsById: {
        ...s.toolParamsById,
        'mask-object': {
          ...(s.toolParamsById['mask-object'] ?? {}),
          booleanMode: nextMode,
        },
      },
    }));

    const cmd = buildOptCmd(
      beforeSnap,
      beforeSess,
      afterSnap,
      updatedSess,
      Date.now(),
      true
    );
    const res = applyCommandWithHistory(get().document, get().history, cmd);
    set((s) => ({
      document: res.doc,
      history: res.history,
      brushRenderTick: s.brushRenderTick + 1,
    }));
    schedulePersistMaskRuntimeAsAsset(targetMask, get, set);
  },

  toggleLayerVisibility(layerId) {
    const { document: doc, workspaceMode } = get();
    if (workspaceMode === 'video') {
      get().dispatchCommand(
        createUpdateLayerCommand(
          doc,
          layerId,
          (l) => ({ ...l, visibleInVideo: !(l.visibleInVideo ?? true) }),
          'Toggle Video Layer Visibility'
        )
      );
      return;
    }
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
    const { document: doc, selectedLayerIds, selectedGroupIds } = get();

    // Duplicate entire Group + all its members atomically when a Group is selected
    if (selectedGroupIds.length === 1) {
      const origGroup = getGroupById(doc, selectedGroupIds[0]);
      if (origGroup) {
        const res = duplicateGroupInDoc(doc, origGroup.id);
        if (!res.newGroup) return;
        const synced = syncTimelineWithLayers(res.doc);
        get().dispatchCommand(
          createDocumentPatchCommand({
            label: `Duplicate "${origGroup.name}"`,
            beforeDoc: doc,
            afterDoc: synced,
          })
        );
        get().selectGroup(res.newGroup.id);
        return;
      }
    }

    if (selectedLayerIds.length === 0) return;
    const targetId = selectedLayerIds[selectedLayerIds.length - 1];
    const newId = `layer_dup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    let rawAfter = createDuplicateLayerCommand(doc, targetId, newId).execute(doc);
    if (rawAfter.timeline?.unplacedLayerIds?.includes(targetId)) {
      rawAfter = {
        ...rawAfter,
        timeline: {
          ...rawAfter.timeline,
          unplacedLayerIds: [...rawAfter.timeline.unplacedLayerIds, newId],
        },
      };
    }
    const synced = syncTimelineWithLayers(rawAfter);
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Duplicate Piece',
        beforeDoc: doc,
        afterDoc: synced,
      })
    );
    const matchingClip = get().document.timeline?.videoClips.find((c) => c.layerId === newId);
    set({
      selectedLayerIds: [newId],
      selectedGroupIds: [],
      selectedClipIds: matchingClip ? [matchingClip.id] : [],
      activeMaskTarget: { kind: 'global' },
    });
  },

  deleteSelectedLayers() {
    const { document: doc, selectedLayerIds, selectedGroupIds } = get();
    if (selectedLayerIds.length === 0) return;
    const unlockedIds = doc.layers
      .filter((l) => selectedLayerIds.includes(l.id) && !isLayerEffectivelyLocked(doc, l))
      .map((l) => l.id);
    if (unlockedIds.length === 0) {
      get().pushToast('Selected layer(s) are locked — unlock before deleting', 'warning');
      return;
    }
    const activeGroup =
      selectedGroupIds.length === 1 ? getGroupById(doc, selectedGroupIds[0]) : undefined;
    const rawAfter = createDeleteLayersCommand(doc, unlockedIds).execute(doc);
    const synced = syncTimelineWithLayers(rawAfter);
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: activeGroup
          ? `Delete "${activeGroup.name}"`
          : unlockedIds.length === 1
            ? 'Delete Piece'
            : `Delete ${unlockedIds.length} Pieces`,
        beforeDoc: doc,
        afterDoc: synced,
      })
    );
  },

  reorderLayer(fromIndex, toIndex) {
    const doc = get().document;
    get().dispatchCommand(createReorderLayersCommand(doc, fromIndex, toIndex));
  },

  reorderLayerDirection(layerId, direction) {
    const doc = get().document;
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const afterDoc = layer.groupId
      ? reorderLayerWithinGroup(doc, layerId, direction)
      : reorderTopLevelBlock(doc, { kind: 'layer', layerId }, direction);
    if (afterDoc === doc) return;
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Reorder "${layer.name}"`,
        beforeDoc: doc,
        afterDoc,
      })
    );
  },

  groupSelectedLayers(explicitLayerIds) {
    const { document: doc, selectedLayerIds } = get();
    const targetIds = explicitLayerIds ?? selectedLayerIds;
    if (targetIds.length === 0) {
      get().pushToast('Select one or more layers to group', 'info');
      return null;
    }
    const res = createGroupFromLayers(doc, targetIds);
    if (!res.group) return null;

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Group Layers into "${res.group.name}"`,
        beforeDoc: doc,
        afterDoc: res.doc,
      })
    );
    get().selectGroup(res.group.id);
    get().pushToast(
      `Grouped ${res.memberIds.length} layer${res.memberIds.length > 1 ? 's' : ''} into "${res.group.name}"`,
      'success'
    );
    return res.group.id;
  },

  ungroupLayers(explicitGroupId) {
    const { document: doc, selectedGroupIds, selectedLayerIds } = get();
    let groupId = explicitGroupId ?? (selectedGroupIds.length === 1 ? selectedGroupIds[0] : undefined);
    if (!groupId && selectedLayerIds.length > 0) {
      const primary = doc.layers.find(
        (l) => l.id === selectedLayerIds[selectedLayerIds.length - 1]
      );
      groupId = primary?.groupId;
    }
    if (!groupId) return;
    const group = getGroupById(doc, groupId);
    if (!group) return;

    const { doc: afterDoc, releasedLayerIds } = ungroupLayersInDoc(doc, groupId);
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Ungroup "${group.name}"`,
        beforeDoc: doc,
        afterDoc,
      })
    );
    get().selectLayers(releasedLayerIds);
    get().pushToast(`Ungrouped "${group.name}"`, 'info');
  },

  toggleGroupVisibility(groupId) {
    const { document: doc, workspaceMode } = get();
    const group = getGroupById(doc, groupId);
    if (!group) return;
    const nextGroups = (doc.groups ?? []).map((g) => {
      if (g.id !== groupId) return g;
      if (workspaceMode === 'video') {
        return { ...g, visibleInVideo: !(g.visibleInVideo ?? true) };
      }
      return { ...g, visible: !g.visible };
    });
    get().dispatchCommand(
      createDocumentPatchCommand({
        label:
          workspaceMode === 'video'
            ? `Toggle Video Visibility "${group.name}"`
            : `Toggle Visibility "${group.name}"`,
        beforeDoc: doc,
        afterDoc: { ...doc, groups: nextGroups },
      })
    );
  },

  toggleGroupLock(groupId) {
    const doc = get().document;
    const group = getGroupById(doc, groupId);
    if (!group) return;
    const nextGroups = (doc.groups ?? []).map((g) =>
      g.id === groupId ? { ...g, locked: !g.locked } : g
    );
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: group.locked ? `Unlock "${group.name}"` : `Lock "${group.name}"`,
        beforeDoc: doc,
        afterDoc: { ...doc, groups: nextGroups },
      })
    );
  },

  toggleGroupCollapsed(groupId) {
    const doc = get().document;
    const group = getGroupById(doc, groupId);
    if (!group) return;
    const nextGroups = (doc.groups ?? []).map((g) =>
      g.id === groupId ? { ...g, collapsed: !g.collapsed } : g
    );
    set({
      document: {
        ...doc,
        groups: nextGroups,
      },
    });
    scheduleAutoSave(
      () => get().document,
      (st) => set({ autoSaveStatus: st }),
      (msg) => get().pushToast(msg, 'warning')
    );
  },

  renameGroup(groupId, name) {
    const doc = get().document;
    const group = getGroupById(doc, groupId);
    if (!group) return;
    const nextGroups = (doc.groups ?? []).map((g) =>
      g.id === groupId ? { ...g, name } : g
    );
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Rename Group',
        coalesceKey: `renameGroup:${groupId}`,
        beforeDoc: doc,
        afterDoc: { ...doc, groups: nextGroups },
      })
    );
  },

  reorderGroup(groupId, direction) {
    const doc = get().document;
    const group = getGroupById(doc, groupId);
    if (!group) return;
    const afterDoc = reorderTopLevelBlock(doc, { kind: 'group', groupId }, direction);
    if (afterDoc === doc) return;
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Reorder "${group.name}"`,
        beforeDoc: doc,
        afterDoc,
      })
    );
  },

  moveLayerToGroup(layerId, targetGroupId) {
    const doc = get().document;
    const layer = doc.layers.find((l) => l.id === layerId);
    const group = getGroupById(doc, targetGroupId);
    if (!layer || !group || layer.groupId === targetGroupId) return;
    const afterDoc = moveLayerIntoGroup(doc, layerId, targetGroupId);
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Move "${layer.name}" into "${group.name}"`,
        beforeDoc: doc,
        afterDoc,
      })
    );
  },

  removeLayerFromGroup(layerId) {
    const doc = get().document;
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer || !layer.groupId) return;
    const afterDoc = removeLayerFromGroup(doc, layerId);
    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Remove "${layer.name}" from Group`,
        beforeDoc: doc,
        afterDoc,
      })
    );
  },

  setCanvasDimensions(width, height) {
    const doc = get().document;
    const safeW = Math.min(4096, Math.max(320, Math.round(width)));
    const safeH = Math.min(4096, Math.max(320, Math.round(height)));
    if (doc.timeline?.matchCanvasDimensions) {
      get().dispatchCommand(
        createDocumentPatchCommand({
          label: `Resize Canvas (${safeW}×${safeH})`,
          beforeDoc: doc,
          afterDoc: {
            ...doc,
            canvas: { ...doc.canvas, width: safeW, height: safeH },
            timeline: {
              ...doc.timeline,
              width: toEvenDimension(safeW),
              height: toEvenDimension(safeH),
            },
          },
        })
      );
    } else {
      get().dispatchCommand(
        createUpdateCanvasCommand(
          doc,
          (c) => ({ ...c, width: safeW, height: safeH }),
          `Resize Canvas (${safeW}×${safeH})`
        )
      );
    }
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
    const { document: doc, selectedLayerIds, camera, workspaceMode, playheadTick } = get();
    if (canvasLoop.length < 3) return;

    const isVideo = workspaceMode === 'video';
    const evalFrame = isVideo ? evaluateVideoFrameAtTick(doc, playheadTick) : null;
    const evalByLayerId = new Map(
      (evalFrame?.videoClips ?? []).map((ev) => [ev.layer.id, ev])
    );

    let candidateLayers: FragmentLayer[] = isVideo
      ? (evalFrame?.videoClips ?? [])
          .filter(
            (ev) =>
              selectedLayerIds.includes(ev.layer.id) &&
              !isLayerEffectivelyLocked(doc, ev.layer) &&
              !ev.track.locked
          )
          .map((ev) => ev.layer)
      : doc.layers.filter(
          (l) =>
            selectedLayerIds.includes(l.id) &&
            isLayerEffectivelyVisible(doc, l, 'photo') &&
            !isLayerEffectivelyLocked(doc, l)
        );

    if (candidateLayers.length === 0) {
      const midX = canvasLoop.reduce((s, p) => s + p[0], 0) / canvasLoop.length;
      const midY = canvasLoop.reduce((s, p) => s + p[1], 0) / canvasLoop.length;
      const hit = isVideo && evalFrame
        ? (hitTestVideoClips(evalFrame, [midX, midY], false, doc)?.layer ??
            canvasLoop.map((pt) => hitTestVideoClips(evalFrame, pt, false, doc)?.layer).find(Boolean) ??
            null)
        : (hitTestLayers(doc, [midX, midY]) ??
            canvasLoop.map((pt) => hitTestLayers(doc, pt)).find(Boolean) ??
            null);
      if (hit) candidateLayers = [hit];
    }

    if (candidateLayers.length === 0) {
      get().pushToast('Draw over an unlocked piece to cut it', 'info');
      return;
    }

    const eps = 1.4 / Math.max(0.1, camera.zoom);
    let anyCut = false;
    let workingDoc: ProjectDocument = { ...doc, layers: doc.layers.slice() };
    const newSelection: string[] = [];

    for (const target of candidateLayers) {
      const idx = workingDoc.layers.findIndex((l) => l.id === target.id);
      if (idx === -1) continue;

      const ev = evalByLayerId.get(target.id);
      const cutInputLayer: FragmentLayer =
        isVideo && ev ? { ...target, transform: ev.transform } : target;

      const res = performClosedLoopCutout({
        layer: cutInputLayer,
        canvasLoop,
        mode,
        simplifyEpsilonCanvas: eps,
      });
      if (res.didCut) {
        anyCut = true;
        const tl = workingDoc.timeline;
        const videoNudges: Record<string, Point2D> = {};

        const finalReplacements = res.replacementLayers.map((child) => {
          if (isVideo && ev && tl) {
            // Measure separation nudge applied in Video space relative to pure anchor re-centering
            const exactVideoPos = sourceToCanvas(
              [child.transform.anchorX, child.transform.anchorY],
              ev.transform
            );
            videoNudges[child.id] = [
              child.transform.x - exactVideoPos[0],
              child.transform.y - exactVideoPos[1],
            ];

            if (child === cutInputLayer) {
              return target;
            }

            if (ev.clip.syncTransformWithPhoto) {
              return {
                ...child,
                transform: videoTransformToPhotoTransform(
                  child.transform,
                  doc.canvas.width,
                  doc.canvas.height,
                  tl.width,
                  tl.height,
                  tl.photoFitMode ?? 'contain'
                ),
              };
            }

            // Detached clip: preserve parent Photo Studio layout untouched via exact anchor re-centering
            const exactPhotoPos = sourceToCanvas(
              [child.transform.anchorX, child.transform.anchorY],
              target.transform
            );
            return {
              ...child,
              transform: {
                ...target.transform,
                anchorX: child.transform.anchorX,
                anchorY: child.transform.anchorY,
                x: exactPhotoPos[0],
                y: exactPhotoPos[1],
              },
            };
          }
          return child;
        });

        workingDoc = {
          ...workingDoc,
          layers: [
            ...workingDoc.layers.slice(0, idx),
            ...finalReplacements,
            ...workingDoc.layers.slice(idx + 1),
          ],
        };
        workingDoc = reconcileClipsAfterLayerSplit(workingDoc, target, finalReplacements, {
          videoNudgesByLayerId: videoNudges,
        });
        newSelection.push(...res.selectedIds);
      }
    }

    if (!anyCut) {
      get().pushToast('Cut path did not overlap the target piece', 'info');
      return;
    }

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: 'Cut Out Piece',
        beforeDoc: doc,
        afterDoc: workingDoc,
      })
    );
    get().selectLayers(newSelection);
  },

  applyRipStrokes(strokes) {
    const {
      document: doc,
      selectedLayerIds,
      toolParamsById,
      camera,
      workspaceMode,
      playheadTick,
    } = get();
    if (strokes.length === 0) return;

    const isVideo = workspaceMode === 'video';
    const evalFrame = isVideo ? evaluateVideoFrameAtTick(doc, playheadTick) : null;
    const evalByLayerId = new Map(
      (evalFrame?.videoClips ?? []).map((ev) => [ev.layer.id, ev])
    );

    const ripParams = toolParamsById['rip-line'] ?? {};
    const scope = String(ripParams.targetScope ?? 'selected-or-top');
    const nudgeDist = Number(ripParams.nudgeDistance ?? 8);
    const eps = 1.4 / Math.max(0.1, camera.zoom);

    let targets: FragmentLayer[] = [];

    if (scope === 'all-hit') {
      targets = isVideo
        ? (evalFrame?.videoClips ?? [])
            .filter((ev) => !isLayerEffectivelyLocked(doc, ev.layer) && !ev.track.locked)
            .map((ev) => ev.layer)
        : doc.layers.filter(
            (l) => isLayerEffectivelyVisible(doc, l, 'photo') && !isLayerEffectivelyLocked(doc, l)
          );
    } else {
      const selectedUnlocked = isVideo
        ? (evalFrame?.videoClips ?? [])
            .filter(
              (ev) =>
                selectedLayerIds.includes(ev.layer.id) &&
                !isLayerEffectivelyLocked(doc, ev.layer) &&
                !ev.track.locked
            )
            .map((ev) => ev.layer)
        : doc.layers.filter(
            (l) =>
              selectedLayerIds.includes(l.id) &&
              isLayerEffectivelyVisible(doc, l, 'photo') &&
              !isLayerEffectivelyLocked(doc, l)
          );
      if (selectedUnlocked.length > 0) {
        targets = selectedUnlocked;
      }
      if (targets.length === 0) {
        for (const stroke of strokes) {
          for (
            let i = 0;
            i < stroke.length;
            i += Math.max(1, Math.floor(stroke.length / 16))
          ) {
            const hit =
              isVideo && evalFrame
                ? hitTestVideoClips(evalFrame, stroke[i])?.layer ?? null
                : hitTestLayers(doc, stroke[i]);
            if (hit) {
              targets = [hit];
              break;
            }
          }
          if (targets.length > 0) break;
        }
      }
    }

    let workingDoc: ProjectDocument = { ...doc, layers: doc.layers.slice() };
    let totalFragmentsCreated = 0;
    const nextSelected: string[] = [];

    const trySplitTargets = (candidates: FragmentLayer[]): boolean => {
      let splitAny = false;
      for (const target of candidates) {
        const idx = workingDoc.layers.findIndex((l) => l.id === target.id);
        if (idx === -1) continue;

        const ev = evalByLayerId.get(target.id);
        const ripInputLayer: FragmentLayer =
          isVideo && ev ? { ...target, transform: ev.transform } : target;

        const res = performRipSplit({
          layer: ripInputLayer,
          canvasTearLines: strokes,
          nudgeDistanceCanvas: nudgeDist,
          simplifyEpsilonCanvas: eps,
        });
        if (res.didSplit) {
          splitAny = true;
          totalFragmentsCreated += res.fragments.length;
          const tl = workingDoc.timeline;
          const videoNudges: Record<string, Point2D> = {};

          const finalFragments = res.fragments.map((frag) => {
            if (isVideo && ev && tl) {
              const exactVideoPos = sourceToCanvas(
                [frag.transform.anchorX, frag.transform.anchorY],
                ev.transform
              );
              videoNudges[frag.id] = [
                frag.transform.x - exactVideoPos[0],
                frag.transform.y - exactVideoPos[1],
              ];

              if (ev.clip.syncTransformWithPhoto) {
                return {
                  ...frag,
                  transform: videoTransformToPhotoTransform(
                    frag.transform,
                    doc.canvas.width,
                    doc.canvas.height,
                    tl.width,
                    tl.height,
                    tl.photoFitMode ?? 'contain'
                  ),
                };
              }

              // Detached clip: preserve parent Photo Studio layout untouched via exact anchor re-centering
              const exactPhotoPos = sourceToCanvas(
                [frag.transform.anchorX, frag.transform.anchorY],
                target.transform
              );
              return {
                ...frag,
                transform: {
                  ...target.transform,
                  anchorX: frag.transform.anchorX,
                  anchorY: frag.transform.anchorY,
                  x: exactPhotoPos[0],
                  y: exactPhotoPos[1],
                },
              };
            }
            return frag;
          });

          workingDoc = {
            ...workingDoc,
            layers: [
              ...workingDoc.layers.slice(0, idx),
              ...finalFragments,
              ...workingDoc.layers.slice(idx + 1),
            ],
          };
          workingDoc = reconcileClipsAfterLayerSplit(
            workingDoc,
            target,
            finalFragments,
            { videoNudgesByLayerId: videoNudges }
          );
          nextSelected.push(...finalFragments.map((f) => f.id));
        }
      }
      return splitAny;
    };

    let didSplit = trySplitTargets(targets);

    if (!didSplit && scope !== 'all-hit') {
      const otherUnlocked = isVideo
        ? (evalFrame?.videoClips ?? [])
            .slice()
            .reverse()
            .filter(
              (ev) =>
                !isLayerEffectivelyLocked(doc, ev.layer) &&
                !ev.track.locked &&
                !targets.some((t) => t.id === ev.layer.id)
            )
            .map((ev) => ev.layer)
        : doc.layers
            .slice()
            .reverse()
            .filter(
              (l) =>
                isLayerEffectivelyVisible(doc, l, 'photo') &&
                !isLayerEffectivelyLocked(doc, l) &&
                !targets.some((t) => t.id === l.id)
            );
      for (const candidate of otherUnlocked) {
        if (trySplitTargets([candidate])) {
          didSplit = true;
          break;
        }
      }
    }

    if (!didSplit) {
      get().pushToast(
        'Draw the rip line all the way across a piece from edge to edge',
        'info'
      );
      return;
    }

    get().dispatchCommand(
      createDocumentPatchCommand({
        label: `Rip Into ${totalFragmentsCreated} Fragments`,
        beforeDoc: doc,
        afterDoc: workingDoc,
      })
    );
    get().selectLayers(nextSelected);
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

  setSnapshotClipDurationSec(seconds) {
    if (!Number.isFinite(seconds)) return;
    const clamped = Math.max(0.1, Math.min(600, Math.round(seconds * 10) / 10));
    set({ snapshotClipDurationSec: clamped });
  },

  setSnapshotIncludeBackdrop(include) {
    set({ snapshotIncludeBackdrop: include });
  },

  async snapArtboardToLayer(options) {
    if (get().isBusy) return null;

    const sourceMode: WorkspaceMode = options?.sourceMode ?? get().workspaceMode;
    const includeBackground =
      options?.includeBackground !== undefined
        ? options.includeBackground
        : get().snapshotIncludeBackdrop;
    const videoPlacement: 'clip' | 'still' =
      options?.videoPlacement ?? (sourceMode === 'video' ? 'clip' : 'still');

    if (sourceMode === 'video' && get().isPlaying) {
      get().pause();
    }

    const docSnapshot = get().document;
    const currentAssets = get().assets;
    const currentMasks = get().masks;
    const hasOpaqueBackdrop =
      includeBackground && docSnapshot.canvas.background.pluginId !== 'transparent';

    const tl = docSnapshot.timeline;
    const fps = tl?.fps ?? 30;
    const snappedTick = snapTickToFrame(get().playheadTick, fps);

    if (sourceMode === 'photo') {
      const hasVisibleLayers = docSnapshot.layers.some(
        (l) => isLayerEffectivelyVisible(docSnapshot, l, 'photo') && currentAssets.has(l.assetId)
      );
      if (!hasOpaqueBackdrop && !hasVisibleLayers) {
        get().pushToast(
          'Nothing visible to snap — add a layer or choose a backdrop first',
          'warning'
        );
        return null;
      }
    } else {
      const evaluated = evaluateVideoFrameAtTick(docSnapshot, snappedTick);
      const hasVisibleClips = evaluated.videoClips.some((ev) =>
        currentAssets.has(ev.layer.assetId)
      );
      if (!hasOpaqueBackdrop && !hasVisibleClips) {
        get().pushToast(
          'No visible clips or backdrop at the current playhead to snap',
          'warning'
        );
        return null;
      }
    }

    set({ isBusy: true });
    try {
      const snapshotCanvas =
        sourceMode === 'video'
          ? await renderVideoArtboardSnapshot({
              document: docSnapshot,
              tick: snappedTick,
              assets: currentAssets,
              masks: currentMasks,
              includeBackground,
            })
          : await renderPhotoArtboardSnapshot({
              document: docSnapshot,
              assets: currentAssets,
              masks: currentMasks,
              includeBackground,
            });

      const capturedW = Math.max(1, snapshotCanvas.width);
      const capturedH = Math.max(1, snapshotCanvas.height);

      let pngBlob: Blob;
      try {
        pngBlob = await new Promise<Blob>((resolve, reject) => {
          snapshotCanvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Failed to encode snapshot PNG image'));
          }, 'image/png');
        });
      } finally {
        snapshotCanvas.width = 0;
        snapshotCanvas.height = 0;
      }

      const beforeDoc = get().document;
      const activeTl = beforeDoc.timeline;
      const activeFps = activeTl?.fps ?? 30;
      const timecode = formatTimecode(snappedTick, activeFps);
      const layerName = computeNextSnapshotLayerName(beforeDoc.layers, {
        sourceMode,
        includeBackground,
        timecode,
        videoPlacement,
      });

      const prepared = await prepareImportedPhoto(pngBlob, `${layerName}.png`, 4096);
      const nextAssetsMap = new Map(get().assets);
      if (nextAssetsMap.has(prepared.meta.id)) {
        // Reuse deduplicated runtime asset and release the extra object URL
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(prepared.runtime.objectUrl);
        }
      } else {
        nextAssetsMap.set(prepared.meta.id, prepared.runtime);
      }

      try {
        await persistAssetBlob(
          prepared.meta.hash,
          prepared.meta.mimeType,
          prepared.runtime.blob
        );
      } catch {
        // Quota warning handled gracefully on autosave
      }

      const assetW = Math.max(1, prepared.meta.width || capturedW);
      const assetH = Math.max(1, prepared.meta.height || capturedH);
      const photoW = Math.max(1, beforeDoc.canvas.width);
      const photoH = Math.max(1, beforeDoc.canvas.height);
      const seqW = Math.max(1, activeTl?.width ?? photoW);
      const seqH = Math.max(1, activeTl?.height ?? photoH);

      const layerId = `layer_snap_${Date.now().toString(36)}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;

      let layerTransform: Transform2D | undefined;
      let syncTransformWithPhoto = true;
      let videoTransform: Transform2D | undefined;
      let clipRange: { inTick: number; outTick: number } | undefined;
      let clampedClipSec = get().snapshotClipDurationSec;

      if (sourceMode === 'video') {
        const exactVideoTransform: Transform2D = {
          x: seqW * 0.5,
          y: seqH * 0.5,
          anchorX: assetW * 0.5,
          anchorY: assetH * 0.5,
          scaleX: seqW / assetW,
          scaleY: seqH / assetH,
          rotation: 0,
          flipX: false,
          flipY: false,
        };

        const dimsMatch =
          Math.abs(photoW - seqW) < 1e-3 && Math.abs(photoH - seqH) < 1e-3;
        if (dimsMatch) {
          layerTransform = exactVideoTransform;
          syncTransformWithPhoto = true;
        } else {
          layerTransform = createContainedSnapshotTransform(
            assetW,
            assetH,
            photoW,
            photoH
          );
          syncTransformWithPhoto = false;
          videoTransform = exactVideoTransform;
        }

        if (videoPlacement === 'clip') {
          const rawSec = options?.clipDurationSeconds ?? get().snapshotClipDurationSec;
          clampedClipSec = Math.max(
            0.1,
            Math.min(600, Number.isFinite(rawSec) ? rawSec : 3)
          );
          const durTicks = Math.max(
            ticksPerFrame(activeFps),
            Math.round(clampedClipSec * TICKS_PER_SECOND)
          );
          clipRange = {
            inTick: snappedTick,
            outTick: snappedTick + durTicks,
          };
        }
      }

      const layer = createSnapshotPhotoLayer({
        id: layerId,
        name: layerName,
        asset: prepared.meta,
        canvasWidth: photoW,
        canvasHeight: photoH,
        transform: layerTransform,
      });

      set({ assets: nextAssetsMap });

      const { command, clipId } = createAddSnapshotLayerCommand({
        doc: beforeDoc,
        asset: prepared.meta,
        layer,
        clipRange,
        syncTransformWithPhoto,
        videoTransform,
        label:
          sourceMode === 'video'
            ? videoPlacement === 'clip'
              ? `Snap Freeze Clip "${layer.name}"`
              : `Snap Still Image "${layer.name}"`
            : `Snap Artboard "${layer.name}"`,
      });

      get().dispatchCommand(command);

      set((s) => ({
        selectedLayerIds: [layer.id],
        selectedGroupIds: [],
        selectedClipIds: [clipId],
        activeMaskTarget: { kind: 'global' },
        activeGradientSession: null,
        activeCutoutStampSession: null,
        activeCropSession: null,
        activeToolId: s.activeToolId === 'photo-crop' ? 'select-transform' : s.activeToolId,
        lastSnapshotFlashAt: Date.now(),
      }));

      void get().refreshStorageQuota();

      const durText = Number.isInteger(clampedClipSec)
        ? `${clampedClipSec}s`
        : `${clampedClipSec.toFixed(1)}s`;
      const toastMsg =
        sourceMode === 'video'
          ? videoPlacement === 'clip'
            ? `Snapped ${durText} freeze clip at ${timecode} → "${layer.name}" (${assetW}×${assetH})`
            : `Snapped still image at ${timecode} → "${layer.name}" (${assetW}×${assetH})`
          : includeBackground
            ? `Snapped artboard → "${layer.name}" (${assetW}×${assetH})`
            : `Snapped visible layers (PNG) → "${layer.name}" (${assetW}×${assetH})`;
      get().pushToast(toastMsg, 'success');

      return {
        layerId: layer.id,
        clipId,
        assetId: prepared.meta.id,
        width: assetW,
        height: assetH,
      };
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : 'Failed to snap artboard',
        'warning'
      );
      return null;
    } finally {
      set({ isBusy: false });
    }
  },

  // === Video Motion Studio Actions ===

  setWorkspaceMode(mode) {
    const prev = get().workspaceMode;
    if (prev === mode) return;
    if (mode === 'photo') {
      get().pause();
    }
    const syncedDoc = syncTimelineWithLayers(get().document);
    set((s) => ({
      document: syncedDoc,
      workspaceMode: mode,
      activeCropSession: null,
      compareOriginalLayerId: null,
      activeToolId: s.activeToolId === 'photo-crop' ? 'select-transform' : s.activeToolId,
      inspectorTab:
        mode === 'video'
          ? 'motion'
          : s.inspectorTab === 'motion'
            ? 'craft'
            : s.inspectorTab,
    }));
    // Defer fit until layout updates (timeline dock height mounts/unmounts)
    setTimeout(() => get().fitCanvasToViewport(), 40);
  },

  setPlayheadTick(tick, snapToFrames = false) {
    const tl = get().document.timeline;
    const duration = tl?.durationTicks ?? 6000;
    const fps = tl?.fps ?? 30;
    const raw = Math.max(0, Math.min(duration, Math.round(tick)));
    const nextTick = snapToFrames ? snapTickToFrame(raw, fps) : raw;
    const wasPlaying = get().isPlaying;
    set({ playheadTick: nextTick });
    if (wasPlaying) {
      playbackOriginMs = performance.now();
      playbackOriginTick = nextTick;
      get().audioScheduler.start(get().document, get().assets, nextTick);
    }
  },

  stepFrames(deltaFrames) {
    get().pause();
    const tl = get().document.timeline;
    const fps = tl?.fps ?? 30;
    const duration = tl?.durationTicks ?? 6000;
    const step = ticksPerFrame(fps);
    const next = Math.max(0, Math.min(duration, get().playheadTick + deltaFrames * step));
    set({ playheadTick: snapTickToFrame(next, fps) });
  },

  play() {
    const state = get();
    if (state.isPlaying) return;
    const tl = state.document.timeline ?? createDefaultTimelineDocument(state.document.layers, state.document.assets);
    let startTick = state.playheadTick;
    if (startTick >= tl.durationTicks - ticksPerFrame(tl.fps)) {
      startTick = 0;
    }

    cancelInteractiveColorDragSettle(get);
    state.fragmentCache.setPlaybackPinned(true);
    state.videoEdgeCache.setPlaybackPinned(true);
    linearRawCache.sleepAll();
    state.audioScheduler.start(state.document, state.assets, startTick);

    set({
      isPlaying: true,
      playheadTick: startTick,
      isInteractiveColorPreview: false,
    });
    playbackOriginMs = performance.now();
    playbackOriginTick = startTick;

    const tickLoop = () => {
      const s = get();
      if (!s.isPlaying) {
        stopPlaybackRaf();
        return;
      }
      const now = performance.now();
      const elapsedMs = Math.max(0, now - playbackOriginMs);
      const curTl = s.document.timeline;
      const duration = curTl?.durationTicks ?? 6000;
      const exactTick = playbackOriginTick + (elapsedMs * TICKS_PER_SECOND) / 1000;

      if (exactTick >= duration) {
        if (s.isLooping) {
          playbackOriginMs = now;
          playbackOriginTick = 0;
          s.audioScheduler.start(s.document, s.assets, 0);
          set({ playheadTick: 0 });
          playbackRafId = requestAnimationFrame(tickLoop);
          return;
        } else {
          set({ playheadTick: duration });
          get().pause();
          return;
        }
      }

      const nextTick = Math.min(duration, Math.round(exactTick));
      if (nextTick !== s.playheadTick) {
        set({ playheadTick: nextTick });
      }
      playbackRafId = requestAnimationFrame(tickLoop);
    };

    playbackRafId = requestAnimationFrame(tickLoop);
  },

  pause() {
    stopPlaybackRaf();
    const state = get();
    state.fragmentCache.setPlaybackPinned(false);
    state.videoEdgeCache.setPlaybackPinned(false);
    state.audioScheduler.stop();
    state.videoPool.pauseAll();
    if (state.isPlaying) {
      set({ isPlaying: false });
      wakeSleepingRawLayers(get().selectedLayerIds, get, set);
    }
  },

  togglePlay() {
    if (get().isPlaying) get().pause();
    else get().play();
  },

  toggleLoop() {
    set((s) => ({ isLooping: !s.isLooping }));
  },

  toggleSnap() {
    set((s) => ({ snapEnabled: !s.snapEnabled }));
  },

  setShortcutsHelpOpen(open) {
    set({ isShortcutsHelpOpen: open });
  },

  toggleShortcutsHelp() {
    set((s) => ({ isShortcutsHelpOpen: !s.isShortcutsHelpOpen }));
  },

  setTimelineViewportWidth(width) {
    if (!Number.isFinite(width) || width < 40) return;
    if (Math.abs(get().timelineViewportWidth - width) < 0.5) return;
    set({ timelineViewportWidth: width });
  },

  setTimelineZoom(pxPerSec, options) {
    if (!Number.isFinite(pxPerSec) || pxPerSec <= 0) return;
    const nextZoom = Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, pxPerSec));
    set((s) => {
      const prevZoom = Math.max(MIN_TIMELINE_ZOOM, s.timelineZoomPxPerSec);
      const prevScroll = s.timelineScrollSec;
      const viewportW = Math.max(100, s.timelineViewportWidth);
      let nextScroll = prevScroll;

      if (options?.anchorPx !== undefined && Number.isFinite(options.anchorPx)) {
        // Exact cursor-anchored zoom invariance: (tAnchor - nextScroll) * nextZoom === anchorPx
        const anchorTimeSec = prevScroll + options.anchorPx / prevZoom;
        nextScroll = Math.max(0, anchorTimeSec - options.anchorPx / nextZoom);
      } else if (options?.anchor !== 'none') {
        const anchorTick = options?.anchorTick ?? s.playheadTick;
        const anchorSec = anchorTick / TICKS_PER_SECOND;
        const prevAnchorPx = (anchorSec - prevScroll) * prevZoom;
        if (prevAnchorPx >= 0 && prevAnchorPx <= viewportW) {
          // Keep visible playhead pinned at its exact screen pixel
          nextScroll = Math.max(0, anchorSec - prevAnchorPx / nextZoom);
        } else {
          // Center offscreen playhead comfortably inside viewport
          nextScroll = Math.max(0, anchorSec - (viewportW * 0.45) / nextZoom);
        }
      }

      return {
        timelineZoomPxPerSec: nextZoom,
        timelineScrollSec: nextScroll,
        timelinePrevZoomState: null,
      };
    });
  },

  setTimelineZoomAndScroll(pxPerSec, scrollSec) {
    if (!Number.isFinite(pxPerSec) || pxPerSec <= 0) return;
    const nextZoom = Math.max(MIN_TIMELINE_ZOOM, Math.min(MAX_TIMELINE_ZOOM, pxPerSec));
    const nextScroll = Math.max(0, Number.isFinite(scrollSec) ? scrollSec : 0);
    set({
      timelineZoomPxPerSec: nextZoom,
      timelineScrollSec: nextScroll,
      timelinePrevZoomState: null,
    });
  },

  zoomTimelineByFactor(factor, anchorPx) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const cur = get().timelineZoomPxPerSec;
    if (anchorPx !== undefined) {
      get().setTimelineZoom(cur * factor, { anchorPx });
    } else {
      get().setTimelineZoom(cur * factor, { anchorTick: get().playheadTick });
    }
  },

  toggleFitTimelineToSequence() {
    const s = get();
    const tl = s.document.timeline;
    const viewportW = Math.max(120, s.timelineViewportWidth);
    const durationSec = Math.max(1, (tl?.durationTicks ?? 6000) / TICKS_PER_SECOND);
    const fitZoom = Math.max(
      MIN_TIMELINE_ZOOM,
      Math.min(MAX_TIMELINE_ZOOM, (viewportW * 0.94) / durationSec)
    );
    const alreadyFitted =
      Math.abs(s.timelineZoomPxPerSec - fitZoom) / Math.max(0.01, fitZoom) < 0.03 &&
      s.timelineScrollSec < 0.05;

    if (alreadyFitted && s.timelinePrevZoomState) {
      set({
        timelineZoomPxPerSec: s.timelinePrevZoomState.zoomPxPerSec,
        timelineScrollSec: s.timelinePrevZoomState.scrollSec,
        timelinePrevZoomState: null,
      });
      return;
    }

    set({
      timelinePrevZoomState: {
        zoomPxPerSec: s.timelineZoomPxPerSec,
        scrollSec: s.timelineScrollSec,
      },
      timelineZoomPxPerSec: fitZoom,
      timelineScrollSec: 0,
    });
  },

  adjustTimelineTrackHeight(target, deltaPx) {
    if (!Number.isFinite(deltaPx) || deltaPx === 0) return;
    const step = Math.round(deltaPx);
    set((s) => ({
      timelineVideoTrackHeight:
        target === 'all' || target === 'video'
          ? Math.max(
              MIN_TRACK_HEIGHT,
              Math.min(MAX_VIDEO_TRACK_HEIGHT, s.timelineVideoTrackHeight + step)
            )
          : s.timelineVideoTrackHeight,
      timelineAudioTrackHeight:
        target === 'all' || target === 'audio'
          ? Math.max(
              MIN_TRACK_HEIGHT,
              Math.min(MAX_AUDIO_TRACK_HEIGHT, s.timelineAudioTrackHeight + step)
            )
          : s.timelineAudioTrackHeight,
    }));
  },

  resetTimelineTrackHeights() {
    set({
      timelineVideoTrackHeight: DEFAULT_VIDEO_TRACK_HEIGHT,
      timelineAudioTrackHeight: DEFAULT_AUDIO_TRACK_HEIGHT,
    });
  },

  extendTimelineDuration(deltaSeconds) {
    const tl = get().document.timeline;
    if (!tl || !Number.isFinite(deltaSeconds)) return;
    const curSec = tl.durationTicks / TICKS_PER_SECOND;
    const nextSec = Math.max(
      MIN_SEQUENCE_DURATION_SECONDS,
      Math.min(MAX_SEQUENCE_DURATION_SECONDS, Math.round(curSec + deltaSeconds))
    );
    get().updateSequenceSettings({ durationTicks: nextSec * TICKS_PER_SECOND });
  },

  setTimelineScroll(sec) {
    set({ timelineScrollSec: Math.max(0, Number.isFinite(sec) ? sec : 0) });
  },

  selectClips(clipIds) {
    const tl = get().document.timeline;
    const vClips = tl?.videoClips.filter((c) => clipIds.includes(c.id)) ?? [];
    const layerIds = vClips.map((c) => c.layerId);
    set((s) => ({
      selectedClipIds: clipIds,
      selectedLayerIds: layerIds,
      selectedGroupIds: [],
      selectedKeyframe:
        s.selectedKeyframe && clipIds.includes(s.selectedKeyframe.clipId)
          ? s.selectedKeyframe
          : null,
    }));
    wakeSleepingRawLayers(layerIds, get, set);
  },

  setSelectedKeyframe(ref) {
    set({ selectedKeyframe: ref });
  },

  toggleTrackExpanded(trackId) {
    set((s) => ({
      expandedTrackIds: s.expandedTrackIds.includes(trackId)
        ? s.expandedTrackIds.filter((id) => id !== trackId)
        : [...s.expandedTrackIds, trackId],
    }));
  },

  setDraggingLayerId(layerId) {
    set({ draggingLayerId: layerId });
  },

  async importMediaFiles(files, names) {
    if (files.length === 0) return;

    const imageFiles: Blob[] = [];
    const imageNames: string[] = [];
    const videoFiles: Array<{ blob: Blob; name: string }> = [];
    const audioFiles: Array<{ blob: Blob; name: string }> = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const name = names?.[i] ?? (f instanceof File ? f.name : `Media ${i + 1}`);

      if (isVideoMediaFile(f, name)) {
        videoFiles.push({ blob: f, name });
      } else if (isAudioMediaFile(f, name)) {
        audioFiles.push({ blob: f, name });
      } else {
        imageFiles.push(f);
        imageNames.push(name);
      }
    }

    if (imageFiles.length > 0) {
      await get().importPhotoFiles(imageFiles, imageNames);
    }

    if (videoFiles.length === 0 && audioFiles.length === 0) return;

    set({ isBusy: true });
    try {
      const nextAssetsMap = new Map(get().assets);
      const beforeDoc = syncTimelineWithLayers(get().document);
      const tl = beforeDoc.timeline!;
      const nextAssetsMeta: Record<string, MediaAssetMeta> = { ...beforeDoc.assets };
      const nextLayers = beforeDoc.layers.slice();
      const nextTracks = tl.tracks.slice();
      const nextVideoClips = tl.videoClips.slice();
      const nextAudioClips = tl.audioClips.slice();
      let durationTicks = tl.durationTicks;
      const insertedClipIds: string[] = [];
      const insertedLayerIds: string[] = [];
      const insertAt = get().workspaceMode === 'video' ? get().playheadTick : 0;

      const allocTrack = (kind: 'video' | 'audio'): string => {
        const ofKind = nextTracks.filter((t) => t.kind === kind);
        // Reuse first track that has no clip overlapping [insertAt, insertAt + 60]
        const free = ofKind.find((tr) => {
          const list = kind === 'video' ? nextVideoClips : nextAudioClips;
          return !list.some((c) => c.trackId === tr.id && c.outTick > insertAt);
        });
        if (free) return free.id;
        const num = ofKind.length + 1;
        const newTrack: TimelineTrack = {
          id: `track_${kind[0]}${num}_${Math.random().toString(36).slice(2, 5)}`,
          kind,
          name: `${kind === 'video' ? 'V' : 'A'}${num}`,
          muted: false,
          solo: false,
          locked: false,
          visible: true,
        };
        if (kind === 'video') {
          const firstA = nextTracks.findIndex((t) => t.kind === 'audio');
          if (firstA >= 0) nextTracks.splice(firstA, 0, newTrack);
          else nextTracks.push(newTrack);
        } else {
          nextTracks.push(newTrack);
        }
        return newTrack.id;
      };

      // Import Video Clips (full craft layer + video clip + auto-linked audio clip when hasAudio)
      for (let i = 0; i < videoFiles.length; i++) {
        const { blob, name } = videoFiles[i];
        const prepared = await prepareImportedVideo(blob, name);
        nextAssetsMap.set(prepared.meta.id, prepared.runtime);
        nextAssetsMeta[prepared.meta.id] = prepared.meta;
        try {
          await persistAssetBlob(prepared.meta.hash, prepared.meta.mimeType, blob);
        } catch {
          // Quota warning handled gracefully
        }

        const layerId = `layer_vid_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 5)}`;
        const layer = createFullPhotoLayer({
          id: layerId,
          name: prepared.meta.name,
          asset: prepared.meta,
          canvasWidth: beforeDoc.canvas.width,
          canvasHeight: beforeDoc.canvas.height,
          offsetIndex: nextLayers.length,
        });
        layer.mediaKind = 'video';
        nextLayers.push(layer);
        insertedLayerIds.push(layer.id);

        const clipDur = Math.max(60, prepared.meta.durationTicks ?? 5 * TICKS_PER_SECOND);
        const vClipId = `vclip_${layerId}`;
        const vTrackId = allocTrack('video');
        let linkedAudioId: string | undefined;

        if (prepared.meta.hasAudio && prepared.runtime.audioBuffer) {
          const aTrackId = allocTrack('audio');
          linkedAudioId = `aclip_${layerId}`;
          nextAudioClips.push({
            id: linkedAudioId,
            trackId: aTrackId,
            assetId: prepared.meta.id,
            name: `${prepared.meta.name} (Audio)`,
            inTick: insertAt,
            outTick: insertAt + clipDur,
            sourceInTick: 0,
            speed: 1,
            linkedVideoClipId: vClipId,
            gain: 1,
            fadeInTicks: 0,
            fadeOutTicks: 0,
            keyframes: {},
          });
        }

        nextVideoClips.push({
          id: vClipId,
          trackId: vTrackId,
          layerId: layer.id,
          inTick: insertAt,
          outTick: insertAt + clipDur,
          sourceInTick: 0,
          speed: 1,
          linkedAudioClipId: linkedAudioId,
          syncTransformWithPhoto: true,
          keyframes: {},
        });

        insertedClipIds.push(vClipId);
        if (insertAt + clipDur > durationTicks) {
          durationTicks = insertAt + clipDur;
        }
      }

      // Import Standalone Audio Clips
      for (let i = 0; i < audioFiles.length; i++) {
        const { blob, name } = audioFiles[i];
        const prepared = await prepareImportedAudio(blob, name);
        nextAssetsMap.set(prepared.meta.id, prepared.runtime);
        nextAssetsMeta[prepared.meta.id] = prepared.meta;
        try {
          await persistAssetBlob(prepared.meta.hash, prepared.meta.mimeType, blob);
        } catch {
          // Quota warning handled gracefully
        }

        const clipDur = Math.max(60, prepared.meta.durationTicks ?? 5 * TICKS_PER_SECOND);
        const aTrackId = allocTrack('audio');
        const aClipId = `aclip_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 5)}`;
        nextAudioClips.push({
          id: aClipId,
          trackId: aTrackId,
          assetId: prepared.meta.id,
          name: prepared.meta.name,
          inTick: insertAt,
          outTick: insertAt + clipDur,
          sourceInTick: 0,
          speed: 1,
          gain: 1,
          fadeInTicks: 0,
          fadeOutTicks: 0,
          keyframes: {},
        });
        insertedClipIds.push(aClipId);
        if (insertAt + clipDur > durationTicks) {
          durationTicks = insertAt + clipDur;
        }
      }

      set({ assets: nextAssetsMap });
      const afterDoc: ProjectDocument = {
        ...beforeDoc,
        schemaVersion: 2,
        assets: nextAssetsMeta,
        layers: nextLayers,
        timeline: {
          ...tl,
          durationTicks,
          tracks: nextTracks,
          videoClips: nextVideoClips,
          audioClips: nextAudioClips,
        },
      };

      get().dispatchCommand(
        createDocumentPatchCommand({
          label: `Import ${videoFiles.length + audioFiles.length} Media Clip(s)`,
          beforeDoc,
          afterDoc,
        })
      );

      if (insertedClipIds.length > 0) {
        set((s) => ({
          selectedClipIds: [insertedClipIds[insertedClipIds.length - 1]],
          selectedLayerIds:
            insertedLayerIds.length > 0
              ? [insertedLayerIds[insertedLayerIds.length - 1]]
              : s.selectedLayerIds,
        }));
      }

      const parts: string[] = [];
      if (videoFiles.length > 0) parts.push(`${videoFiles.length} video clip(s)`);
      if (audioFiles.length > 0) parts.push(`${audioFiles.length} audio track(s)`);
      get().pushToast(`Imported ${parts.join(' & ')}`, 'success');
      void get().refreshStorageQuota();
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : 'Could not decode imported video/audio file',
        'warning'
      );
    } finally {
      set({ isBusy: false });
    }
  },

  async relinkMediaFiles(files) {
    if (files.length === 0) return;
    set({ isBusy: true });
    try {
      const doc = get().document;
      const missingIds = get().missingMediaAssetIds;
      const nextAssets = new Map(get().assets);
      const remainingMissing = new Set(missingIds);
      let relinkedCount = 0;

      for (const file of files) {
        const hash = await computeBlobHash(file);
        const cleanBase = file.name.replace(/\.[^.]+$/, '').toLowerCase();

        // Match by exact content hash first, then by filename
        const matchedId = Array.from(remainingMissing).find((id) => {
          const m = doc.assets[id];
          if (!m) return false;
          return m.hash === hash || m.name.toLowerCase() === cleanBase;
        });

        if (!matchedId) continue;
        const meta = doc.assets[matchedId];
        registerRelinkedBlob(matchedId, file);
        const runtime = await hydrateRuntimeAssetFromBlob(meta, file);
        nextAssets.set(matchedId, runtime);
        try {
          await persistAssetBlob(meta.hash, meta.mimeType, file);
        } catch {
          // Keep in session relink registry even if quota is full
        }
        remainingMissing.delete(matchedId);
        relinkedCount++;
      }

      set({
        assets: nextAssets,
        missingMediaAssetIds: Array.from(remainingMissing),
      });

      if (relinkedCount > 0) {
        get().pushToast(`Relinked ${relinkedCount} external media file(s)`, 'success');
      } else {
        get().pushToast(
          'Selected file(s) did not match missing media filenames or hashes',
          'warning'
        );
      }
      void get().refreshStorageQuota();
    } finally {
      set({ isBusy: false });
    }
  },

  async refreshStorageQuota() {
    try {
      const info = await getStorageQuotaEstimate();
      set({ storageQuota: info });
    } catch {
      // Ignore quota check failure
    }
  },

  async cleanUnusedStorageMedia() {
    try {
      const doc = get().document;
      const referencedHashes = new Set<string>();
      for (const meta of Object.values(doc.assets)) {
        if (meta.hash) referencedHashes.add(meta.hash);
      }
      const res = await cleanUnusedMedia(referencedHashes);
      await get().refreshStorageQuota();
      if (res.deletedCount > 0) {
        const mb = (res.freedBytes / (1024 * 1024)).toFixed(1);
        get().pushToast(
          `Cleaned ${res.deletedCount} unused media file(s), freed ${mb} MB`,
          'success'
        );
      } else {
        get().pushToast('Local media storage is already clean', 'info');
      }
    } catch {
      get().pushToast('Could not clean local media cache', 'warning');
    }
  },

  updateSequenceSettings(patch, coalesceKey) {
    get().dispatchCommand(
      createUpdateSequenceSettingsCommand(
        get().document,
        patch,
        'Update Sequence Settings',
        coalesceKey
      )
    );
    if (
      patch.width !== undefined ||
      patch.height !== undefined ||
      patch.matchCanvasDimensions !== undefined
    ) {
      get().fitCanvasToViewport();
    }
  },

  addTimelineTrack(kind) {
    get().dispatchCommand(createAddTrackCommand(get().document, kind));
  },

  removeTimelineTrack(trackId) {
    const doc = get().document;
    const tl = doc.timeline;
    if (!tl) return;
    const target = tl.tracks.find((t) => t.id === trackId);
    if (!target) return;
    if (target.locked) {
      get().pushToast(`Unlock track ${target.name} before deleting it`, 'warning');
      return;
    }
    const sameKindCount = tl.tracks.filter((t) => t.kind === target.kind).length;
    if (sameKindCount <= 1) return;

    const removedLayerCount =
      target.kind === 'video'
        ? new Set(
            tl.videoClips.filter((c) => c.trackId === trackId).map((c) => c.layerId)
          ).size
        : 0;

    get().dispatchCommand(createRemoveTrackCommand(doc, trackId));
    set((s) => ({
      expandedTrackIds: s.expandedTrackIds.filter((id) => id !== trackId),
    }));

    if (removedLayerCount > 0) {
      get().pushToast(
        `Removed track ${target.name} (${removedLayerCount} ${
          removedLayerCount === 1 ? 'layer' : 'layers'
        } kept in Craft Layers)`,
        'info'
      );
    } else {
      get().pushToast(`Removed track ${target.name}`, 'info');
    }
  },

  updateTimelineTrack(trackId, patch) {
    get().dispatchCommand(createUpdateTrackCommand(get().document, trackId, patch));
    if (get().isPlaying) {
      const curTick = get().playheadTick;
      playbackOriginMs = performance.now();
      playbackOriginTick = curTick;
      get().audioScheduler.start(get().document, get().assets, curTick);
    }
  },

  moveTimelineClip(clipKind, clipId, newInTick, newTrackId, coalesceKey) {
    get().dispatchCommand(
      createMoveClipCommand(get().document, clipKind, clipId, newInTick, newTrackId, coalesceKey)
    );
  },

  trimTimelineClip(clipKind, clipId, edge, targetTick, coalesceKey) {
    get().dispatchCommand(
      createTrimClipCommand(get().document, clipKind, clipId, edge, targetTick, coalesceKey)
    );
  },

  slipTimelineClip(clipKind, clipId, deltaSourceTicks, coalesceKey) {
    get().dispatchCommand(
      createSlipClipCommand(get().document, clipKind, clipId, deltaSourceTicks, coalesceKey)
    );
  },

  razorSplitAtPlayhead() {
    const { document: doc, playheadTick, selectedClipIds } = get();
    const res = createRazorSplitCommand(
      doc,
      playheadTick,
      selectedClipIds.length > 0 ? selectedClipIds : undefined
    );
    if (!res.didSplit) {
      get().pushToast('Move the playhead inside an unlocked clip to Razor Split', 'info');
      return;
    }
    get().dispatchCommand(res.command);
    if (res.createdClipIds.length > 0) {
      get().selectClips([res.createdClipIds[0]]);
    }
    get().pushToast('Split clip at playhead', 'success');
  },

  deleteSelectedClips() {
    const { document: doc, selectedClipIds } = get();
    const tl = doc.timeline;
    if (!tl || selectedClipIds.length === 0) return;

    const lockedTrackIds = new Set(tl.tracks.filter((t) => t.locked).map((t) => t.id));
    const selSet = new Set(selectedClipIds);
    const removableVideo = tl.videoClips.filter(
      (c) =>
        !lockedTrackIds.has(c.trackId) &&
        (selSet.has(c.id) || (c.linkedAudioClipId ? selSet.has(c.linkedAudioClipId) : false))
    );
    const removableAudio = tl.audioClips.filter(
      (a) =>
        !lockedTrackIds.has(a.trackId) &&
        (selSet.has(a.id) || (a.linkedVideoClipId ? selSet.has(a.linkedVideoClipId) : false))
    );

    if (removableVideo.length === 0 && removableAudio.length === 0) {
      get().pushToast('Track is locked — unlock it to remove clips', 'warning');
      return;
    }

    get().dispatchCommand(createDeleteClipsCommand(doc, selectedClipIds, true));
    set({ selectedClipIds: [], selectedLayerIds: [], selectedKeyframe: null });
    get().pushToast(
      removableVideo.length > 0
        ? 'Removed clip from timeline (layer kept in Craft Layers)'
        : 'Removed audio clip from timeline',
      'info'
    );
  },

  rippleDeleteSelectedClip() {
    const { document: doc, selectedClipIds } = get();
    if (selectedClipIds.length === 0) {
      get().pushToast('Select a timeline clip to Ripple Delete', 'info');
      return;
    }
    const tl = doc.timeline;
    const targetId = selectedClipIds[0];
    const vClip = tl?.videoClips.find((c) => c.id === targetId);
    const aClip = tl?.audioClips.find((a) => a.id === targetId);
    const targetTrack = tl?.tracks.find(
      (t) => t.id === (vClip?.trackId ?? aClip?.trackId)
    );
    if (targetTrack?.locked) {
      get().pushToast(`Unlock track ${targetTrack.name} before ripple deleting`, 'warning');
      return;
    }

    const hadVideoClip = Boolean(vClip || aClip?.linkedVideoClipId);
    get().dispatchCommand(createRippleDeleteClipCommand(doc, targetId));
    set({ selectedClipIds: [], selectedLayerIds: [], selectedKeyframe: null });
    get().pushToast(
      hadVideoClip
        ? 'Ripple deleted clip (layer kept in Craft Layers)'
        : 'Ripple deleted clip',
      'info'
    );
  },

  placeLayerOnTimeline(layerId, options) {
    const { document: doc, assets, workspaceMode, playheadTick } = get();
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!layer) return null;

    const runtime = assets.get(layer.assetId);
    const resolvedInTick =
      options?.inTick !== undefined
        ? options.inTick
        : workspaceMode === 'video'
          ? playheadTick
          : 0;
    const includeLinkedAudio =
      options?.includeLinkedAudio ??
      Boolean(
        layer.mediaKind === 'video' &&
          doc.assets[layer.assetId]?.hasAudio &&
          runtime?.audioBuffer
      );

    const res = createPlaceLayerOnTimelineCommand(doc, layerId, {
      ...options,
      inTick: resolvedInTick,
      includeLinkedAudio,
    });
    if (!res.clipId) return null;

    get().dispatchCommand(res.command);
    get().selectClips([res.clipId]);
    get().pushToast(`Added "${layer.name}" to timeline`, 'success');
    return res.clipId;
  },

  unlinkSelectedClip() {
    const { document: doc, selectedClipIds } = get();
    if (selectedClipIds.length === 0) return;
    get().dispatchCommand(createUnlinkClipCommand(doc, selectedClipIds[0]));
    get().pushToast('Unlinked audio and video clips', 'info');
  },

  updateVideoClip(clipId, updater, label, coalesceKey) {
    get().dispatchCommand(
      createUpdateVideoClipCommand(get().document, clipId, updater, label, coalesceKey)
    );
  },

  updateAudioClip(clipId, updater, label, coalesceKey) {
    get().dispatchCommand(
      createUpdateAudioClipCommand(get().document, clipId, updater, label, coalesceKey)
    );
  },

  setVideoClipTransition(clipId, edge, transition) {
    get().dispatchCommand(
      createSetVideoClipTransitionCommand(get().document, clipId, edge, transition)
    );
  },

  setVideoChannelValue(params) {
    get().dispatchCommand(
      createSetVideoChannelValueCommand(get().document, {
        ...params,
        tick: params.tick ?? get().playheadTick,
      })
    );
  },

  toggleChannelStopwatch(clipId, channel, tick) {
    get().dispatchCommand(
      createToggleChannelStopwatchCommand(
        get().document,
        clipId,
        channel,
        tick ?? get().playheadTick
      )
    );
  },

  editKeyframe(params) {
    get().dispatchCommand(createEditKeyframeCommand(get().document, params));
  },

  setAdjustmentMaskChannelValue(params) {
    get().dispatchCommand(
      createSetAdjustmentMaskChannelCommand(get().document, {
        ...params,
        tick: params.tick ?? get().playheadTick,
      })
    );
  },

  toggleAdjustmentMaskStopwatch(clipId, adjustmentMaskId, channel, tick) {
    get().dispatchCommand(
      createToggleAdjustmentMaskStopwatchCommand(
        get().document,
        clipId,
        adjustmentMaskId,
        channel,
        tick ?? get().playheadTick
      )
    );
  },

  setAudioVolumeKeyframe(clipId, tick, value, coalesceKey, options) {
    get().dispatchCommand(
      createSetAudioVolumeKeyframeCommand(get().document, clipId, tick, value, coalesceKey, options)
    );
  },

  updateVideoTransformInteractive(layerId, updater, coalesceKey) {
    const { document: doc, playheadTick } = get();
    const tl = doc.timeline;
    if (!tl) return;
    const clip =
      tl.videoClips.find(
        (c) => c.layerId === layerId && playheadTick >= c.inTick && playheadTick < c.outTick
      ) ?? tl.videoClips.find((c) => c.layerId === layerId);
    const layer = doc.layers.find((l) => l.id === layerId);
    if (!clip || !layer) return;

    const evaluatedFrame = evaluateVideoFrameAtTick(doc, playheadTick);
    const ev = evaluatedFrame.videoClips.find((v) => v.clip.id === clip.id);
    const curTransform = ev ? ev.transform : resolveClipBaseVideoTransform(doc, clip, layer);
    const nextTransform = updater(curTransform);

    const nextKf = { ...clip.keyframes };
    const nextBase: Transform2D = {
      ...resolveClipBaseVideoTransform(doc, clip, layer),
    };

    const syncField = (
      field: 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation' | 'anchorX' | 'anchorY'
    ) => {
      const val = nextTransform[field];
      if (Math.abs(val - curTransform[field]) < 1e-6) return;
      if (nextKf[field] && nextKf[field]!.length > 0) {
        nextKf[field] = upsertKeyframe(nextKf[field], {
          tick: playheadTick,
          value: val,
        });
      } else {
        nextBase[field] = val;
      }
    };

    syncField('x');
    syncField('y');
    syncField('scaleX');
    syncField('scaleY');
    syncField('rotation');
    syncField('anchorX');
    syncField('anchorY');
    nextBase.flipX = nextTransform.flipX;
    nextBase.flipY = nextTransform.flipY;

    get().dispatchCommand(
      createUpdateVideoClipCommand(
        doc,
        clip.id,
        (c) => ({
          ...c,
          syncTransformWithPhoto: false,
          videoTransform: nextBase,
          keyframes: nextKf,
        }),
        'Transform Video Clip',
        coalesceKey
      )
    );
  },

  syncClipFromPhoto(clipId) {
    get().dispatchCommand(createSyncClipFromPhotoCommand(get().document, clipId, true));
    get().pushToast('Synced clip framing from Photo Studio', 'info');
  },

  syncAllClipsFromPhoto() {
    get().dispatchCommand(createSyncAllClipsFromPhotoCommand(get().document, true));
    get().pushToast('Synced all Video clips to match Photo Studio framing', 'success');
  },

  pushClipToPhoto(clipId) {
    get().dispatchCommand(
      createPushClipToPhotoCommand(get().document, clipId, get().playheadTick)
    );
    get().pushToast('Pushed Video framing back to Photo Studio', 'success');
  },

  applyMotionPreset(clipId, presetId) {
    get().dispatchCommand(
      createApplyMotionPresetCommand(get().document, clipId, presetId)
    );
    get().pushToast(`Applied "${presetId}" motion preset`, 'success');
  },

  addMarkerAtPlayhead(label = 'Marker', color = '#f59e0b') {
    get().dispatchCommand(
      createAddMarkerCommand(get().document, {
        tick: get().playheadTick,
        label,
        color,
      })
    );
  },

  removeTimelineMarker(markerId) {
    get().dispatchCommand(createRemoveMarkerCommand(get().document, markerId));
  },
}));
