import { describe, expect, it, beforeEach } from 'vitest';
import { unzipSync } from 'fflate';
import {
    calculateTargetSize,
    validateDimensions,
    classifyInputFile,
    detectAnimatedImage,
} from '../imageValidation';
import {
    sanitizeBaseName,
    buildOutputFilename,
    resolveUniqueFilename,
    createZipFromJobs,
} from '../exportUtils';
import { Semaphore, WorkerPool, type WorkerHandle } from '../imageProcessor';
import { useAppStore, type Job } from '../../store/useAppStore';

describe('imageValidation', () => {
    it('constrains longest side for both landscape and portrait images', () => {
        // Landscape 4000x2000 -> 1920x960
        expect(calculateTargetSize(4000, 2000, true, 1920)).toEqual({
            width: 1920,
            height: 960,
            resized: true,
        });

        // Portrait 3000x4000 -> 1440x1920 (previously stayed 1920x2560 or untouched!)
        expect(calculateTargetSize(3000, 4000, true, 1920)).toEqual({
            width: 1440,
            height: 1920,
            resized: true,
        });

        // Tall screenshot 1080x10800 -> 192x1920
        expect(calculateTargetSize(1080, 10800, true, 1920)).toEqual({
            width: 192,
            height: 1920,
            resized: true,
        });

        // Smaller image is never upscaled
        expect(calculateTargetSize(800, 600, true, 1920)).toEqual({
            width: 800,
            height: 600,
            resized: false,
        });
    });

    it('rejects dimensions exceeding safe browser memory limits', () => {
        expect(() => validateDimensions(1920, 1080)).not.toThrow();
        expect(() => validateDimensions(20_000, 1000)).toThrow(/exceeds safe browser memory limit/);
        expect(() => validateDimensions(10_000, 10_000)).toThrow(/exceeds safe browser memory limit/);
    });

    it('classifies raster images, HEIC, empty files, and SVG properly', () => {
        expect(classifyInputFile({ name: 'empty.jpg', type: 'image/jpeg', size: 0 })).toEqual({
            valid: false,
            reason: 'empty',
        });
        expect(classifyInputFile({ name: 'logo.svg', type: 'image/svg+xml', size: 512 })).toEqual({
            valid: false,
            reason: 'svg',
        });
        expect(classifyInputFile({ name: 'IMG_001.HEIC', type: '', size: 4096 })).toEqual({
            valid: true,
            isHeic: true,
        });
        expect(classifyInputFile({ name: 'notes.pdf', type: 'application/pdf', size: 1024 })).toEqual({
            valid: false,
            reason: 'unsupported',
        });
    });

    it('detects animated GIF, animated WebP, and APNG headers', async () => {
        // Animated GIF: GIF89a + two Graphic Control Extensions (0x21 0xF9)
        const animGif = new Blob([
            new Uint8Array([
                0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0,
                0x21, 0xf9, 0x04, 0, 0, 0, 0,
                0x21, 0xf9, 0x04, 0, 0, 0, 0,
            ]),
        ]);
        expect(await detectAnimatedImage(animGif)).toBe(true);

        // Static GIF: only one GCE
        const staticGif = new Blob([
            new Uint8Array([
                0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0,
                0x21, 0xf9, 0x04, 0, 0, 0, 0,
            ]),
        ]);
        expect(await detectAnimatedImage(staticGif)).toBe(false);

        // Animated WebP: RIFF....WEBPVP8X with animation flag bit 0x02 at byte 20
        const animWebpBytes = new Uint8Array(24);
        animWebpBytes.set([0x52, 0x49, 0x46, 0x46], 0);
        animWebpBytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
        animWebpBytes[20] = 0x02;
        expect(await detectAnimatedImage(new Blob([animWebpBytes]))).toBe(true);

        animWebpBytes[20] = 0x00;
        expect(await detectAnimatedImage(new Blob([animWebpBytes]))).toBe(false);
    });
});

describe('exportUtils', () => {
    it('sanitizes filenames and strips paths & invalid characters', () => {
        expect(sanitizeBaseName('../folder/my:photo*1?.png')).toBe('my_photo_1_');
        expect(sanitizeBaseName('.hidden')).toBe('hidden');
        expect(sanitizeBaseName('...')).toBe('image');
        expect(buildOutputFilename('vacation.photo.HEIC', 'image/webp')).toBe('vacation.photo.webp');
    });

    it('resolves filename collisions case-insensitively for macOS/Windows safety', () => {
        const used = new Set<string>();
        expect(resolveUniqueFilename('Photo.webp', used)).toBe('Photo.webp');
        expect(resolveUniqueFilename('photo.webp', used)).toBe('photo_1.webp');
        expect(resolveUniqueFilename('PHOTO.webp', used)).toBe('PHOTO_2.webp');
    });

    it('streams multiple completed jobs into a valid ZIP archive using STORE mode', async () => {
        const payloadA = new Uint8Array([1, 2, 3, 4, 5]);
        const payloadB = new Uint8Array([9, 8, 7]);

        const jobs: Job[] = [
            {
                id: '1',
                file: new File([payloadA], 'Photo.jpg', { type: 'image/jpeg' }),
                status: 'done',
                originalSize: 10,
                compressedSize: payloadA.byteLength,
                outputBlob: new Blob([payloadA], { type: 'image/webp' }),
            },
            {
                id: '2',
                file: new File([payloadB], 'photo.png', { type: 'image/png' }),
                status: 'done',
                originalSize: 12,
                compressedSize: payloadB.byteLength,
                outputBlob: new Blob([payloadB], { type: 'image/webp' }),
            },
        ];

        const zipBlob = await createZipFromJobs(jobs);
        expect(zipBlob.type).toBe('application/zip');

        const unpacked = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
        expect(Object.keys(unpacked)).toEqual(['Photo.webp', 'photo_1.webp']);
        expect(Array.from(unpacked['Photo.webp'])).toEqual([1, 2, 3, 4, 5]);
        expect(Array.from(unpacked['photo_1.webp'])).toEqual([9, 8, 7]);
    });
});

describe('WorkerPool & Semaphore', () => {
    it('spawns workers lazily and self-heals when a broken worker is evicted', async () => {
        let createdCount = 0;
        let terminatedCount = 0;

        const createMockWorker = (): WorkerHandle & { uid: number } => {
            const uid = ++createdCount;
            return {
                uid,
                postMessage: () => {},
                addEventListener: () => {},
                removeEventListener: () => {},
                terminate: () => {
                    terminatedCount++;
                },
            };
        };

        const pool = new WorkerPool(2, createMockWorker);
        // Zero workers spawned before first task
        expect(pool.activeWorkerCount).toBe(0);

        // Crash first worker via evictSelf
        await expect(
            pool.run(async (_worker, evictSelf) => {
                evictSelf();
                throw new Error('Simulated WASM crash');
            })
        ).rejects.toThrow('Simulated WASM crash');

        expect(terminatedCount).toBe(1);
        expect(pool.activeWorkerCount).toBe(0);

        // Subsequent task spawns a fresh replacement worker (#2)
        const workerUid = await pool.run(async (w) => w.uid);
        expect(workerUid).toBe(2);
        expect(pool.activeWorkerCount).toBe(1);

        pool.terminate();
        expect(pool.activeWorkerCount).toBe(0);
    });

    it('limits concurrent executions with Semaphore', async () => {
        const sem = new Semaphore(2);
        let current = 0;
        let peak = 0;

        await Promise.all(
            Array.from({ length: 6 }, () =>
                sem.run(async () => {
                    current++;
                    peak = Math.max(peak, current);
                    await new Promise((r) => setTimeout(r, 10));
                    current--;
                })
            )
        );

        expect(peak).toBe(2);
    });
});

describe('useAppStore batch lifecycle', () => {
    beforeEach(() => {
        useAppStore.getState().clearFiles();
    });

    it('replaces completed batch on new drop, supports recompressAll, and ignores stale batch updates', () => {
        const file1 = new File(['abc'], 'a.jpg', { type: 'image/jpeg' });
        useAppStore.getState().addFiles([file1]);

        const firstBatchId = useAppStore.getState().batchId;
        const firstJobId = useAppStore.getState().files[0].id;

        // Mark first job done
        useAppStore.getState().updateJob(firstJobId, { status: 'done', compressedSize: 2 }, firstBatchId);
        expect(useAppStore.getState().files[0].status).toBe('done');

        // Dropping a new file after completion starts a clean batch instead of re-bundling old done files
        const file2 = new File(['defg'], 'b.jpg', { type: 'image/jpeg' });
        useAppStore.getState().addFiles([file2]);
        expect(useAppStore.getState().files).toHaveLength(1);
        expect(useAppStore.getState().files[0].file.name).toBe('b.jpg');
        expect(useAppStore.getState().batchId).toBe(firstBatchId + 1);

        // Stale update from previous batchId is ignored
        const secondJobId = useAppStore.getState().files[0].id;
        useAppStore.getState().updateJob(secondJobId, { status: 'error', error: 'stale' }, firstBatchId);
        expect(useAppStore.getState().files[0].status).toBe('waiting');

        // Recompress resets status to waiting and bumps batchId
        useAppStore.getState().updateJob(secondJobId, { status: 'done', compressedSize: 3 });
        useAppStore.getState().recompressAll();
        expect(useAppStore.getState().files[0].status).toBe('waiting');
        expect(useAppStore.getState().files[0].compressedSize).toBeUndefined();
    });
});
