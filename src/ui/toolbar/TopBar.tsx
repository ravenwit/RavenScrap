import React, { useRef } from 'react';
import {
  Download,
  Feather,
  FileArchive,
  FilePlus2,
  FolderOpen,
  ImagePlus,
  Maximize2,
  PanelRight,
  Redo2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEditorStore } from '@ui/store/useEditorStore';
import { createProjectZipArchive } from '@plugins/exporters/exporters';

interface TopBarProps {
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({ isSidebarOpen, onToggleSidebar }) => {
  const photoInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  const doc = useEditorStore((s) => s.document);
  const history = useEditorStore((s) => s.history);
  const camera = useEditorStore((s) => s.camera);
  const autoSaveStatus = useEditorStore((s) => s.autoSaveStatus);
  const assets = useEditorStore((s) => s.assets);

  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setCamera = useEditorStore((s) => s.setCamera);
  const fitCanvasToViewport = useEditorStore((s) => s.fitCanvasToViewport);
  const importPhotoFiles = useEditorStore((s) => s.importPhotoFiles);
  const importProjectArchive = useEditorStore((s) => s.importProjectArchive);
  const newProject = useEditorStore((s) => s.newProject);
  const setExportModalOpen = useEditorStore((s) => s.setExportModalOpen);
  const pushToast = useEditorStore((s) => s.pushToast);

  const handleSaveProjectZip = async () => {
    try {
      const zipBlob = await createProjectZipArchive(doc, async (id) => assets.get(id)?.blob);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      const slug = (doc.name || 'ravenscrap').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      a.href = url;
      a.download = `${slug}.ravenscrap.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      pushToast('Saved portable .ravenscrap.zip project archive', 'success');
    } catch {
      pushToast('Failed to export RavenScrap archive', 'warning');
    }
  };

  return (
    <header className="studio-topbar">
      <div className="topbar-group">
        <div className="brand-badge">
          <span className="brand-icon">
            <Feather size={16} strokeWidth={2.4} />
          </span>
          <span className="hide-tablet">RavenScrap</span>
        </div>

        <input
          className="project-title-input"
          value={doc.name}
          aria-label="Project Name"
          onChange={(e) => {
            useEditorStore.setState((s) => ({
              document: { ...s.document, name: e.target.value },
            }));
          }}
        />

        <span className="autosave-pill hide-tablet">
          {autoSaveStatus === 'saving'
            ? 'Saving locally…'
            : autoSaveStatus === 'error'
              ? 'Storage full'
              : 'Saved offline'}
        </span>
      </div>

      <div className="topbar-group">
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0) importPhotoFiles(list);
            e.target.value = '';
          }}
        />
        <input
          ref={projectInputRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) importProjectArchive(f);
            e.target.value = '';
          }}
        />

        <button
          className="btn"
          title="Import one or more photos"
          onClick={() => photoInputRef.current?.click()}
        >
          <ImagePlus size={15} />
          <span>Add Photos</span>
        </button>

        <button
          className="btn btn-icon"
          title="Undo (Cmd/Ctrl+Z)"
          disabled={history.past.length === 0}
          onClick={undo}
        >
          <Undo2 size={15} />
        </button>
        <button
          className="btn btn-icon"
          title="Redo (Cmd/Ctrl+Shift+Z)"
          disabled={history.future.length === 0}
          onClick={redo}
        >
          <Redo2 size={15} />
        </button>

        <div className="topbar-group hide-tablet">
          <button
            className="btn btn-icon"
            title="Zoom Out"
            onClick={() => setCamera({ zoom: Math.max(0.1, camera.zoom / 1.2) })}
          >
            <ZoomOut size={15} />
          </button>
          <span style={{ minWidth: 44, textAlign: 'center', fontSize: 11.5, color: '#a8a6a1' }}>
            {Math.round(camera.zoom * 100)}%
          </span>
          <button
            className="btn btn-icon"
            title="Zoom In"
            onClick={() => setCamera({ zoom: Math.min(5, camera.zoom * 1.2) })}
          >
            <ZoomIn size={15} />
          </button>
          <button
            className="btn btn-icon"
            title="Fit Canvas to Screen"
            onClick={() => fitCanvasToViewport()}
          >
            <Maximize2 size={14} />
          </button>
        </div>
      </div>

      <div className="topbar-group">
        <button
          className="btn btn-icon hide-tablet"
          title="New Blank RavenScrap"
          onClick={() => {
            if (
              doc.layers.length === 0 ||
              window.confirm('Start a new blank RavenScrap collage? (Current project is saved in browser storage; export .ravenscrap.zip to keep a file copy.)')
            ) {
              newProject();
            }
          }}
        >
          <FilePlus2 size={15} />
        </button>

        <button
          className="btn btn-icon"
          title="Open .ravenscrap.zip Project"
          onClick={() => projectInputRef.current?.click()}
        >
          <FolderOpen size={15} />
        </button>

        <button
          className="btn hide-tablet"
          title="Save Portable .ravenscrap.zip Project File"
          onClick={handleSaveProjectZip}
        >
          <FileArchive size={15} />
          <span>Save .zip</span>
        </button>

        <button
          className="btn btn-primary"
          title="Export Finished Artwork up to 4K"
          onClick={() => setExportModalOpen(true)}
        >
          <Download size={15} />
          <span>Export</span>
        </button>

        <button
          className={`btn btn-icon mobile-panel-toggle ${isSidebarOpen ? 'btn-primary' : ''}`}
          title="Toggle Studio Panels"
          onClick={onToggleSidebar}
        >
          <PanelRight size={16} />
        </button>
      </div>
    </header>
  );
};
