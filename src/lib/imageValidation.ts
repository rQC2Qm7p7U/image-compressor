export const MAX_SAFE_PIXELS = 64_000_000; // 64 MP (~256 MB raw RGBA canvas buffer)
export const MAX_CANVAS_DIMENSION = 16_384;

/** Hard pre-decode limits to block decompression bombs before createImageBitmap / HEIC decode */
export const MAX_SOURCE_PIXELS = 100_000_000; // 100 MP (~400 MB raw RGBA decode ceiling)
export const MAX_SOURCE_DIMENSION = 20_000;

/** Input size & batch resource guards to prevent browser tab memory exhaustion */
export const MAX_INPUT_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB per file
export const MAX_BATCH_FILES = 200;
export const MAX_BATCH_TOTAL_BYTES = 500 * 1024 * 1024; // 500 MiB total per batch

const INITIAL_HEADER_SLICE_BYTES = 262_144; // 256 KiB
const EXTENDED_JPEG_SLICE_BYTES = 2 * 1024 * 1024; // 2 MiB fallback when APP1 thumbnail precedes SOF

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
    if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
    ) {
        throw new Error('Invalid image dimensions.');
    }
    if (
        width > MAX_CANVAS_DIMENSION ||
        height > MAX_CANVAS_DIMENSION ||
        width * height > MAX_SAFE_PIXELS
    ) {
        throw new Error(
            `Image resolution (${width}×${height}) exceeds safe browser memory limit. Enable Resize in Settings.`
        );
    }
}

export function validateSourceDimensions(width: number, height: number): void {
    if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
    ) {
        throw new Error('Corrupted image header: invalid source dimensions.');
    }
    if (
        width > MAX_SOURCE_DIMENSION ||
        height > MAX_SOURCE_DIMENSION ||
        width * height > MAX_SOURCE_PIXELS
    ) {
        throw new Error(
            `Source image resolution (${width}×${height}) exceeds the 100 MP decompression safety limit.`
        );
    }
}

export type FileRejectReason = 'empty' | 'too_large' | 'svg' | 'unsupported';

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

    if (file.size > MAX_INPUT_FILE_BYTES) {
        return { valid: false, reason: 'too_large' };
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

export type DetectedImageFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'bmp' | 'avif' | 'heic';

export interface ImageHeaderInfo {
    format: DetectedImageFormat;
    width?: number;
    height?: number;
    isAnimated: boolean;
    hasMetadata: boolean;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
    if (start < 0 || start + length > bytes.length) return '';
    let out = '';
    for (let i = 0; i < length; i++) {
        out += String.fromCharCode(bytes[start + i]);
    }
    return out;
}

function looksLikeDisguisedMarkup(bytes: Uint8Array): boolean {
    let idx = 0;
    // Skip optional UTF-8 BOM
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        idx = 3;
    }
    // Skip leading ASCII whitespace
    while (
        idx < bytes.length &&
        (bytes[idx] === 0x20 || bytes[idx] === 0x09 || bytes[idx] === 0x0a || bytes[idx] === 0x0d)
    ) {
        idx++;
    }
    if (idx >= bytes.length || bytes[idx] !== 0x3c /* '<' */) {
        return false;
    }
    const prefix = readAscii(bytes, idx, Math.min(64, bytes.length - idx)).toLowerCase();
    return (
        prefix.startsWith('<svg') ||
        prefix.startsWith('<?xml') ||
        prefix.startsWith('<!doctype') ||
        prefix.startsWith('<html') ||
        prefix.startsWith('<script') ||
        prefix.includes('<svg')
    );
}

function parsePngHeader(bytes: Uint8Array): ImageHeaderInfo {
    if (bytes.length < 24 || readAscii(bytes, 12, 4) !== 'IHDR') {
        throw new Error('Malformed PNG file: missing IHDR header.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);

    let isAnimated = false;
    let hasMetadata = false;
    let offset = 8;

    while (offset + 8 <= bytes.length) {
        const chunkLen = view.getUint32(offset, false);
        const type = readAscii(bytes, offset + 4, 4);

        if (type === 'acTL') {
            isAnimated = true;
        } else if (type === 'eXIf' || type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
            hasMetadata = true;
        } else if (type === 'IEND') {
            break;
        }

        offset += 12 + chunkLen;
    }

    return { format: 'png', width, height, isAnimated, hasMetadata };
}

function parseGifHeader(bytes: Uint8Array): ImageHeaderInfo {
    const magic = readAscii(bytes, 0, 6);
    if (bytes.length < 10 || (magic !== 'GIF87a' && magic !== 'GIF89a')) {
        throw new Error('Malformed GIF header.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);

    let gceCount = 0;
    for (let i = 6; i < bytes.length - 2; i++) {
        if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) {
            gceCount++;
            if (gceCount > 1) break;
        }
    }

    return {
        format: 'gif',
        width,
        height,
        isAnimated: gceCount > 1,
        hasMetadata: false,
    };
}

const VALID_BMP_DIB_SIZES = new Set([12, 40, 52, 56, 108, 124]);

function parseBmpHeader(bytes: Uint8Array): ImageHeaderInfo {
    if (bytes.length < 26) {
        throw new Error('Malformed BMP header.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dibSize = view.getUint32(14, true);
    if (!VALID_BMP_DIB_SIZES.has(dibSize)) {
        throw new Error('Invalid BMP DIB header.');
    }

    const width = dibSize === 12 ? view.getUint16(18, true) : view.getInt32(18, true);
    const rawHeight = dibSize === 12 ? view.getUint16(20, true) : view.getInt32(22, true);
    const height = Math.abs(rawHeight);

    return {
        format: 'bmp',
        width,
        height,
        isAnimated: false,
        hasMetadata: false,
    };
}

function parseWebpHeader(bytes: Uint8Array): ImageHeaderInfo {
    if (bytes.length < 16) {
        throw new Error('Malformed WebP header.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let width: number | undefined;
    let height: number | undefined;
    let isAnimated = false;
    let hasMetadata = false;
    let offset = 12;

    while (offset + 8 <= bytes.length) {
        const fourcc = readAscii(bytes, offset, 4);
        const chunkSize = view.getUint32(offset + 4, true);
        const dataOffset = offset + 8;

        if (fourcc === 'VP8X' && chunkSize >= 10 && dataOffset + 10 <= bytes.length) {
            const flags = bytes[dataOffset];
            isAnimated = (flags & 0x02) !== 0;
            if ((flags & 0x0c) !== 0) {
                hasMetadata = true;
            }
            width =
                1 +
                (bytes[dataOffset + 4] |
                    (bytes[dataOffset + 5] << 8) |
                    (bytes[dataOffset + 6] << 16));
            height =
                1 +
                (bytes[dataOffset + 7] |
                    (bytes[dataOffset + 8] << 8) |
                    (bytes[dataOffset + 9] << 16));
        } else if (
            fourcc === 'VP8 ' &&
            width === undefined &&
            chunkSize >= 10 &&
            dataOffset + 10 <= bytes.length
        ) {
            // Keyframe tag bit 0 === 0 and start code 0x9d 0x01 0x2a
            if (
                (bytes[dataOffset] & 0x01) === 0 &&
                bytes[dataOffset + 3] === 0x9d &&
                bytes[dataOffset + 4] === 0x01 &&
                bytes[dataOffset + 5] === 0x2a
            ) {
                width = view.getUint16(dataOffset + 6, true) & 0x3fff;
                height = view.getUint16(dataOffset + 8, true) & 0x3fff;
            }
        } else if (
            fourcc === 'VP8L' &&
            width === undefined &&
            chunkSize >= 5 &&
            dataOffset + 5 <= bytes.length &&
            bytes[dataOffset] === 0x2f
        ) {
            const bits = view.getUint32(dataOffset + 1, true);
            width = (bits & 0x3fff) + 1;
            height = ((bits >>> 14) & 0x3fff) + 1;
        } else if (fourcc === 'EXIF' || fourcc === 'XMP ') {
            hasMetadata = true;
        }

        const paddedSize = chunkSize + (chunkSize & 1);
        offset = dataOffset + paddedSize;
    }

    return { format: 'webp', width, height, isAnimated, hasMetadata };
}

function parseJpegSegments(bytes: Uint8Array): {
    width?: number;
    height?: number;
    hasMetadata: boolean;
    reachedEndOfSlice: boolean;
} {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 2;
    let width: number | undefined;
    let height: number | undefined;
    let hasMetadata = false;

    while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
            pos++;
            continue;
        }
        while (pos < bytes.length && bytes[pos] === 0xff) {
            pos++;
        }
        if (pos >= bytes.length) {
            return { width, height, hasMetadata, reachedEndOfSlice: true };
        }

        const marker = bytes[pos++];
        // EOI or SOS (compressed scan data begins; no more frame headers ahead)
        if (marker === 0xd9 || marker === 0xda) {
            return { width, height, hasMetadata, reachedEndOfSlice: false };
        }
        // Standalone markers without payload length
        if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
        }

        if (pos + 2 > bytes.length) {
            return { width, height, hasMetadata, reachedEndOfSlice: true };
        }

        const segLen = view.getUint16(pos, false);
        if (segLen < 2) {
            throw new Error('Malformed JPEG segment length.');
        }

        // APP1 (Exif / XMP) or APP13 (IPTC / Photoshop)
        if (marker === 0xe1 || marker === 0xed) {
            hasMetadata = true;
        }

        // SOF0..SOF15 (excluding 0xC4 DHT, 0xC8 JPG, 0xCC DAC)
        const isSof =
            marker >= 0xc0 &&
            marker <= 0xcf &&
            marker !== 0xc4 &&
            marker !== 0xc8 &&
            marker !== 0xcc;

        if (isSof) {
            if (segLen < 7 || pos + 7 > bytes.length) {
                return { width, height, hasMetadata, reachedEndOfSlice: pos + 7 > bytes.length };
            }
            height = view.getUint16(pos + 3, false);
            width = view.getUint16(pos + 5, false);
            return { width, height, hasMetadata, reachedEndOfSlice: false };
        }

        pos += segLen;
    }

    return { width, height, hasMetadata, reachedEndOfSlice: true };
}

const AVIF_BRANDS = new Set(['avif', 'avis']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'miaf']);

function scanIsoBmffBoxes(
    bytes: Uint8Array,
    start: number,
    end: number,
    state: { maxWidth: number; maxHeight: number; hasMetadata: boolean },
    depth = 0
): void {
    if (depth > 6) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = start;
    const limit = Math.min(end, bytes.length);

    while (offset + 8 <= limit) {
        let boxSize = view.getUint32(offset, false);
        const boxType = readAscii(bytes, offset + 4, 4);
        let headerSize = 8;

        if (boxSize === 1) {
            if (offset + 16 > limit) break;
            const hi = view.getUint32(offset + 8, false);
            const lo = view.getUint32(offset + 12, false);
            boxSize = hi * 4_294_967_296 + lo;
            headerSize = 16;
        } else if (boxSize === 0) {
            boxSize = limit - offset;
        }

        if (boxSize < headerSize) break;
        const boxEnd = Math.min(limit, offset + boxSize);

        if (boxType === 'ispe' && offset + headerSize + 12 <= boxEnd) {
            // FullBox: 4 bytes version/flags + uint32 width + uint32 height
            const w = view.getUint32(offset + headerSize + 4, false);
            const h = view.getUint32(offset + headerSize + 8, false);
            if (w * h > state.maxWidth * state.maxHeight) {
                state.maxWidth = w;
                state.maxHeight = h;
            }
        } else if (boxType === 'infe' && offset + headerSize + 8 <= boxEnd) {
            const payload = readAscii(bytes, offset + headerSize, Math.min(64, boxEnd - (offset + headerSize)));
            if (payload.includes('Exif') || payload.includes('rdf+xml')) {
                state.hasMetadata = true;
            }
        } else if (boxType === 'meta') {
            // 'meta' is a FullBox (4-byte version/flags)
            scanIsoBmffBoxes(bytes, offset + headerSize + 4, boxEnd, state, depth + 1);
        } else if (boxType === 'iprp' || boxType === 'ipco') {
            scanIsoBmffBoxes(bytes, offset + headerSize, boxEnd, state, depth + 1);
        } else if (boxType === 'iinf' && offset + headerSize + 6 <= boxEnd) {
            const version = bytes[offset + headerSize];
            const countBytes = version === 0 ? 2 : 4;
            scanIsoBmffBoxes(bytes, offset + headerSize + 4 + countBytes, boxEnd, state, depth + 1);
        }

        if (offset + boxSize > limit) break;
        offset += boxSize;
    }
}

function parseIsoBmffHeader(bytes: Uint8Array): ImageHeaderInfo | null {
    if (bytes.length < 16 || readAscii(bytes, 4, 4) !== 'ftyp') {
        return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ftypSize = view.getUint32(0, false);
    if (ftypSize < 16 || ftypSize > 4096) {
        throw new Error('Malformed ISO-BMFF ftyp box.');
    }

    const brands: string[] = [readAscii(bytes, 8, 4)];
    const ftypEnd = Math.min(ftypSize, bytes.length);
    for (let pos = 16; pos + 4 <= ftypEnd; pos += 4) {
        brands.push(readAscii(bytes, pos, 4));
    }

    const isAvif = brands.some((b) => AVIF_BRANDS.has(b));
    const isHeic = !isAvif && brands.some((b) => HEIC_BRANDS.has(b));
    if (!isAvif && !isHeic) {
        return null;
    }

    const state = { maxWidth: 0, maxHeight: 0, hasMetadata: false };
    scanIsoBmffBoxes(bytes, ftypSize, bytes.length, state);

    return {
        format: isAvif ? 'avif' : 'heic',
        width: state.maxWidth > 0 ? state.maxWidth : undefined,
        height: state.maxHeight > 0 ? state.maxHeight : undefined,
        isAnimated: brands.includes('avis') || brands.includes('msf1') || brands.includes('hevc'),
        hasMetadata: state.hasMetadata,
    };
}

/**
 * Validates binary magic bytes, rejects disguised SVG/HTML payloads, extracts embedded
 * header dimensions BEFORE full raster decoding, and enforces decompression-bomb limits.
 */
export async function inspectImageHeader(file: Blob): Promise<ImageHeaderInfo> {
    if (file.size <= 0) {
        throw new Error('File is empty.');
    }
    if (file.size > MAX_INPUT_FILE_BYTES) {
        throw new Error('File exceeds the 100 MB safety limit.');
    }

    const headerBuffer = await file.slice(0, INITIAL_HEADER_SLICE_BYTES).arrayBuffer();
    const bytes = new Uint8Array(headerBuffer);

    if (bytes.length < 10) {
        throw new Error('File is too small to be a valid raster image.');
    }

    if (looksLikeDisguisedMarkup(bytes)) {
        throw new Error('Blocked disguised SVG/HTML markup inside image file.');
    }

    let info: ImageHeaderInfo | null = null;

    // 1. PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        info = parsePngHeader(bytes);
    }
    // 2. JPEG: FF D8 FF
    else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        let jpeg = parseJpegSegments(bytes);
        if (
            jpeg.width === undefined &&
            jpeg.reachedEndOfSlice &&
            file.size > INITIAL_HEADER_SLICE_BYTES
        ) {
            const extBuffer = await file.slice(0, EXTENDED_JPEG_SLICE_BYTES).arrayBuffer();
            jpeg = parseJpegSegments(new Uint8Array(extBuffer));
        }
        info = {
            format: 'jpeg',
            width: jpeg.width,
            height: jpeg.height,
            isAnimated: false,
            hasMetadata: jpeg.hasMetadata,
        };
    }
    // 3. GIF: GIF87a / GIF89a
    else if (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
    ) {
        info = parseGifHeader(bytes);
    }
    // 4. WebP: RIFF....WEBP
    else if (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    ) {
        info = parseWebpHeader(bytes);
    }
    // 5. BMP: 'BM'
    else if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
        info = parseBmpHeader(bytes);
    }
    // 6. ISO-BMFF (AVIF / HEIC / HEIF): ....ftyp
    else {
        info = parseIsoBmffHeader(bytes);
    }

    if (!info) {
        throw new Error('File signature does not match any supported image format.');
    }

    if (info.width !== undefined && info.height !== undefined) {
        validateSourceDimensions(info.width, info.height);
    }

    return info;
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

        // 1. GIF87a / GIF89a: count Graphic Control Extensions (0x21 0xF9)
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
