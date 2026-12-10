import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';

export type JobStatus = 'waiting' | 'processing' | 'done' | 'error';

export interface Job {
    id: string;
    file: File;
    status: JobStatus;
    originalSize: number;
    compressedSize?: number;
    outputBlob?: Blob;
    keptOriginal?: boolean;
    warning?: string;
    error?: string;
}

export interface Settings {
    format: 'jpeg' | 'webp' | 'avif';
    quality: number; // 1-100
    resize: boolean;
    /** Maximum allowed dimension (longest side: width or height) in pixels */
    maxWidth: number;
    /** Preserve original web-safe file if re-encoding increases file size (when not resizing) */
    keepOriginalIfLarger: boolean;
    soundEnabled: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
    format: 'webp',
    quality: 80,
    resize: false,
    maxWidth: 1920,
    keepOriginalIfLarger: true,
    soundEnabled: true,
};

interface AppState {
    files: Job[];
    settings: Settings;
    batchId: number;
    autoDownloadedBatchId: number | null;
    // Actions
    addFiles: (newFiles: File[]) => void;
    recompressAll: () => void;
    retryFailed: () => void;
    clearFiles: () => void;
    removeJob: (id: string) => void;
    markBatchDownloaded: (batchId: number) => void;
    updateSettings: (settings: Partial<Settings>) => void;
    updateJob: (id: string, updates: Partial<Job>, expectedBatchId?: number) => void;
}

const memoryFallback = new Map<string, string>();

const safeStateStorage: StateStorage = {
    getItem: (name) => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                return window.localStorage.getItem(name);
            }
        } catch {
            // Fall back to in-memory storage when localStorage is blocked (e.g. strict privacy mode)
        }
        return memoryFallback.get(name) ?? null;
    },
    setItem: (name, value) => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(name, value);
                return;
            }
        } catch {
            // Ignore quota / security errors and keep session state alive in memory
        }
        memoryFallback.set(name, value);
    },
    removeItem: (name) => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.removeItem(name);
                return;
            }
        } catch {
            // Ignore security errors
        }
        memoryFallback.delete(name);
    },
};

export const useAppStore = create<AppState>()(
    persist(
        (set) => ({
            files: [],
            settings: { ...DEFAULT_SETTINGS },
            batchId: 1,
            autoDownloadedBatchId: null,

            addFiles: (newFiles) =>
                set((state) => {
                    if (newFiles.length === 0) return state;

                    const newJobs: Job[] = newFiles.map((file) => ({
                        id: crypto.randomUUID(),
                        file,
                        originalSize: file.size,
                        status: 'waiting',
                    }));

                    const hasActiveJobs = state.files.some(
                        (f) => f.status === 'waiting' || f.status === 'processing'
                    );

                    // If previous batch already completed, start a clean batch so old files aren't re-zipped
                    if (!hasActiveJobs && state.files.length > 0) {
                        return {
                            files: newJobs,
                            batchId: state.batchId + 1,
                            autoDownloadedBatchId: null,
                        };
                    }

                    return {
                        files: [...state.files, ...newJobs],
                        autoDownloadedBatchId: null,
                    };
                }),

            recompressAll: () =>
                set((state) => {
                    if (state.files.length === 0) return state;
                    return {
                        batchId: state.batchId + 1,
                        autoDownloadedBatchId: null,
                        files: state.files.map((f) => ({
                            id: f.id,
                            file: f.file,
                            originalSize: f.originalSize,
                            status: 'waiting',
                        })),
                    };
                }),

            retryFailed: () =>
                set((state) => {
                    const hasErrors = state.files.some((f) => f.status === 'error');
                    if (!hasErrors) return state;
                    return {
                        batchId: state.batchId + 1,
                        autoDownloadedBatchId: null,
                        files: state.files.map((f) =>
                            f.status === 'error'
                                ? {
                                      id: f.id,
                                      file: f.file,
                                      originalSize: f.originalSize,
                                      status: 'waiting',
                                  }
                                : f
                        ),
                    };
                }),

            clearFiles: () =>
                set((state) => ({
                    files: [],
                    batchId: state.batchId + 1,
                    autoDownloadedBatchId: null,
                })),

            removeJob: (id) =>
                set((state) => ({
                    files: state.files.filter((f) => f.id !== id),
                })),

            markBatchDownloaded: (batchId) =>
                set({
                    autoDownloadedBatchId: batchId,
                }),

            updateSettings: (newSettings) =>
                set((state) => ({
                    settings: { ...state.settings, ...newSettings },
                })),

            updateJob: (id, updates, expectedBatchId) =>
                set((state) => {
                    if (expectedBatchId !== undefined && state.batchId !== expectedBatchId) {
                        return state;
                    }
                    return {
                        files: state.files.map((f) => (f.id === id ? { ...f, ...updates } : f)),
                    };
                }),
        }),
        {
            name: 'imgcompressor-settings',
            version: 2,
            storage: createJSONStorage(() => safeStateStorage),
            partialize: (state) => ({ settings: state.settings }),
            migrate: (persistedState) => {
                const prev = persistedState as { settings?: Partial<Settings> } | undefined;
                return {
                    settings: {
                        ...DEFAULT_SETTINGS,
                        ...(prev?.settings ?? {}),
                    },
                };
            },
            merge: (persistedState, currentState) => {
                const persisted = persistedState as Partial<AppState> | undefined;
                return {
                    ...currentState,
                    settings: {
                        ...DEFAULT_SETTINGS,
                        ...currentState.settings,
                        ...(persisted?.settings ?? {}),
                    },
                };
            },
        }
    )
);
