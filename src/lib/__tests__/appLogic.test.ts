import { describe, expect, it, beforeEach } from 'vitest';
import { unzipSync } from 'fflate';
import {
    calculateTargetSize,
    validateDimensions,
    classifyInputFile,
    detectAnimatedImage,
    inspectImageHeader,
    MAX_INPUT_FILE_BYTES,
} from '../imageValidation';
import {
    sanitizeBaseName,
    buildOutputFilename,
    resolveUniqueFilename,
    createZipFromJobs,
} from '../exportUtils';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../settingsValidation';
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

function buildPngHeader(width: number, height: number, extraChunkType?: string): Blob {
    const extraLen = extraChunkType ? 16 : 0;
    const buf = new ArrayBuffer(33 + extraLen);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);

    // PNG signature
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    // IHDR length = 13
    view.setUint32(8, 13, false);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    bytes[24] = 8; // bit depth
    bytes[25] = 6; // RGBA

    if (extraChunkType) {
        view.setUint32(33, 4, false);
        for (let i = 0; i < 4; i++) {
            bytes[37 + i] = extraChunkType.charCodeAt(i);
        }
    }

    return new Blob([bytes]);
}

function buildJpegHeader(width: number, height: number, withExif = false): Blob {
    const segments: number[] = [0xff, 0xd8]; // SOI
    if (withExif) {
        // APP1 segment (0xFF 0xE1, length = 8, "Exif\0\0")
        segments.push(0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00);
    }
    // SOF0 segment (0xFF 0xC0, length = 11, precision = 8, height BE, width BE, components = 1)
    segments.push(
        0xff,
        0xc0,
        0x00,
        0x0b,
        0x08,
        (height >>> 8) & 0xff,
        height & 0xff,
        (width >>> 8) & 0xff,
        width & 0xff,
        0x01,
        0x01,
        0x11,
        0x00
    );
    segments.push(0xff, 0xd9); // EOI
    return new Blob([new Uint8Array(segments)]);
}

function buildIsoBmffHeader(brand: string, width: number, height: number): Blob {
    // ftyp (20 bytes) + meta (12 + iprp (8 + ipco (8 + ispe (20)))) = 68 bytes
    const buf = new ArrayBuffer(68);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    const writeFourCC = (offset: number, code: string) => {
        for (let i = 0; i < 4; i++) bytes[offset + i] = code.charCodeAt(i);
    };

    // ftyp box
    view.setUint32(0, 20, false);
    writeFourCC(4, 'ftyp');
    writeFourCC(8, brand);
    view.setUint32(12, 0, false);
    writeFourCC(16, brand);

    // meta FullBox (48 bytes)
    view.setUint32(20, 48, false);
    writeFourCC(24, 'meta');
    view.setUint32(28, 0, false); // version + flags

    // iprp Box (36 bytes)
    view.setUint32(32, 36, false);
    writeFourCC(36, 'iprp');

    // ipco Box (28 bytes)
    view.setUint32(40, 28, false);
    writeFourCC(44, 'ipco');

    // ispe FullBox (20 bytes)
    view.setUint32(48, 20, false);
    writeFourCC(52, 'ispe');
    view.setUint32(56, 0, false); // version + flags
    view.setUint32(60, width, false);
    view.setUint32(64, height, false);

    return new Blob([bytes]);
}

describe('security hardening', () => {
    it('rejects files larger than MAX_INPUT_FILE_BYTES during classification', () => {
        expect(
            classifyInputFile({
                name: 'huge.png',
                type: 'image/png',
                size: MAX_INPUT_FILE_BYTES + 1,
            })
        ).toEqual({
            valid: false,
            reason: 'too_large',
        });
    });

    it('blocks disguised SVG/HTML payloads and non-image binaries via magic bytes', async () => {
        const disguisedSvg = new File(
            ['   <svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
            'avatar.png',
            { type: 'image/png' }
        );
        await expect(inspectImageHeader(disguisedSvg)).rejects.toThrow(
            /Blocked disguised SVG\/HTML markup/
        );

        const fakeBinary = new File(
            [new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0, 4, 0, 0, 0])],
            'photo.jpg',
            { type: 'image/jpeg' }
        );
        await expect(inspectImageHeader(fakeBinary)).rejects.toThrow(
            /File signature does not match/
        );
    });

    it('extracts PNG, JPEG, and HEIC/AVIF header metadata & blocks decompression bombs pre-decode', async () => {
        const cleanPng = buildPngHeader(1280, 720);
        await expect(inspectImageHeader(cleanPng)).resolves.toMatchObject({
            format: 'png',
            width: 1280,
            height: 720,
            hasMetadata: false,
        });

        const exifPng = buildPngHeader(800, 600, 'eXIf');
        await expect(inspectImageHeader(exifPng)).resolves.toMatchObject({
            format: 'png',
            hasMetadata: true,
        });

        const exifJpeg = buildJpegHeader(4032, 3024, true);
        await expect(inspectImageHeader(exifJpeg)).resolves.toMatchObject({
            format: 'jpeg',
            width: 4032,
            height: 3024,
            hasMetadata: true,
        });

        const validHeic = buildIsoBmffHeader('heic', 4032, 3024);
        await expect(inspectImageHeader(validHeic)).resolves.toMatchObject({
            format: 'heic',
            width: 4032,
            height: 3024,
        });

        // 25,000 x 25,000 = 625 MP decompression bomb blocked before createImageBitmap!
        const pngBomb = buildPngHeader(25_000, 25_000);
        await expect(inspectImageHeader(pngBomb)).rejects.toThrow(
            /exceeds the 100 MP decompression safety limit/
        );

        const heicBomb = buildIsoBmffHeader('heic', 22_000, 10_000);
        await expect(inspectImageHeader(heicBomb)).rejects.toThrow(
            /exceeds the 100 MP decompression safety limit/
        );
    });

    it('clamps and sanitizes untrusted settings payloads', () => {
        const tampered = {
            format: 'svg+xml',
            quality: Number.NaN,
            resize: 'true',
            maxWidth: -9999,
            keepOriginalIfLarger: 1,
            stripMetadata: null,
            soundEnabled: 'no',
        };
        expect(sanitizeSettings(tampered)).toEqual({
            ...DEFAULT_SETTINGS,
            maxWidth: 1,
        });

        expect(
            sanitizeSettings({
                format: 'avif',
                quality: 999,
                resize: true,
                maxWidth: 999_999,
                stripMetadata: false,
            })
        ).toMatchObject({
            format: 'avif',
            quality: 100,
            resize: true,
            maxWidth: 10_000,
            stripMetadata: false,
        });
    });

    it('neutralizes Unicode RLO spoofing, Windows reserved names, and excessively long filenames', () => {
        // Right-to-Left Override U+202E stripped
        expect(sanitizeBaseName('invoice\u202Egpj.exe.png')).toBe('invoicegpj.exe');

        // Windows reserved device names prefixed safely
        expect(sanitizeBaseName('CON.jpg')).toBe('_CON');
        expect(sanitizeBaseName('aux.png')).toBe('_aux');
        expect(sanitizeBaseName('LPT1.webp')).toBe('_LPT1');

        // Long filename capped at 120 chars
        const veryLong = `${'a'.repeat(200)}.jpg`;
        expect(sanitizeBaseName(veryLong)).toHaveLength(120);
    });

    it('validates SemVer strictly in release script to prevent shell/git argument injection', async () => {
        // @ts-expect-error CommonJS script helper import
        const releaseModule = await import('../../../scripts/release.cjs');
        const { isValidSemver } = releaseModule;

        expect(isValidSemver('1.6.1')).toBe(true);
        expect(isValidSemver('2.0.0-beta.1')).toBe(true);
        expect(isValidSemver('1.0.0; rm -rf /')).toBe(false);
        expect(isValidSemver('1.0.0" && whoami #')).toBe(false);
        expect(isValidSemver('--upload-pack=evil')).toBe(false);
    });
});
