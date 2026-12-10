import { useState, useEffect, useCallback } from 'react';
import { ImportView } from './views/ImportView';
import { SettingsView } from './views/SettingsView';
import { CloudUpload, Settings } from 'lucide-react';
import { TabButton } from './components/TabButton';
import { AppFooter } from './components/AppFooter';
import { ToastProvider } from './components/Toast';
import { useToast } from './components/ToastContext';
import { ThemeProvider } from './components/ThemeContext';
import { ThemeToggle } from './components/ThemeToggle';
import { SoundToggle } from './components/SoundToggle';
import { useAppStore } from './store/useAppStore';
import { useBatchOrchestrator } from './lib/batchController';
import {
    classifyInputFile,
    MAX_BATCH_FILES,
    MAX_BATCH_TOTAL_BYTES,
} from './lib/imageValidation';
import { playUISound } from './lib/audio';

function AppShell() {
    const [activeTab, setActiveTab] = useState<'import' | 'settings'>('import');
    const filesCount = useAppStore((s) => s.files.length);
    const addFiles = useAppStore((s) => s.addFiles);
    const { showToast } = useToast();

    // Keep compression queue & auto-download running regardless of active tab
    useBatchOrchestrator();

    const ingestFiles = useCallback(
        (incoming: File[]) => {
            if (incoming.length === 0) return;

            const state = useAppStore.getState();
            const hasActiveJobs = state.files.some(
                (f) => f.status === 'waiting' || f.status === 'processing'
            );
            let currentCount = hasActiveJobs ? state.files.length : 0;
            let currentBytes = hasActiveJobs
                ? state.files.reduce((sum, f) => sum + f.originalSize, 0)
                : 0;

            const validFiles: File[] = [];
            let svgSkipped = 0;
            let tooLargeSkipped = 0;
            let batchLimitSkipped = 0;
            let invalidSkipped = 0;

            for (const file of incoming) {
                const check = classifyInputFile(file);
                if (check.valid) {
                    if (
                        currentCount >= MAX_BATCH_FILES ||
                        currentBytes + file.size > MAX_BATCH_TOTAL_BYTES
                    ) {
                        batchLimitSkipped++;
                        continue;
                    }
                    validFiles.push(file);
                    currentCount++;
                    currentBytes += file.size;
                } else if (check.reason === 'svg') {
                    svgSkipped++;
                } else if (check.reason === 'too_large') {
                    tooLargeSkipped++;
                } else {
                    invalidSkipped++;
                }
            }

            if (tooLargeSkipped > 0) {
                playUISound('error');
                showToast(
                    `Skipped ${tooLargeSkipped} file${tooLargeSkipped > 1 ? 's' : ''} exceeding the 100 MB limit.`,
                    'error'
                );
            } else if (batchLimitSkipped > 0) {
                showToast(
                    `Batch capped at ${MAX_BATCH_FILES} files / 500 MB (${batchLimitSkipped} extra skipped).`,
                    'info'
                );
            } else if (svgSkipped > 0) {
                showToast(
                    `Skipped ${svgSkipped} SVG file${svgSkipped > 1 ? 's' : ''} (vector graphics don't use raster compression).`,
                    'info'
                );
            } else if (invalidSkipped > 0 && validFiles.length === 0) {
                playUISound('error');
                showToast('No supported raster images found in selection.', 'error');
            }

            if (validFiles.length > 0) {
                playUISound('drop');
                addFiles(validFiles);
                setActiveTab('import');
            }
        },
        [addFiles, showToast]
    );

    // Support pasting screenshots/images from clipboard anywhere in the app (Cmd+V / Ctrl+V)
    useEffect(() => {
        const handlePaste = (e: ClipboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (
                target &&
                (target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.isContentEditable)
            ) {
                return;
            }

            const items = e.clipboardData?.items;
            if (!items) return;

            const pastedFiles: File[] = [];
            for (const item of Array.from(items)) {
                if (item.kind === 'file') {
                    const file = item.getAsFile();
                    if (file) pastedFiles.push(file);
                }
            }

            if (pastedFiles.length > 0) {
                e.preventDefault();
                ingestFiles(pastedFiles);
            }
        };

        window.addEventListener('paste', handlePaste);
        return () => window.removeEventListener('paste', handlePaste);
    }, [ingestFiles]);

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const next = activeTab === 'import' ? 'settings' : 'import';
            setActiveTab(next);
            document.getElementById(`tab-${next}`)?.focus();
        }
    };

    return (
        <div className="container app-layout">
            <div className="top-controls">
                <SoundToggle />
                <ThemeToggle />
            </div>
            <header className="app-header animate-fade-up">
                <h1 className="app-title animate-fade-up delay-100">ImgCompressor</h1>
                <p className="app-subtitle animate-fade-up delay-200">
                    Premium Privacy-First Batch Compression
                </p>
            </header>

            <main className="card app-main animate-fade-up delay-300">
                <div
                    role="tablist"
                    aria-label="Workspace sections"
                    className="app-nav"
                    onKeyDown={handleTabKeyDown}
                >
                    <TabButton
                        id="tab-import"
                        controlsId="panel-import"
                        active={activeTab === 'import'}
                        onClick={() => setActiveTab('import')}
                        icon={<CloudUpload size={18} />}
                        label="Compress"
                        count={filesCount > 0 ? filesCount : undefined}
                    />
                    <TabButton
                        id="tab-settings"
                        controlsId="panel-settings"
                        active={activeTab === 'settings'}
                        onClick={() => setActiveTab('settings')}
                        icon={<Settings size={18} />}
                        label="Settings"
                    />
                </div>

                <div
                    id={`panel-${activeTab}`}
                    role="tabpanel"
                    aria-labelledby={`tab-${activeTab}`}
                    className="app-content"
                >
                    {activeTab === 'import' && (
                        <ImportView
                            onIngestFiles={ingestFiles}
                            onOpenSettings={() => setActiveTab('settings')}
                        />
                    )}
                    {activeTab === 'settings' && (
                        <SettingsView onNext={() => setActiveTab('import')} />
                    )}
                </div>
            </main>

            <AppFooter />
        </div>
    );
}

function App() {
    return (
        <ThemeProvider>
            <ToastProvider>
                <AppShell />
            </ToastProvider>
        </ThemeProvider>
    );
}

export default App;
