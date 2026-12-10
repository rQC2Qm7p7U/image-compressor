export type OutputFormat = 'jpeg' | 'webp' | 'avif';

export interface Settings {
    format: OutputFormat;
    quality: number; // 1-100
    resize: boolean;
    /** Maximum allowed dimension (longest side: width or height) in pixels */
    maxWidth: number;
    /** Preserve original web-safe file if re-encoding increases file size (when not resizing) */
    keepOriginalIfLarger: boolean;
    /** Guarantee EXIF/XMP/IPTC metadata removal (prevents keeping unstripped originals) */
    stripMetadata: boolean;
    soundEnabled: boolean;
}

export const MAX_RESIZE_DIMENSION = 10_000;

export const DEFAULT_SETTINGS: Settings = {
    format: 'webp',
    quality: 80,
    resize: false,
    maxWidth: 1920,
    keepOriginalIfLarger: true,
    stripMetadata: true,
    soundEnabled: true,
};

const ALLOWED_FORMATS = new Set<OutputFormat>(['jpeg', 'webp', 'avif']);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * Strictly validates and clamps untrusted settings (from localStorage or postMessage boundaries).
 */
export function sanitizeSettings(
    raw: unknown,
    fallback: Settings = DEFAULT_SETTINGS
): Settings {
    if (!raw || typeof raw !== 'object') {
        return { ...fallback };
    }

    const record = raw as Record<string, unknown>;
    const format =
        typeof record.format === 'string' && ALLOWED_FORMATS.has(record.format as OutputFormat)
            ? (record.format as OutputFormat)
            : fallback.format;

    return {
        format,
        quality: clampInt(record.quality, 1, 100, fallback.quality),
        resize: typeof record.resize === 'boolean' ? record.resize : fallback.resize,
        maxWidth: clampInt(record.maxWidth, 1, MAX_RESIZE_DIMENSION, fallback.maxWidth),
        keepOriginalIfLarger:
            typeof record.keepOriginalIfLarger === 'boolean'
                ? record.keepOriginalIfLarger
                : fallback.keepOriginalIfLarger,
        stripMetadata:
            typeof record.stripMetadata === 'boolean'
                ? record.stripMetadata
                : fallback.stripMetadata,
        soundEnabled:
            typeof record.soundEnabled === 'boolean' ? record.soundEnabled : fallback.soundEnabled,
    };
}
