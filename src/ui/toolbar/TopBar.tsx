import React, { useRef } from 'react';
import {
  Camera,
  Clapperboard,
  Download,
  Feather,
  FileArchive,
  FilePlus2,
  FolderOpen,
  HardDrive,
  HelpCircle,
  Image,
  ImagePlus,
  Maximize2,
  PanelLeft,
  PanelRight,
  Redo2,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  ALL_MEDIA_ACCEPT,
  PHOTO_VIDEO_ACCEPT,
} from '@core/media/rawFormats';
import { getStoredOrRuntimeOriginalBlob } from '@engine/storage/indexedDbStore';
import { useEditorStore } from '@ui/store/useEditorStore';
import { createProjectZipArchive } from '@plugins/exporters/exporters';

interface TopBarProps {
  isLeftOpen: boolean;
  isRightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
}

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0.1, bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const TopBar: React.FC<TopBarProps> = ({
  isLeftOpen,
  isRightOpen,
  onToggleLeft,
  onToggleRight,
}) => {
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  const doc = useEditorStore((s) => s.document);
  const history = useEditorStore((s) => s.history);
  const camera = useEditorStore((s) => s.camera);
  const autoSaveStatus = useEditorStore((s) => s.autoSaveStatus);
  const assets = useEditorStore((s) => s.assets);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const storageQuota = useEditorStore((s) => s.storageQuota);
  const isBusy = useEditorStore((s) => s.isBusy);
  const snapshotClipDurationSec = useEditorStore((s) => s.snapshotClipDurationSec);

  const setWorkspaceMode = useEditorStore((s) => s.setWorkspaceMode);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setCamera = useEditorStore((s) => s.setCamera);
  const fitCanvasToViewport = useEditorStore((s) => s.fitCanvasToViewport);
  const importMediaFiles = useEditorStore((s) => s.importMediaFiles);
  const snapArtboardToLayer = useEditorStore((s) => s.snapArtboardToLayer);
  const importProjectArchive = useEditorStore((s) => s.importProjectArchive);
  const cleanUnusedStorageMedia = useEditorStore((s) => s.cleanUnusedStorageMedia);
  const newProject = useEditorStore((s) => s.newProject);
  const setExportModalOpen = useEditorStore((s) => s.setExportModalOpen);
  const isShortcutsHelpOpen = useEditorStore((s) => s.isShortcutsHelpOpen);
  const toggleShortcutsHelp = useEditorStore((s) => s.toggleShortcutsHelp);
  const pushToast = useEditorStore((s) => s.pushToast);

  const handleSaveProjectZip = async () => {
    try {
      const zipBlob = await createProjectZipArchive(
        doc,
        async (id) => getStoredOrRuntimeOriginalBlob(id, doc.assets[id], assets.get(id)),
        {
          bundleMode: 'full',
        }
      );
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
      {/* Left: Layers toggle + Brand + Project Name */}
      <div className="topbar-group">
        <button
          type="button"
          className={`btn btn-icon ${isLeftOpen ? 'btn-subtle-active' : ''}`}
          title="Toggle Layers Sidebar"
          onClick={onToggleLeft}
        >
          <PanelLeft size={15} />
        </button>

        <div className="brand-badge">
          <span className="brand-icon">
            <Feather size={15} strokeWidth={2.4} />
          </span>
          <span className="hide-compact">RavenScrap</span>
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

        <span className="autosave-pill hide-compact">
          <span
            className="status-dot"
            style={{
              background:
                autoSaveStatus === 'error'
                  ? '#ef4444'
                  : autoSaveStatus === 'saving'
                    ? '#f59e0b'
                    : '#10b981',
            }}
          />
          {autoSaveStatus === 'saving'
            ? 'Saving…'
            : autoSaveStatus === 'error'
              ? 'Quota full'
              : 'Saved'}
        </span>
      </div>

      {/* Center: [ Photo Studio | Video Motion ] Switcher + Media Import + Snap + Undo/Redo + Zoom */}
      <div className="topbar-group">
        <div
          className="workspace-mode-switcher"
          role="tablist"
          aria-label="Studio Workspace Mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'photo'}
            className={`workspace-mode-tab ${workspaceMode === 'photo' ? 'active' : ''}`}
            onClick={() => setWorkspaceMode('photo')}
          >
            <Image size={13} />
            <span>
              Photo<span className="hide-compact"> Studio</span>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'video'}
            className={`workspace-mode-tab video ${workspaceMode === 'video' ? 'active' : ''}`}
            onClick={() => setWorkspaceMode('video')}
          >
            <Clapperboard size={13} />
            <span>
              Video<span className="hide-compact"> Motion</span>
            </span>
          </button>
        </div>

        <input
          ref={mediaInputRef}
          type="file"
          accept={workspaceMode === 'video' ? ALL_MEDIA_ACCEPT : PHOTO_VIDEO_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0) void importMediaFiles(list);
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
            if (f) void importProjectArchive(f);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          className="btn"
          title={
            workspaceMode === 'video'
              ? 'Import Photos, Camera RAW (DNG/CR3/NEF/ARW…), Video Clips, or Audio Tracks'
              : 'Import Photos, Camera RAW (DNG/CR3/NEF/ARW…), or Video Clips'
          }
          onClick={() => mediaInputRef.current?.click()}
        >
          <ImagePlus size={14} />
          <span>
            Add<span className="hide-compact">{workspaceMode === 'video' ? ' Media' : ' Photos'}</span>
          </span>
        </button>

        <button
          type="button"
          className="btn"
          disabled={isBusy}
          aria-label={
            workspaceMode === 'video'
              ? 'Snap Current Video Frame to New Layer'
              : 'Snap Artboard to New Layer'
          }
          title={
            workspaceMode === 'video'
              ? `Snap Current Video Frame (${snapshotClipDurationSec}s clip) to Layer (Cmd/Ctrl+Shift+E) · Shift+Click for Still Image · Alt+Click for Transparent PNG`
              : 'Snap Current Artboard as New Image Layer (Cmd/Ctrl+Shift+E) · Alt+Click for Transparent Layers Only'
          }
          onClick={(e) => {
            void snapArtboardToLayer({
              includeBackground: e.altKey ? false : undefined,
              videoPlacement:
                workspaceMode === 'video'
                  ? e.shiftKey
                    ? 'still'
                    : 'clip'
                  : 'still',
            });
          }}
        >
          <Camera size={14} />
          <span className="hide-compact">
            {workspaceMode === 'video' ? 'Snap Frame' : 'Snap'}
          </span>
        </button>

        <div className="topbar-pill-cluster">
          <button
            type="button"
            className="cluster-icon-btn"
            title="Undo (Cmd/Ctrl+Z)"
            disabled={history.past.length === 0}
            onClick={undo}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="cluster-icon-btn"
            title="Redo (Cmd/Ctrl+Shift+Z)"
            disabled={history.future.length === 0}
            onClick={redo}
          >
            <Redo2 size={14} />
          </button>
        </div>

        <div className="topbar-pill-cluster hide-compact-md">
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom Out"
            onClick={() => setCamera({ zoom: Math.max(0.08, camera.zoom / 1.2) })}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="cluster-zoom-readout"
            title="Click to Fit Canvas to Screen"
            onClick={() => fitCanvasToViewport()}
          >
            {Math.round(camera.zoom * 100)}%
          </button>
          <button
            type="button"
            className="cluster-icon-btn"
            title="Zoom In"
            onClick={() => setCamera({ zoom: Math.min(5, camera.zoom * 1.2) })}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="cluster-icon-btn"
            title="Fit Canvas"
            onClick={() => fitCanvasToViewport()}
          >
            <Maximize2 size={13} />
          </button>
        </div>
      </div>

      {/* Right: Storage Quota + Project Actions + Export + Right Inspector Toggle */}
      <div className="topbar-group">
        {storageQuota && storageQuota.storedAssetBytes > 0 && (
          <div
            className="storage-quota-pill hide-compact"
            title={`Local IndexedDB Media Cache: ${formatBytesCompact(storageQuota.storedAssetBytes)} across ${storageQuota.storedAssetCount} asset(s)`}
          >
            <HardDrive size={11} />
            <span>{formatBytesCompact(storageQuota.storedAssetBytes)}</span>
            <button
              type="button"
              className="quota-clean-btn"
              title="Clean Unused Media from Local Browser Storage"
              onClick={() => void cleanUnusedStorageMedia()}
            >
              <Trash2 size={11} />
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn btn-icon hide-tablet"
          title="New Blank RavenScrap"
          onClick={() => {
            if (
              doc.layers.length === 0 ||
              window.confirm(
                'Start a new blank RavenScrap collage? (Current project is saved locally; export .ravenscrap.zip to keep an archive copy.)'
              )
            ) {
              newProject();
            }
          }}
        >
          <FilePlus2 size={14} />
        </button>

        <button
          type="button"
          className="btn btn-icon"
          title="Open .ravenscrap.zip Project"
          onClick={() => projectInputRef.current?.click()}
        >
          <FolderOpen size={14} />
        </button>

        <button
          type="button"
          className="btn"
          title="Save Portable .ravenscrap.zip Project File"
          aria-label="Save Project Archive"
          onClick={handleSaveProjectZip}
        >
          <FileArchive size={14} />
          <span className="hide-compact">Save .zip</span>
        </button>

        <button
          type="button"
          className="btn btn-primary"
          title={
            workspaceMode === 'video'
              ? 'Export Deterministic MP4 / WebM Video'
              : 'Export Finished Artwork up to 4K'
          }
          onClick={() => setExportModalOpen(true)}
        >
          <Download size={14} />
          <span>
            Export<span className="hide-compact">{workspaceMode === 'video' ? ' Video' : ''}</span>
          </span>
        </button>

        <button
          type="button"
          className={`btn btn-icon ${isShortcutsHelpOpen ? 'btn-subtle-active' : ''}`}
          title="Keyboard Shortcuts & Controls Guide (?)"
          aria-label="Keyboard Shortcuts Guide"
          onClick={toggleShortcutsHelp}
        >
          <HelpCircle size={15} />
        </button>

        <button
          type="button"
          className={`btn btn-icon ${isRightOpen ? 'btn-subtle-active' : ''}`}
          title="Toggle Properties Inspector"
          onClick={onToggleRight}
        >
          <PanelRight size={15} />
        </button>
      </div>
    </header>
  );
};
