import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Dices,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Paintbrush,
  RotateCcw,
  Scissors,
  Sliders,
} from 'lucide-react';
import {
  createDefaultColorAdjustments,
  createDefaultColorGrading,
  createDefaultCurves,
  createDefaultDetailEffects,
  createDefaultHslMixer,
  normalizeColorAdjustments,
  type BlendMode,
  type ColorAdjustments,
  type Transform2D,
} from '@core/document/types';
import { computeRgbaHistogram, isNeutralCurves } from '@core/imaging/curves';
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
import { CurvesEditor } from '@ui/components/CurvesEditor';
import {
  ColorGradingWidget,
  HslMixerWidget,
} from '@ui/components/HslGradingPanel';
import { MaskingPanel } from '@ui/components/MaskingPanel';
import { MotionInspector } from '@ui/components/MotionInspector';
import { SchemaParamControls } from '@ui/components/SchemaParamControls';
import { StudioSlider } from '@ui/components/StudioSlider';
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
  children,
}) => (
  <section className={`figma-collapsible ${isOpen ? 'open' : 'closed'}`}>
    <div className="figma-collapsible-header" onClick={onToggle}>
      <div className="figma-collapsible-title">
        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{title}</span>
        {isModified && <span className="mod-dot" />}
      </div>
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
    {isOpen && <div className="figma-collapsible-body">{children}</div>}
  </section>
);

export const InspectorPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.document);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const playheadTick = useEditorStore((s) => s.playheadTick);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  const inspectorTab = useEditorStore((s) => s.inspectorTab);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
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
  const selectedLayer =
    selectedLayerIds.length > 0
      ? doc.layers.find((l) => l.id === selectedLayerIds[selectedLayerIds.length - 1])
      : undefined;

  const selectedAudioClip = useMemo(() => {
    if (selectedLayer || selectedClipIds.length === 0) return undefined;
    return doc.timeline?.audioClips.find((c) => selectedClipIds.includes(c.id));
  }, [selectedLayer, selectedClipIds, doc.timeline]);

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

  return (
    <div className="figma-inspector-root">
      {/* STICKY HEADER: Selection Info & Mode Switcher (Never scrolls out of view!) */}
      <div className="inspector-sticky-header">
        {selectedLayer && activeTransform ? (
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
                className="icon-toggle"
                title="Flip Horizontal"
                onClick={() => flipSelectedLayers('x')}
              >
                <FlipHorizontal2 size={14} />
              </button>
              <button
                type="button"
                className="icon-toggle"
                title="Flip Vertical"
                onClick={() => flipSelectedLayers('y')}
              >
                <FlipVertical2 size={14} />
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
                  value={Math.round((activeTransform.rotation * 180) / Math.PI)}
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
            <div className="inspector-tabs cols-4">
              <button
                type="button"
                className={`inspector-tab ${inspectorTab === 'craft' ? 'active' : ''}`}
                onClick={() => setInspectorTab('craft')}
              >
                <Scissors size={12} />
                <span>Craft</span>
              </button>
              <button
                type="button"
                className={`inspector-tab ${inspectorTab === 'develop' ? 'active' : ''}`}
                onClick={() => setInspectorTab('develop')}
              >
                <Sliders size={12} />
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
                className={`inspector-tab ${inspectorTab === 'masks' ? 'active' : ''}`}
                onClick={() => setInspectorTab('masks')}
              >
                <Layers size={12} />
                <span>Masks{maskCount > 0 ? ` (${maskCount})` : ''}</span>
              </button>
              <button
                type="button"
                className={`inspector-tab ${inspectorTab === 'motion' ? 'active' : ''}`}
                onClick={() => setInspectorTab('motion')}
              >
                <Clapperboard size={12} />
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
            <span>Page & Artboard Properties</span>
          </div>
        )}
      </div>

      {/* SCROLLABLE BODY: Pure block scroll container (display: block + overflow-y: auto) */}
      <div className="inspector-scroll-viewport">
        <div className="inspector-block-list">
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
                          <SubIcon size={11} />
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

          {selectedLayer ? (
            <>
              {/* TAB 1: CRAFT & EDGE */}
              {inspectorTab === 'craft' && (
                <>
                  <div className="figma-section">
                    <div className="figma-section-title-row">
                      <span>Craft Edge Style</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Generate a new random paper-tear variation"
                        onClick={() => rerollLayerEdgeSeed(selectedLayer.id)}
                      >
                        <Dices size={13} />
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
                      <div style={{ fontSize: 11.5, fontWeight: 700 }}>
                        {activeAdjustmentMask
                          ? `Mask: ${activeAdjustmentMask.name}`
                          : 'Target: Whole Scrap'}
                      </div>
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

                  {/* 1. Basic Tone & WB */}
                  <CollapsibleCard
                    title="Basic Tone & WB"
                    isOpen={openSections.tone}
                    isModified={isToneModified}
                    onToggle={() => toggleSection('tone')}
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
          ) : (
            /* Canvas Artboard & Background Settings (when no piece is selected) */
            <div className="figma-section">
              <div className="figma-section-title-row">
                <span>Artboard & Surface</span>
              </div>

              <div className="figma-select-group">
                <span className="figma-field-label">
                  Dimensions ({doc.canvas.width} × {doc.canvas.height})
                </span>
                <select
                  className="figma-select"
                  value={`${doc.canvas.width}x${doc.canvas.height}`}
                  onChange={(e) => {
                    const [w, h] = e.target.value.split('x').map(Number);
                    if (w && h) setCanvasDimensions(w, h);
                  }}
                >
                  {CANVAS_PRESETS.map((p) => (
                    <option key={`${p.w}x${p.h}`} value={`${p.w}x${p.h}`}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="figma-select-group" style={{ marginTop: 8 }}>
                <span className="figma-field-label">Backdrop Material</span>
                <select
                  className="figma-select"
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
          )}
        </div>
      </div>
    </div>
  );
};
