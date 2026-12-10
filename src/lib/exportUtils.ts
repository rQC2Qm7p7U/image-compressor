import { Zip, ZipPassThrough } from 'fflate';
import type { Job } from '../store/useAppStore';

export const DEFAULT_ZIP_FILENAME = 'images.zip';
const OBJECT_URL_REVOKE_DELAY_MS = 15_000;
const MAX_FILENAME_BASE_LENGTH = 120;
const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])$/i;

export function formatBytes(bytes: number): string {
    const abs = Math.abs(bytes);
    const sign = bytes < 0 ? '-' : '';
    if (abs < 1024) return `${sign}${abs} B`;
    if (abs < 1024 * 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
    return `${sign}${(abs / 1024 / 1024).toFixed(2)} MB`;
}

export function sanitizeBaseName(originalName: string): string {
    // Strip any folder prefix (e.g. from directory drag & drop)
    const baseOnly = originalName.split(/[/\\]/).pop() || '';
    // Strip Unicode bidirectional override / zero-width spoofing chars (e.g. RLO U+202E)
    const noBidi = baseOnly.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
    // Strip ASCII/C1 control chars and Windows/macOS reserved filename symbols
    // eslint-disable-next-line no-control-regex
    const cleaned = noBidi.replace(/[<>:"/\\|?*\x00-\x1F\x7F-\x9F]/g, '_').trim();

    const dotIdx = cleaned.lastIndexOf('.');
    const withoutExt = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned.replace(/^\.+/, '');
    let trimmed = withoutExt.replace(/^[.\s]+|[.\s]+$/g, '');

    if (Array.from(trimmed).length > MAX_FILENAME_BASE_LENGTH) {
        trimmed = Array.from(trimmed)
            .slice(0, MAX_FILENAME_BASE_LENGTH)
            .join('')
            .replace(/[.\s]+$/g, '');
    }

    if (!trimmed) {
        return 'image';
    }

    // Prefix Windows reserved device names so ZIP extraction never fails on Windows
    if (WINDOWS_RESERVED_NAME_RE.test(trimmed)) {
        return `_${trimmed}`;
    }

    return trimmed;
}

export const getExtensionFromMime = (mimeType: string): string => {
    const lower = mimeType.toLowerCase();
    if (lower.includes('webp')) return '.webp';
    if (lower.includes('avif')) return '.avif';
    if (lower.includes('png')) return '.png';
    if (lower.includes('gif')) return '.gif';
    if (lower.includes('bmp')) return '.bmp';
    return '.jpg';
};

export const buildOutputFilename = (originalName: string, mimeType: string): string => {
    return sanitizeBaseName(originalName) + getExtensionFromMime(mimeType);
};

/**
 * Resolves filename collisions case-insensitively so archives unpack safely on Windows and macOS
 * (e.g. `Photo.jpg` + `photo.png` -> `Photo.webp` + `photo_1.webp`).
 */
export function resolveUniqueFilename(desiredName: string, usedNamesLower: Set<string>): string {
    if (!usedNamesLower.has(desiredName.toLowerCase())) {
        usedNamesLower.add(desiredName.toLowerCase());
        return desiredName;
    }

    const dotIdx = desiredName.lastIndexOf('.');
    const base = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
    const ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';

    let counter = 1;
    while (usedNamesLower.has(`${base}_${counter}${ext}`.toLowerCase())) {
        counter++;
    }

    const resolved = `${base}_${counter}${ext}`;
    usedNamesLower.add(resolved.toLowerCase());
    return resolved;
}

async function pipeBlobToZipEntry(blob: Blob, entry: ZipPassThrough): Promise<void> {
    if (typeof blob.stream === 'function') {
        const reader = blob.stream().getReader();
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                entry.push(new Uint8Array(0), true);
                break;
            }
            if (value && value.byteLength > 0) {
                entry.push(value, false);
            }
        }
        return;
    }

    const buffer = await blob.arrayBuffer();
    entry.push(new Uint8Array(buffer), true);
}

/**
 * Streams already-compressed images into a ZIP container using `ZipPassThrough` (STORE / level 0).
 * Avoids wasteful DEFLATE re-compression of JPEG/WebP/AVIF and avoids duplicating full buffers in a dictionary.
 */
export const createZipFromJobs = async (files: Job[]): Promise<Blob> => {
    const chunks: BlobPart[] = [];
    const usedNamesLower = new Set<string>();
    let zipError: Error | null = null;

    const archive = new Zip((err, chunk) => {
        if (err) {
            zipError = err;
            return;
        }
        if (chunk && chunk.byteLength > 0) {
            // Copy slice when backed by a larger shared buffer, otherwise keep chunk view
            chunks.push(new Uint8Array(chunk) as unknown as BlobPart);
        }
    });

    for (const job of files) {
        if (job.status === 'done' && job.outputBlob) {
            const desiredName = buildOutputFilename(job.file.name, job.outputBlob.type);
            const uniqueName = resolveUniqueFilename(desiredName, usedNamesLower);
            const entry = new ZipPassThrough(uniqueName);
            archive.add(entry);
            await pipeBlobToZipEntry(job.outputBlob, entry);
            if (zipError) throw zipError;
        }
    }

    archive.end();
    if (zipError) throw zipError;

    return new Blob(chunks, { type: 'application/zip' });
};

export const downloadBlob = (blob: Blob, filename: string): void => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // Defer revoking Object URL so Safari/Firefox/mobile browsers finish initiating large downloads
    setTimeout(() => {
        URL.revokeObjectURL(url);
    }, OBJECT_URL_REVOKE_DELAY_MS);
};

export async function exportCompletedJobs(
    doneFiles: Job[],
    zipFilename = DEFAULT_ZIP_FILENAME
): Promise<void> {
    if (doneFiles.length === 0) return;

    if (doneFiles.length === 1) {
        const job = doneFiles[0];
        if (job.outputBlob) {
            downloadBlob(
                job.outputBlob,
                buildOutputFilename(job.file.name, job.outputBlob.type)
            );
        }
        return;
    }

    const zipBlob = await createZipFromJobs(doneFiles);
    downloadBlob(zipBlob, zipFilename);
}
