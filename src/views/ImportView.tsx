import React, { useRef, useState, useCallback, useMemo, useId } from 'react';
import { useAppStore, type Job } from '../store/useAppStore';
import {
    Upload,
    RefreshCw,
    CheckCircle2,
    AlertCircle,
    FileImage,
    Download,
    Trash2,
    SlidersHorizontal,
    RotateCcw,
} from 'lucide-react';
import {
    exportCompletedJobs,
    downloadBlob,
    buildOutputFilename,
    formatBytes,
} from '../lib/exportUtils';
import { useToast } from '../components/ToastContext';
import { playUISound } from '../lib/audio';

interface ImportViewProps {
    onIngestFiles: (files: File[]) => void;
    onOpenSettings: () => void;
}

export const ImportView: React.FC<ImportViewProps> = ({ onIngestFiles, onOpenSettings }) => {
    const files = useAppStore((s) => s.files);
    const settings = useAppStore((s) => s.settings);
    const clearFiles = useAppStore((s) => s.clearFiles);
    const retryFailed = useAppStore((s) => s.retryFailed);

    const fileInputId = useId();
    const dragDepthRef = useRef(0);
    const [isDragging, setIsDragging] = useState(false);
    const [isExporting, setIsExporting] = useState(false);
    const { showToast } = useToast();

    const { totalFiles, doneFiles, doneCount, errorCount, savedSavings, totalDoneOriginalSize } =
        useMemo(() => {
            const completed: Job[] = [];
            let errors = 0;
            let savings = 0;
            let doneOrigTotal = 0;

            for (const f of files) {
                if (f.status === 'done') {
                    completed.push(f);
                    doneOrigTotal += f.originalSize;
                    savings += f.originalSize - (f.compressedSize ?? f.originalSize);
                } else if (f.status === 'error') {
                    errors++;
                }
            }

            return {
                totalFiles: files.length,
                doneFiles: completed,
                doneCount: completed.length,
                errorCount: errors,
                savedSavings: savings,
                totalDoneOriginalSize: doneOrigTotal,
            };
        }, [files]);

    const completedOrFailed = doneCount + errorCount;
    const isProcessing = totalFiles > 0 && completedOrFailed < totalFiles;
    const isFinished = totalFiles > 0 && completedOrFailed === totalFiles;
    const progressPercent = totalFiles > 0 ? Math.round((completedOrFailed / totalFiles) * 100) : 0;

    const handleFileList = useCallback(
        (fileList: FileList | null) => {
            if (!fileList || fileList.length === 0) return;
            onIngestFiles(Array.from(fileList));
        },
        [onIngestFiles]
    );

    const handleManualDownloadAll = async () => {
        if (doneFiles.length === 0 || isExporting) return;
        setIsExporting(true);
        try {
            playUISound('click');
            await exportCompletedJobs(doneFiles);
        } catch (err) {
            console.error(err);
            playUISound('error');
            showToast('Failed to export compressed files.', 'error');
        } finally {
            setIsExporting(false);
        }
    };

    const handleSingleDownload = (job: Job) => {
        if (!job.outputBlob) return;
        playUISound('click');
        downloadBlob(job.outputBlob, buildOutputFilename(job.file.name, job.outputBlob.type));
    };

    const onDragEnter = (e: React.DragEvent) => {
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDragging(true);
    };

    const onDragOver = (e: React.DragEvent) => {
        e.preventDefault();
    };

    const onDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
            setIsDragging(false);
        }
    };

    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDragging(false);
        handleFileList(e.dataTransfer.files);
    };

    const dropZoneClass = `drop-zone${isDragging ? ' dragging' : ''}${isProcessing ? ' processing' : ''}`;

    return (
        <div className="import-view animate-fade-up">
            {/* Active Settings Summary Bar */}
            <div className="active-settings-bar">
                <div className="active-settings-chips" aria-label="Current compression settings">
                    <span className="setting-chip setting-chip--primary">
                        {settings.format.toUpperCase()}
                    </span>
                    <span className="setting-chip">Quality {settings.quality}%</span>
                    <span className="setting-chip">
                        {settings.resize ? `Max ${settings.maxWidth}px` : 'Original dimensions'}
                    </span>
                    {settings.keepOriginalIfLarger && (
                        <span className="setting-chip">Size guard</span>
                    )}
                    {settings.stripMetadata && (
                        <span className="setting-chip">EXIF stripped</span>
                    )}
                </div>
                <button
                    type="button"
                    className="settings-shortcut-btn"
                    onClick={() => {
                        playUISound('click');
                        onOpenSettings();
                    }}
                >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>Configure</span>
                </button>
            </div>

            {/* Accessible Native Label + Visually Hidden File Input Drop Zone */}
            <label
                htmlFor={fileInputId}
                onDragEnter={onDragEnter}
                onDragOver={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
                className={dropZoneClass}
            >
                <input
                    id={fileInputId}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp,image/heic,image/heif,.heic,.heif,.avif"
                    className="visually-hidden"
                    onChange={(e) => {
                        handleFileList(e.target.files);
                        e.target.value = '';
                    }}
                    disabled={isProcessing}
                />
                <div className="drop-zone__icon" aria-hidden="true">
                    <Upload size={32} />
                </div>
                <div className="drop-zone__copy">
                    <h2 className="drop-zone__title">Drag & Drop images here</h2>
                    <p className="drop-zone__hint">
                        click to browse, or paste from clipboard (<kbd>⌘V</kbd> / <kbd>Ctrl+V</kbd>)
                    </p>
                </div>
            </label>

            {/* Progress & Results Area */}
            {totalFiles > 0 && (
                <section className="card progress-card" aria-label="Batch compression results">
                    <div className="progress-header">
                        <div className="progress-label">
                            {isProcessing ? (
                                <RefreshCw
                                    className="spin"
                                    size={18}
                                    color="hsl(var(--color-primary))"
                                    aria-hidden="true"
                                />
                            ) : errorCount === totalFiles ? (
                                <AlertCircle
                                    size={18}
                                    color="hsl(var(--color-error))"
                                    aria-hidden="true"
                                />
                            ) : (
                                <CheckCircle2
                                    size={18}
                                    color="hsl(var(--color-success))"
                                    aria-hidden="true"
                                />
                            )}
                            <span id="compression-progress-label" className="progress-label__text">
                                {isProcessing
                                    ? 'Compressing images...'
                                    : errorCount === totalFiles
                                      ? 'Compression failed'
                                      : 'Compression complete'}
                            </span>
                        </div>
                        <span className="progress-counter">
                            {completedOrFailed} / {totalFiles}
                        </span>
                    </div>

                    {/* Semantic native <progress> bar */}
                    <div className="progress-bar-wrapper">
                        <progress
                            className={`compression-progress${isFinished && doneCount > 0 ? ' is-done' : ''}${isFinished && doneCount === 0 ? ' is-error' : ''}`}
                            value={completedOrFailed}
                            max={totalFiles}
                            aria-labelledby="compression-progress-label"
                        />
                        <span className="progress-percent">{progressPercent}%</span>
                    </div>

                    {/* Per-file list */}
                    <ul className="progress-files" role="list">
                        {files.map((f) => {
                            const deltaPct =
                                f.status === 'done' &&
                                f.compressedSize != null &&
                                f.originalSize > 0
                                    ? Math.round(
                                          ((f.compressedSize - f.originalSize) / f.originalSize) *
                                              100
                                      )
                                    : null;

                            return (
                                <li
                                    key={f.id}
                                    className={`progress-file progress-file--${f.status}`}
                                >
                                    <div className="progress-file__icon" aria-hidden="true">
                                        {f.status === 'done' && <CheckCircle2 size={14} />}
                                        {f.status === 'error' && <AlertCircle size={14} />}
                                        {(f.status === 'processing' || f.status === 'waiting') && (
                                            <FileImage size={14} />
                                        )}
                                    </div>
                                    <div className="progress-file__info">
                                        <span className="progress-file__name" title={f.file.name}>
                                            {f.file.name}
                                        </span>
                                        {f.status === 'error' && f.error && (
                                            <span className="progress-file__subtext progress-file__subtext--error">
                                                {f.error}
                                            </span>
                                        )}
                                        {f.status === 'done' && f.warning && (
                                            <span className="progress-file__subtext progress-file__subtext--warn">
                                                {f.warning}
                                            </span>
                                        )}
                                    </div>
                                    <span className="progress-file__size">
                                        {formatBytes(f.originalSize)}
                                        {f.status === 'done' && f.compressedSize != null && (
                                            <>
                                                {' → '}
                                                {formatBytes(f.compressedSize)}
                                                {f.keptOriginal ? (
                                                    <span className="progress-file__badge">
                                                        Original kept
                                                    </span>
                                                ) : (
                                                    deltaPct !== null && (
                                                        <span className="progress-file__delta">
                                                            {' '}
                                                            ({deltaPct > 0 ? `+${deltaPct}` : deltaPct}%)
                                                        </span>
                                                    )
                                                )}
                                            </>
                                        )}
                                    </span>
                                    {f.status === 'done' && f.outputBlob && (
                                        <button
                                            type="button"
                                            className="btn icon-btn progress-file__download"
                                            onClick={() => handleSingleDownload(f)}
                                            aria-label={`Download ${f.file.name}`}
                                            title={`Download ${buildOutputFilename(f.file.name, f.outputBlob.type)}`}
                                        >
                                            <Download size={14} aria-hidden="true" />
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>

                    {/* Footer Summary & Explicit Controls */}
                    {isFinished && (
                        <div className="progress-footer">
                            <div className="progress-stats">
                                {doneCount > 0 && (
                                    <span>
                                        {savedSavings > 0 ? (
                                            <>
                                                Saved <strong>{formatBytes(savedSavings)}</strong> (
                                                {totalDoneOriginalSize > 0
                                                    ? (
                                                          (savedSavings / totalDoneOriginalSize) *
                                                          100
                                                      ).toFixed(1)
                                                    : '0'}
                                                %)
                                            </>
                                        ) : savedSavings === 0 ? (
                                            'Already at optimal size'
                                        ) : (
                                            `Increased by ${formatBytes(Math.abs(savedSavings))}`
                                        )}
                                    </span>
                                )}
                                {errorCount > 0 && (
                                    <span className="progress-stats__errors">
                                        {errorCount} failed
                                    </span>
                                )}
                            </div>

                            <div className="progress-actions">
                                {errorCount > 0 && (
                                    <button
                                        type="button"
                                        className="btn btn-sm"
                                        onClick={() => {
                                            playUISound('click');
                                            retryFailed();
                                        }}
                                    >
                                        <RotateCcw size={14} aria-hidden="true" />
                                        <span>Retry failed</span>
                                    </button>
                                )}
                                {doneCount > 0 && (
                                    <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        disabled={isExporting}
                                        onClick={handleManualDownloadAll}
                                    >
                                        <Download size={14} aria-hidden="true" />
                                        <span>
                                            {doneCount > 1
                                                ? `Download ZIP (${doneCount})`
                                                : 'Download'}
                                        </span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => {
                                        playUISound('click');
                                        clearFiles();
                                    }}
                                >
                                    <Trash2 size={14} aria-hidden="true" />
                                    <span>Clear</span>
                                </button>
                            </div>
                        </div>
                    )}
                </section>
            )}
        </div>
    );
};
