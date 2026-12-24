import React, { useEffect, useRef, useState } from 'react';
import { toolRegistry } from '@core/registries/registry';
import { TopBar } from '@ui/toolbar/TopBar';
import { CanvasWorkspace } from '@ui/canvas/CanvasWorkspace';
import { InspectorPanel } from '@ui/panels/InspectorPanel';
import { LayersPanel } from '@ui/panels/LayersPanel';
import { ExportModal } from '@ui/modals/ExportModal';
import { useEditorStore } from '@ui/store/useEditorStore';

export const EditorShell: React.FC = () => {
  const [isLeftOpen, setIsLeftOpen] = useState(true);
  const [isRightOpen, setIsRightOpen] = useState(true);
  const [inspectorWidth, setInspectorWidth] = useState(340);
  const resizingRef = useRef(false);

  const initWorkspace = useEditorStore((s) => s.initWorkspace);
  const toasts = useEditorStore((s) => s.toasts);

  useEffect(() => {
    initWorkspace();
    // On narrow tablet screens (< 960px), start with sidebars collapsed so canvas fills view
    if (typeof window !== 'undefined' && window.innerWidth < 960) {
      setIsLeftOpen(false);
    }
  }, [initWorkspace]);

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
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

      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (state.selectedLayerIds.length > 0) {
          e.preventDefault();
          state.deleteSelectedLayers();
        }
        return;
      }

      if (e.key === 'Escape') {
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
        if (e.key.toLowerCase() === 'x' && state.activeToolId === 'mask-brush') {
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

        {/* Center Infinite Canvas + Floating Bottom Figma Dock */}
        <CanvasWorkspace />

        {/* Figma Right Sidebar: Full-Height Resizable Properties & Develop Inspector */}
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
