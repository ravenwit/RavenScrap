import React, { useEffect, useRef, useState } from 'react';
import { toolRegistry } from '@core/registries/registry';
import { TopBar } from '@ui/toolbar/TopBar';
import { CanvasWorkspace } from '@ui/canvas/CanvasWorkspace';
import { InspectorPanel } from '@ui/panels/InspectorPanel';
import { LayersPanel } from '@ui/panels/LayersPanel';
import { ExportModal } from '@ui/modals/ExportModal';
import { TimelinePanel } from '@ui/timeline/TimelinePanel';
import {
  isCuttingToolId,
  isMaskingToolId,
  useEditorStore,
} from '@ui/store/useEditorStore';

export const EditorShell: React.FC = () => {
  const [isLeftOpen, setIsLeftOpen] = useState(true);
  const [isRightOpen, setIsRightOpen] = useState(true);
  const [inspectorWidth, setInspectorWidth] = useState(340);
  const resizingRef = useRef(false);

  const initWorkspace = useEditorStore((s) => s.initWorkspace);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const toasts = useEditorStore((s) => s.toasts);

  useEffect(() => {
    initWorkspace();
    // On narrow tablet screens (< 960px), start with sidebars collapsed so canvas fills view
    if (typeof window !== 'undefined' && window.innerWidth < 960) {
      setIsLeftOpen(false);
    }
  }, [initWorkspace]);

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
        return;
      }

      const state = useEditorStore.getState();
      const isMod = e.metaKey || e.ctrlKey;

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

      // Premiere Video Mode shortcuts
      if (state.workspaceMode === 'video') {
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
          if (state.selectedLayerIds.length === 0 && state.selectedClipIds.length > 0) {
            e.preventDefault();
            state.rippleDeleteSelectedClip();
            return;
          }
        }
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedLayerIds.length > 0) {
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
      const desired = window.innerWidth - ev.clientX;
      setInspectorWidth(Math.min(480, Math.max(296, desired)));
    };
    const onUp = () => {
      resizingRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="studio-shell">
      <TopBar
        isLeftOpen={isLeftOpen}
        isRightOpen={isRightOpen}
        onToggleLeft={() => setIsLeftOpen((o) => !o)}
        onToggleRight={() => setIsRightOpen((o) => !o)}
      />

      <div className="studio-body">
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

      {toasts.length > 0 && (
        <div className="toast-stack">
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
