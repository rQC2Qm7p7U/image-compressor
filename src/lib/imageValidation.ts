export const MAX_SAFE_PIXELS = 64_000_000; // 64 MP (~256 MB raw RGBA buffer)
export const MAX_CANVAS_DIMENSION = 16_384;

export interface TargetDimensions {
    width: number;
    height: number;
    resized: boolean;
}

/**
 * Calculates target dimensions while preserving aspect ratio.
 * Constrains the longest side (width or height) to `maxDimension` when `shouldResize` is enabled,
 * so both landscape photos and tall portrait/screenshot images are bounded properly.
 */
export function calculateTargetSize(
    srcWidth: number,
    srcHeight: number,
    shouldResize: boolean,
    maxDimension: number
): TargetDimensions {
    const safeSrcW = Math.max(1, Math.round(srcWidth));
    const safeSrcH = Math.max(1, Math.round(srcHeight));
    const safeLimit = Math.max(1, Math.round(maxDimension));

    const longestSide = Math.max(safeSrcW, safeSrcH);
    if (!shouldResize || longestSide <= safeLimit) {
        return { width: safeSrcW, height: safeSrcH, resized: false };
    }

    const ratio = safeLimit / longestSide;
    return {
        width: Math.max(1, Math.round(safeSrcW * ratio)),
        height: Math.max(1, Math.round(safeSrcH * ratio)),
        resized: true,
    };
}

export function validateDimensions(width: number, height: number): void {
    if (width > MAX_CANVAS_DIMENSION || height > MAX_CANVAS_DIMENSION || width * height > MAX_SAFE_PIXELS) {
        throw new Error(
            `Image resolution (${width}×${height}) exceeds safe browser memory limit. Enable Resize in Settings.`
        );
    }
}

export type FileRejectReason = 'empty' | 'svg' | 'unsupported';

export type FileClassification =
    | { valid: true; isHeic: boolean }
    | { valid: false; reason: FileRejectReason };

const SUPPORTED_EXTENSIONS = new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.avif',
    '.heic',
    '.heif',
    '.gif',
    '.bmp',
]);

export function isHeicFile(file: Pick<File, 'name' | 'type'>): boolean {
    const lowerName = file.name.toLowerCase();
    return (
        file.type === 'image/heic' ||
        file.type === 'image/heif' ||
        lowerName.endsWith('.heic') ||
        lowerName.endsWith('.heif')
    );
}

export function classifyInputFile(file: Pick<File, 'name' | 'type' | 'size'>): FileClassification {
    if (file.size <= 0) {
        return { valid: false, reason: 'empty' };
    }

    const lowerName = file.name.toLowerCase();
    if (file.type === 'image/svg+xml' || lowerName.endsWith('.svg')) {
        return { valid: false, reason: 'svg' };
    }

    const dotIdx = lowerName.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
    const heic = isHeicFile(file);

    if (heic || file.type.startsWith('image/') || SUPPORTED_EXTENSIONS.has(ext)) {
        return { valid: true, isHeic: heic };
    }

    return { valid: false, reason: 'unsupported' };
}

/**
 * Inspects up to the first 64 KB of a file to detect animated GIF, animated WebP, or APNG
 * without decoding the entire file into memory.
 */
export async function detectAnimatedImage(file: Blob): Promise<boolean> {
    try {
        const headerBuffer = await file.slice(0, 65_536).arrayBuffer();
        const bytes = new Uint8Array(headerBuffer);
        if (bytes.length < 16) return false;

        // 1. GIF87a / GIF89a: count Graphic Control Extensions (0x21 0xF9) or Image Descriptors (0x2C)
        if (
            bytes[0] === 0x47 && // G
            bytes[1] === 0x49 && // I
            bytes[2] === 0x46 && // F
            bytes[3] === 0x38    // 8
        ) {
            let gceCount = 0;
            for (let i = 6; i < bytes.length - 2; i++) {
                if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) {
                    gceCount++;
                    if (gceCount > 1) return true;
                }
            }
            return false;
        }

        // 2. WebP: RIFF....WEBP with VP8X animation flag (bit 1 at offset 20)
        if (
            bytes[0] === 0x52 && // R
            bytes[1] === 0x49 && // I
            bytes[2] === 0x46 && // F
            bytes[3] === 0x46 && // F
            bytes[8] === 0x57 && // W
            bytes[9] === 0x45 && // E
            bytes[10] === 0x42 && // B
            bytes[11] === 0x50    // P
        ) {
            if (
                bytes.length >= 21 &&
                bytes[12] === 0x56 && // V
                bytes[13] === 0x50 && // P
                bytes[14] === 0x38 && // 8
                bytes[15] === 0x58    // X
            ) {
                return (bytes[20] & 0x02) !== 0;
            }
            return false;
        }

        // 3. APNG: PNG signature followed by an 'acTL' chunk before 'IDAT'
        if (
            bytes[0] === 0x89 &&
            bytes[1] === 0x50 && // P
            bytes[2] === 0x4e && // N
            bytes[3] === 0x47    // G
        ) {
            let offset = 8;
            while (offset + 8 <= bytes.length) {
                const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
                const chunkLen = view.getUint32(0, false);
                const t0 = bytes[offset + 4];
                const t1 = bytes[offset + 5];
                const t2 = bytes[offset + 6];
                const t3 = bytes[offset + 7];
                // 'acTL'
                if (t0 === 0x61 && t1 === 0x63 && t2 === 0x54 && t3 === 0x4c) return true;
                // 'IDAT' — animation control must appear before first IDAT
                if (t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) return false;
                offset += 12 + chunkLen;
            }
        }
    } catch {
        // Non-fatal: treat unreadable header as non-animated
    }
    return false;
}
