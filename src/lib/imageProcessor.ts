import type { Job } from '../store/useAppStore';
import { sanitizeSettings, type Settings } from './settingsValidation';
import {
    detectAnimatedImage,
    inspectImageHeader,
    type DetectedImageFormat,
} from './imageValidation';

/** Prevent spawning too many workers even on high-core machines */
const MAX_CONCURRENCY_CAP = 4;
const FALLBACK_CONCURRENCY = 2;
/** Cap concurrent main-thread HEIC conversions to keep UI responsive */
const MAX_HEIC_CONCURRENCY = 2;
/** Per-file worker timeout to recover from hung WASM codecs */
const WORKER_TIMEOUT_MS = 60_000;
const HEIC_TIMEOUT_MS = 30_000;

const MAX_CONCURRENCY =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? Math.max(1, Math.min(MAX_CONCURRENCY_CAP, navigator.hardwareConcurrency - 1))
        : FALLBACK_CONCURRENCY;

export class Semaphore {
    private active = 0;
    private readonly waiting: Array<() => void> = [];
    private readonly limit: number;

    constructor(limit: number) {
        this.limit = Math.max(1, limit);
    }

    async run<T>(fn: () => Promise<T>): Promise<T> {
        if (this.active >= this.limit) {
            await new Promise<void>((resolve) => this.waiting.push(resolve));
        }
        this.active++;
        try {
            return await fn();
        } finally {
            this.active--;
            const next = this.waiting.shift();
            if (next) next();
        }
    }
}

export interface WorkerHandle {
    postMessage(message: unknown): void;
    addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
    terminate(): void;
}

export class WorkerPool<W extends WorkerHandle = Worker> {
    private workers = new Set<W>();
    private idleWorkers: W[] = [];
    private queue: Array<(worker: W) => void> = [];
    private readonly maxSize: number;
    private readonly factory: () => W;

    constructor(
        maxSize: number,
        factory: () => W = () =>
            new Worker(new URL('../workers/processor.worker.ts', import.meta.url), {
                type: 'module',
            }) as unknown as W
    ) {
        this.maxSize = Math.max(1, maxSize);
        this.factory = factory;
    }

    private acquireWorker(): W | null {
        if (this.idleWorkers.length > 0) {
            return this.idleWorkers.pop()!;
        }
        if (this.workers.size < this.maxSize) {
            const worker = this.factory();
            this.workers.add(worker);
            return worker;
        }
        return null;
    }

    /** Terminates and evicts a broken or timed-out worker so a fresh one replaces it */
    evict(worker: W): void {
        if (this.workers.delete(worker)) {
            this.idleWorkers = this.idleWorkers.filter((w) => w !== worker);
            try {
                worker.terminate();
            } catch {
                // Ignore termination errors
            }
        }
    }

    run<T>(task: (worker: W, evictSelf: () => void) => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const execute = async (worker: W) => {
                let evicted = false;
                const evictSelf = () => {
                    evicted = true;
                    this.evict(worker);
                };

                try {
                    const result = await task(worker, evictSelf);
                    resolve(result);
                } catch (err) {
                    reject(err);
                } finally {
                    if (!evicted && this.workers.has(worker)) {
                        this.idleWorkers.push(worker);
                    }
                    this.processQueue();
                }
            };

            const worker = this.acquireWorker();
            if (worker) {
                void execute(worker);
            } else {
                this.queue.push(execute);
            }
        });
    }

    private processQueue(): void {
        while (this.queue.length > 0) {
            const worker = this.acquireWorker();
            if (!worker) break;
            const execute = this.queue.shift()!;
            void execute(worker);
        }
    }

    get activeWorkerCount(): number {
        return this.workers.size;
    }

    terminate(): void {
        this.queue.length = 0;
        this.workers.forEach((w) => w.terminate());
        this.workers.clear();
        this.idleWorkers = [];
    }
}

// Singleton instances (lazy: 0 threads spawned until first image is dropped)
export const imageEngine = new WorkerPool(MAX_CONCURRENCY);
const heicSemaphore = new Semaphore(MAX_HEIC_CONCURRENCY);

// Cleanup workers on HMR to prevent leaks during development
if (import.meta.hot) {
    import.meta.hot.dispose(() => imageEngine.terminate());
}

export interface CompressResult {
    blob: Blob;
    keptOriginal: boolean;
    warning?: string;
}

const WEB_SAFE_ORIGINAL_FORMATS: Partial<Record<DetectedImageFormat, string>> = {
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
};

async function convertHeicBlob(file: File): Promise<Blob> {
    return heicSemaphore.run(async () => {
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeoutError = new Error(
                'HEIC conversion timed out (file may be too large or corrupted)'
            );
            const timeoutPromise = new Promise<never>((_, reject) => {
                timeoutId = setTimeout(() => reject(timeoutError), HEIC_TIMEOUT_MS);
            });

            const heic2anyModule = await import('heic2any');
            const heic2any = heic2anyModule.default;

            // High-quality intermediate JPEG avoids generation loss while staying 10x faster than PNG toBlob
            const converted = await Promise.race([
                heic2any({ blob: file, toType: 'image/jpeg', quality: 0.96 }),
                timeoutPromise,
            ]);
            return Array.isArray(converted) ? converted[0] : converted;
        } catch (err) {
            console.error('Failed to convert HEIC', err);
            throw new Error(err instanceof Error ? err.message : 'Failed to parse HEIC file');
        } finally {
            if (timeoutId) {
                clearTimeout(timeoutId);
            }
        }
    });
}

export const compressImage = async (job: Job, rawSettings: Settings): Promise<CompressResult> => {
    const settings = sanitizeSettings(rawSettings);

    // Verify true binary magic bytes & header dimensions BEFORE running decoders
    const header = await inspectImageHeader(job.file);
    const isHeic = header.format === 'heic';
    const isAnimated =
        header.isAnimated || (!isHeic ? await detectAnimatedImage(job.file) : false);

    // Run HEIC decoding before acquiring a WorkerPool slot so worker threads aren't blocked idle
    const fileToProcess: File | Blob = isHeic ? await convertHeicBlob(job.file) : job.file;

    const { blob, resized } = await imageEngine.run((worker, evictSelf) => {
        return new Promise<{ blob: Blob; resized: boolean }>((resolve, reject) => {
            const timeoutId = setTimeout(() => {
                cleanup();
                evictSelf();
                reject(new Error('Compression timed out in worker'));
            }, WORKER_TIMEOUT_MS);

            const cleanup = () => {
                clearTimeout(timeoutId);
                worker.removeEventListener('message', messageHandler as EventListener);
                worker.removeEventListener('error', errorHandler as EventListener);
                worker.removeEventListener('messageerror', messageErrorHandler as EventListener);
            };

            const errorHandler = (err: ErrorEvent) => {
                cleanup();
                evictSelf();
                reject(new Error(err.message || 'Worker runtime error'));
            };

            const messageErrorHandler = () => {
                cleanup();
                evictSelf();
                reject(new Error('Failed to deserialize worker message'));
            };

            const messageHandler = (e: MessageEvent) => {
                if (!e.data || typeof e.data !== 'object') return;
                const { id, status, blob: workerBlob, resized: wasResized, error } = e.data;
                if (id !== job.id) return;

                cleanup();
                if (status === 'done' && workerBlob instanceof Blob) {
                    const expectedType =
                        settings.format === 'jpeg'
                            ? 'image/jpeg'
                            : settings.format === 'avif'
                              ? 'image/avif'
                              : 'image/webp';
                    const typedBlob = new Blob([workerBlob], {
                        type: expectedType,
                    });
                    resolve({ blob: typedBlob, resized: Boolean(wasResized) });
                } else {
                    reject(new Error(typeof error === 'string' && error ? error : 'Compression failed'));
                }
            };

            worker.addEventListener('message', messageHandler as EventListener);
            worker.addEventListener('error', errorHandler as EventListener);
            worker.addEventListener('messageerror', messageErrorHandler as EventListener);
            worker.postMessage({ id: job.id, file: fileToProcess, settings });
        });
    });

    const verifiedOriginalMime = WEB_SAFE_ORIGINAL_FORMATS[header.format];
    const blockedByMetadataPolicy = settings.stripMetadata && header.hasMetadata;

    // Smart Size Guard: never bloat an already-optimized web image unless resizing, converting HEIC,
    // or stripping embedded EXIF/XMP metadata under Privacy-First mode.
    const canKeepOriginal =
        !isHeic &&
        !resized &&
        settings.keepOriginalIfLarger &&
        !blockedByMetadataPolicy &&
        Boolean(verifiedOriginalMime) &&
        blob.size >= job.file.size;

    if (canKeepOriginal && verifiedOriginalMime) {
        return {
            blob: new Blob([job.file], { type: verifiedOriginalMime }),
            keptOriginal: true,
            warning: header.hasMetadata ? 'Original kept (EXIF metadata preserved)' : undefined,
        };
    }

    return {
        blob,
        keptOriginal: false,
        warning: isAnimated ? 'Animated image flattened to static first frame' : undefined,
    };
};
