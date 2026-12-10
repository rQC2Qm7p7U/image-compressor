import React from 'react';
import { useAppStore } from '../store/useAppStore';
import { playUISound } from '../lib/audio';
import { Tooltip } from '../components/Tooltip';
import { RefreshCw } from 'lucide-react';

interface SettingsViewProps {
    onNext: () => void;
}

/** Maximum allowed value for the resize dimension input (px) */
const MAX_WIDTH_LIMIT = 10000;

const FORMATS = [
    { value: 'jpeg', label: 'JPEG', tip: 'Best compatibility, white fill on transparent areas' },
    { value: 'webp', label: 'WebP', tip: 'Fastest balanced compression with transparency (Default)' },
    { value: 'avif', label: 'AVIF', tip: 'Highest compression ratio via WebAssembly, slower' },
] as const;

export const SettingsView: React.FC<SettingsViewProps> = ({ onNext }) => {
    const settings = useAppStore((s) => s.settings);
    const updateSettings = useAppStore((s) => s.updateSettings);
    const files = useAppStore((s) => s.files);
    const recompressAll = useAppStore((s) => s.recompressAll);

    const [localWidth, setLocalWidth] = React.useState<string>(settings.maxWidth.toString());

    const isProcessing = files.some((f) => f.status === 'waiting' || f.status === 'processing');

    React.useEffect(() => {
        setLocalWidth(settings.maxWidth.toString());
    }, [settings.maxWidth]);

    const handleWidthChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const valStr = e.target.value;
        setLocalWidth(valStr);

        const val = parseInt(valStr, 10);
        if (!isNaN(val) && val >= 1) {
            updateSettings({ maxWidth: Math.min(val, MAX_WIDTH_LIMIT) });
        }
    };

    const handleWidthBlur = () => {
        let val = parseInt(localWidth, 10);
        if (isNaN(val) || val < 1) {
            val = 1920;
        } else if (val > MAX_WIDTH_LIMIT) {
            val = MAX_WIDTH_LIMIT;
        }
        setLocalWidth(val.toString());
        updateSettings({ maxWidth: val });
    };

    return (
        <div className="settings-view animate-fade-up">
            <div>
                <h2 className="settings-view__heading">Conversion Settings</h2>
                <p className="settings-view__subtitle">
                    Configure how your images will be compressed. Settings are saved automatically.
                </p>
            </div>

            {/* Format Selection */}
            <fieldset className="card settings-section settings-fieldset">
                <legend className="settings-section__title">Output Format</legend>
                <div className="format-options">
                    {FORMATS.map((fmt) => (
                        <Tooltip key={fmt.value} content={fmt.tip}>
                            <label
                                className={`format-option${settings.format === fmt.value ? ' active' : ''}`}
                            >
                                <input
                                    type="radio"
                                    name="format"
                                    value={fmt.value}
                                    className="visually-hidden"
                                    checked={settings.format === fmt.value}
                                    onChange={() => {
                                        playUISound('click');
                                        updateSettings({ format: fmt.value });
                                    }}
                                />
                                {fmt.label}
                            </label>
                        </Tooltip>
                    ))}
                </div>
            </fieldset>

            {/* Quality Slider */}
            <section className="card settings-section">
                <div className="quality-header">
                    <label
                        htmlFor="quality-slider"
                        className="settings-section__title settings-section__title--inline"
                    >
                        Quality
                    </label>
                    <span className="quality-value">{settings.quality}%</span>
                </div>
                <Tooltip content="Adjust compression level (1–100)">
                    <input
                        id="quality-slider"
                        type="range"
                        min="1"
                        max="100"
                        value={settings.quality}
                        onChange={(e) => updateSettings({ quality: Number(e.target.value) })}
                    />
                </Tooltip>
                <div className="quality-labels" aria-hidden="true">
                    <span>Smaller Size</span>
                    <span>Better Quality</span>
                </div>
            </section>

            {/* Resize Options */}
            <section className="card settings-section">
                <div className="resize-header">
                    <div>
                        <h3 className="settings-section__title settings-section__title--inline">
                            Resize Image
                        </h3>
                        <p className="settings-hint">
                            Bounds the longest side (width or height) proportionally.
                        </p>
                    </div>
                    <label className="switch">
                        <input
                            type="checkbox"
                            checked={settings.resize}
                            onChange={(e) => {
                                playUISound('click');
                                updateSettings({ resize: e.target.checked });
                            }}
                        />
                        <span>{settings.resize ? 'Enabled' : 'Disabled'}</span>
                    </label>
                </div>

                {settings.resize && (
                    <div className="resize-field">
                        <label htmlFor="max-dimension-input" className="resize-field__label">
                            Max Dimension — Longest Side (px)
                        </label>
                        <input
                            id="max-dimension-input"
                            type="number"
                            value={localWidth}
                            min="1"
                            max={MAX_WIDTH_LIMIT}
                            onChange={handleWidthChange}
                            onBlur={handleWidthBlur}
                            className="resize-input"
                        />
                    </div>
                )}
            </section>

            {/* Smart Size Guard */}
            <section className="card settings-section">
                <div className="resize-header">
                    <div>
                        <h3 className="settings-section__title settings-section__title--inline">
                            Smart Size Guard
                        </h3>
                        <p className="settings-hint">
                            Keep the original file if re-encoding would make it larger (skipped when
                            resizing, converting HEIC, or stripping detected EXIF metadata).
                        </p>
                    </div>
                    <label className="switch">
                        <input
                            type="checkbox"
                            checked={settings.keepOriginalIfLarger}
                            onChange={(e) => {
                                playUISound('click');
                                updateSettings({ keepOriginalIfLarger: e.target.checked });
                            }}
                        />
                        <span>{settings.keepOriginalIfLarger ? 'Enabled' : 'Disabled'}</span>
                    </label>
                </div>
            </section>

            {/* Privacy Metadata Stripping */}
            <section className="card settings-section">
                <div className="resize-header">
                    <div>
                        <h3 className="settings-section__title settings-section__title--inline">
                            Strip EXIF Metadata
                        </h3>
                        <p className="settings-hint">
                            Guarantee removal of GPS coordinates, camera details, and XMP tags.
                        </p>
                    </div>
                    <label className="switch">
                        <input
                            type="checkbox"
                            checked={settings.stripMetadata}
                            onChange={(e) => {
                                playUISound('click');
                                updateSettings({ stripMetadata: e.target.checked });
                            }}
                        />
                        <span>{settings.stripMetadata ? 'Enabled' : 'Disabled'}</span>
                    </label>
                </div>
            </section>

            {/* Actions */}
            <div className="settings-actions">
                {files.length > 0 && !isProcessing && (
                    <button
                        type="button"
                        className="btn settings-submit"
                        onClick={() => {
                            playUISound('click');
                            recompressAll();
                            onNext();
                        }}
                    >
                        <RefreshCw size={18} aria-hidden="true" />
                        <span>Re-compress Loaded Files ({files.length})</span>
                    </button>
                )}
                <button
                    type="button"
                    className="btn btn-primary settings-submit"
                    onClick={() => {
                        playUISound('click');
                        onNext();
                    }}
                >
                    {files.length === 0 ? 'Save & Go to Compress' : 'Back to Compress'}
                </button>
            </div>
        </div>
    );
};
