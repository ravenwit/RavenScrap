import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Blend,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Contrast,
  Copy,
  Eye,
  EyeOff,
  Lasso,
  Layers,
  Maximize2,
  Move,
  Paintbrush,
  Plus,
  Scissors,
  Shapes,
  Sliders,
  Stamp,
  Trash2,
  WandSparkles,
} from 'lucide-react';
import {
  isLayerEffectivelyLocked,
  isLayerEffectivelyVisible,
} from '@core/document/groups';
import type { FragmentLayer, Point2D } from '@core/document/types';
import { getFragmentCanvasBounds, polygonArea } from '@core/geometry/polygon';
import { isNeutralDevelopSettings } from '@core/imaging/developKernel';
import { toolRegistry } from '@core/registries/registry';
import {
  getLayerCutoutThumbnail,
  type MaskBooleanMode,
} from '@engine/mask/maskShapeEngine';
import { SchemaParamControls } from './SchemaParamControls';
import { StudioSlider } from './StudioSlider';
import { isMaskingToolId, useEditorStore } from '@ui/store/useEditorStore';

interface MaskingPanelProps {
  layer: FragmentLayer;
}

type QuickGradientPreset = 'top' | 'bottom' | 'left' | 'right' | 'radial';

function boundsOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number }
): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

const BOOLEAN_MODE_DESCRIPTIONS: Record<MaskBooleanMode, string> = {
  replace:
    'Replace: Sets the mask to ONLY this shape (keeps inside, hides/clears everything outside).',
  add: '+ Add: Unions this shape onto your existing mask without erasing previous strokes.',
  subtract: '− Punch: Cuts a hole of this exact shape out of the current mask.',
  intersect:
    '∩ Clip: Keeps ONLY where your existing mask and this shape overlap.',
};

export const MaskingPanel: React.FC<MaskingPanelProps> = ({ layer }) => {
  const doc = useEditorStore((s) => s.document);
  const docAssets = doc.assets;
  const docLayers = doc.layers;
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const developClipboard = useEditorStore((s) => s.developClipboard);
  const assets = useEditorStore((s) => s.assets);
  const masks = useEditorStore((s) => s.masks);
  const activeMaskTarget = useEditorStore((s) => s.activeMaskTarget);
  const preferredNewMaskKind = useEditorStore((s) => s.preferredNewMaskKind);
  const showMaskOverlay = useEditorStore((s) => s.showMaskOverlay);
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const lastMaskToolId = useEditorStore((s) => s.lastToolByGroup.mask);
  const toolParamsById = useEditorStore((s) => s.toolParamsById);
  const activeGradientSession = useEditorStore((s) => s.activeGradientSession);
  const activeCutoutStampSession = useEditorStore(
    (s) => s.activeCutoutStampSession
  );
  useEditorStore((s) => s.brushRenderTick);

  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const activateToolGroup = useEditorStore((s) => s.activateToolGroup);
  const setToolParam = useEditorStore((s) => s.setToolParam);
  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setActiveMaskTarget = useEditorStore((s) => s.setActiveMaskTarget);
  const setPreferredNewMaskKind = useEditorStore(
    (s) => s.setPreferredNewMaskKind
  );
  const toggleMaskOverlay = useEditorStore((s) => s.toggleMaskOverlay);
  const toggleLayerVisibility = useEditorStore((s) => s.toggleLayerVisibility);
  const copyDevelopSettings = useEditorStore((s) => s.copyDevelopSettings);
  const pasteDevelopSettings = useEditorStore((s) => s.pasteDevelopSettings);

  const ensureLayerTransparencyMask = useEditorStore((s) => s.ensureLayerTransparencyMask);
  const removeLayerTransparencyMask = useEditorStore((s) => s.removeLayerTransparencyMask);
  const updateLayerTransparencyMaskProps = useEditorStore(
    (s) => s.updateLayerTransparencyMaskProps
  );

  const addAdjustmentMask = useEditorStore((s) => s.addAdjustmentMask);
  const removeAdjustmentMask = useEditorStore((s) => s.removeAdjustmentMask);
  const updateAdjustmentMaskProps = useEditorStore((s) => s.updateAdjustmentMaskProps);
  const fillOrClearMask = useEditorStore((s) => s.fillOrClearMask);

  const clearActiveGradientSession = useEditorStore((s) => s.clearActiveGradientSession);
  const beginOrResumeGradientSession = useEditorStore(
    (s) => s.beginOrResumeGradientSession
  );
  const updateLiveGradientDrag = useEditorStore((s) => s.updateLiveGradientDrag);
  const commitGradientDrag = useEditorStore((s) => s.commitGradientDrag);

  const applyLayerSilhouetteToMask = useEditorStore((s) => s.applyLayerSilhouetteToMask);
  const clearActiveCutoutStampSession = useEditorStore(
    (s) => s.clearActiveCutoutStampSession
  );
  const updateActiveCutoutStampOptions = useEditorStore(
    (s) => s.updateActiveCutoutStampOptions
  );

  // Cutout / Layer Silhouette refinement defaults (also live-synced when activeCutoutStampSession is active)
  const [showStampRefine, setShowStampRefine] = useState(false);
  const [stampOffsetPx, setStampOffsetPx] = useState(0);
  const [stampFeatherPx, setStampFeatherPx] = useState(0);
  const [stampIncludeEdge, setStampIncludeEdge] = useState(false);

  const syncedMaskToolId = isMaskingToolId(activeToolId)
    ? activeToolId
    : lastMaskToolId;

  const activeMaskToolTab =
    syncedMaskToolId === 'mask-gradient'
      ? 'mask-gradient'
      : syncedMaskToolId === 'mask-object'
        ? 'mask-object'
        : 'mask-brush';

  const brushTool = toolRegistry.get('mask-brush');
  const gradientTool = toolRegistry.get('mask-gradient');
  const objectTool = toolRegistry.get('mask-object');

  const brushParams = toolParamsById['mask-brush'] ?? {};
  const gradParams = toolParamsById['mask-gradient'] ?? {};
  const objParams = toolParamsById['mask-object'] ?? {};

  const gradReversed = Boolean(gradParams.reversed ?? false);

  const objMethod = String(objParams.objectMethod ?? 'cutout') as
    | 'cutout'
    | 'wand'
    | 'lasso'
    | 'shape';
  const objBool = String(objParams.booleanMode ?? 'replace') as MaskBooleanMode;

  const adjMasks = layer.adjustmentMasks ?? [];
  const layerMaskRuntime = layer.layerMask ? masks.get(layer.layerMask.maskId) : undefined;

  const effectiveTargetKind: 'layer-mask' | 'adjustment-mask' =
    activeMaskTarget.kind === 'layer-mask'
      ? 'layer-mask'
      : activeMaskTarget.kind === 'adjustment-mask'
        ? 'adjustment-mask'
        : preferredNewMaskKind;

  const activeStampForThisLayer =
    activeCutoutStampSession && activeCutoutStampSession.targetLayerId === layer.id
      ? activeCutoutStampSession
      : null;

  const activeStampSourceLayer = activeStampForThisLayer
    ? docLayers.find((l) => l.id === activeStampForThisLayer.sourceLayerId)
    : undefined;

  const effectiveOffsetPx = activeStampForThisLayer
    ? activeStampForThisLayer.offsetCanvasPx
    : stampOffsetPx;
  const effectiveFeatherPx = activeStampForThisLayer
    ? activeStampForThisLayer.featherCanvasPx
    : stampFeatherPx;
  const effectiveIncludeEdge = activeStampForThisLayer
    ? activeStampForThisLayer.includeCraftEdge
    : stampIncludeEdge;

  const activateDefaultMaskToolIfNeeded = () => {
    if (!isMaskingToolId(activeToolId)) {
      activateToolGroup('mask');
    }
  };

  // Order all project cutouts & layers smartly:
  // Cut-out scraps/objects first (overlapping cutouts -> other cutouts -> overlapping photos -> self -> other photos)
  const sortedStampCandidates = useMemo(() => {
    const targetBox = getFragmentCanvasBounds(layer.mask, layer.transform);
    return docLayers
      .slice()
      .reverse()
      .map((candidate) => {
        const isSelf = candidate.id === layer.id;
        const overlaps =
          !isSelf &&
          boundsOverlap(
            targetBox,
            getFragmentCanvasBounds(candidate.mask, candidate.transform)
          );
        const assetMeta = docAssets[candidate.assetId];
        const runtimeAsset = assets.get(candidate.assetId);
        const fullArea = Math.max(
          1,
          (runtimeAsset?.width ?? assetMeta?.width ?? 1000) *
            (runtimeAsset?.height ?? assetMeta?.height ?? 1000)
        );
        const maskArea = Math.abs(polygonArea(candidate.mask));
        const isCutout =
          candidate.mask.outer.length !== 4 ||
          candidate.mask.holes.length > 0 ||
          maskArea < fullArea * 0.94 ||
          Boolean(candidate.layerMask);

        return { candidate, isSelf, overlaps, isCutout };
      })
      .sort((a, b) => {
        const score = (x: typeof a) =>
          (x.isSelf ? 0 : x.isCutout ? 4 : 1) + (x.overlaps ? 2 : 0);
        return score(b) - score(a);
      });
  }, [docLayers, docAssets, assets, layer]);

  const cutoutCount = useMemo(
    () => sortedStampCandidates.filter((c) => c.isCutout).length,
    [sortedStampCandidates]
  );

  const castQuickGradientPreset = (preset: QuickGradientPreset) => {
    if (
      isLayerEffectivelyLocked(doc, layer) ||
      !isLayerEffectivelyVisible(doc, layer, workspaceMode)
    ) {
      return;
    }
    const b = getFragmentCanvasBounds(layer.mask, layer.transform);
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    const w = Math.max(20, b.width);
    const h = Math.max(20, b.height);

    let startPt: Point2D = [cx, b.minY];
    let endPt: Point2D = [cx, b.minY + h * 0.68];

    if (preset === 'bottom') {
      startPt = [cx, b.maxY];
      endPt = [cx, b.maxY - h * 0.68];
    } else if (preset === 'left') {
      startPt = [b.minX, cy];
      endPt = [b.minX + w * 0.68, cy];
    } else if (preset === 'right') {
      startPt = [b.maxX, cy];
      endPt = [b.maxX - w * 0.68, cy];
    } else if (preset === 'radial') {
      startPt = [cx, cy];
      endPt = [cx + Math.min(w, h) * 0.46, cy];
    }

    clearActiveGradientSession();
    setActiveTool('mask-gradient');
    setToolParam(
      'mask-gradient',
      'gradientKind',
      preset === 'radial' ? 'radial' : 'linear'
    );

    const session = beginOrResumeGradientSession(layer.id, startPt, 0);
    if (!session) return;
    updateLiveGradientDrag({
      startCanvas: startPt,
      endCanvas: endPt,
      activeHandle: null,
    });
    void commitGradientDrag(session.stepBeforeCanvas, session.stepBeforeSession);
  };

  const renderCutoutObjectsSection = (showOwnBooleanBar: boolean) => (
    <>
      {showOwnBooleanBar && (
        <>
          <div className="seg-pill-bar cols-4" style={{ marginBottom: 6 }}>
            {(
              [
                { id: 'replace', label: 'Replace', tip: BOOLEAN_MODE_DESCRIPTIONS.replace },
                { id: 'add', label: '+ Add', tip: BOOLEAN_MODE_DESCRIPTIONS.add },
                { id: 'subtract', label: '− Punch', tip: BOOLEAN_MODE_DESCRIPTIONS.subtract },
                { id: 'intersect', label: '∩ Clip', tip: BOOLEAN_MODE_DESCRIPTIONS.intersect },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                title={m.tip}
                className={`seg-pill ${objBool === m.id ? 'active' : ''}`}
                onClick={() => setToolParam('mask-object', 'booleanMode', m.id)}
              >
                <span>{m.label}</span>
              </button>
            ))}
          </div>
          <div className="bool-mode-explain">
            {BOOLEAN_MODE_DESCRIPTIONS[objBool]}
          </div>
        </>
      )}

      {/* Live Cyan Stamp Placement Controls whenever a cutout was just stamped */}
      {activeStampForThisLayer && (
        <div className="active-stamp-banner">
          <div className="active-stamp-header">
            <span>
              Live Stamp: &ldquo;
              {activeStampSourceLayer?.id === layer.id
                ? 'Own Shape'
                : activeStampSourceLayer?.name ?? 'Cutout'}
              &rdquo;
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              title="Finish positioning cutout mask (Enter)"
              onClick={clearActiveCutoutStampSession}
            >
              <Check size={11} />
              <span>Done</span>
            </button>
          </div>
          <div
            style={{
              fontSize: 10.5,
              color: 'var(--text-secondary)',
              marginBottom: 6,
            }}
          >
            Drag the cyan outline or corner handles on the canvas to move, resize, or rotate this mask shape live.
          </div>
          <div className="active-stamp-actions">
            <button
              type="button"
              className="mini-chip"
              title="Center and scale cutout shape to fit this photo"
              onClick={() =>
                updateActiveCutoutStampOptions(
                  { placementPreset: 'fit' },
                  `stamp-fit:${activeStampForThisLayer.sessionId}`
                )
              }
            >
              <Maximize2 size={10} style={{ marginRight: 3 }} />
              Center &amp; Fit
            </button>
            <button
              type="button"
              className="mini-chip"
              title="Align mask to where the source cutout currently sits on the canvas"
              onClick={() =>
                updateActiveCutoutStampOptions(
                  { placementPreset: 'canvas' },
                  `stamp-pos:${activeStampForThisLayer.sessionId}`
                )
              }
            >
              <Move size={10} style={{ marginRight: 3 }} />
              At Cutout Pos
            </button>
            {activeStampSourceLayer && activeStampSourceLayer.id !== layer.id && (
              <button
                type="button"
                className="mini-chip"
                title="Hide or show the source cutout layer so it doesn't cover the masked photo underneath"
                onClick={() => toggleLayerVisibility(activeStampSourceLayer.id)}
              >
                {activeStampSourceLayer.visible ? (
                  <>
                    <EyeOff size={10} style={{ marginRight: 3 }} />
                    Hide Source Cutout
                  </>
                ) : (
                  <>
                    <Eye size={10} style={{ marginRight: 3 }} />
                    Show Source Cutout
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 6,
        }}
      >
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Project Cutouts &amp; Pieces ({docLayers.length}
          {cutoutCount > 0 ? ` · ${cutoutCount} cutout${cutoutCount > 1 ? 's' : ''}` : ''})
        </span>
        <button
          type="button"
          className="mini-text-btn"
          style={{
            textDecoration: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
          }}
          onClick={() => setShowStampRefine((o) => !o)}
        >
          {showStampRefine ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>Offset &amp; Edge</span>
        </button>
      </div>

      {showStampRefine && (
        <div className="stamp-refine-box">
          <StudioSlider
            label="Expand / Contract"
            value={effectiveOffsetPx}
            min={-25}
            max={25}
            step={1}
            defaultValue={0}
            unit="px"
            formatValue={(v) => `${v > 0 ? '+' : ''}${v} px`}
            onChange={(v) => {
              setStampOffsetPx(v);
              if (activeStampForThisLayer) {
                updateActiveCutoutStampOptions(
                  { offsetCanvasPx: v },
                  `stamp-off:${activeStampForThisLayer.sessionId}`
                );
              }
            }}
            onReset={() => {
              setStampOffsetPx(0);
              if (activeStampForThisLayer) {
                updateActiveCutoutStampOptions(
                  { offsetCanvasPx: 0 },
                  `stamp-off:${activeStampForThisLayer.sessionId}`
                );
              }
            }}
          />
          <StudioSlider
            label="Silhouette Feather"
            value={effectiveFeatherPx}
            min={0}
            max={25}
            step={1}
            defaultValue={0}
            unit="px"
            onChange={(v) => {
              setStampFeatherPx(v);
              if (activeStampForThisLayer) {
                updateActiveCutoutStampOptions(
                  { featherCanvasPx: v },
                  `stamp-feat:${activeStampForThisLayer.sessionId}`
                );
              }
            }}
            onReset={() => {
              setStampFeatherPx(0);
              if (activeStampForThisLayer) {
                updateActiveCutoutStampOptions(
                  { featherCanvasPx: 0 },
                  `stamp-feat:${activeStampForThisLayer.sessionId}`
                );
              }
            }}
          />
          <div className="figma-field-row" style={{ marginTop: 4 }}>
            <span className="figma-field-label">Include Torn / Craft Edge</span>
            <button
              type="button"
              role="switch"
              aria-checked={effectiveIncludeEdge}
              className={`figma-switch ${effectiveIncludeEdge ? 'on' : ''}`}
              onClick={() => {
                const next = !effectiveIncludeEdge;
                setStampIncludeEdge(next);
                if (activeStampForThisLayer) {
                  updateActiveCutoutStampOptions({ includeCraftEdge: next });
                }
              }}
            >
              <span className="figma-switch-thumb" />
            </button>
          </div>
        </div>
      )}

      <div className="stamp-layer-list">
        {sortedStampCandidates.map(({ candidate, isSelf, overlaps, isCutout }) => {
          const cAsset = assets.get(candidate.assetId);
          const cutoutThumb = cAsset
            ? getLayerCutoutThumbnail(candidate, cAsset, masks)
            : '';
          const isCurrentlyStamped =
            activeStampForThisLayer?.sourceLayerId === candidate.id;

          return (
            <button
              key={candidate.id}
              type="button"
              className={`stamp-layer-row ${isCurrentlyStamped ? 'active-stamp' : ''}`}
              title={`Stamp "${candidate.name}" cutout shape onto "${layer.name}" (${objBool})`}
              onClick={() =>
                applyLayerSilhouetteToMask({
                  targetLayerId: layer.id,
                  sourceLayerId: candidate.id,
                  mode: objBool,
                  includeCraftEdge: stampIncludeEdge,
                  offsetCanvasPx: stampOffsetPx,
                  featherCanvasPx: stampFeatherPx,
                })
              }
            >
              {cutoutThumb ? (
                <img
                  src={cutoutThumb}
                  alt={candidate.name}
                  className="stamp-layer-thumb"
                  draggable={false}
                />
              ) : (
                <div className="stamp-layer-thumb" />
              )}
              <div className="stamp-layer-info">
                <div className="stamp-layer-title-line">
                  <span className="stamp-layer-name">
                    {isSelf ? `${candidate.name} (This Piece)` : candidate.name}
                  </span>
                </div>
                <div className="stamp-layer-subline">
                  {isCutout && <span className="stamp-badge cutout">Cutout</span>}
                  {overlaps && <span className="stamp-badge overlap">Overlaps</span>}
                  {!candidate.visible && (
                    <span className="stamp-badge hidden-layer">Hidden</span>
                  )}
                  {isSelf && <span className="stamp-badge self">Self</span>}
                </div>
              </div>
              <span className="stamp-action-tag">
                {isCurrentlyStamped ? 'Active' : 'Use Shape'}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );

  return (
    <div className="inspector-block-list">
      {/* 1. Target Mask Effect + Compact Synced Sub-Tool Refinement */}
      <div className="figma-section tool-section-mask">
        <div className="figma-section-title-row">
          <span>Target Mask Effect</span>
          <button
            type="button"
            className={`btn btn-sm ${showMaskOverlay ? 'btn-ruby-active' : ''}`}
            title="Show/Hide Ruby Red Mask Overlay (Shortcut: O)"
            onClick={toggleMaskOverlay}
          >
            <Eye size={12} />
            <span>Ruby (O)</span>
          </button>
        </div>

        {/* Explicit Mask Effect Target Switcher so Cutouts/Wand cut the photo immediately by default */}
        <div className="seg-pill-bar" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={`seg-pill ${
              effectiveTargetKind === 'layer-mask' ? 'active' : ''
            }`}
            title="Cut, trim, or fade photo visibility non-destructively"
            onClick={() => {
              setPreferredNewMaskKind('layer-mask');
              if (layer.layerMask) {
                setActiveMaskTarget({ kind: 'layer-mask' });
              } else if (activeMaskTarget.kind !== 'global') {
                setActiveMaskTarget({ kind: 'global' });
              }
            }}
          >
            <Scissors size={11} />
            <span>Cut / Hide Photo</span>
          </button>
          <button
            type="button"
            className={`seg-pill ${
              effectiveTargetKind === 'adjustment-mask' ? 'active' : ''
            }`}
            title="Mask selective Exposure, Color, Curves & Grading"
            onClick={() => {
              setPreferredNewMaskKind('adjustment-mask');
              if (adjMasks.length > 0) {
                setActiveMaskTarget({
                  kind: 'adjustment-mask',
                  id: adjMasks[adjMasks.length - 1].id,
                });
              } else if (activeMaskTarget.kind !== 'global') {
                setActiveMaskTarget({ kind: 'global' });
              }
            }}
          >
            <Sliders size={11} />
            <span>Color / Tone</span>
          </button>
        </div>

        {/* Compact synced Mask sub-tool bar (mirrors floating HUD; activates Mask tool if on Select/Pan) */}
        <div className="seg-pill-bar cols-3 mask-subtool-tabs" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={`seg-pill ${
              activeMaskToolTab === 'mask-brush' ? 'active' : ''
            }`}
            title="Mask Brush (B)"
            onClick={() => setActiveTool('mask-brush')}
          >
            <Paintbrush size={12} />
            <span>Brush</span>
          </button>
          <button
            type="button"
            className={`seg-pill ${
              activeMaskToolTab === 'mask-gradient' ? 'active' : ''
            }`}
            title="Photoshop-Style Live Mask Gradient (G)"
            onClick={() => setActiveTool('mask-gradient')}
          >
            <Blend size={12} />
            <span>Gradient</span>
          </button>
          <button
            type="button"
            className={`seg-pill ${
              activeMaskToolTab === 'mask-object' ? 'active' : ''
            }`}
            title="Mask From Cutout Objects, Magic Wand, Lasso & Shapes (W)"
            onClick={() => setActiveTool('mask-object')}
          >
            <WandSparkles size={12} />
            <span>Object</span>
          </button>
        </div>

        {/* Sub-Tool A: Brush Precision Sliders (Paint/Erase & Quick Tips live on bottom HUD) */}
        {activeMaskToolTab === 'mask-brush' && brushTool && (
          <SchemaParamControls
            schema={brushTool.paramsSchema}
            values={brushParams}
            coalescePrefix="tool:mask-brush"
            onChange={(k, v) => setToolParam('mask-brush', k, v)}
          />
        )}

        {/* Sub-Tool B: Gradient Quick Cast & Falloff Refinement */}
        {activeMaskToolTab === 'mask-gradient' && (
          <>
            <div className="quick-preset-strip">
              <span className="quick-preset-label">Quick Cast:</span>
              <div className="quick-preset-chips">
                {(
                  [
                    { id: 'top', label: 'Top' },
                    { id: 'bottom', label: 'Bottom' },
                    { id: 'left', label: 'Left' },
                    { id: 'right', label: 'Right' },
                    { id: 'radial', label: 'Center' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="mini-chip chip-mask"
                    title={`Cast adjustable ${p.label} gradient across piece`}
                    onClick={() => castQuickGradientPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {gradientTool && (
              <SchemaParamControls
                schema={gradientTool.paramsSchema.filter(
                  (f) => f.key !== 'reversed'
                )}
                values={gradParams}
                coalescePrefix="tool:mask-gradient"
                onChange={(k, v) => setToolParam('mask-gradient', k, v)}
              />
            )}

            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              <button
                type="button"
                className={`btn btn-sm ${gradReversed ? 'btn-mask-active' : ''}`}
                style={{ flex: 1 }}
                title="Flip gradient start & end values (Shortcut: X)"
                onClick={() =>
                  setToolParam('mask-gradient', 'reversed', !gradReversed)
                }
              >
                <ArrowLeftRight size={12} />
                <span>{gradReversed ? 'Reversed' : 'Reverse (X)'}</span>
              </button>

              {activeGradientSession && (
                <button
                  type="button"
                  className="btn btn-sm btn-mask-primary"
                  title="Bake live handles so you can drag another gradient or paint over it (Enter)"
                  onClick={clearActiveGradientSession}
                >
                  <Check size={12} />
                  <span>Done</span>
                </button>
              )}
            </div>
          </>
        )}

        {/* Sub-Tool C: Object Selection & Cutout Silhouette Refinement */}
        {activeMaskToolTab === 'mask-object' && (
          <>
            <div className="seg-pill-bar cols-4" style={{ marginBottom: 6 }}>
              <button
                type="button"
                className={`seg-pill ${objMethod === 'cutout' ? 'active' : ''}`}
                title="Use any cut-out object or piece in the project as a mask"
                onClick={() => {
                  setActiveTool('mask-object');
                  setToolParam('mask-object', 'objectMethod', 'cutout');
                }}
              >
                <Stamp size={11} />
                <span>Cutouts</span>
              </button>
              <button
                type="button"
                className={`seg-pill ${objMethod === 'wand' ? 'active' : ''}`}
                title="Click or drag on any colored object in the photo"
                onClick={() => {
                  setActiveTool('mask-object');
                  setToolParam('mask-object', 'objectMethod', 'wand');
                }}
              >
                <WandSparkles size={11} />
                <span>Wand</span>
              </button>
              <button
                type="button"
                className={`seg-pill ${objMethod === 'lasso' ? 'active' : ''}`}
                onClick={() => {
                  setActiveTool('mask-object');
                  setToolParam('mask-object', 'objectMethod', 'lasso');
                }}
              >
                <Lasso size={11} />
                <span>Lasso</span>
              </button>
              <button
                type="button"
                className={`seg-pill ${objMethod === 'shape' ? 'active' : ''}`}
                onClick={() => {
                  setActiveTool('mask-object');
                  setToolParam('mask-object', 'objectMethod', 'shape');
                }}
              >
                <Shapes size={11} />
                <span>Shape</span>
              </button>
            </div>

            {objMethod === 'cutout' ? (
              renderCutoutObjectsSection(true)
            ) : (
              <>
                {objectTool && (
                  <SchemaParamControls
                    schema={objectTool.paramsSchema.filter((f) => {
                      if (f.key === 'objectMethod') return false;
                      if (
                        objMethod !== 'wand' &&
                        (f.key === 'tolerance' ||
                          f.key === 'edgeAwareness' ||
                          f.key === 'contiguous')
                      ) {
                        return false;
                      }
                      if (objMethod !== 'shape' && f.key === 'shapeKind') {
                        return false;
                      }
                      return true;
                    })}
                    values={objParams}
                    coalescePrefix="tool:mask-object"
                    onChange={(k, v) => setToolParam('mask-object', k, v)}
                  />
                )}

                <p className="figma-helper-text" style={{ marginTop: 8, marginBottom: 0 }}>
                  {objMethod === 'wand'
                    ? 'Click any object—or click and drag left/right to scrub tolerance live. Hold Alt to punch out.'
                    : objMethod === 'lasso'
                      ? 'Trace around any object contour to stamp its shape onto the mask.'
                      : 'Drag a craft or geometric shape directly onto the active mask.'}
                </p>
              </>
            )}
          </>
        )}
      </div>

      {/* 2. Photoshop Layer Blend / Transparency Mask */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Layer Cut / Blend Mask</span>
        </div>

        {!layer.layerMask ? (
          <div>
            <p className="figma-helper-text">
              Non-destructively fade edges with Gradients, punch out Cutout silhouettes, or blend with Chalk & Watercolor brushes.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: '100%' }}
              onClick={() => ensureLayerTransparencyMask(layer.id)}
            >
              <Layers size={13} />
              <span>Add Layer Blend Mask</span>
            </button>
          </div>
        ) : (
          <div>
            <div
              className={`mask-card ${activeMaskTarget.kind === 'layer-mask' ? 'selected' : ''}`}
              onClick={() => {
                setActiveMaskTarget({ kind: 'layer-mask' });
                activateDefaultMaskToolIfNeeded();
              }}
            >
              {layerMaskRuntime?.thumbUrl ? (
                <img
                  src={layerMaskRuntime.thumbUrl}
                  alt="Layer Mask"
                  className="mask-thumb"
                />
              ) : (
                <div className="mask-thumb" />
              )}

              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>Transparency Mask</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  White = visible · Black = hidden
                </div>
              </div>

              <button
                type="button"
                className="icon-toggle"
                title="Invert Layer Mask"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerTransparencyMaskProps(layer.id, {
                    inverted: !layer.layerMask!.inverted,
                  });
                }}
              >
                <Contrast size={13} />
              </button>
              <button
                type="button"
                className="icon-toggle"
                title={layer.layerMask.enabled ? 'Disable Mask' : 'Enable Mask'}
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerTransparencyMaskProps(layer.id, {
                    enabled: !layer.layerMask!.enabled,
                  });
                }}
              >
                {layer.layerMask.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button
                type="button"
                className="icon-toggle"
                title="Delete Layer Mask"
                onClick={(e) => {
                  e.stopPropagation();
                  removeLayerTransparencyMask(layer.id);
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>

            {activeMaskTarget.kind === 'layer-mask' && (
              <div style={{ marginTop: 10 }}>
                <StudioSlider
                  label="Mask Feather"
                  value={layer.layerMask.feather}
                  min={0}
                  max={25}
                  step={1}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) =>
                    updateLayerTransparencyMaskProps(
                      layer.id,
                      { feather: v },
                      `lmFeather:${layer.id}`
                    )
                  }
                />
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => fillOrClearMask(layer.layerMask!.maskId, true)}
                  >
                    Reveal All
                  </button>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => fillOrClearMask(layer.layerMask!.maskId, false)}
                  >
                    Hide All
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. Stackable Local Adjustment Masks */}
      <div className="figma-section">
        <div className="figma-section-title-row">
          <span>Local Adjustment Masks ({adjMasks.length})</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => addAdjustmentMask(layer.id)}
          >
            <Plus size={13} />
            <span>New Mask</span>
          </button>
        </div>

        {adjMasks.length === 0 ? (
          <p className="figma-helper-text" style={{ marginBottom: 0 }}>
            Create named masks using Brush (B), Gradient (G), Object Wand (W), or Cutout Shapes to apply selective Curves, Tone, HSL, or Grading.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {adjMasks.map((am) => {
              const mr = masks.get(am.maskId);
              const isSelected =
                activeMaskTarget.kind === 'adjustment-mask' &&
                activeMaskTarget.id === am.id;
              const hasEdits = !isNeutralDevelopSettings(am.develop);

              return (
                <div
                  key={am.id}
                  className={`mask-card-wrap ${isSelected ? 'selected' : ''}`}
                >
                  <div
                    className="mask-card"
                    onClick={() => {
                      setActiveMaskTarget({ kind: 'adjustment-mask', id: am.id });
                      activateDefaultMaskToolIfNeeded();
                    }}
                  >
                    {mr?.thumbUrl ? (
                      <img src={mr.thumbUrl} alt={am.name} className="mask-thumb" />
                    ) : (
                      <div className="mask-thumb" />
                    )}

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <input
                          className="mask-inline-name"
                          value={am.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            updateAdjustmentMaskProps(layer.id, am.id, {
                              name: e.target.value,
                            })
                          }
                        />
                        {hasEdits && <span className="mod-dot" />}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        {hasEdits ? 'Edited' : 'Select or paint region'} · {Math.round(am.opacity * 100)}%
                      </div>
                    </div>

                    <button
                      type="button"
                      className="icon-toggle"
                      aria-label={`Copy Develop settings from ${am.name}`}
                      title={`Copy Develop settings from "${am.name}"`}
                      onClick={(e) => {
                        e.stopPropagation();
                        copyDevelopSettings({
                          layerId: layer.id,
                          adjustmentMaskId: am.id,
                        });
                      }}
                    >
                      <Copy size={12} />
                    </button>
                    <button
                      type="button"
                      className={`icon-toggle ${developClipboard ? 'paste-ready-icon' : ''}`}
                      disabled={!developClipboard}
                      aria-label={`Paste Develop settings to ${am.name}`}
                      title={
                        developClipboard
                          ? `Paste Develop from "${developClipboard.sourceLabel}" onto "${am.name}"`
                          : 'Copy Develop settings from any layer or mask first'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        pasteDevelopSettings({
                          layerId: layer.id,
                          adjustmentMaskId: am.id,
                        });
                      }}
                    >
                      <ClipboardPaste size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title="Invert Mask"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateAdjustmentMaskProps(layer.id, am.id, {
                          inverted: !am.inverted,
                        });
                      }}
                    >
                      <Contrast size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title={am.enabled ? 'Hide Mask Effect' : 'Show Mask Effect'}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateAdjustmentMaskProps(layer.id, am.id, {
                          enabled: !am.enabled,
                        });
                      }}
                    >
                      {am.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      className="icon-toggle"
                      title="Delete Adjustment Mask"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeAdjustmentMask(layer.id, am.id);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {isSelected && (
                    <div className="mask-card-expanded">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ width: '100%', marginBottom: 6 }}
                        onClick={() => setInspectorTab('develop')}
                      >
                        <Sliders size={13} />
                        <span>Adjust Tone, Curves & Color →</span>
                      </button>

                      <div className="develop-copy-paste-bar" style={{ marginBottom: 10 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          title={`Copy Develop settings from "${am.name}"`}
                          onClick={() =>
                            copyDevelopSettings({
                              layerId: layer.id,
                              adjustmentMaskId: am.id,
                            })
                          }
                        >
                          <Copy size={12} />
                          <span>Copy Dev</span>
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${developClipboard ? 'btn-paste-ready' : ''}`}
                          disabled={!developClipboard}
                          title={
                            developClipboard
                              ? `Paste Develop from "${developClipboard.sourceLabel}" onto "${am.name}"`
                              : 'Copy Develop settings from any layer or mask first'
                          }
                          onClick={() =>
                            pasteDevelopSettings({
                              layerId: layer.id,
                              adjustmentMaskId: am.id,
                            })
                          }
                        >
                          <ClipboardPaste size={12} />
                          <span>Paste Dev</span>
                        </button>
                      </div>

                      <StudioSlider
                        label="Mask Strength"
                        value={Math.round(am.opacity * 100)}
                        min={0}
                        max={100}
                        defaultValue={100}
                        unit="%"
                        onChange={(v) =>
                          updateAdjustmentMaskProps(
                            layer.id,
                            am.id,
                            { opacity: v / 100 },
                            `amOp:${am.id}`
                          )
                        }
                      />

                      <StudioSlider
                        label="Mask Feather"
                        value={am.feather}
                        min={0}
                        max={25}
                        defaultValue={0}
                        unit="px"
                        onChange={(v) =>
                          updateAdjustmentMaskProps(
                            layer.id,
                            am.id,
                            { feather: v },
                            `amFeat:${am.id}`
                          )
                        }
                      />

                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        <button
                          type="button"
                          className="mini-chip"
                          onClick={() => fillOrClearMask(am.maskId, false)}
                        >
                          Clear Mask
                        </button>
                        <button
                          type="button"
                          className="mini-chip"
                          onClick={() => fillOrClearMask(am.maskId, true)}
                        >
                          Fill 100%
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Cutout Stamp Library (always accessible below Mask Layers stack when Brush or Gradient is active) */}
      {!(activeMaskToolTab === 'mask-object' && objMethod === 'cutout') && (
        <div className="figma-section">
          <div className="figma-section-title-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Stamp size={12} />
              <span>Cutout Stamp Library</span>
            </div>
          </div>

          <p className="figma-helper-text" style={{ marginBottom: 8 }}>
            Stamp any project cutout silhouette onto &ldquo;{layer.name}&rdquo;, then drag the cyan handles on canvas to move or resize live.
          </p>

          {renderCutoutObjectsSection(true)}
        </div>
      )}
    </div>
  );
};
