import React, { useEffect, useRef, useState } from 'react';
import { toolRegistry } from '@core/registries/registry';
import { TopBar } from '@ui/toolbar/TopBar';
import { CanvasWorkspace } from '@ui/canvas/CanvasWorkspace';
import { InspectorPanel } from '@ui/panels/InspectorPanel';
import { LayersPanel } from '@ui/panels/LayersPanel';
import { ExportModal } from '@ui/modals/ExportModal';
import { ShortcutsHelpModal } from '@ui/modals/ShortcutsHelpModal';
import { TimelinePanel } from '@ui/timeline/TimelinePanel';
import {
  isCuttingToolId,
  isMaskingToolId,
  useEditorStore,
} from '@ui/store/useEditorStore';

function getInitialLayoutForViewport(): {
  leftOpen: boolean;
  rightOpen: boolean;
  inspectorWidth: number;
} {
  if (typeof window === 'undefined') {
    return { leftOpen: true, rightOpen: true, inspectorWidth: 340 };
  }
  const w = window.innerWidth;
  if (w < 960) {
    // iPad portrait & split-view: maximize canvas & timeline on launch
    return { leftOpen: false, rightOpen: false, inspectorWidth: Math.min(340, Math.max(280, w - 48)) };
  }
  if (w < 1200) {
    // iPad landscape (1024-1194px): collapse left sidebar and compact inspector so center stage gets >700px
    return { leftOpen: false, rightOpen: true, inspectorWidth: 308 };
  }
  return { leftOpen: true, rightOpen: true, inspectorWidth: 340 };
}

export const EditorShell: React.FC = () => {
  const initialLayout = useRef(getInitialLayoutForViewport());
  const [isLeftOpen, setIsLeftOpen] = useState(initialLayout.current.leftOpen);
  const [isRightOpen, setIsRightOpen] = useState(initialLayout.current.rightOpen);
  const [inspectorWidth, setInspectorWidth] = useState(initialLayout.current.inspectorWidth);
  const resizingRef = useRef(false);

  const initWorkspace = useEditorStore((s) => s.initWorkspace);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const toasts = useEditorStore((s) => s.toasts);

  useEffect(() => {
    initWorkspace();
  }, [initWorkspace]);

  const handleToggleLeft = () => {
    setIsLeftOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 960) {
        setIsRightOpen(false);
      }
      return next;
    });
  };

  const handleToggleRight = () => {
    setIsRightOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 960) {
        setIsLeftOpen(false);
      }
      return next;
    });
  };

  // Global Studio Keyboard Shortcuts (Photo + Video Premiere shortcuts)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        if (e.key === 'Escape' && useEditorStore.getState().isShortcutsHelpOpen) {
          e.preventDefault();
          useEditorStore.getState().setShortcutsHelpOpen(false);
        }
        return;
      }

      const state = useEditorStore.getState();
      const isMod = e.metaKey || e.ctrlKey;

      // Toggle Adobe-style Keyboard Shortcuts Help Guide (? or F1)
      if ((!isMod && !e.altKey && e.key === '?') || e.key === 'F1') {
        e.preventDefault();
        state.toggleShortcutsHelp();
        return;
      }

      if (e.key === 'Escape' && state.isShortcutsHelpOpen) {
        e.preventDefault();
        state.setShortcutsHelpOpen(false);
        return;
      }

      // Figma-style Cmd/Ctrl + \ toggles sidebars for distraction-free canvas
      if (isMod && e.key === '\\') {
        e.preventDefault();
        const next = !(isLeftOpen || isRightOpen);
        setIsLeftOpen(next);
        setIsRightOpen(next);
        return;
      }

      if (isMod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }

      if (isMod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        state.redo();
        return;
      }

      if (isMod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        state.duplicateSelectedLayer();
        return;
      }

      // Photoshop-style Layer Grouping: Cmd/Ctrl+G (Group) & Cmd/Ctrl+Shift+G (Ungroup)
      if (isMod && !e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) {
          state.ungroupLayers();
        } else {
          state.groupSelectedLayers();
        }
        return;
      }

      // Lightroom-style Copy / Paste Develop Settings: Cmd/Ctrl+Shift+C & Cmd/Ctrl+Shift+V
      if (isMod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        state.copyDevelopSettings();
        return;
      }

      if (isMod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        state.pasteDevelopSettings();
        return;
      }

      // Snap current Artboard / Video Frame to a new image layer (Cmd/Ctrl+Shift+E, +Alt for transparent layers only)
      if (isMod && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        void state.snapArtboardToLayer({
          includeBackground: e.altKey ? false : undefined,
        });
        return;
      }

      // Interactive Crop & Straighten keyboard accessibility (Enter apply, Esc cancel, Arrows pan crop box)
      if (state.activeCropSession) {
        if (e.key === 'Enter') {
          e.preventDefault();
          state.commitCropSession();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          state.cancelCropSession();
          return;
        }
        if (
          !isMod &&
          (e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown')
        ) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          state.updateCropSessionRect({
            ...state.activeCropSession.rect,
            x: state.activeCropSession.rect.x + dx,
            y: state.activeCropSession.rect.y + dy,
          });
          return;
        }
      }

      // Precision keyboard Arrow Nudging (Photo Mode: Arrows / Shift+Arrows; Video Mode: Alt+Arrows / Shift+Alt+Arrows)
      if (
        !isMod &&
        state.selectedLayerIds.length > 0 &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown') &&
        ((state.workspaceMode === 'photo' && !e.altKey) ||
          (state.workspaceMode === 'video' && e.altKey))
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        state.nudgeSelectedLayers(dx, dy);
        return;
      }

      // Premiere Video Mode shortcuts
      if (state.workspaceMode === 'video') {
        const isPlusCode = e.code === 'Equal' || e.code === 'NumpadAdd';
        const isMinusCode = e.code === 'Minus' || e.code === 'NumpadSubtract';

        // Horizontal Timeline Zoom (= / - / \ / Shift+Z)
        if (
          !isMod &&
          !e.altKey &&
          ((isPlusCode && !e.shiftKey) || (e.key === '+' && !e.shiftKey))
        ) {
          e.preventDefault();
          state.zoomTimelineByFactor(1.35);
          return;
        }
        if (!isMod && !e.altKey && isMinusCode && !e.shiftKey) {
          e.preventDefault();
          state.zoomTimelineByFactor(1 / 1.35);
          return;
        }
        if (
          !isMod &&
          !e.altKey &&
          ((!e.shiftKey && (e.code === 'Backslash' || e.key === '\\')) ||
            (e.shiftKey && e.key.toUpperCase() === 'Z'))
        ) {
          e.preventDefault();
          state.toggleFitTimelineToSequence();
          return;
        }

        // Vertical Track Height Zoom (Premiere Pro defaults: Shift+=/- All, Cmd/Ctrl+=/- Video, Alt/Opt+=/- Audio, Shift+0 Reset)
        if (!isMod && !e.altKey && e.shiftKey && isPlusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('all', 14);
          return;
        }
        if (!isMod && !e.altKey && e.shiftKey && isMinusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('all', -14);
          return;
        }
        if (isMod && !e.altKey && !e.shiftKey && isPlusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('video', 14);
          return;
        }
        if (isMod && !e.altKey && !e.shiftKey && isMinusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('video', -14);
          return;
        }
        if (e.altKey && !isMod && !e.shiftKey && isPlusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('audio', 14);
          return;
        }
        if (e.altKey && !isMod && !e.shiftKey && isMinusCode) {
          e.preventDefault();
          state.adjustTimelineTrackHeight('audio', -14);
          return;
        }
        if (!isMod && !e.altKey && e.shiftKey && e.code === 'Digit0') {
          e.preventDefault();
          state.resetTimelineTrackHeights();
          return;
        }

        if (isMod && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          state.razorSplitAtPlayhead();
          return;
        }
        if (e.code === 'Space' && !isMod && !e.altKey) {
          e.preventDefault();
          state.togglePlay();
          return;
        }
        if (e.key === 'ArrowLeft' && !isMod && !e.altKey) {
          e.preventDefault();
          state.stepFrames(e.shiftKey ? -10 : -1);
          return;
        }
        if (e.key === 'ArrowRight' && !isMod && !e.altKey) {
          e.preventDefault();
          state.stepFrames(e.shiftKey ? 10 : 1);
          return;
        }
        if (e.key === 'Home') {
          e.preventDefault();
          state.setPlayheadTick(0);
          return;
        }
        if (e.key === 'End') {
          e.preventDefault();
          state.setPlayheadTick(state.document.timeline?.durationTicks ?? 6000);
          return;
        }
        if ((e.key === 'Backspace' || e.key === 'Delete') && e.shiftKey) {
          if (state.selectedClipIds.length > 0) {
            e.preventDefault();
            state.rippleDeleteSelectedClip();
          }
          return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          if (state.selectedKeyframe) {
            e.preventDefault();
            const kf = state.selectedKeyframe;
            state.editKeyframe({
              clipKind: kf.clipKind,
              clipId: kf.clipId,
              channel: kf.channel,
              adjustmentMaskId: kf.adjustmentMaskId,
              action: { type: 'remove', keyframeIdOrTick: kf.keyframeId },
            });
            state.setSelectedKeyframe(null);
            return;
          }
          if (state.selectedClipIds.length > 0) {
            e.preventDefault();
            state.deleteSelectedClips();
            return;
          }
        }
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedLayerIds.length > 0 && !state.activeCropSession) {
          e.preventDefault();
          state.deleteSelectedLayers();
        }
        return;
      }

      if (
        e.key === 'Enter' &&
        (state.activeGradientSession || state.activeCutoutStampSession)
      ) {
        e.preventDefault();
        if (state.activeGradientSession) state.clearActiveGradientSession();
        if (state.activeCutoutStampSession) state.clearActiveCutoutStampSession();
        return;
      }

      if (e.key === 'Escape') {
        if (state.activeGradientSession) {
          e.preventDefault();
          state.clearActiveGradientSession();
          return;
        }
        if (state.activeCutoutStampSession) {
          e.preventDefault();
          state.clearActiveCutoutStampSession();
          return;
        }
        state.clearQueuedMultiRip();
        state.selectLayers([]);
        return;
      }

      if (!isMod && !e.altKey) {
        if (e.key === '[') {
          e.preventDefault();
          state.adjustBrushSize(0.84);
          return;
        }
        if (e.key === ']') {
          e.preventDefault();
          state.adjustBrushSize(1.19);
          return;
        }
        if (
          e.key.toLowerCase() === 'x' &&
          isMaskingToolId(state.activeToolId)
        ) {
          e.preventDefault();
          state.toggleBrushPaintErase();
          return;
        }
        if (e.key.toLowerCase() === 'o' || e.key === '\\') {
          e.preventDefault();
          state.toggleMaskOverlay();
          return;
        }

        const upper = e.key.toUpperCase();

        // Group shortcuts: C / Shift+C (Cut group) and M / Shift+M (Mask group)
        if (upper === 'C') {
          e.preventDefault();
          if (e.shiftKey || isCuttingToolId(state.activeToolId)) {
            state.cycleToolInGroup('cut');
          } else {
            state.activateToolGroup('cut');
          }
          return;
        }

        if (upper === 'M') {
          e.preventDefault();
          if (e.shiftKey || isMaskingToolId(state.activeToolId)) {
            state.cycleToolInGroup('mask');
          } else {
            state.activateToolGroup('mask');
          }
          return;
        }

        const matchedTool = toolRegistry
          .list()
          .find((t) => t.shortcut.toUpperCase() === upper);
        if (matchedTool) {
          e.preventDefault();
          state.setActiveTool(matchedTool.id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLeftOpen, isRightOpen]);

  // Drag-to-resize right inspector handle (290px .. 480px)
  const startResizeInspector = (e: React.PointerEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const onMove = (ev: PointerEvent) => {
      if (!resizingRef.current) return;
      const maxW = Math.min(480, Math.max(296, window.innerWidth - 48));
      const desired = window.innerWidth - ev.clientX;
      setInspectorWidth(Math.min(maxW, Math.max(296, desired)));
    };
    const onUp = () => {
      resizingRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className={`studio-shell mode-${workspaceMode}`}>
      <TopBar
        isLeftOpen={isLeftOpen}
        isRightOpen={isRightOpen}
        onToggleLeft={handleToggleLeft}
        onToggleRight={handleToggleRight}
      />

      <div className="studio-body">
        {(isLeftOpen || isRightOpen) && (
          <div
            className="sidebar-overlay-backdrop"
            aria-hidden="true"
            onClick={() => {
              setIsLeftOpen(false);
              setIsRightOpen(false);
            }}
          />
        )}

        {/* Figma Left Sidebar: Full-Height Layers & Scraps */}
        {isLeftOpen && (
          <aside className="left-sidebar">
            <LayersPanel />
          </aside>
        )}

        {/* Center Stage: Canvas / Program Monitor + Resizable Premiere Timeline Dock (Video Mode) */}
        <div className="studio-center-column">
          <CanvasWorkspace />
          {workspaceMode === 'video' && <TimelinePanel />}
        </div>

        {/* Figma Right Sidebar: Full-Height Resizable Properties, Develop, Masks & Motion Inspector */}
        {isRightOpen && (
          <aside
            className="right-sidebar"
            style={{ width: `${inspectorWidth}px` }}
          >
            <div
              className="sidebar-resize-handle"
              title="Drag to widen or narrow Inspector"
              onPointerDown={startResizeInspector}
            />
            <InspectorPanel />
          </aside>
        )}
      </div>

      <ExportModal />
      <ShortcutsHelpModal />

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite" aria-atomic="false">
          {toasts.map((t) => (
            <div key={t.id} className={`toast-pill ${t.tone}`}>
              {t.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
