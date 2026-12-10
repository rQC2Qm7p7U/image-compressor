import { useEffect } from 'react';
import { useAppStore } from '../store/useAppStore';
import { compressImage } from './imageProcessor';
import { exportCompletedJobs, formatBytes } from './exportUtils';
import { playUISound } from './audio';
import { useToast } from '../components/ToastContext';

const inFlightJobKeys = new Set<string>();

/**
 * Dispatches any 'waiting' jobs in the store to `compressImage` (backed by WorkerPool & HEIC semaphore).
 * Runs outside view components so tab navigation never interrupts or orphans active jobs.
 */
export function pumpCompressionQueue(): void {
    const { files, settings, batchId, updateJob } = useAppStore.getState();
    const waitingJobs = files.filter((f) => f.status === 'waiting');
    if (waitingJobs.length === 0) return;

    const settingsSnapshot = { ...settings };
    const waitingIds = new Set<string>();

    for (const job of waitingJobs) {
        const key = `${batchId}:${job.id}`;
        if (!inFlightJobKeys.has(key)) {
            inFlightJobKeys.add(key);
            waitingIds.add(job.id);
        }
    }

    if (waitingIds.size === 0) return;

    // Transition all newly scheduled jobs to 'processing' in a single store update
    useAppStore.setState((state) => {
        if (state.batchId !== batchId) return state;
        return {
            files: state.files.map((f) =>
                waitingIds.has(f.id)
                    ? { ...f, status: 'processing' as const, error: undefined }
                    : f
            ),
        };
    });

    for (const job of waitingJobs) {
        if (!waitingIds.has(job.id)) continue;
        const key = `${batchId}:${job.id}`;

        void compressImage(job, settingsSnapshot)
            .then((result) => {
                updateJob(
                    job.id,
                    {
                        status: 'done',
                        outputBlob: result.blob,
                        compressedSize: result.blob.size,
                        keptOriginal: result.keptOriginal,
                        warning: result.warning,
                    },
                    batchId
                );
            })
            .catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : 'Unknown compression error';
                updateJob(
                    job.id,
                    {
                        status: 'error',
                        error: msg,
                    },
                    batchId
                );
            })
            .finally(() => {
                inFlightJobKeys.delete(key);
            });
    }
}

/**
 * App-level hook mounted once in `App.tsx` (never unmounts on tab switches).
 * Drives the background compression queue and triggers completion toast + auto-download.
 */
export function useBatchOrchestrator(): void {
    const files = useAppStore((s) => s.files);
    const batchId = useAppStore((s) => s.batchId);
    const autoDownloadedBatchId = useAppStore((s) => s.autoDownloadedBatchId);
    const markBatchDownloaded = useAppStore((s) => s.markBatchDownloaded);
    const { showToast } = useToast();

    // 1. Pump waiting jobs whenever files or batchId change
    useEffect(() => {
        if (files.some((f) => f.status === 'waiting')) {
            pumpCompressionQueue();
        }
    }, [files, batchId]);

    // 2. Handle batch completion (toast + sound + auto-download) independently of active tab
    useEffect(() => {
        if (files.length === 0) return;
        if (autoDownloadedBatchId === batchId) return;

        const hasPending = files.some((f) => f.status === 'waiting' || f.status === 'processing');
        if (hasPending) return;

        markBatchDownloaded(batchId);

        const doneFiles = files.filter((f) => f.status === 'done');
        const errorCount = files.filter((f) => f.status === 'error').length;

        if (doneFiles.length === 0) {
            playUISound('error');
            showToast('Compression failed for all selected files.', 'error');
            return;
        }

        let originalTotal = 0;
        let compressedTotal = 0;
        for (const f of doneFiles) {
            originalTotal += f.originalSize;
            compressedTotal += f.compressedSize ?? f.originalSize;
        }
        const saved = originalTotal - compressedTotal;

        void exportCompletedJobs(doneFiles)
            .then(() => {
                let msg = `${doneFiles.length} file${doneFiles.length > 1 ? 's' : ''} ready! `;
                if (originalTotal > 0) {
                    if (saved > 0) {
                        const pct = ((saved / originalTotal) * 100).toFixed(1);
                        msg += `Saved ${formatBytes(saved)} (${pct}%).`;
                    } else if (saved === 0) {
                        msg += 'Already optimally compressed.';
                    } else {
                        msg += `Size increased by ${formatBytes(Math.abs(saved))}.`;
                    }
                }
                if (errorCount > 0) {
                    msg += ` (${errorCount} failed)`;
                }
                playUISound('success');
                showToast(msg, 'success');
            })
            .catch((err) => {
                console.error('Export error:', err);
                playUISound('error');
                showToast('Compressed successfully, click Download to save files.', 'error');
            });
    }, [files, batchId, autoDownloadedBatchId, markBatchDownloaded, showToast]);
}
