import React, { useState } from 'react';
import { Download, X } from 'lucide-react';
import { exporterRegistry } from '@core/registries/registry';
import { useEditorStore } from '@ui/store/useEditorStore';

const RESOLUTION_OPTIONS = [
  { label: 'Standard HD (up to 1920px)', value: 1920 },
  { label: 'QHD Print (up to 2560px)', value: 2560 },
  { label: 'Ultra 4K Master (up to 4096px)', value: 4096 },
];

export const ExportModal: React.FC = () => {
  const isOpen = useEditorStore((s) => s.isExportModalOpen);
  const doc = useEditorStore((s) => s.document);
  const assets = useEditorStore((s) => s.assets);
  const setExportModalOpen = useEditorStore((s) => s.setExportModalOpen);
  const renderExportCanvas = useEditorStore((s) => s.renderExportCanvas);
  const pushToast = useEditorStore((s) => s.pushToast);

  const exporters = exporterRegistry.list();
  const [exporterId, setExporterId] = useState<string>('png');
  const [maxDim, setMaxDim] = useState<number>(4096);
  const [quality, setQuality] = useState<number>(0.92);
  const [isExporting, setIsExporting] = useState(false);

  if (!isOpen) return null;

  const selectedExporter = exporterRegistry.getOrFirst(exporterId);
  const scale = Math.min(maxDim / Math.max(1, doc.canvas.width, doc.canvas.height), 4096 / Math.max(1, doc.canvas.width, doc.canvas.height));
  const outW = Math.round(doc.canvas.width * scale);
  const outH = Math.round(doc.canvas.height * scale);

  const handleDownload = async () => {
    setIsExporting(true);
    try {
      const blob = await selectedExporter.exportFile(
        {
          document: doc,
          getAssetBlob: async (id) => assets.get(id)?.blob,
          renderFullCanvas: renderExportCanvas,
        },
        {
          maxDimension: maxDim,
          quality,
        }
      );

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = (doc.name || 'ravenscrap')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'ravenscrap';
      a.href = url;
      a.download = `${slug}.${selectedExporter.extension}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      pushToast(`Exported ${a.download}`, 'success');
      setExportModalOpen(false);
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : 'Export failed',
        'warning'
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !isExporting && setExportModalOpen(false)}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Export RavenScrap Artwork</h3>
          <button
            className="icon-toggle"
            onClick={() => setExportModalOpen(false)}
            disabled={isExporting}
          >
            <X size={16} />
          </button>
        </div>

        <div className="control-row" style={{ marginBottom: 12 }}>
          <div className="control-label-line">
            <span>Format</span>
          </div>
          <select
            value={selectedExporter.id}
            onChange={(e) => setExporterId(e.target.value)}
          >
            {exporters.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.name}
              </option>
            ))}
          </select>
        </div>

        {selectedExporter.isImageExport && (
          <div className="control-row" style={{ marginBottom: 12 }}>
            <div className="control-label-line">
              <span>Output Resolution</span>
              <span className="control-val">
                {outW} × {outH} px
              </span>
            </div>
            <select
              value={maxDim}
              onChange={(e) => setMaxDim(Number(e.target.value))}
            >
              {RESOLUTION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {selectedExporter.supportsQuality && (
          <div className="control-row" style={{ marginBottom: 14 }}>
            <div className="control-label-line">
              <span>Compression Quality</span>
              <span className="control-val">{Math.round(quality * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={1}
              step={0.02}
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
            />
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            marginTop: 18,
          }}
        >
          <button
            className="btn"
            disabled={isExporting}
            onClick={() => setExportModalOpen(false)}
          >
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={isExporting}
            onClick={handleDownload}
          >
            <Download size={15} />
            <span>{isExporting ? 'Rendering 4K…' : 'Download File'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
