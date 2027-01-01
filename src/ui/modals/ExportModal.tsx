import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, Download, Image, X } from 'lucide-react';
import { TICKS_PER_SECOND, type TimelineFps } from '@core/document/types';
import { exporterRegistry } from '@core/registries/registry';
import {
  ALLOWED_TIMELINE_FPS,
  formatTimecode,
  toEvenDimension,
} from '@core/timeline/timebase';
import {
  estimateVideoExportBytes,
  exportTimelineVideo,
  probeVideoExportCapabilities,
  type VideoCodecCapabilities,
  type VideoExportFormat,
  type VideoExportProgress,
  type VideoQualityPreset,
} from '@engine/renderer/videoExporter';
import { getStoredOrRuntimeOriginalBlob } from '@engine/storage/indexedDbStore';
import {
  createProjectZipArchive,
  type ArchiveBundleMode,
} from '@plugins/exporters/exporters';
import { useEditorStore } from '@ui/store/useEditorStore';

const RESOLUTION_OPTIONS = [
  { label: 'Standard HD (up to 1920px)', value: 1920 },
  { label: 'QHD Print (up to 2560px)', value: 2560 },
  { label: 'Ultra 4K Master (up to 4096px)', value: 4096 },
];

type VideoResPreset = 'sequence' | '720p' | '1080p' | '4k';

function computeVideoTargetDimensions(
  seqW: number,
  seqH: number,
  preset: VideoResPreset
): { width: number; height: number } {
  const w = Math.max(16, seqW);
  const h = Math.max(16, seqH);
  if (preset === 'sequence') {
    return { width: toEvenDimension(w), height: toEvenDimension(h) };
  }
  const targets =
    preset === '720p'
      ? { long: 1280, short: 720 }
      : preset === '1080p'
        ? { long: 1920, short: 1080 }
        : { long: 3840, short: 2160 };
  const scale = Math.min(
    targets.long / Math.max(w, h),
    targets.short / Math.min(w, h)
  );
  return {
    width: toEvenDimension(Math.round(w * scale)),
    height: toEvenDimension(Math.round(h * scale)),
  };
}

function formatBytesHuman(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function phaseLabel(phase: VideoExportProgress['phase']): string {
  switch (phase) {
    case 'preparing':
      return 'Preparing timeline & encoders…';
    case 'encoding-video':
      return 'Encoding video frames';
    case 'encoding-audio':
      return 'Encoding audio mixdown…';
    case 'muxing':
      return 'Muxing fast-start container…';
  }
}

export const ExportModal: React.FC = () => {
  const isOpen = useEditorStore((s) => s.isExportModalOpen);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const doc = useEditorStore((s) => s.document);
  const assets = useEditorStore((s) => s.assets);
  const masks = useEditorStore((s) => s.masks);
  const setExportModalOpen = useEditorStore((s) => s.setExportModalOpen);
  const renderExportCanvas = useEditorStore((s) => s.renderExportCanvas);
  const pause = useEditorStore((s) => s.pause);
  const pushToast = useEditorStore((s) => s.pushToast);

  const exporters = exporterRegistry.list();
  const [modalTab, setModalTab] = useState<'image' | 'video'>('image');

  // Photo / Archive state
  const [exporterId, setExporterId] = useState<string>('png');
  const [maxDim, setMaxDim] = useState<number>(4096);
  const [quality, setQuality] = useState<number>(0.92);
  const [bundleMode, setBundleMode] = useState<ArchiveBundleMode>('full');

  // Video export state
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>('mp4');
  const [videoResPreset, setVideoResPreset] = useState<VideoResPreset>('sequence');
  const [videoFps, setVideoFps] = useState<TimelineFps>(30);
  const [videoQuality, setVideoQuality] = useState<VideoQualityPreset>('high');
  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [capabilities, setCapabilities] = useState<VideoCodecCapabilities | null>(null);
  const [videoProgress, setVideoProgress] = useState<VideoExportProgress | null>(null);

  const [isExporting, setIsExporting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const tl = doc.timeline;
  const seqW = tl?.width ?? 1920;
  const seqH = tl?.height ?? 1080;
  const seqDurationTicks = tl?.durationTicks ?? 10 * TICKS_PER_SECOND;
  const hasAudioClips = (tl?.audioClips.length ?? 0) > 0;

  const hasHeavyMedia = useMemo(
    () =>
      Object.values(doc.assets).some(
        (m) =>
          m.kind === 'video' ||
          m.kind === 'audio' ||
          m.mimeType.startsWith('video/') ||
          m.mimeType.startsWith('audio/')
      ),
    [doc.assets]
  );

  const videoDims = useMemo(
    () => computeVideoTargetDimensions(seqW, seqH, videoResPreset),
    [seqW, seqH, videoResPreset]
  );

  // Sync default tab & FPS whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setModalTab(workspaceMode === 'video' ? 'video' : 'image');
    if (tl?.fps) setVideoFps(tl.fps);
    setIncludeAudio((tl?.audioClips.length ?? 0) > 0);
    setVideoProgress(null);
  }, [isOpen, workspaceMode, tl?.fps, tl?.audioClips.length]);

  // Probe WebCodecs / MediaRecorder capabilities while open on Video tab
  useEffect(() => {
    if (!isOpen || modalTab !== 'video') return;
    let cancelled = false;
    void probeVideoExportCapabilities(videoDims.width, videoDims.height, videoFps).then(
      (caps) => {
        if (!cancelled) setCapabilities(caps);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [isOpen, modalTab, videoDims.width, videoDims.height, videoFps]);

  if (!isOpen) return null;

  const selectedExporter = exporterRegistry.getOrFirst(exporterId);
  const scale = Math.min(
    maxDim / Math.max(1, doc.canvas.width, doc.canvas.height),
    4096 / Math.max(1, doc.canvas.width, doc.canvas.height)
  );
  const outW = Math.round(doc.canvas.width * scale);
  const outH = Math.round(doc.canvas.height * scale);

  const totalVideoFrames = Math.max(
    1,
    Math.round(Math.max(0.5, seqDurationTicks / TICKS_PER_SECOND) * videoFps)
  );
  const estimatedBytes = estimateVideoExportBytes({
    durationTicks: seqDurationTicks,
    width: videoDims.width,
    height: videoDims.height,
    fps: videoFps,
    quality: videoQuality,
    includeAudio: includeAudio && hasAudioClips,
  });

  const projectSlug =
    (doc.name || 'ravenscrap')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'ravenscrap';

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  };

  const handleDownloadImageOrArchive = async () => {
    setIsExporting(true);
    try {
      let blob: Blob;
      if (selectedExporter.id === 'project-zip') {
        blob = await createProjectZipArchive(
          doc,
          async (id) => getStoredOrRuntimeOriginalBlob(id, doc.assets[id], assets.get(id)),
          { bundleMode }
        );
      } else {
        blob = await selectedExporter.exportFile(
          {
            document: doc,
            getAssetBlob: async (id) =>
              getStoredOrRuntimeOriginalBlob(id, doc.assets[id], assets.get(id)),
            renderFullCanvas: renderExportCanvas,
          },
          {
            maxDimension: maxDim,
            quality,
          }
        );
      }

      const filename = `${projectSlug}.${selectedExporter.extension}`;
      triggerDownload(blob, filename);
      pushToast(`Exported ${filename}`, 'success');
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

  const handleExportVideo = async () => {
    pause();
    const ac = new AbortController();
    abortRef.current = ac;
    setIsExporting(true);
    setVideoProgress({
      phase: 'preparing',
      frame: 0,
      totalFrames: totalVideoFrames,
      percent: 0,
      etaSeconds: null,
    });

    try {
      const result = await exportTimelineVideo({
        document: doc,
        assets,
        masks,
        options: {
          format: videoFormat,
          width: videoDims.width,
          height: videoDims.height,
          fps: videoFps,
          quality: videoQuality,
          includeAudio: includeAudio && hasAudioClips,
          signal: ac.signal,
          onProgress: (prog) => setVideoProgress(prog),
        },
      });

      const filename = `${projectSlug}.${result.extension}`;
      triggerDownload(result.blob, filename);
      pushToast(
        result.usedFallback
          ? `Exported ${filename} (using browser fallback encoder)`
          : `Exported ${filename} (${videoDims.width}×${videoDims.height} @ ${videoFps} fps)`,
        'success'
      );
      setExportModalOpen(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        pushToast('Video export cancelled', 'info');
      } else {
        pushToast(
          err instanceof Error ? err.message : 'Video export failed',
          'warning'
        );
      }
    } finally {
      abortRef.current = null;
      setIsExporting(false);
    }
  };

  const handleCancelVideoExport = () => {
    abortRef.current?.abort();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => !isExporting && setExportModalOpen(false)}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <h3 style={{ margin: 0 }}>Export RavenScrap Studio</h3>
          <button
            type="button"
            className="icon-toggle"
            onClick={() => setExportModalOpen(false)}
            disabled={isExporting}
          >
            <X size={16} />
          </button>
        </div>

        {/* Mode Switcher Tabs: Video Export vs Image & Archive */}
        <div className="export-mode-tabs">
          <button
            type="button"
            className={`inspector-tab ${modalTab === 'video' ? 'active' : ''}`}
            disabled={isExporting}
            onClick={() => setModalTab('video')}
          >
            <Clapperboard size={13} />
            <span>Video (MP4 / WebM)</span>
          </button>
          <button
            type="button"
            className={`inspector-tab ${modalTab === 'image' ? 'active' : ''}`}
            disabled={isExporting}
            onClick={() => setModalTab('image')}
          >
            <Image size={13} />
            <span>Image & Archive</span>
          </button>
        </div>

        {modalTab === 'video' ? (
          <>
            {capabilities && (
              <div className="motion-meta-pills" style={{ marginBottom: 12 }}>
                <span className="mini-chip">
                  {capabilities.webCodecsAvailable
                    ? 'WebCodecs Hardware Pipeline'
                    : capabilities.mediaRecorderSupported
                      ? 'MediaRecorder Fallback'
                      : 'No Video Encoder Detected'}
                </span>
                <span className="mini-chip">
                  {capabilities.mp4VideoSupported ? 'H.264 Ready' : 'WebM Only'}
                </span>
              </div>
            )}

            <div className="control-row" style={{ marginBottom: 10 }}>
              <div className="control-label-line">
                <span>Container Format</span>
              </div>
              <select
                value={videoFormat}
                disabled={isExporting}
                onChange={(e) =>
                  setVideoFormat(e.target.value as VideoExportFormat)
                }
              >
                <option value="mp4">MP4 (H.264 + AAC · Universal)</option>
                <option value="webm">WebM (VP9 + Opus · Open Web)</option>
              </select>
            </div>

            <div className="control-row" style={{ marginBottom: 10 }}>
              <div className="control-label-line">
                <span>Output Resolution</span>
                <span className="control-val">
                  {videoDims.width} × {videoDims.height} px
                </span>
              </div>
              <select
                value={videoResPreset}
                disabled={isExporting}
                onChange={(e) =>
                  setVideoResPreset(e.target.value as VideoResPreset)
                }
              >
                <option value="sequence">
                  Match Sequence ({toEvenDimension(seqW)}×{toEvenDimension(seqH)})
                </option>
                <option value="720p">720p HD (Fast Share)</option>
                <option value="1080p">1080p Full HD</option>
                <option value="4k">4K UHD Master</option>
              </select>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
                marginBottom: 10,
              }}
            >
              <div className="control-row">
                <div className="control-label-line">
                  <span>Frame Rate</span>
                </div>
                <select
                  value={videoFps}
                  disabled={isExporting}
                  onChange={(e) =>
                    setVideoFps(Number(e.target.value) as TimelineFps)
                  }
                >
                  {ALLOWED_TIMELINE_FPS.map((f) => (
                    <option key={f} value={f}>
                      {f} fps
                    </option>
                  ))}
                </select>
              </div>

              <div className="control-row">
                <div className="control-label-line">
                  <span>Bitrate Quality</span>
                </div>
                <select
                  value={videoQuality}
                  disabled={isExporting}
                  onChange={(e) =>
                    setVideoQuality(e.target.value as VideoQualityPreset)
                  }
                >
                  <option value="draft">Draft (Smaller File)</option>
                  <option value="high">High (Recommended)</option>
                  <option value="master">Master (Studio High)</option>
                </select>
              </div>
            </div>

            <div className="figma-field-row" style={{ marginBottom: 12 }}>
              <span className="figma-field-label">
                Include Audio Mixdown {hasAudioClips ? '' : '(No audio tracks)'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={includeAudio && hasAudioClips}
                disabled={isExporting || !hasAudioClips}
                className={`figma-switch ${
                  includeAudio && hasAudioClips ? 'on' : ''
                }`}
                onClick={() => setIncludeAudio((v) => !v)}
              >
                <span className="figma-switch-thumb" />
              </button>
            </div>

            <div className="motion-meta-pills" style={{ marginBottom: 12 }}>
              <span className="mini-chip">
                Duration: {formatTimecode(seqDurationTicks, videoFps)}
              </span>
              <span className="mini-chip">{totalVideoFrames} frames</span>
              <span className="mini-chip">
                Est. ~{formatBytesHuman(estimatedBytes)}
              </span>
            </div>

            {isExporting && videoProgress && (
              <div className="export-progress-box">
                <div className="control-label-line" style={{ marginBottom: 5 }}>
                  <span>
                    {phaseLabel(videoProgress.phase)}
                    {videoProgress.phase === 'encoding-video'
                      ? ` (${videoProgress.frame}/${videoProgress.totalFrames})`
                      : ''}
                  </span>
                  <span className="control-val">
                    {videoProgress.percent}%
                    {videoProgress.etaSeconds !== null &&
                    videoProgress.etaSeconds > 0
                      ? ` · ~${Math.ceil(videoProgress.etaSeconds)}s`
                      : ''}
                  </span>
                </div>
                <div className="export-progress-track">
                  <div
                    className="export-progress-fill"
                    style={{ width: `${Math.min(100, videoProgress.percent)}%` }}
                  />
                </div>
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
                marginTop: 16,
              }}
            >
              {isExporting ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleCancelVideoExport}
                >
                  Cancel Export
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setExportModalOpen(false)}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleExportVideo()}
                  >
                    <Download size={15} />
                    <span>Render {videoFormat.toUpperCase()}</span>
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="control-row" style={{ marginBottom: 12 }}>
              <div className="control-label-line">
                <span>Format</span>
              </div>
              <select
                value={selectedExporter.id}
                disabled={isExporting}
                onChange={(e) => setExporterId(e.target.value)}
              >
                {exporters.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.name}
                  </option>
                ))}
              </select>
            </div>

            {selectedExporter.id === 'project-zip' && hasHeavyMedia && (
              <div className="control-row" style={{ marginBottom: 12 }}>
                <div className="control-label-line">
                  <span>Media Packaging Mode</span>
                </div>
                <select
                  value={bundleMode}
                  disabled={isExporting}
                  onChange={(e) =>
                    setBundleMode(e.target.value as ArchiveBundleMode)
                  }
                >
                  <option value="full">
                    Full Self-Contained Bundle (STORE · zero recompression)
                  </option>
                  <option value="lightweight-relink">
                    Lightweight Relink Project (omit heavy video/audio)
                  </option>
                </select>
              </div>
            )}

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
                  disabled={isExporting}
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
                  disabled={isExporting}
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
                type="button"
                className="btn"
                disabled={isExporting}
                onClick={() => setExportModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={isExporting}
                onClick={() => void handleDownloadImageOrArchive()}
              >
                <Download size={15} />
                <span>{isExporting ? 'Rendering…' : 'Download File'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

