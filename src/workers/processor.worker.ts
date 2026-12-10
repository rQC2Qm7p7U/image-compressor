/// <reference lib="webworker" />
import { calculateTargetSize, validateDimensions } from '../lib/imageValidation';

type AvifEncodeFn = typeof import('@jsquash/avif/encode').default;

let avifEncoderPromise: Promise<AvifEncodeFn> | null = null;

/**
 * Lazily loads only the AVIF encoder submodule on first AVIF request.
 * Avoids pulling in `avif_dec.wasm` (~1.17 MB) and saves ~3.5 MB WASM memory when using WebP/JPEG.
 */
function getAvifEncoder(): Promise<AvifEncodeFn> {
    if (!avifEncoderPromise) {
        avifEncoderPromise = import('@jsquash/avif/encode')
            .then((mod) => mod.default)
            .catch((err) => {
                avifEncoderPromise = null;
                throw err;
            });
    }
    return avifEncoderPromise;
}

self.onmessage = async (e: MessageEvent) => {
    const { id, file, settings } = e.data;
    let bitmap: ImageBitmap | null = null;

    try {
        // 1. Decode honoring EXIF orientation
        bitmap = await createImageBitmap(file as ImageBitmapSource, { imageOrientation: 'from-image' });
        const { width, height, resized } = calculateTargetSize(
            bitmap.width,
            bitmap.height,
            Boolean(settings.resize),
            Number(settings.maxWidth) || 1920
        );

        // Guard against extreme resolutions that would OOM the browser tab
        validateDimensions(width, height);

        // 2. Resize & draw onto OffscreenCanvas
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not acquire OffscreenCanvas 2D context');

        // Fill white background for JPEG (no alpha channel support)
        if (settings.format === 'jpeg') {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, width, height);
        }

        ctx.drawImage(bitmap, 0, 0, width, height);

        // Free decoded bitmap memory immediately before allocating encoded buffers
        bitmap.close();
        bitmap = null;

        // 3. Encode
        let resultBlob: Blob;

        if (settings.format === 'avif') {
            const encodeAvif = await getAvifEncoder();
            const imageData = ctx.getImageData(0, 0, width, height);
            const resultBuffer = await encodeAvif(imageData, { quality: settings.quality });
            resultBlob = new Blob([resultBuffer], { type: 'image/avif' });
        } else {
            const mimeType = settings.format === 'jpeg' ? 'image/jpeg' : 'image/webp';
            resultBlob = await canvas.convertToBlob({
                type: mimeType,
                quality: Math.min(1, Math.max(0.01, settings.quality / 100)),
            });
        }

        // 4. Return Blob
        self.postMessage({ id, status: 'done', blob: resultBlob, resized });
    } catch (error: unknown) {
        console.error('Worker error:', error);
        const msg = error instanceof Error ? error.message : 'Unknown worker error';
        self.postMessage({ id, status: 'error', error: msg });
    } finally {
        if (bitmap) {
            bitmap.close();
        }
    }
};
