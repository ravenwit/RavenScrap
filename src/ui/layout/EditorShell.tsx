import React, { useEffect, useState } from 'react';
import { toolRegistry } from '@core/registries/registry';
import { TopBar } from '@ui/toolbar/TopBar';
import { ToolRail } from '@ui/toolbar/ToolRail';
import { CanvasWorkspace } from '@ui/canvas/CanvasWorkspace';
import { InspectorPanel } from '@ui/panels/InspectorPanel';
import { LayersPanel } from '@ui/panels/LayersPanel';
import { ExportModal } from '@ui/modals/ExportModal';
import { useEditorStore } from '@ui/store/useEditorStore';

export const EditorShell: React.FC = () => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const initWorkspace = useEditorStore((s) => s.initWorkspace);
  const toasts = useEditorStore((s) => s.toasts);

  useEffect(() => {
    initWorkspace();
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
  }, []);

  return (
    <div className="studio-shell">
      <TopBar
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen((o) => !o)}
      />

      <div className="studio-body">
        <ToolRail />
        <CanvasWorkspace />

        <aside className={`right-sidebar ${isSidebarOpen ? 'open' : ''}`}>
          <InspectorPanel />
          <LayersPanel />
        </aside>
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
