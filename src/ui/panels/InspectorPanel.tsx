import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Dices,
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
  toolRegistry,
} from '@core/registries/registry';
import { CurvesEditor } from '@ui/components/CurvesEditor';
import {
  ColorGradingWidget,
  HslMixerWidget,
} from '@ui/components/HslGradingPanel';
import { MaskingPanel } from '@ui/components/MaskingPanel';
import { SchemaParamControls } from '@ui/components/SchemaParamControls';
import { useEditorStore } from '@ui/store/useEditorStore';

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

interface AccordionSectionProps {
  title: string;
  isOpen: boolean;
  isModified?: boolean;
  onToggle: () => void;
  onReset?: () => void;
  children: React.ReactNode;
}

const AccordionSection: React.FC<AccordionSectionProps> = ({
  title,
  isOpen,
  isModified,
  onToggle,
  onReset,
  children,
}) => (
  <div className="panel-section accordion-card">
    <div className="accordion-header" onClick={onToggle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
    {isOpen && <div className="accordion-body">{children}</div>}
  </div>
);

export const InspectorPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.document);
  const selectedLayerIds = useEditorStore((s) => s.selectedLayerIds);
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

  // Collapsible Develop sections (Tone & Curves open by default; Color & Detail 1 click away)
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    tone: true,
    curves: true,
    hsl: false,
    grading: false,
    details: true,
    grain: false,
  });

  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const activeTool = toolRegistry.get(activeToolId);
  const selectedLayer =
    selectedLayerIds.length > 0
      ? doc.layers.find((l) => l.id === selectedLayerIds[selectedLayerIds.length - 1])
      : undefined;

  // Determine whether Develop controls target Whole Piece or an active Local Adjustment Mask
  const activeAdjustmentMask =
    selectedLayer && activeMaskTarget.kind === 'adjustment-mask'
      ? (selectedLayer.adjustmentMasks ?? []).find((m) => m.id === activeMaskTarget.id)
      : undefined;

  const dev: ColorAdjustments = useMemo(() => {
    if (!selectedLayer) return createDefaultColorAdjustments();
    if (activeAdjustmentMask) return normalizeColorAdjustments(activeAdjustmentMask.develop);
    return normalizeColorAdjustments(selectedLayer.appearance.color);
  }, [selectedLayer, activeAdjustmentMask]);

  // Live histogram computed from cached fragment preview (or source thumbnail fallback)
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
    if (asset && asset.image.naturalWidth > 0) {
      const c = document.createElement('canvas');
      c.width = Math.min(200, asset.width);
      c.height = Math.min(200, asset.height);
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.drawImage(asset.image, 0, 0, c.width, c.height);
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

  const renderToneSlider = (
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
    step: number,
    formatVal?: (v: number) => string
  ) => {
    if (!selectedLayer) return null;
    const val = dev[field];
    return (
      <div className="control-row compact" key={field}>
        <div
          className="control-label-line"
          onDoubleClick={() =>
            updateActiveDevelop(
              selectedLayer.id,
              (prev) => ({ ...prev, [field]: 0 }),
              `Reset ${label}`
            )
          }
          title="Double-click label to reset to 0"
        >
          <span>{label}</span>
          <span className="control-val">
            {formatVal ? formatVal(val) : val > 0 ? `+${val}` : val}
          </span>
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={val}
          onChange={(e) =>
            updateActiveDevelop(
              selectedLayer.id,
              (prev) => ({ ...prev, [field]: Number(e.target.value) }),
              `Adjust ${label}`,
              `dev:${selectedLayer.id}:${field}`
            )
          }
        />
      </div>
    );
  };

  return (
    <div className="inspector-scroll">
      {/* Active Tool Quick Bar (shown for Cutting/Ripping tools; Brush options live cleanly inside Masks tab) */}
      {activeTool && activeTool.id !== 'mask-brush' && activeTool.paramsSchema.length > 0 && (
        <div className="panel-section">
          <div className="section-header" style={{ marginBottom: 6 }}>
            <span>Tool · {activeTool.name}</span>
          </div>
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
          {/* Compact 3-Mode Studio Segmented Tabs */}
          <div className="inspector-tabs">
            <button
              type="button"
              className={`inspector-tab ${inspectorTab === 'craft' ? 'active' : ''}`}
              onClick={() => setInspectorTab('craft')}
            >
              <Scissors size={13} />
              <span>Craft</span>
            </button>
            <button
              type="button"
              className={`inspector-tab ${inspectorTab === 'develop' ? 'active' : ''}`}
              onClick={() => setInspectorTab('develop')}
            >
              <Sliders size={13} />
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
              <Layers size={13} />
              <span>Masks{maskCount > 0 ? ` (${maskCount})` : ''}</span>
            </button>
          </div>

          {/* TAB 1: CRAFT & EDGE */}
          {inspectorTab === 'craft' && (
            <>
              <div className="panel-section">
                <div className="section-header">
                  <span>Craft Edge Style</span>
                  <button
                    className="btn btn-sm"
                    title="Generate a new random paper-tear variation"
                    onClick={() => rerollLayerEdgeSeed(selectedLayer.id)}
                  >
                    <Dices size={13} />
                    <span>Re-roll</span>
                  </button>
                </div>

                <div className="control-row" style={{ marginBottom: 10 }}>
                  <input
                    className="studio-input"
                    value={selectedLayer.name}
                    aria-label="Piece Name"
                    onChange={(e) => renameLayer(selectedLayer.id, e.target.value)}
                  />
                </div>

                <div className="edge-style-grid">
                  {edgeStyles.map((style) => (
                    <button
                      key={style.id}
                      className={`edge-chip ${
                        selectedLayer.edgeStyle.styleId === style.id ? 'active' : ''
                      }`}
                      title={style.description}
                      onClick={() => setLayerEdgeStyle(selectedLayer.id, style.id)}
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

              <div className="panel-section">
                <div className="section-header">
                  <span>Paper Depth & Blend</span>
                </div>

                <div className="control-row compact">
                  <div className="control-label-line">
                    <span>Blend Mode</span>
                  </div>
                  <select
                    value={selectedLayer.appearance.blendMode}
                    onChange={(e) =>
                      setLayerBlendMode(selectedLayer.id, e.target.value as BlendMode)
                    }
                  >
                    {BLEND_MODES.map((bm) => (
                      <option key={bm.value} value={bm.value}>
                        {bm.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="control-row compact">
                  <div className="control-label-line">
                    <span>Opacity</span>
                    <span className="control-val">
                      {Math.round(selectedLayer.appearance.opacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={1}
                    step={0.01}
                    value={selectedLayer.appearance.opacity}
                    onChange={(e) =>
                      setLayerOpacity(
                        selectedLayer.id,
                        Number(e.target.value),
                        `opacity:${selectedLayer.id}`
                      )
                    }
                  />
                </div>

                <div className="control-row compact">
                  <div className="control-label-line">
                    <span>Paper Surface Grain</span>
                    <span className="control-val">
                      {Math.round(selectedLayer.appearance.paperGrain * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.8}
                    step={0.02}
                    value={selectedLayer.appearance.paperGrain}
                    onChange={(e) =>
                      setLayerPaperGrain(
                        selectedLayer.id,
                        Number(e.target.value),
                        `grain:${selectedLayer.id}`
                      )
                    }
                  />
                </div>

                <div className="control-row compact">
                  <label className="inline-toggle">
                    <span className="control-label-line">Elevation Drop Shadow</span>
                    <input
                      type="checkbox"
                      checked={selectedLayer.appearance.shadow.enabled}
                      onChange={(e) =>
                        setLayerShadow(selectedLayer.id, { enabled: e.target.checked })
                      }
                    />
                  </label>
                </div>

                {selectedLayer.appearance.shadow.enabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div className="control-row compact">
                      <div className="control-label-line">
                        <span>Softness</span>
                        <span className="control-val">
                          {selectedLayer.appearance.shadow.blur}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={48}
                        step={1}
                        value={selectedLayer.appearance.shadow.blur}
                        onChange={(e) =>
                          setLayerShadow(
                            selectedLayer.id,
                            { blur: Number(e.target.value) },
                            `shBlur:${selectedLayer.id}`
                          )
                        }
                      />
                    </div>
                    <div className="control-row compact">
                      <div className="control-label-line">
                        <span>Paper Lift</span>
                        <span className="control-val">
                          {selectedLayer.appearance.shadow.offsetY}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={32}
                        step={1}
                        value={selectedLayer.appearance.shadow.offsetY}
                        onChange={(e) => {
                          const d = Number(e.target.value);
                          setLayerShadow(
                            selectedLayer.id,
                            { offsetY: d, offsetX: Math.round(d * 0.5) },
                            `shLift:${selectedLayer.id}`
                          );
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* TAB 2: FULL LIGHTROOM DEVELOP SUITE (Scoped to Global Piece OR Active Adjustment Mask!) */}
          {inspectorTab === 'develop' && (
            <>
              {/* Scope Banner */}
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
                      ? 'Edits apply only inside painted brush mask'
                      : 'Global color & detail across entire piece'}
                  </div>
                </div>
                {activeAdjustmentMask ? (
                  <div style={{ display: 'flex', gap: 4 }}>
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
                      onClick={() => setActiveMaskTarget({ kind: 'global' })}
                    >
                      Global
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => setInspectorTab('masks')}
                  >
                    + Mask
                  </button>
                )}
              </div>

              {/* A. Basic Tone & White Balance */}
              <AccordionSection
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
                <div className="control-row compact" style={{ marginBottom: 8 }}>
                  <div className="control-label-line">
                    <span>Creative Profile</span>
                  </div>
                  <select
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
                {renderToneSlider('temperature', 'Temp (Cool ↔ Warm)', -100, 100, 1)}
                {renderToneSlider('tint', 'Tint (Green ↔ Magenta)', -100, 100, 1)}

                <div className="sub-divider">Tone</div>
                {renderToneSlider('exposure', 'Exposure', -3, 3, 0.05, (v) =>
                  `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`
                )}
                {renderToneSlider('contrast', 'Contrast', -100, 100, 1)}
                {renderToneSlider('highlights', 'Highlights', -100, 100, 1)}
                {renderToneSlider('shadows', 'Shadows', -100, 100, 1)}
                {renderToneSlider('whites', 'Whites', -100, 100, 1)}
                {renderToneSlider('blacks', 'Blacks', -100, 100, 1)}

                <div className="sub-divider">Presence</div>
                {renderToneSlider('vibrance', 'Vibrance', -100, 100, 1)}
                {renderToneSlider('saturation', 'Saturation', -100, 100, 1)}
              </AccordionSection>

              {/* B. Tone Curves (Point + Parametric + Live Histogram) */}
              <AccordionSection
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
              </AccordionSection>

              {/* C. 8-Band HSL Color Mixer */}
              <AccordionSection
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
              </AccordionSection>

              {/* D. 3-Way Color Grading Wheels */}
              <AccordionSection
                title="Color Grading"
                isOpen={openSections.grading}
                isModified={isGradingModified}
                onToggle={() => toggleSection('grading')}
                onReset={() =>
                  updateActiveDevelop(
                    selectedLayer.id,
                    (prev) => ({ ...prev, grading: createDefaultColorGrading() }),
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
              </AccordionSection>

              {/* E. Texture, Details, Clarity & Dehaze */}
              <AccordionSection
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
                  <div className="control-row compact" key={key}>
                    <div
                      className="control-label-line"
                      onDoubleClick={() =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            details: { ...prev.details, [key]: 0 },
                          }),
                          `Reset ${label}`
                        )
                      }
                    >
                      <span>{label}</span>
                      <span className="control-val">
                        {dev.details[key] > 0 ? `+${dev.details[key]}` : dev.details[key]}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={1}
                      value={dev.details[key]}
                      onChange={(e) =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            details: {
                              ...prev.details,
                              [key]: Number(e.target.value),
                            },
                          }),
                          `Adjust ${label}`,
                          `det:${selectedLayer.id}:${key}`
                        )
                      }
                    />
                  </div>
                ))}
              </AccordionSection>

              {/* F. Silver-Halide Film Grain */}
              <AccordionSection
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
                    ['amount', 'Amount', 0, 100],
                    ['size', 'Grain Size', 10, 100],
                    ['roughness', 'Roughness', 0, 100],
                  ] as const
                ).map(([key, label, min, max]) => (
                  <div className="control-row compact" key={key}>
                    <div className="control-label-line">
                      <span>{label}</span>
                      <span className="control-val">{dev.details.grain[key]}</span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={1}
                      value={dev.details.grain[key]}
                      onChange={(e) =>
                        updateActiveDevelop(
                          selectedLayer.id,
                          (prev) => ({
                            ...prev,
                            details: {
                              ...prev.details,
                              grain: {
                                ...prev.details.grain,
                                [key]: Number(e.target.value),
                              },
                            },
                          }),
                          `Adjust Grain ${label}`,
                          `grain:${selectedLayer.id}:${key}`
                        )
                      }
                    />
                  </div>
                ))}
              </AccordionSection>
            </>
          )}

          {/* TAB 3: PHOTOSHOP / LIGHTROOM MASKING & BRUSH */}
          {inspectorTab === 'masks' && <MaskingPanel layer={selectedLayer} />}
        </>
      ) : (
        /* Canvas Artboard & Background Settings (shown when no piece is selected) */
        <div className="panel-section">
          <div className="section-header">
            <span>Canvas & Backdrop</span>
          </div>

          <div className="control-row">
            <div className="control-label-line">
              <span>Aspect & Size Preset</span>
              <span className="control-val">
                {doc.canvas.width}×{doc.canvas.height}
              </span>
            </div>
            <select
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

          <div className="control-row">
            <div className="control-label-line">
              <span>Surface Material</span>
            </div>
            <select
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

          <SchemaParamControls
            schema={activeBgPlugin.paramsSchema}
            values={doc.canvas.background.params}
            coalescePrefix="canvasBg"
            onChange={(key, val, cKey) =>
              setCanvasBackgroundParam(key, val, cKey)
            }
          />
        </div>
      )}
    </div>
  );
};
