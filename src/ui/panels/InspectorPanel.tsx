import React, { useMemo, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  ClipboardPaste,
  Copy,
  Crop,
  Dices,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Link2,
  Lock,
  Maximize2,
  Minimize2,
  Paintbrush,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scissors,
  Sliders,
  Ungroup,
  Unlink2,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import {
  getGroupById,
  getGroupLayers,
  isGroupVisibleInMode,
} from '@core/document/groups';
import {
  createDefaultColorAdjustments,
  createDefaultColorGrading,
  createDefaultCurves,
  createDefaultDetailEffects,
  createDefaultHslMixer,
  normalizeColorAdjustments,
  type BlendMode,
  type ColorAdjustments,
  type PhotoToVideoFitMode,
  type Transform2D,
} from '@core/document/types';
import {
  CROP_ASPECT_PRESETS,
  isLayerCropped,
} from '@core/geometry/crop';
import {
  computeSelectionOBB,
  type TransformTargetEntry,
} from '@core/geometry/groupTransform';
import { getPolygonBounds } from '@core/geometry/polygon';
import { computeRgbaHistogram, isNeutralCurves } from '@core/imaging/curves';
import {
  ALL_DEVELOP_MODULES,
  DEVELOP_MODULE_LIST,
  getModifiedDevelopModules,
  isDevelopModuleModified,
  type DevelopModuleKey,
} from '@core/imaging/developClipboard';
import {
  isNeutralColorGrading,
  isNeutralHslMixer,
} from '@core/imaging/developKernel';
import {
  backgroundRegistry,
  edgeStyleRegistry,
  filterPresetRegistry,
  getToolsInGroup,
  toolRegistry,
} from '@core/registries/registry';
import {
  evaluateSingleVideoClipAtTick,
  isLayerAnimatedInVideo,
  resolveClipBaseVideoTransform,
} from '@core/timeline/evaluator';
import { toEvenDimension } from '@core/timeline/timebase';
import { CurvesEditor } from '@ui/components/CurvesEditor';
import {
  ColorGradingWidget,
  HslMixerWidget,
} from '@ui/components/HslGradingPanel';
import { MaskingPanel } from '@ui/components/MaskingPanel';
import { MotionInspector } from '@ui/components/MotionInspector';
import { SchemaParamControls } from '@ui/components/SchemaParamControls';
import { StudioSlider } from '@ui/components/StudioSlider';
import { SEQUENCE_ASPECT_PRESETS } from '@ui/timeline/TransportBar';
import { TOOL_ICON_MAP } from '@ui/toolbar/ToolRail';
import {
  isCuttingToolId,
  isMaskingToolId,
  useEditorStore,
} from '@ui/store/useEditorStore';

const BLEND_MODES: { label: string; value: BlendMode }[] = [
  { label: 'Normal', value: 'source-over' },
  { label: 'Multiply', value: 'multiply' },
  { label: 'Screen', value: 'screen' },
  { label: 'Overlay', value: 'overlay' },
  { label: 'Darken', value: 'darken' },
  { label: 'Lighten', value: 'lighten' },
  { label: 'Soft Light', value: 'soft-light' },
  { label: 'Hard Light', value: 'hard-light' },
  { label: 'Color Burn', value: 'color-burn' },
  { label: 'Color Dodge', value: 'color-dodge' },
  { label: 'Difference', value: 'difference' },
  { label: 'Luminosity', value: 'luminosity' },
];

const CANVAS_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '4:3 Artboard (1920×1440)', w: 1920, h: 1440 },
  { label: 'Square 1:1 (2048×2048)', w: 2048, h: 2048 },
  { label: 'Portrait 4:5 (1600×2000)', w: 1600, h: 2000 },
  { label: 'Story / Poster 9:16 (1440×2560)', w: 1440, h: 2560 },
  { label: 'Widescreen 16:9 (2560×1440)', w: 2560, h: 1440 },
];

interface CollapsibleCardProps {
  title: string;
  isOpen: boolean;
  isModified?: boolean;
  onToggle: () => void;
  onReset?: () => void;
  onCopy?: () => void;
  children: React.ReactNode;
}

/**
 * Pure block collapsible section — zero overflow:hidden or flex-shrink clipping!
 */
const CollapsibleCard: React.FC<CollapsibleCardProps> = ({
  title,
  isOpen,
  isModified,
  onToggle,
  onReset,
  onCopy,
  children,
}) => (
  <section className={`figma-collapsible ${isOpen ? 'open' : 'closed'}`}>
    <div className="figma-collapsible-header" onClick={onToggle}>
      <div className="figma-collapsible-title">
        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{title}</span>
        {isModified && <span className="mod-dot" />}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        {onCopy && (
          <button
            type="button"
            className="icon-toggle"
            aria-label={`Copy ${title} settings`}
            title={`Copy ${title} settings only`}
            onClick={(e) => {
              e.stopPropagation();
              onCopy();
            }}
          >
            <Copy size={11} />
          </button>
        )}
        {onReset && isModified && (
          <button
            type="button"
            className="icon-toggle"
            title={`Reset ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onReset();
            }}
          >
            <RotateCcw size={12} />
          </button>
        )}
      </div>
    </div>
    {isOpen && <div className="figma-collapsible-body">{children}</div>}
  </section>
);

export const InspectorPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.document);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const selectedGroupIds = useEditorStore((s) => s.selectedGroupIds);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  const inspectorTab = useEditorStore((s) => s.inspectorTab);
  const activeCropSession = useEditorStore((s) => s.activeCropSession);
  const compareOriginalLayerId = useEditorStore((s) => s.compareOriginalLayerId);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
  const developClipboard = useEditorStore((s) => s.developClipboard);
  const fragmentCache = useEditorStore((s) => s.fragmentCache);
  const assets = useEditorStore((s) => s.assets);

  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setActiveMaskTarget = useEditorStore((s) => s.setActiveMaskTarget);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setToolParam = useEditorStore((s) => s.setToolParam);
  const updateLayerTransform = useEditorStore((s) => s.updateLayerTransform);
  const updateVideoTransformInteractive = useEditorStore(
    (s) => s.updateVideoTransformInteractive
  );
  const flipSelectedLayers = useEditorStore((s) => s.flipSelectedLayers);
  const rotateSelectedLayers90 = useEditorStore((s) => s.rotateSelectedLayers90);
  const alignSelectedLayersToFrame = useEditorStore((s) => s.alignSelectedLayersToFrame);
  const fitSelectedLayersToFrame = useEditorStore((s) => s.fitSelectedLayersToFrame);
  const setLayerTargetDimension = useEditorStore((s) => s.setLayerTargetDimension);
  const setSelectionTargetDimension = useEditorStore(
    (s) => s.setSelectionTargetDimension
  );
  const setSelectionCenter = useEditorStore((s) => s.setSelectionCenter);
  const setSelectionUniformScale = useEditorStore((s) => s.setSelectionUniformScale);
  const setSelectionRotationRad = useEditorStore((s) => s.setSelectionRotationRad);
  const groupSelectedLayers = useEditorStore((s) => s.groupSelectedLayers);
  const ungroupLayers = useEditorStore((s) => s.ungroupLayers);
  const renameGroup = useEditorStore((s) => s.renameGroup);
  const toggleGroupVisibility = useEditorStore((s) => s.toggleGroupVisibility);
  const toggleGroupLock = useEditorStore((s) => s.toggleGroupLock);
  const copyDevelopSettings = useEditorStore((s) => s.copyDevelopSettings);
  const pasteDevelopSettings = useEditorStore((s) => s.pasteDevelopSettings);
  const clearDevelopClipboard = useEditorStore((s) => s.clearDevelopClipboard);
  const beginCropSession = useEditorStore((s) => s.beginCropSession);
  const updateCropSessionRect = useEditorStore((s) => s.updateCropSessionRect);
  const setCropAspectPreset = useEditorStore((s) => s.setCropAspectPreset);
  const setCropStraightenDeg = useEditorStore((s) => s.setCropStraightenDeg);
  const setCropUseCleanEdge = useEditorStore((s) => s.setCropUseCleanEdge);
  const commitCropSession = useEditorStore((s) => s.commitCropSession);
  const cancelCropSession = useEditorStore((s) => s.cancelCropSession);
  const resetLayerCrop = useEditorStore((s) => s.resetLayerCrop);
  const autoEnhanceLayer = useEditorStore((s) => s.autoEnhanceLayer);
  const resetLayerDevelop = useEditorStore((s) => s.resetLayerDevelop);
  const setCompareOriginalLayerId = useEditorStore((s) => s.setCompareOriginalLayerId);
  const setLayerEdgeStyle = useEditorStore((s) => s.setLayerEdgeStyle);
  const setLayerEdgeParam = useEditorStore((s) => s.setLayerEdgeParam);
  const rerollLayerEdgeSeed = useEditorStore((s) => s.rerollLayerEdgeSeed);
  const setLayerOpacity = useEditorStore((s) => s.setLayerOpacity);
  const setLayerBlendMode = useEditorStore((s) => s.setLayerBlendMode);
  const setLayerPaperGrain = useEditorStore((s) => s.setLayerPaperGrain);
  const setLayerShadow = useEditorStore((s) => s.setLayerShadow);
  const updateActiveDevelop = useEditorStore((s) => s.updateActiveDevelop);
  const renameLayer = useEditorStore((s) => s.renameLayer);

  const setCanvasDimensions = useEditorStore((s) => s.setCanvasDimensions);
  const setCanvasBackgroundPlugin = useEditorStore((s) => s.setCanvasBackgroundPlugin);
  const setCanvasBackgroundParam = useEditorStore((s) => s.setCanvasBackgroundParam);
  const updateSequenceSettings = useEditorStore((s) => s.updateSequenceSettings);
  const syncAllClipsFromPhoto = useEditorStore((s) => s.syncAllClipsFromPhoto);
  const isBusy = useEditorStore((s) => s.isBusy);
  const snapshotClipDurationSec = useEditorStore((s) => s.snapshotClipDurationSec);
  const snapshotIncludeBackdrop = useEditorStore((s) => s.snapshotIncludeBackdrop);
  const setSnapshotClipDurationSec = useEditorStore((s) => s.setSnapshotClipDurationSec);
  const setSnapshotIncludeBackdrop = useEditorStore((s) => s.setSnapshotIncludeBackdrop);
  const snapArtboardToLayer = useEditorStore((s) => s.snapArtboardToLayer);

  const [lockSizeAspect, setLockSizeAspect] = useState(true);
  const [customPhotoW, setCustomPhotoW] = useState<string | null>(null);
  const [customPhotoH, setCustomPhotoH] = useState<string | null>(null);
  const [customSeqW, setCustomSeqW] = useState<string | null>(null);
  const [customSeqH, setCustomSeqH] = useState<string | null>(null);
  const [snapDurDraft, setSnapDurDraft] = useState<string | null>(null);
  const [showSelectivePaste, setShowSelectivePaste] = useState(false);
  const [selectedPasteModules, setSelectedPasteModules] = useState<DevelopModuleKey[]>([
    ...ALL_DEVELOP_MODULES,
  ]);

  // All 6 Develop modules open cleanly and scroll naturally; user can collapse/expand freely
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    tone: true,
    curves: true,
    hsl: true,
    grading: true,
    details: true,
    grain: true,
  });

  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const allExpanded = Object.values(openSections).every(Boolean);
  const toggleExpandAll = () => {
    const next = !allExpanded;
    setOpenSections({
      tone: next,
      curves: next,
      hsl: next,
      grading: next,
      details: next,
      grain: next,
    });
  };

  const activeTool = toolRegistry.get(activeToolId);
  const selectedGroup =
    selectedGroupIds.length === 1
      ? getGroupById(doc, selectedGroupIds[0])
      : undefined;
  const isCollectiveSelection =
    Boolean(selectedGroup) || selectedLayerIds.length > 1;

  const selectedLayer =
    !isCollectiveSelection && selectedLayerIds.length > 0
      ? doc.layers.find((l) => l.id === selectedLayerIds[selectedLayerIds.length - 1])
      : undefined;

  const collectiveMembers = useMemo(() => {
    if (!isCollectiveSelection) return [];
    if (selectedGroup) return getGroupLayers(doc, selectedGroup.id);
    const idSet = new Set(selectedLayerIds);
    return doc.layers.filter((l) => idSet.has(l.id));
  }, [isCollectiveSelection, selectedGroup, doc, selectedLayerIds]);

  const collectiveMetrics = useMemo(() => {
    if (!isCollectiveSelection || collectiveMembers.length === 0) return null;
    const entries: TransformTargetEntry[] = collectiveMembers.map((layer) => {
      if (workspaceMode !== 'video' || !doc.timeline) {
        return { id: layer.id, mask: layer.mask, transform: layer.transform };
      }
      const clip =
        doc.timeline.videoClips.find(
          (c) => c.layerId === layer.id && selectedClipIds.includes(c.id)
        ) ??
        doc.timeline.videoClips.find(
          (c) =>
            c.layerId === layer.id &&
            playheadTick >= c.inTick &&
            playheadTick < c.outTick
        ) ??
        doc.timeline.videoClips.find((c) => c.layerId === layer.id);
      if (!clip) {
        return { id: layer.id, mask: layer.mask, transform: layer.transform };
      }
      const track = doc.timeline.tracks.find((t) => t.id === clip.trackId);
      const transform = track
        ? evaluateSingleVideoClipAtTick(doc, clip, track, layer, playheadTick).transform
        : resolveClipBaseVideoTransform(doc, clip, layer);
      return { id: layer.id, mask: layer.mask, transform };
    });
    const rotationRad = selectedGroup?.rotation ?? 0;
    const obb = computeSelectionOBB(entries, rotationRad);
    if (!obb) return null;
    const avgScale =
      entries.reduce((sum, e) => sum + (e.transform.scaleX + e.transform.scaleY) * 0.5, 0) /
      entries.length;
    return {
      obb,
      avgScale,
      rotationRad,
      count: entries.length,
    };
  }, [
    isCollectiveSelection,
    collectiveMembers,
    workspaceMode,
    doc,
    selectedClipIds,
    playheadTick,
    selectedGroup,
  ]);

  const toggleSelectivePasteOpen = () => {
    setShowSelectivePaste((prev) => {
      const next = !prev;
      if (next && developClipboard) {
        setSelectedPasteModules([...developClipboard.includedModules]);
      }
      return next;
    });
  };

  const togglePasteModule = (key: DevelopModuleKey) => {
    setSelectedPasteModules((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const selectedAudioClip = useMemo(() => {
    if (selectedLayer || isCollectiveSelection || selectedClipIds.length === 0) return undefined;
    return doc.timeline?.audioClips.find((c) => selectedClipIds.includes(c.id));
  }, [selectedLayer, isCollectiveSelection, selectedClipIds, doc.timeline]);

  const activeTransform: Transform2D | null = useMemo(() => {
    if (!selectedLayer) return null;
    if (workspaceMode !== 'video' || !doc.timeline) {
      return selectedLayer.transform;
    }
    const clip =
      doc.timeline.videoClips.find(
        (c) =>
          c.layerId === selectedLayer.id &&
          selectedClipIds.includes(c.id)
      ) ??
      doc.timeline.videoClips.find(
        (c) =>
          c.layerId === selectedLayer.id &&
          playheadTick >= c.inTick &&
          playheadTick < c.outTick
      ) ??
      doc.timeline.videoClips.find((c) => c.layerId === selectedLayer.id);
    if (!clip) return selectedLayer.transform;
    const track = doc.timeline.tracks.find((t) => t.id === clip.trackId);
    if (!track) return resolveClipBaseVideoTransform(doc, clip, selectedLayer);
    return evaluateSingleVideoClipAtTick(
      doc,
      clip,
      track,
      selectedLayer,
      playheadTick
    ).transform;
  }, [selectedLayer, workspaceMode, doc, selectedClipIds, playheadTick]);

  const applyMetricTransformUpdate = (
    updater: (t: Transform2D) => Transform2D,
    coalesceField: string
  ) => {
    if (!selectedLayer) return;
    if (workspaceMode === 'video') {
      updateVideoTransformInteractive(
        selectedLayer.id,
        updater,
        `vmetric:${selectedLayer.id}:${coalesceField}`
      );
    } else {
      updateLayerTransform(selectedLayer.id, updater);
    }
  };

  const isSelectedAnimated = selectedLayer
    ? isLayerAnimatedInVideo(doc, selectedLayer.id)
    : false;

  const activeAdjustmentMask =
    selectedLayer && activeMaskTarget.kind === 'adjustment-mask'
      ? (selectedLayer.adjustmentMasks ?? []).find((m) => m.id === activeMaskTarget.id)
      : undefined;

  const dev: ColorAdjustments = useMemo(() => {
    if (!selectedLayer) return createDefaultColorAdjustments();
    if (activeAdjustmentMask) return normalizeColorAdjustments(activeAdjustmentMask.develop);
    return normalizeColorAdjustments(selectedLayer.appearance.color);
  }, [selectedLayer, activeAdjustmentMask]);

  const histogram = useMemo(() => {
    if (!selectedLayer || inspectorTab !== 'develop' || !openSections.curves) return null;
    const cached = fragmentCache.getCachedBitmap(selectedLayer.id);
    if (cached && cached.canvas.width > 0 && cached.canvas.height > 0) {
      const ctx = cached.canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const img = ctx.getImageData(0, 0, cached.canvas.width, cached.canvas.height);
        return computeRgbaHistogram(img.data);
      }
    }
    const asset = assets.get(selectedLayer.assetId);
    const sourceEl =
      asset?.posterCanvas ??
      (asset && asset.image.naturalWidth > 0 ? asset.image : null);
    if (asset && sourceEl) {
      const c = document.createElement('canvas');
      c.width = Math.min(200, Math.max(1, asset.width));
      c.height = Math.min(200, Math.max(1, asset.height));
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.drawImage(sourceEl, 0, 0, c.width, c.height);
        const hist = computeRgbaHistogram(ctx.getImageData(0, 0, c.width, c.height).data);
        c.width = 0;
        c.height = 0;
        return hist;
      }
    }
    return null;
  }, [selectedLayer, inspectorTab, openSections.curves, fragmentCache, assets, dev]);

  const edgeStyles = edgeStyleRegistry.list();
  const activeEdgePlugin = selectedLayer
    ? edgeStyleRegistry.getOrFirst(selectedLayer.edgeStyle.styleId)
    : undefined;
  const backgrounds = backgroundRegistry.list();
  const activeBgPlugin = backgroundRegistry.getOrFirst(doc.canvas.background.pluginId);
  const filterPresets = filterPresetRegistry.list();

  const maskCount = selectedLayer
    ? (selectedLayer.layerMask ? 1 : 0) + (selectedLayer.adjustmentMasks?.length ?? 0)
    : 0;

  const isToneModified =
    dev.preset !== 'none' ||
    Math.abs(dev.temperature) >= 0.5 ||
    Math.abs(dev.tint) >= 0.5 ||
    Math.abs(dev.exposure) >= 0.01 ||
    Math.abs(dev.brightness) >= 0.5 ||
    Math.abs(dev.contrast) >= 0.5 ||
    Math.abs(dev.highlights) >= 0.5 ||
    Math.abs(dev.shadows) >= 0.5 ||
    Math.abs(dev.whites) >= 0.5 ||
    Math.abs(dev.blacks) >= 0.5 ||
    Math.abs(dev.vibrance) >= 0.5 ||
    Math.abs(dev.saturation) >= 0.5;

  const isCurvesModified = !isNeutralCurves(dev.curves);
  const isHslModified = !isNeutralHslMixer(dev.hsl);
  const isGradingModified = !isNeutralColorGrading(dev.grading);
  const isDetailsModified =
    Math.abs(dev.details.texture) >= 0.5 ||
    Math.abs(dev.details.clarity) >= 0.5 ||
    dev.details.sharpening >= 0.5 ||
    Math.abs(dev.details.dehaze) >= 0.5;
  const isGrainModified = dev.details.grain.amount >= 0.5;

  const renderDevelopSlider = (
    field: keyof Pick<
      ColorAdjustments,
      | 'temperature'
      | 'tint'
      | 'exposure'
      | 'brightness'
      | 'contrast'
      | 'highlights'
      | 'shadows'
      | 'whites'
      | 'blacks'
      | 'vibrance'
      | 'saturation'
    >,
    label: string,
    min: number,
    max: number,
    step = 1,
    formatValue?: (v: number) => string,
    trackGradient?: string
  ) => {
    if (!selectedLayer) return null;
    return (
      <StudioSlider
        key={field}
        label={label}
        value={dev[field]}
        min={min}
        max={max}
        step={step}
        defaultValue={0}
        formatValue={formatValue}
        trackGradient={trackGradient}
        onChange={(v) =>
          updateActiveDevelop(
            selectedLayer.id,
            (prev) => ({ ...prev, [field]: v }),
            `Adjust ${label}`,
            `dev:${selectedLayer.id}:${field}`
          )
        }
        onReset={() =>
          updateActiveDevelop(
            selectedLayer.id,
            (prev) => ({ ...prev, [field]: 0 }),
            `Reset ${label}`
          )
        }
      />
    );
  };

  const selectedPolyBounds = selectedLayer ? getPolygonBounds(selectedLayer.mask) : null;
  const renderedWidthPx =
    selectedPolyBounds && activeTransform
      ? Math.max(1, Math.round(selectedPolyBounds.width * activeTransform.scaleX))
      : 0;
  const renderedHeightPx =
    selectedPolyBounds && activeTransform
      ? Math.max(1, Math.round(selectedPolyBounds.height * activeTransform.scaleY))
      : 0;
  const selectedAssetDims = selectedLayer
    ? {
        w:
          doc.assets[selectedLayer.assetId]?.width ??
          assets.get(selectedLayer.assetId)?.width ??
          0,
        h:
          doc.assets[selectedLayer.assetId]?.height ??
          assets.get(selectedLayer.assetId)?.height ??
          0,
      }
    : null;
  const isSelectedCropped =
    selectedLayer && selectedAssetDims && selectedAssetDims.w > 0 && selectedAssetDims.h > 0
      ? isLayerCropped(selectedLayer, selectedAssetDims.w, selectedAssetDims.h)
      : false;
  const isComparingOriginal = Boolean(
    selectedLayer && compareOriginalLayerId === selectedLayer.id
  );
  const tl = doc.timeline;
  const detachedClipCount = tl
    ? tl.videoClips.filter((c) => !c.syncTransformWithPhoto).length
    : 0;

  const renderSelectivePastePanel = (targetDesc: string) => {
    if (!showSelectivePaste || !developClipboard) return null;
    return (
      <div className="develop-paste-popover" role="region" aria-label="Choose Develop Modules to Paste">
        <div className="develop-paste-popover-head">
          <span className="develop-paste-source" title={`Copied from ${developClipboard.sourceLabel}`}>
            From: <strong>{developClipboard.sourceLabel}</strong>
          </span>
          <button
            type="button"
            className="icon-toggle"
            aria-label="Clear Develop Clipboard"
            title="Clear Develop Clipboard"
            onClick={() => {
              clearDevelopClipboard();
              setShowSelectivePaste(false);
            }}
          >
            <X size={11} />
          </button>
        </div>
        <div className="develop-paste-presets">
          <button
            type="button"
            className="mini-chip"
            onClick={() => setSelectedPasteModules([...ALL_DEVELOP_MODULES])}
          >
            All
          </button>
          <button
            type="button"
            className="mini-chip"
            onClick={() => {
              const modified = getModifiedDevelopModules(developClipboard.settings);
              setSelectedPasteModules(
                modified.length > 0 ? modified : [...developClipboard.includedModules]
              );
            }}
          >
            Modified Only
          </button>
        </div>
        <div className="develop-paste-checklist">
          {DEVELOP_MODULE_LIST.map((mod) => {
            const checked = selectedPasteModules.includes(mod.key);
            const isMod = isDevelopModuleModified(developClipboard.settings, mod.key);
            return (
              <label key={mod.key} className="develop-module-check">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => togglePasteModule(mod.key)}
                />
                <span>{mod.shortLabel}</span>
                {isMod && <span className="mod-dot" />}
              </label>
            );
          })}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          style={{ width: '100%', marginTop: 6 }}
          disabled={selectedPasteModules.length === 0}
          onClick={() => {
            const ok = pasteDevelopSettings({ modules: selectedPasteModules });
            if (ok) setShowSelectivePaste(false);
          }}
        >
          <ClipboardPaste size={12} aria-hidden="true" />
          <span>
            Paste {selectedPasteModules.length} Module{selectedPasteModules.length !== 1 ? 's' : ''} to {targetDesc}
          </span>
        </button>
      </div>
    );
  };

  return (
    <div className="figma-inspector-root">
      {/* STICKY HEADER: Selection Info & Mode Switcher (Never scrolls out of view!) */}
      <div className="inspector-sticky-header">
        {isCollectiveSelection && collectiveMetrics ? (
          <>
            <div className="inspector-piece-bar">
              {selectedGroup ? (
                <>
                  <Folder size={14} color="#f59e0b" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <input
                    className="inspector-piece-name"
                    value={selectedGroup.name}
                    aria-label="Selected Group Name"
                    onChange={(e) => renameGroup(selectedGroup.id, e.target.value)}
                  />
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label={
                      isGroupVisibleInMode(selectedGroup, workspaceMode)
                        ? 'Hide Group'
                        : 'Show Group'
                    }
                    title={
                      isGroupVisibleInMode(selectedGroup, workspaceMode)
                        ? 'Hide Group'
                        : 'Show Group'
                    }
                    onClick={() => toggleGroupVisibility(selectedGroup.id)}
                  >
                    {isGroupVisibleInMode(selectedGroup, workspaceMode) ? (
                      <Eye size={13} aria-hidden="true" />
                    ) : (
                      <EyeOff size={13} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label={selectedGroup.locked ? 'Unlock Group' : 'Lock Group'}
                    title={selectedGroup.locked ? 'Unlock Group' : 'Lock Group'}
                    onClick={() => toggleGroupLock(selectedGroup.id)}
                  >
                    {selectedGroup.locked ? (
                      <Lock size={13} color="#f59e0b" aria-hidden="true" />
                    ) : (
                      <Unlock size={13} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Ungroup Layers"
                    title="Ungroup (Cmd/Ctrl+Shift+G)"
                    onClick={() => ungroupLayers(selectedGroup.id)}
                  >
                    <Ungroup size={13} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <>
                  <Layers size={14} color="#f59e0b" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span className="inspector-multi-title">
                    {collectiveMetrics.count} Layers Selected
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    title="Group Selected Layers (Cmd/Ctrl+G)"
                    onClick={() => groupSelectedLayers()}
                  >
                    <FolderPlus size={12} aria-hidden="true" />
                    <span>Group</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon-toggle"
                aria-label="Rotate Group 90 degrees counter-clockwise"
                title="Rotate 90° CCW"
                onClick={() => rotateSelectedLayers90('ccw')}
              >
                <RotateCcw size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Rotate Group 90 degrees clockwise"
                title="Rotate 90° CW"
                onClick={() => rotateSelectedLayers90('cw')}
              >
                <RotateCw size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Flip Group Horizontal"
                title="Flip Horizontal"
                onClick={() => flipSelectedLayers('x')}
              >
                <FlipHorizontal2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Flip Group Vertical"
                title="Flip Vertical"
                onClick={() => flipSelectedLayers('y')}
              >
                <FlipVertical2 size={14} aria-hidden="true" />
              </button>
            </div>

            {/* Collective Transform Metrics Grid */}
            <div className="figma-metrics-grid">
              <label
                className="metric-box"
                title={workspaceMode === 'video' ? 'Group Video Center X' : 'Group Center X'}
              >
                <span className="metric-tag">X</span>
                <input
                  type="number"
                  aria-label="Group Center X Position"
                  value={Math.round(collectiveMetrics.obb.center[0])}
                  onChange={(e) => setSelectionCenter('x', Number(e.target.value) || 0)}
                />
              </label>
              <label
                className="metric-box"
                title={workspaceMode === 'video' ? 'Group Video Center Y' : 'Group Center Y'}
              >
                <span className="metric-tag">Y</span>
                <input
                  type="number"
                  aria-label="Group Center Y Position"
                  value={Math.round(collectiveMetrics.obb.center[1])}
                  onChange={(e) => setSelectionCenter('y', Number(e.target.value) || 0)}
                />
              </label>
              <label className="metric-box" title="Collective Uniform Scale (%)">
                <span className="metric-tag">S</span>
                <input
                  type="number"
                  aria-label="Collective Scale Percentage"
                  min={5}
                  max={1000}
                  value={Math.round(collectiveMetrics.avgScale * 100)}
                  onChange={(e) => {
                    const s = Math.max(0.05, (Number(e.target.value) || 100) / 100);
                    setSelectionUniformScale(s);
                  }}
                />
              </label>
              <label className="metric-box" title="Group Rotation Angle (degrees)">
                <span className="metric-tag">∠</span>
                <input
                  type="number"
                  aria-label="Group Rotation Angle in Degrees"
                  step={0.5}
                  value={
                    Math.round(((collectiveMetrics.rotationRad * 180) / Math.PI) * 10) / 10
                  }
                  onChange={(e) => {
                    const rad = ((Number(e.target.value) || 0) * Math.PI) / 180;
                    setSelectionRotationRad(rad);
                  }}
                />
              </label>
            </div>
          </>
        ) : selectedLayer && activeTransform ? (
          <>
            <div className="inspector-piece-bar">
              <input
                className="inspector-piece-name"
                value={selectedLayer.name}
                aria-label="Selected Scrap Name"
                onChange={(e) => renameLayer(selectedLayer.id, e.target.value)}
              />
              <button
                type="button"
                className={`icon-toggle ${activeCropSession?.layerId === selectedLayer.id ? 'active' : ''}`}
                aria-label="Crop and Straighten Photo"
                aria-pressed={activeCropSession?.layerId === selectedLayer.id}
                title="Crop & Straighten Photo (K)"
                onClick={() => beginCropSession(selectedLayer.id)}
              >
                <Crop size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Rotate 90 degrees counter-clockwise"
                title="Rotate 90° CCW"
                onClick={() => rotateSelectedLayers90('ccw')}
              >
                <RotateCcw size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Rotate 90 degrees clockwise"
                title="Rotate 90° CW"
                onClick={() => rotateSelectedLayers90('cw')}
              >
                <RotateCw size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Flip Horizontal"
                title="Flip Horizontal"
                onClick={() => flipSelectedLayers('x')}
              >
                <FlipHorizontal2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-toggle"
                aria-label="Flip Vertical"
                title="Flip Vertical"
                onClick={() => flipSelectedLayers('y')}
              >
                <FlipVertical2 size={14} aria-hidden="true" />
              </button>
            </div>

            {/* Figma-Style Compact Transform Metrics Grid (Mode-aware: Photo Artboard vs Video Frame) */}
            <div className="figma-metrics-grid">
              <label
                className="metric-box"
                title={workspaceMode === 'video' ? 'Video Frame X' : 'X Position'}
              >
                <span className="metric-tag">X</span>
                <input
                  type="number"
                  aria-label={workspaceMode === 'video' ? 'Video Frame X Position' : 'X Position'}
                  value={Math.round(activeTransform.x)}
                  onChange={(e) =>
                    applyMetricTransformUpdate(
                      (t) => ({
                        ...t,
                        x: Number(e.target.value) || 0,
                      }),
                      'x'
                    )
                  }
                />
              </label>
              <label
                className="metric-box"
                title={workspaceMode === 'video' ? 'Video Frame Y' : 'Y Position'}
              >
                <span className="metric-tag">Y</span>
                <input
                  type="number"
                  aria-label={workspaceMode === 'video' ? 'Video Frame Y Position' : 'Y Position'}
                  value={Math.round(activeTransform.y)}
                  onChange={(e) =>
                    applyMetricTransformUpdate(
                      (t) => ({
                        ...t,
                        y: Number(e.target.value) || 0,
                      }),
                      'y'
                    )
                  }
                />
              </label>
              <label className="metric-box" title="Uniform Scale (%)">
                <span className="metric-tag">S</span>
                <input
                  type="number"
                  aria-label="Uniform Scale Percentage"
                  min={5}
                  max={1000}
                  value={Math.round(activeTransform.scaleX * 100)}
                  onChange={(e) => {
                    const s = Math.max(0.05, (Number(e.target.value) || 100) / 100);
                    applyMetricTransformUpdate(
                      (t) => ({
                        ...t,
                        scaleX: s,
                        scaleY: s,
                      }),
                      'scale'
                    );
                  }}
                />
              </label>
              <label className="metric-box" title="Rotation Angle (degrees)">
                <span className="metric-tag">∠</span>
                <input
                  type="number"
                  aria-label="Rotation Angle in Degrees"
                  step={0.5}
                  value={Math.round(((activeTransform.rotation * 180) / Math.PI) * 10) / 10}
                  onChange={(e) => {
                    const rad = ((Number(e.target.value) || 0) * Math.PI) / 180;
                    applyMetricTransformUpdate(
                      (t) => ({
                        ...t,
                        rotation: rad,
                      }),
                      'rotation'
                    );
                  }}
                />
              </label>
            </div>

            {/* 4 Segmented Mode Tabs: Craft | Develop | Masks | Motion */}
            <div className="inspector-tabs cols-4" role="tablist" aria-label="Inspector Tabs">
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === 'craft'}
                className={`inspector-tab ${inspectorTab === 'craft' ? 'active' : ''}`}
                onClick={() => setInspectorTab('craft')}
              >
                <Scissors size={12} aria-hidden="true" />
                <span>Craft</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === 'develop'}
                className={`inspector-tab ${inspectorTab === 'develop' ? 'active' : ''}`}
                onClick={() => setInspectorTab('develop')}
              >
                <Sliders size={12} aria-hidden="true" />
                <span>Develop</span>
                {(isToneModified ||
                  isCurvesModified ||
                  isHslModified ||
                  isGradingModified ||
                  isDetailsModified ||
                  isGrainModified) && <span className="mod-dot" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === 'masks'}
                className={`inspector-tab ${inspectorTab === 'masks' ? 'active' : ''}`}
                onClick={() => setInspectorTab('masks')}
              >
                <Layers size={12} aria-hidden="true" />
                <span>Masks{maskCount > 0 ? ` (${maskCount})` : ''}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inspectorTab === 'motion'}
                className={`inspector-tab ${inspectorTab === 'motion' ? 'active' : ''}`}
                onClick={() => setInspectorTab('motion')}
              >
                <Clapperboard size={12} aria-hidden="true" />
                <span>Motion</span>
                {isSelectedAnimated && <span className="mod-dot cyan" />}
              </button>
            </div>
          </>
        ) : selectedAudioClip ? (
          <div className="sidebar-panel-header" style={{ padding: 0, border: 'none' }}>
            <span>Audio Track Clip Inspector</span>
          </div>
        ) : (
          <div className="sidebar-panel-header" style={{ padding: 0, border: 'none' }}>
            <span>
              {workspaceMode === 'video'
                ? 'Video Sequence & Framing'
                : 'Page & Artboard Properties'}
            </span>
          </div>
        )}
      </div>

      {/* SCROLLABLE BODY: Pure block scroll container (display: block + overflow-y: auto) */}
      <div className="inspector-scroll-viewport">
        <div className="inspector-block-list">
          {/* Interactive Crop & Straighten Precision Panel (full keyboard & numeric accessibility) */}
          {activeCropSession && (
            <div className="figma-section tool-section-crop" role="region" aria-label="Crop and Straighten Controls">
              <div className="figma-section-title-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Crop size={13} color="#f59e0b" aria-hidden="true" />
                  Crop & Straighten
                </span>
                <button
                  type="button"
                  className="mini-chip"
                  title="Reset crop box to full original photo"
                  onClick={() => resetLayerCrop(activeCropSession.layerId)}
                >
                  Reset
                </button>
              </div>

              <div
                className="crop-inspector-presets"
                role="group"
                aria-label="Crop aspect ratios"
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

              <div className="figma-metrics-grid" style={{ marginTop: 8 }}>
                <label className="metric-box" title="Crop Left X (source px)">
                  <span className="metric-tag">X</span>
                  <input
                    type="number"
                    aria-label="Crop X Offset in Source Pixels"
                    min={0}
                    max={Math.max(0, Math.round(activeCropSession.assetWidth - 16))}
                    value={Math.round(activeCropSession.rect.x)}
                    onChange={(e) =>
                      updateCropSessionRect({
                        ...activeCropSession.rect,
                        x: Number(e.target.value) || 0,
                      })
                    }
                  />
                </label>
                <label className="metric-box" title="Crop Top Y (source px)">
                  <span className="metric-tag">Y</span>
                  <input
                    type="number"
                    aria-label="Crop Y Offset in Source Pixels"
                    min={0}
                    max={Math.max(0, Math.round(activeCropSession.assetHeight - 16))}
                    value={Math.round(activeCropSession.rect.y)}
                    onChange={(e) =>
                      updateCropSessionRect({
                        ...activeCropSession.rect,
                        y: Number(e.target.value) || 0,
                      })
                    }
                  />
                </label>
                <label className="metric-box" title="Crop Width (source px)">
                  <span className="metric-tag">W</span>
                  <input
                    type="number"
                    aria-label="Crop Width in Source Pixels"
                    min={16}
                    max={activeCropSession.assetWidth}
                    value={Math.round(activeCropSession.rect.width)}
                    onChange={(e) =>
                      updateCropSessionRect({
                        ...activeCropSession.rect,
                        width: Number(e.target.value) || 16,
                      })
                    }
                  />
                </label>
                <label className="metric-box" title="Crop Height (source px)">
                  <span className="metric-tag">H</span>
                  <input
                    type="number"
                    aria-label="Crop Height in Source Pixels"
                    min={16}
                    max={activeCropSession.assetHeight}
                    value={Math.round(activeCropSession.rect.height)}
                    onChange={(e) =>
                      updateCropSessionRect({
                        ...activeCropSession.rect,
                        height: Number(e.target.value) || 16,
                      })
                    }
                  />
                </label>
              </div>

              <div style={{ marginTop: 8 }}>
                <StudioSlider
                  label="Straighten"
                  value={activeCropSession.straightenDeg}
                  min={-45}
                  max={45}
                  step={0.5}
                  defaultValue={0}
                  formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}°`}
                  onChange={(v) => setCropStraightenDeg(v)}
                  onReset={() => setCropStraightenDeg(0)}
                />
              </div>

              <label className="crop-clean-edge-row">
                <input
                  type="checkbox"
                  checked={activeCropSession.useCleanEdge}
                  onChange={(e) => setCropUseCleanEdge(e.target.checked)}
                />
                <span>Use Clean Rectangular Edge (remove torn rim)</span>
              </label>

              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ flex: 1 }}
                  onClick={cancelCropSession}
                >
                  <X size={12} aria-hidden="true" />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={commitCropSession}
                >
                  <Check size={12} aria-hidden="true" />
                  <span>Apply Crop</span>
                </button>
              </div>
            </div>
          )}

          {/* Active Tool Options (highlighted Cut Studio card or Select options) */}
          {activeTool &&
            !isMaskingToolId(activeTool.id) &&
            activeTool.paramsSchema.length > 0 && (
              <div
                className={`figma-section ${
                  isCuttingToolId(activeTool.id) ? 'tool-section-cut' : ''
                }`}
              >
                <div className="figma-section-title-row">
                  <span>
                    {isCuttingToolId(activeTool.id)
                      ? `Cut Studio · ${activeTool.name}`
                      : `Tool · ${activeTool.name}`}
                  </span>
                </div>

                {isCuttingToolId(activeTool.id) && (
                  <div
                    className="seg-pill-bar cols-3"
                    style={{ marginBottom: 10 }}
                  >
                    {getToolsInGroup('cut').map((sub) => {
                      const SubIcon = TOOL_ICON_MAP[sub.iconName] ?? Scissors;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={`seg-pill ${
                            sub.id === activeTool.id ? 'active' : ''
                          }`}
                          title={`${sub.name} (${sub.shortcut})`}
                          onClick={() => setActiveTool(sub.id)}
                        >
                          <SubIcon size={11} aria-hidden="true" />
                          <span>{sub.shortLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <SchemaParamControls
                  schema={activeTool.paramsSchema}
                  values={toolParamsById[activeTool.id] ?? {}}
                  coalescePrefix={`tool:${activeTool.id}`}
                  onChange={(key, val) => setToolParam(activeTool.id, key, val)}
                />
              </div>
            )}

          {isCollectiveSelection && collectiveMetrics ? (
            <>
              <div className="figma-section group-inspector-card" role="region" aria-label="Group Size and Frame Alignment">
                <div className="figma-section-title-row">
                  <span>{selectedGroup ? 'Group Transform & Align' : 'Selection Transform & Align'}</span>
                  <span className="inspector-mode-pill">
                    {workspaceMode === 'video' ? 'Video Frame' : 'Artboard'}
                  </span>
                </div>

                {/* Collective Bounding Box W x H with Aspect Lock */}
                <div className="size-dim-row">
                  <label className="metric-box" title="Collective Width (px)">
                    <span className="metric-tag">W</span>
                    <input
                      type="number"
                      aria-label="Collective Width in Pixels"
                      min={4}
                      max={16384}
                      value={Math.max(1, Math.round(collectiveMetrics.obb.width))}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (val >= 4) {
                          setSelectionTargetDimension('width', val, lockSizeAspect);
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className={`icon-toggle ${lockSizeAspect ? 'active' : ''}`}
                    aria-label={
                      lockSizeAspect
                        ? 'Unlock Width/Height Aspect Ratio'
                        : 'Lock Width/Height Aspect Ratio'
                    }
                    aria-pressed={lockSizeAspect}
                    title={lockSizeAspect ? 'Aspect Ratio Locked' : 'Aspect Ratio Unlocked'}
                    onClick={() => setLockSizeAspect((v) => !v)}
                  >
                    {lockSizeAspect ? (
                      <Link2 size={13} aria-hidden="true" />
                    ) : (
                      <Unlink2 size={13} aria-hidden="true" />
                    )}
                  </button>
                  <label className="metric-box" title="Collective Height (px)">
                    <span className="metric-tag">H</span>
                    <input
                      type="number"
                      aria-label="Collective Height in Pixels"
                      min={4}
                      max={16384}
                      value={Math.max(1, Math.round(collectiveMetrics.obb.height))}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (val >= 4) {
                          setSelectionTargetDimension('height', val, lockSizeAspect);
                        }
                      }}
                    />
                  </label>
                </div>

                {/* 6-Button Align to Frame */}
                <div
                  className="align-action-bar"
                  role="group"
                  aria-label="Align group to frame"
                >
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Left"
                    title="Align Left Edge"
                    onClick={() => alignSelectedLayersToFrame('left')}
                  >
                    <AlignStartVertical size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Center Horizontally"
                    title="Center Horizontally"
                    onClick={() => alignSelectedLayersToFrame('center-h')}
                  >
                    <AlignCenterVertical size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Right"
                    title="Align Right Edge"
                    onClick={() => alignSelectedLayersToFrame('right')}
                  >
                    <AlignEndVertical size={13} aria-hidden="true" />
                  </button>
                  <span className="hud-sep" />
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Top"
                    title="Align Top Edge"
                    onClick={() => alignSelectedLayersToFrame('top')}
                  >
                    <AlignStartHorizontal size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Center Vertically"
                    title="Center Vertically"
                    onClick={() => alignSelectedLayersToFrame('center-v')}
                  >
                    <AlignCenterHorizontal size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-toggle"
                    aria-label="Align Bottom"
                    title="Align Bottom Edge"
                    onClick={() => alignSelectedLayersToFrame('bottom')}
                  >
                    <AlignEndHorizontal size={13} aria-hidden="true" />
                  </button>
                </div>

                {/* Fit / Fill / 100% / Reset Transform */}
                <div
                  className="fit-action-grid"
                  role="group"
                  aria-label="Fit and scale presets"
                >
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Fit group inside active frame"
                    onClick={() => fitSelectedLayersToFrame('fit')}
                  >
                    <Minimize2 size={11} aria-hidden="true" />
                    <span>Fit</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Fill active frame edge-to-edge"
                    onClick={() => fitSelectedLayersToFrame('fill')}
                  >
                    <Maximize2 size={11} aria-hidden="true" />
                    <span>Fill</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Scale group to 100% average scale"
                    onClick={() => fitSelectedLayersToFrame('actual-size')}
                  >
                    <span>100%</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Center and reset group rotation & scale"
                    onClick={() => fitSelectedLayersToFrame('reset')}
                  >
                    <RotateCcw size={11} aria-hidden="true" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              {/* Batch Paste Develop Settings to Entire Group / Selection */}
              <div className="figma-section" role="region" aria-label="Paste Develop Settings to Group">
                <div className="figma-section-title-row">
                  <span>Develop Settings</span>
                  {developClipboard && (
                    <span className="mini-chip active" title={`Copied from ${developClipboard.sourceLabel}`}>
                      Copied
                    </span>
                  )}
                </div>

                {developClipboard ? (
                  <>
                    <div className="develop-copy-paste-bar" style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ flex: 1 }}
                        title={`Paste Develop from "${developClipboard.sourceLabel}" onto all ${collectiveMetrics.count} layers (Cmd/Ctrl+Shift+V)`}
                        onClick={() => pasteDevelopSettings()}
                      >
                        <ClipboardPaste size={12} aria-hidden="true" />
                        <span>
                          Paste to {selectedGroup ? 'Group' : `${collectiveMetrics.count} Layers`}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${showSelectivePaste ? 'btn-primary' : ''}`}
                        title="Choose specific Develop modules to paste"
                        onClick={toggleSelectivePasteOpen}
                      >
                        <span>Choose…</span>
                      </button>
                    </div>
                    {renderSelectivePastePanel(
                      selectedGroup ? `"${selectedGroup.name}"` : `${collectiveMetrics.count} layers`
                    )}
                  </>
                ) : (
                  <p className="figma-helper-text" style={{ margin: '4px 0 0' }}>
                    Copy Develop settings from any layer or mask (<kbd className="shortcut-kbd">⌘⇧C</kbd>), then select a group to paste them onto every piece at once.
                  </p>
                )}
              </div>

              <div className="figma-section">
                <div className="figma-section-title-row">
                  <span>{selectedGroup ? `Group Members (${collectiveMetrics.count})` : `Selection (${collectiveMetrics.count})`}</span>
                </div>
                <p className="figma-helper-text" style={{ margin: 0 }}>
                  {selectedGroup
                    ? 'Double-click any piece on the canvas (or Cmd/Ctrl+Click, or click a child in Layers) to edit its individual Craft, Develop, Masks, or Motion.'
                    : 'Press Cmd/Ctrl+G to combine these layers into a collapsible Photoshop-style group folder.'}
                </p>
              </div>
            </>
          ) : selectedLayer ? (
            <>
              {/* TAB 1: CRAFT, TRANSFORM, CROP & EDGE */}
              {inspectorTab === 'craft' && (
                <>
                  {/* Basic Photo Editing: Size, Crop, Align & Fit-to-Frame */}
                  <div className="figma-section" role="region" aria-label="Crop, Size and Frame Alignment">
                    <div className="figma-section-title-row">
                      <span>Crop, Size & Align</span>
                      <span className="inspector-mode-pill">
                        {workspaceMode === 'video' ? 'Video Frame' : 'Artboard'}
                      </span>
                    </div>

                    {/* Exact Rendered W x H with Aspect Lock */}
                    <div className="size-dim-row">
                      <label className="metric-box" title="Rendered Width (px)">
                        <span className="metric-tag">W</span>
                        <input
                          type="number"
                          aria-label="Rendered Width in Pixels"
                          min={4}
                          max={16384}
                          value={renderedWidthPx}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (val >= 4) {
                              setLayerTargetDimension(
                                selectedLayer.id,
                                'width',
                                val,
                                lockSizeAspect
                              );
                            }
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className={`icon-toggle ${lockSizeAspect ? 'active' : ''}`}
                        aria-label={
                          lockSizeAspect
                            ? 'Unlock Width/Height Aspect Ratio'
                            : 'Lock Width/Height Aspect Ratio'
                        }
                        aria-pressed={lockSizeAspect}
                        title={lockSizeAspect ? 'Aspect Ratio Locked' : 'Aspect Ratio Unlocked'}
                        onClick={() => setLockSizeAspect((v) => !v)}
                      >
                        {lockSizeAspect ? (
                          <Link2 size={13} aria-hidden="true" />
                        ) : (
                          <Unlink2 size={13} aria-hidden="true" />
                        )}
                      </button>
                      <label className="metric-box" title="Rendered Height (px)">
                        <span className="metric-tag">H</span>
                        <input
                          type="number"
                          aria-label="Rendered Height in Pixels"
                          min={4}
                          max={16384}
                          value={renderedHeightPx}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (val >= 4) {
                              setLayerTargetDimension(
                                selectedLayer.id,
                                'height',
                                val,
                                lockSizeAspect
                              );
                            }
                          }}
                        />
                      </label>
                    </div>

                    {/* 6-Button Align to Frame */}
                    <div
                      className="align-action-bar"
                      role="group"
                      aria-label="Align selected photo to frame"
                    >
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Left"
                        title="Align Left Edge"
                        onClick={() => alignSelectedLayersToFrame('left')}
                      >
                        <AlignStartVertical size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Center Horizontally"
                        title="Center Horizontally"
                        onClick={() => alignSelectedLayersToFrame('center-h')}
                      >
                        <AlignCenterVertical size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Right"
                        title="Align Right Edge"
                        onClick={() => alignSelectedLayersToFrame('right')}
                      >
                        <AlignEndVertical size={13} aria-hidden="true" />
                      </button>
                      <span className="hud-sep" />
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Top"
                        title="Align Top Edge"
                        onClick={() => alignSelectedLayersToFrame('top')}
                      >
                        <AlignStartHorizontal size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Center Vertically"
                        title="Center Vertically"
                        onClick={() => alignSelectedLayersToFrame('center-v')}
                      >
                        <AlignCenterHorizontal size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-toggle"
                        aria-label="Align Bottom"
                        title="Align Bottom Edge"
                        onClick={() => alignSelectedLayersToFrame('bottom')}
                      >
                        <AlignEndHorizontal size={13} aria-hidden="true" />
                      </button>
                    </div>

                    {/* Fit / Fill / 100% / Reset Transform */}
                    <div
                      className="fit-action-grid"
                      role="group"
                      aria-label="Fit and scale presets"
                    >
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Fit entire photo inside active frame"
                        onClick={() => fitSelectedLayersToFrame('fit')}
                      >
                        <Minimize2 size={11} aria-hidden="true" />
                        <span>Fit</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Fill active frame edge-to-edge"
                        onClick={() => fitSelectedLayersToFrame('fill')}
                      >
                        <Maximize2 size={11} aria-hidden="true" />
                        <span>Fill</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Set scale to 100% native pixels"
                        onClick={() => fitSelectedLayersToFrame('actual-size')}
                      >
                        <span>100%</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Center and reset rotation, flip & scale"
                        onClick={() => fitSelectedLayersToFrame('reset')}
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    </div>

                    {/* Quick Crop & Restore Original Crop */}
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          activeCropSession?.layerId === selectedLayer.id ? 'btn-primary' : ''
                        }`}
                        style={{ flex: 1 }}
                        title="Open interactive non-destructive Crop & Straighten (K)"
                        onClick={() => beginCropSession(selectedLayer.id)}
                      >
                        <Crop size={12} aria-hidden="true" />
                        <span>Crop & Straighten</span>
                      </button>
                      {isSelectedCropped && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Non-destructively restore original full uncropped photo"
                          onClick={() => resetLayerCrop(selectedLayer.id)}
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>Reset Crop</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="figma-section">
                    <div className="figma-section-title-row">
                      <span>Craft Edge Style</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Generate a new random paper-tear variation"
                        onClick={() => rerollLayerEdgeSeed(selectedLayer.id)}
                      >
                        <Dices size={13} aria-hidden="true" />
                        <span>Re-roll</span>
                      </button>
                    </div>

                    <div className="edge-style-grid">
                      {edgeStyles.map((style) => (
                        <button
                          key={style.id}
                          type="button"
                          className={`edge-chip ${
                            selectedLayer.edgeStyle.styleId === style.id
                              ? 'active'
                              : ''
                          }`}
                          title={style.description}
                          onClick={() =>
                            setLayerEdgeStyle(selectedLayer.id, style.id)
                          }
                        >
                          {style.name}
                        </button>
                      ))}
                    </div>

                    {activeEdgePlugin && (
                      <SchemaParamControls
                        schema={activeEdgePlugin.paramsSchema}
                        values={selectedLayer.edgeStyle.params}
                        coalescePrefix={`edge:${selectedLayer.id}`}
                        onChange={(key, val, cKey) =>
                          setLayerEdgeParam(selectedLayer.id, key, val, cKey)
                        }
                      />
                    )}
                  </div>

                  <div className="figma-section">
                    <div className="figma-section-title-row">
                      <span>Layer Blending & Paper Depth</span>
                    </div>

                    <div className="figma-select-group">
                      <span className="figma-field-label">Blend Mode</span>
                      <select
                        className="figma-select"
                        value={selectedLayer.appearance.blendMode}
                        onChange={(e) =>
                          setLayerBlendMode(
                            selectedLayer.id,
                            e.target.value as BlendMode
                          )
                        }
                      >
                        {BLEND_MODES.map((bm) => (
                          <option key={bm.value} value={bm.value}>
                            {bm.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <StudioSlider
                      label="Layer Opacity"
                      value={Math.round(selectedLayer.appearance.opacity * 100)}
                      min={5}
                      max={100}
                      defaultValue={100}
                      unit="%"
                      onChange={(v) =>
                        setLayerOpacity(
                          selectedLayer.id,
                          v / 100,
                          `opacity:${selectedLayer.id}`
                        )
                      }
                    />

                    <StudioSlider
                      label="Paper Surface Grain"
                      value={Math.round(selectedLayer.appearance.paperGrain * 100)}
                      min={0}
                      max={80}
                      defaultValue={14}
                      unit="%"
                      onChange={(v) =>
                        setLayerPaperGrain(
                          selectedLayer.id,
                          v / 100,
                          `grain:${selectedLayer.id}`
                        )
                      }
                    />

                    <div className="figma-field-row" style={{ marginTop: 6 }}>
                      <span className="figma-field-label">
                        Elevation Drop Shadow
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={selectedLayer.appearance.shadow.enabled}
                        className={`figma-switch ${
                          selectedLayer.appearance.shadow.enabled ? 'on' : ''
                        }`}
                        onClick={() =>
                          setLayerShadow(selectedLayer.id, {
                            enabled: !selectedLayer.appearance.shadow.enabled,
                          })
                        }
                      >
                        <span className="figma-switch-thumb" />
                      </button>
                    </div>

                    {selectedLayer.appearance.shadow.enabled && (
                      <div style={{ marginTop: 8 }}>
                        <StudioSlider
                          label="Shadow Softness"
                          value={selectedLayer.appearance.shadow.blur}
                          min={0}
                          max={48}
                          defaultValue={14}
                          unit="px"
                          onChange={(v) =>
                            setLayerShadow(
                              selectedLayer.id,
                              { blur: v },
                              `shBlur:${selectedLayer.id}`
                            )
                          }
                        />
                        <StudioSlider
                          label="Paper Lift Distance"
                          value={selectedLayer.appearance.shadow.offsetY}
                          min={0}
                          max={32}
                          defaultValue={6}
                          unit="px"
                          onChange={(v) =>
                            setLayerShadow(
                              selectedLayer.id,
                              { offsetY: v, offsetX: Math.round(v * 0.5) },
                              `shLift:${selectedLayer.id}`
                            )
                          }
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* TAB 2: DEVELOP (LIGHTROOM SUITE) */}
              {inspectorTab === 'develop' && (
                <>
                  <div
                    className={`develop-scope-banner ${
                      activeAdjustmentMask ? 'masked' : ''
                    }`}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {(selectedLayer.adjustmentMasks?.length ?? 0) > 0 ? (
                        <select
                          className="develop-target-select"
                          aria-label="Develop Target Scope"
                          value={activeAdjustmentMask ? activeAdjustmentMask.id : '__global__'}
                          onChange={(e) => {
                            if (e.target.value === '__global__') {
                              setActiveMaskTarget({ kind: 'global' });
                            } else {
                              setActiveMaskTarget({
                                kind: 'adjustment-mask',
                                id: e.target.value,
                              });
                            }
                          }}
                        >
                          <option value="__global__">Target: Whole Scrap</option>
                          {(selectedLayer.adjustmentMasks ?? []).map((am) => (
                            <option key={am.id} value={am.id}>
                              Mask: {am.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div style={{ fontSize: 11.5, fontWeight: 700 }}>
                          {activeAdjustmentMask
                            ? `Mask: ${activeAdjustmentMask.name}`
                            : 'Target: Whole Scrap'}
                        </div>
                      )}
                      <div style={{ fontSize: 10.5, opacity: 0.78 }}>
                        {activeAdjustmentMask
                          ? 'Selective edits inside brushed mask'
                          : 'Global color & detail across piece'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {activeAdjustmentMask ? (
                        <>
                          <button
                            type="button"
                            className="mini-chip"
                            title="Paint this mask"
                            onClick={() => setActiveTool('mask-brush')}
                          >
                            <Paintbrush size={11} />
                          </button>
                          <button
                            type="button"
                            className="mini-chip"
                            onClick={() =>
                              setActiveMaskTarget({ kind: 'global' })
                            }
                          >
                            Global
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="mini-chip"
                          onClick={() => setInspectorTab('masks')}
                        >
                          + Mask
                        </button>
                      )}
                      <button
                        type="button"
                        className="mini-chip"
                        title={
                          allExpanded
                            ? 'Collapse all Develop sections'
                            : 'Expand all Develop sections'
                        }
                        onClick={toggleExpandAll}
                      >
                        {allExpanded ? 'Collapse' : 'Expand All'}
                      </button>
                    </div>
                  </div>

                  {/* Quick Basic Photo Actions: Auto Enhance, Before/After Compare, Reset All */}
                  <div
                    className="develop-quick-actions"
                    role="toolbar"
                    aria-label="Quick Develop actions"
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Automatically balance exposure, contrast, highlights, shadows & vibrance"
                      onClick={() => autoEnhanceLayer(selectedLayer.id)}
                    >
                      <Wand2 size={12} aria-hidden="true" />
                      <span>Auto</span>
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${isComparingOriginal ? 'btn-primary' : ''}`}
                      aria-pressed={isComparingOriginal}
                      title="Toggle Before / After comparison against ungraded photo"
                      onClick={() =>
                        setCompareOriginalLayerId(
                          isComparingOriginal ? null : selectedLayer.id
                        )
                      }
                    >
                      <Eye size={12} aria-hidden="true" />
                      <span>{isComparingOriginal ? 'Original' : 'Compare'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="Reset all Develop adjustments to neutral"
                      onClick={() => resetLayerDevelop(selectedLayer.id)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>Reset All</span>
                    </button>
                  </div>

                  {/* Copy & Paste Develop Settings across Layers, Masks & Groups */}
                  <div
                    className="develop-copy-paste-bar"
                    role="toolbar"
                    aria-label="Copy and Paste Develop Settings"
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      title={
                        activeAdjustmentMask
                          ? `Copy Develop settings from mask "${activeAdjustmentMask.name}" (Cmd/Ctrl+Shift+C)`
                          : `Copy Develop settings from "${selectedLayer.name}" (Cmd/Ctrl+Shift+C)`
                      }
                      onClick={() => copyDevelopSettings()}
                    >
                      <Copy size={12} aria-hidden="true" />
                      <span>Copy</span>
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${developClipboard ? 'btn-paste-ready' : ''}`}
                      disabled={!developClipboard}
                      title={
                        developClipboard
                          ? `Paste Develop from "${developClipboard.sourceLabel}" onto ${
                              activeAdjustmentMask
                                ? `mask "${activeAdjustmentMask.name}"`
                                : `"${selectedLayer.name}"`
                            } (Cmd/Ctrl+Shift+V)`
                          : 'Copy Develop settings from any layer or mask first (Cmd/Ctrl+Shift+C)'
                      }
                      onClick={() => pasteDevelopSettings()}
                    >
                      <ClipboardPaste size={12} aria-hidden="true" />
                      <span>Paste</span>
                    </button>
                    {developClipboard && (
                      <button
                        type="button"
                        className={`btn btn-sm ${showSelectivePaste ? 'btn-primary' : ''}`}
                        title="Choose which Develop modules to paste"
                        onClick={toggleSelectivePasteOpen}
                      >
                        <span>Choose…</span>
                      </button>
                    )}
                  </div>
                  {renderSelectivePastePanel(
                    activeAdjustmentMask
                      ? `mask "${activeAdjustmentMask.name}"`
                      : `"${selectedLayer.name}"`
                  )}

                  {/* 1. Basic Tone & WB */}
                  <CollapsibleCard
                    title="Basic Tone & WB"
                    isOpen={openSections.tone}
                    isModified={isToneModified}
                    onToggle={() => toggleSection('tone')}
                    onCopy={() => copyDevelopSettings({ modules: ['tone'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          preset: 'none',
                          temperature: 0,
                          tint: 0,
                          exposure: 0,
                          brightness: 0,
                          contrast: 0,
                          highlights: 0,
                          shadows: 0,
                          whites: 0,
                          blacks: 0,
                          vibrance: 0,
                          saturation: 0,
                        }),
                        'Reset Basic Tone'
                      )
                    }
                  >
                    <div className="figma-select-group" style={{ marginBottom: 10 }}>
                      <span className="figma-field-label">Creative Profile</span>
                      <select
                        className="figma-select"
                        aria-label="Creative Color Profile"
                        value={dev.preset}
                        onChange={(e) =>
                          updateActiveDevelop(
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              preset: e.target.value as ColorAdjustments['preset'],
                            }),
                            'Change Creative Profile'
                          )
                        }
                      >
                        {filterPresets.map((fp) => (
                          <option key={fp.id} value={fp.id}>
                            {fp.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sub-divider">White Balance</div>
                    {renderDevelopSlider(
                      'temperature',
                      'Temperature',
                      -100,
                      100,
                      1,
                      undefined,
                      'linear-gradient(90deg, #3b82f6, #71717a, #f59e0b)'
                    )}
                    {renderDevelopSlider(
                      'tint',
                      'Tint',
                      -100,
                      100,
                      1,
                      undefined,
                      'linear-gradient(90deg, #22c55e, #71717a, #ec4899)'
                    )}

                    <div className="sub-divider">Tone</div>
                    {renderDevelopSlider(
                      'exposure',
                      'Exposure',
                      -3,
                      3,
                      0.05,
                      (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`
                    )}
                    {renderDevelopSlider('brightness', 'Brightness', -100, 100, 1)}
                    {renderDevelopSlider('contrast', 'Contrast', -100, 100, 1)}
                    {renderDevelopSlider('highlights', 'Highlights', -100, 100, 1)}
                    {renderDevelopSlider('shadows', 'Shadows', -100, 100, 1)}
                    {renderDevelopSlider('whites', 'Whites', -100, 100, 1)}
                    {renderDevelopSlider('blacks', 'Blacks', -100, 100, 1)}

                    <div className="sub-divider">Presence</div>
                    {renderDevelopSlider('vibrance', 'Vibrance', -100, 100, 1)}
                    {renderDevelopSlider('saturation', 'Saturation', -100, 100, 1)}
                  </CollapsibleCard>

                  {/* 2. Tone Curves */}
                  <CollapsibleCard
                    title="Tone Curves"
                    isOpen={openSections.curves}
                    isModified={isCurvesModified}
                    onToggle={() => toggleSection('curves')}
                    onCopy={() => copyDevelopSettings({ modules: ['curves'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({ ...prev, curves: createDefaultCurves() }),
                        'Reset Tone Curves'
                      )
                    }
                  >
                    <CurvesEditor
                      curves={dev.curves}
                      histogram={histogram}
                      coalescePrefix={`curves:${selectedLayer.id}`}
                      onChange={(nextCurves, ck) =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({ ...prev, curves: nextCurves }),
                          'Adjust Tone Curve',
                          ck
                        )
                      }
                    />
                  </CollapsibleCard>

                  {/* 3. 8-Band HSL Color Mixer */}
                  <CollapsibleCard
                    title="HSL Color Mixer"
                    isOpen={openSections.hsl}
                    isModified={isHslModified}
                    onToggle={() => toggleSection('hsl')}
                    onCopy={() => copyDevelopSettings({ modules: ['hsl'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({ ...prev, hsl: createDefaultHslMixer() }),
                        'Reset HSL Mixer'
                      )
                    }
                  >
                    <HslMixerWidget
                      hsl={dev.hsl}
                      coalescePrefix={`hsl:${selectedLayer.id}`}
                      onChange={(nextHsl, ck) =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({ ...prev, hsl: nextHsl }),
                          'Adjust HSL Mixer',
                          ck
                        )
                      }
                    />
                  </CollapsibleCard>

                  {/* 4. 3-Way Color Grading Wheels */}
                  <CollapsibleCard
                    title="Color Grading"
                    isOpen={openSections.grading}
                    isModified={isGradingModified}
                    onToggle={() => toggleSection('grading')}
                    onCopy={() => copyDevelopSettings({ modules: ['grading'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          grading: createDefaultColorGrading(),
                        }),
                        'Reset Color Grading'
                      )
                    }
                  >
                    <ColorGradingWidget
                      grading={dev.grading}
                      coalescePrefix={`grade:${selectedLayer.id}`}
                      onChange={(nextGrading, ck) =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({ ...prev, grading: nextGrading }),
                          'Adjust Color Grading',
                          ck
                        )
                      }
                    />
                  </CollapsibleCard>

                  {/* 5. Texture, Details & Dehaze */}
                  <CollapsibleCard
                    title="Texture, Details & Dehaze"
                    isOpen={openSections.details}
                    isModified={isDetailsModified}
                    onToggle={() => toggleSection('details')}
                    onCopy={() => copyDevelopSettings({ modules: ['details'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          details: {
                            ...createDefaultDetailEffects(),
                            grain: prev.details.grain,
                          },
                        }),
                        'Reset Details & Dehaze'
                      )
                    }
                  >
                    {(
                      [
                        ['texture', 'Texture', -100, 100],
                        ['clarity', 'Clarity', -100, 100],
                        ['dehaze', 'Dehaze', -100, 100],
                        ['sharpening', 'Sharpening (Details)', 0, 100],
                      ] as const
                    ).map(([key, label, min, max]) => (
                      <StudioSlider
                        key={key}
                        label={label}
                        value={dev.details[key]}
                        min={min}
                        max={max}
                        defaultValue={0}
                        onChange={(v) =>
                          updateActiveDevelop(
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              details: {
                                ...prev.details,
                                [key]: v,
                              },
                            }),
                            `Adjust ${label}`,
                            `det:${selectedLayer.id}:${key}`
                          )
                        }
                        onReset={() =>
                          updateActiveDevelop(
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              details: { ...prev.details, [key]: 0 },
                            }),
                            `Reset ${label}`
                          )
                        }
                      />
                    ))}
                  </CollapsibleCard>

                  {/* 6. Film Grain */}
                  <CollapsibleCard
                    title="Film Grain"
                    isOpen={openSections.grain}
                    isModified={isGrainModified}
                    onToggle={() => toggleSection('grain')}
                    onCopy={() => copyDevelopSettings({ modules: ['grain'] })}
                    onReset={() =>
                      updateActiveDevelop(
                        selectedLayer.id,
                        (prev) => ({
                          ...prev,
                          details: {
                            ...prev.details,
                            grain: createDefaultDetailEffects().grain,
                          },
                        }),
                        'Reset Film Grain'
                      )
                    }
                  >
                    {(
                      [
                        ['amount', 'Grain Amount', 0, 100, 0],
                        ['size', 'Grain Size', 10, 100, 35],
                        ['roughness', 'Roughness', 0, 100, 50],
                      ] as const
                    ).map(([key, label, min, max, def]) => (
                      <StudioSlider
                        key={key}
                        label={label}
                        value={dev.details.grain[key]}
                        min={min}
                        max={max}
                        defaultValue={def}
                        onChange={(v) =>
                          updateActiveDevelop(
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              details: {
                                ...prev.details,
                                grain: {
                                  ...prev.details.grain,
                                  [key]: v,
                                },
                              },
                            }),
                            `Adjust ${label}`,
                            `grain:${selectedLayer.id}:${key}`
                          )
                        }
                        onReset={() =>
                          updateActiveDevelop(
                            selectedLayer.id,
                            (prev) => ({
                              ...prev,
                              details: {
                                ...prev.details,
                                grain: { ...prev.details.grain, [key]: def },
                              },
                            }),
                            `Reset ${label}`
                          )
                        }
                      />
                    ))}
                  </CollapsibleCard>
                </>
              )}

              {/* TAB 3: MASKS & BRUSH */}
              {inspectorTab === 'masks' && <MaskingPanel layer={selectedLayer} />}

              {/* TAB 4: MOTION & KEYFRAMES */}
              {inspectorTab === 'motion' && <MotionInspector />}
            </>
          ) : selectedAudioClip ? (
            <MotionInspector />
          ) : workspaceMode === 'video' && tl ? (
            /* Video Sequence & Framing Settings (when no piece is selected in Video Mode) */
            <>
              <div className="figma-section" role="region" aria-label="Video Sequence Dimensions and Photo Framing">
                <div className="figma-section-title-row">
                  <span>Video Sequence Frame</span>
                  <span className={`sync-status-pill ${tl.matchCanvasDimensions ? 'linked' : 'independent'}`}>
                    {tl.matchCanvasDimensions ? (
                      <>
                        <Link2 size={10} aria-hidden="true" /> Match Photo
                      </>
                    ) : (
                      'Custom'
                    )}
                  </span>
                </div>

                {(() => {
                  const evenPhotoW = toEvenDimension(doc.canvas.width);
                  const evenPhotoH = toEvenDimension(doc.canvas.height);
                  const matchedSeq = SEQUENCE_ASPECT_PRESETS.find(
                    (p) => p.w === tl.width && p.h === tl.height
                  );
                  const selectVal = tl.matchCanvasDimensions
                    ? 'match-photo'
                    : matchedSeq
                      ? matchedSeq.id
                      : 'custom';
                  const dimsDifferFromPhoto =
                    tl.width !== doc.canvas.width || tl.height !== doc.canvas.height;
                  const fitMode: PhotoToVideoFitMode = tl.photoFitMode ?? 'contain';

                  const commitSeqDims = (rawW: string | null, rawH: string | null) => {
                    const parsedW = rawW !== null ? Number(rawW) : tl.width;
                    const parsedH = rawH !== null ? Number(rawH) : tl.height;
                    if (
                      Number.isFinite(parsedW) &&
                      Number.isFinite(parsedH) &&
                      parsedW >= 64 &&
                      parsedH >= 64
                    ) {
                      const nextW = toEvenDimension(parsedW);
                      const nextH = toEvenDimension(parsedH);
                      if (nextW !== tl.width || nextH !== tl.height || tl.matchCanvasDimensions) {
                        updateSequenceSettings({
                          width: nextW,
                          height: nextH,
                          matchCanvasDimensions: false,
                        });
                      }
                    }
                    setCustomSeqW(null);
                    setCustomSeqH(null);
                  };

                  return (
                    <>
                      <div className="figma-select-group">
                        <span className="figma-field-label">
                          Resolution ({tl.width} × {tl.height})
                        </span>
                        <select
                          className="figma-select"
                          aria-label="Video Sequence Resolution Preset"
                          value={selectVal}
                          onChange={(e) => {
                            if (e.target.value === 'match-photo') {
                              updateSequenceSettings({ matchCanvasDimensions: true });
                              return;
                            }
                            const found = SEQUENCE_ASPECT_PRESETS.find(
                              (p) => p.id === e.target.value
                            );
                            if (found) {
                              updateSequenceSettings({
                                width: found.w,
                                height: found.h,
                                matchCanvasDimensions: false,
                              });
                            }
                          }}
                        >
                          <option value="match-photo">
                            Match Photo Artboard ({evenPhotoW}×{evenPhotoH})
                          </option>
                          {SEQUENCE_ASPECT_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                          {!tl.matchCanvasDimensions && !matchedSeq && (
                            <option value="custom">
                              Custom ({tl.width}×{tl.height})
                            </option>
                          )}
                        </select>
                      </div>

                      <div className="custom-dim-grid" style={{ marginTop: 8 }}>
                        <label className="metric-box" title="Custom Sequence Width (even px, 64–4096)">
                          <span className="metric-tag">W</span>
                          <input
                            type="number"
                            aria-label="Video Sequence Width in Pixels"
                            min={64}
                            max={4096}
                            step={2}
                            value={customSeqW ?? String(tl.width)}
                            onFocus={() => setCustomSeqW(String(tl.width))}
                            onChange={(e) => setCustomSeqW(e.target.value)}
                            onBlur={() => commitSeqDims(customSeqW, null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              else if (e.key === 'Escape') {
                                setCustomSeqW(null);
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </label>
                        <label className="metric-box" title="Custom Sequence Height (even px, 64–4096)">
                          <span className="metric-tag">H</span>
                          <input
                            type="number"
                            aria-label="Video Sequence Height in Pixels"
                            min={64}
                            max={4096}
                            step={2}
                            value={customSeqH ?? String(tl.height)}
                            onFocus={() => setCustomSeqH(String(tl.height))}
                            onChange={(e) => setCustomSeqH(e.target.value)}
                            onBlur={() => commitSeqDims(null, customSeqH)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              else if (e.key === 'Escape') {
                                setCustomSeqH(null);
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </label>
                      </div>

                      {dimsDifferFromPhoto && (
                        <div style={{ marginTop: 10 }}>
                          <span className="figma-field-label" style={{ display: 'block', marginBottom: 5 }}>
                            Photo → Video Framing Mode
                          </span>
                          <div
                            className="seg-pill-bar cols-3"
                            role="radiogroup"
                            aria-label="Photo to Video Framing Mode"
                          >
                            {(
                              [
                                {
                                  id: 'contain',
                                  label: 'Fit',
                                  tip: 'Scale entire Photo layout inside Video frame (zero cropping)',
                                },
                                {
                                  id: 'cover',
                                  label: 'Fill',
                                  tip: 'Fill Video frame edge-to-edge (overflow stays on pasteboard)',
                                },
                                {
                                  id: 'native',
                                  label: '1:1 px',
                                  tip: 'Keep raw unscaled Photo pixel sizes centered',
                                },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                role="radio"
                                aria-checked={fitMode === opt.id}
                                title={opt.tip}
                                className={`seg-pill ${fitMode === opt.id ? 'active' : ''}`}
                                onClick={() =>
                                  updateSequenceSettings({ photoFitMode: opt.id })
                                }
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                        {!tl.matchCanvasDimensions && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ flex: 1 }}
                            title="Lock Video Sequence dimensions to match Photo Artboard"
                            onClick={() =>
                              updateSequenceSettings({ matchCanvasDimensions: true })
                            }
                          >
                            <Link2 size={11} aria-hidden="true" />
                            <span>Match Photo</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ flex: 1 }}
                          disabled={tl.videoClips.length === 0}
                          title="Re-link all Video clips back to their Photo Studio positions & scales (Undoable)"
                          onClick={syncAllClipsFromPhoto}
                        >
                          <RefreshCw size={11} aria-hidden="true" />
                          <span>
                            Sync All{detachedClipCount > 0 ? ` (${detachedClipCount})` : ''}
                          </span>
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="figma-section">
                <div className="figma-section-title-row">
                  <span>Backdrop Material</span>
                </div>
                <div className="figma-select-group">
                  <select
                    className="figma-select"
                    aria-label="Backdrop Material"
                    value={doc.canvas.background.pluginId}
                    onChange={(e) => setCanvasBackgroundPlugin(e.target.value)}
                  >
                    {backgrounds.map((bg) => (
                      <option key={bg.id} value={bg.id}>
                        {bg.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ marginTop: 10 }}>
                  <SchemaParamControls
                    schema={activeBgPlugin.paramsSchema}
                    values={doc.canvas.background.params}
                    coalescePrefix="canvasBg"
                    onChange={(key, val, cKey) =>
                      setCanvasBackgroundParam(key, val, cKey)
                    }
                  />
                </div>
              </div>

              <div className="figma-section" role="region" aria-label="Frame Snapshot Controls">
                <div className="figma-section-title-row">
                  <span>Frame Snapshot</span>
                  <span className="mini-chip">Playhead</span>
                </div>

                <div style={{ marginTop: 4 }}>
                  <span className="figma-field-label">Freeze Clip Duration (sec)</span>
                  <div className="snapshot-dur-pills">
                    {[1, 2, 3, 5].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className={`mini-chip ${
                          Math.abs(snapshotClipDurationSec - sec) < 0.05 ? 'active' : ''
                        }`}
                        aria-pressed={Math.abs(snapshotClipDurationSec - sec) < 0.05}
                        onClick={() => setSnapshotClipDurationSec(sec)}
                      >
                        {sec}s
                      </button>
                    ))}
                    <input
                      type="number"
                      className="snapshot-dur-input"
                      aria-label="Custom Freeze Clip Duration in Seconds"
                      title="Custom Freeze Clip Duration (0.1–600 sec)"
                      min={0.1}
                      max={600}
                      step={0.5}
                      value={snapDurDraft ?? String(snapshotClipDurationSec)}
                      onFocus={() => setSnapDurDraft(String(snapshotClipDurationSec))}
                      onChange={(e) => setSnapDurDraft(e.target.value)}
                      onBlur={() => {
                        if (snapDurDraft !== null) {
                          const parsed = Number(snapDurDraft);
                          if (Number.isFinite(parsed) && parsed > 0) {
                            setSnapshotClipDurationSec(parsed);
                          }
                        }
                        setSnapDurDraft(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        else if (e.key === 'Escape') {
                          setSnapDurDraft(null);
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="figma-field-row" style={{ marginTop: 10 }}>
                  <span className="figma-field-label">Include Backdrop Surface</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={snapshotIncludeBackdrop}
                    aria-label="Include Backdrop Surface in Snapshot"
                    className={`figma-switch ${snapshotIncludeBackdrop ? 'on' : ''}`}
                    onClick={() => setSnapshotIncludeBackdrop(!snapshotIncludeBackdrop)}
                  >
                    <span className="figma-switch-thumb" />
                  </button>
                </div>

                <div className="snapshot-action-grid">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    title={`Snap playhead frame as a ${snapshotClipDurationSec}s freeze-frame clip on top track (Cmd/Ctrl+Shift+E)`}
                    onClick={() =>
                      void snapArtboardToLayer({
                        sourceMode: 'video',
                        videoPlacement: 'clip',
                        includeBackground: snapshotIncludeBackdrop,
                      })
                    }
                  >
                    <Camera size={12} aria-hidden="true" />
                    <span>Snap Clip ({snapshotClipDurationSec}s)</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    title="Snap playhead frame as a full still image layer"
                    onClick={() =>
                      void snapArtboardToLayer({
                        sourceMode: 'video',
                        videoPlacement: 'still',
                        includeBackground: snapshotIncludeBackdrop,
                      })
                    }
                  >
                    <ImageIcon size={12} aria-hidden="true" />
                    <span>Snap Still Image</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* Photo Artboard & Background Settings (when no piece is selected in Photo Mode) */
            <>
              <div className="figma-section" role="region" aria-label="Artboard and Surface Settings">
                <div className="figma-section-title-row">
                  <span>Artboard & Surface</span>
                  {tl?.matchCanvasDimensions && (
                    <span
                      className="sync-status-pill linked"
                      title="Video Sequence dimensions automatically match this Photo Artboard"
                    >
                      <Link2 size={10} aria-hidden="true" /> Video Linked
                    </span>
                  )}
                </div>

                {(() => {
                  const matchedCanvas = CANVAS_PRESETS.find(
                    (p) => p.w === doc.canvas.width && p.h === doc.canvas.height
                  );
                  const commitPhotoDims = (rawW: string | null, rawH: string | null) => {
                    const parsedW = rawW !== null ? Number(rawW) : doc.canvas.width;
                    const parsedH = rawH !== null ? Number(rawH) : doc.canvas.height;
                    if (
                      Number.isFinite(parsedW) &&
                      Number.isFinite(parsedH) &&
                      parsedW >= 320 &&
                      parsedH >= 320
                    ) {
                      const nextW = Math.min(4096, Math.max(320, Math.round(parsedW)));
                      const nextH = Math.min(4096, Math.max(320, Math.round(parsedH)));
                      if (nextW !== doc.canvas.width || nextH !== doc.canvas.height) {
                        setCanvasDimensions(nextW, nextH);
                      }
                    }
                    setCustomPhotoW(null);
                    setCustomPhotoH(null);
                  };

                  return (
                    <>
                      <div className="figma-select-group">
                        <span className="figma-field-label">
                          Dimensions ({doc.canvas.width} × {doc.canvas.height})
                        </span>
                        <select
                          className="figma-select"
                          aria-label="Photo Artboard Dimension Preset"
                          value={
                            matchedCanvas
                              ? `${matchedCanvas.w}x${matchedCanvas.h}`
                              : 'custom'
                          }
                          onChange={(e) => {
                            if (e.target.value === 'custom') return;
                            const [w, h] = e.target.value.split('x').map(Number);
                            if (w && h) setCanvasDimensions(w, h);
                          }}
                        >
                          {CANVAS_PRESETS.map((p) => (
                            <option key={`${p.w}x${p.h}`} value={`${p.w}x${p.h}`}>
                              {p.label}
                            </option>
                          ))}
                          {!matchedCanvas && (
                            <option value="custom">
                              Custom ({doc.canvas.width}×{doc.canvas.height})
                            </option>
                          )}
                        </select>
                      </div>

                      <div className="custom-dim-grid" style={{ marginTop: 8 }}>
                        <label className="metric-box" title="Custom Artboard Width (320–4096 px)">
                          <span className="metric-tag">W</span>
                          <input
                            type="number"
                            aria-label="Photo Artboard Width in Pixels"
                            min={320}
                            max={4096}
                            value={customPhotoW ?? String(doc.canvas.width)}
                            onFocus={() => setCustomPhotoW(String(doc.canvas.width))}
                            onChange={(e) => setCustomPhotoW(e.target.value)}
                            onBlur={() => commitPhotoDims(customPhotoW, null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              else if (e.key === 'Escape') {
                                setCustomPhotoW(null);
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </label>
                        <label className="metric-box" title="Custom Artboard Height (320–4096 px)">
                          <span className="metric-tag">H</span>
                          <input
                            type="number"
                            aria-label="Photo Artboard Height in Pixels"
                            min={320}
                            max={4096}
                            value={customPhotoH ?? String(doc.canvas.height)}
                            onFocus={() => setCustomPhotoH(String(doc.canvas.height))}
                            onChange={(e) => setCustomPhotoH(e.target.value)}
                            onBlur={() => commitPhotoDims(null, customPhotoH)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              else if (e.key === 'Escape') {
                                setCustomPhotoH(null);
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </label>
                      </div>
                    </>
                  );
                })()}

                <div className="figma-select-group" style={{ marginTop: 10 }}>
                  <span className="figma-field-label">Backdrop Material</span>
                  <select
                    className="figma-select"
                    aria-label="Backdrop Material"
                    value={doc.canvas.background.pluginId}
                    onChange={(e) => setCanvasBackgroundPlugin(e.target.value)}
                  >
                    {backgrounds.map((bg) => (
                      <option key={bg.id} value={bg.id}>
                        {bg.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ marginTop: 10 }}>
                  <SchemaParamControls
                    schema={activeBgPlugin.paramsSchema}
                    values={doc.canvas.background.params}
                    coalescePrefix="canvasBg"
                    onChange={(key, val, cKey) =>
                      setCanvasBackgroundParam(key, val, cKey)
                    }
                  />
                </div>
              </div>

              <div className="figma-section" role="region" aria-label="Artboard Snapshot Controls">
                <div className="figma-section-title-row">
                  <span>Artboard Snapshot</span>
                  <span className="mini-chip">1:1 PNG</span>
                </div>
                <div className="snapshot-action-grid">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    title="Flatten the current artboard (including backdrop) into a new top image layer (Cmd/Ctrl+Shift+E)"
                    onClick={() =>
                      void snapArtboardToLayer({
                        sourceMode: 'photo',
                        includeBackground: true,
                      })
                    }
                  >
                    <Camera size={12} aria-hidden="true" />
                    <span>Snap Artboard</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    title="Snap only visible layers onto transparent PNG without backdrop (Cmd/Ctrl+Alt+Shift+E)"
                    onClick={() =>
                      void snapArtboardToLayer({
                        sourceMode: 'photo',
                        includeBackground: false,
                      })
                    }
                  >
                    <ImageIcon size={12} aria-hidden="true" />
                    <span>Layers Only</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
