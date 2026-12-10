import React, { useState, useCallback } from 'react';
import { ToastContext, type Toast, type ToastType } from './ToastContext';

/** How long a toast notification stays visible before auto-dismissing (matches .toast-progress CSS) */
const TOAST_DURATION_MS = 3500;

let nextId = 0;

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [toasts, setToasts] = useState<Toast[]>([]);

    const showToast = useCallback((message: string, type: ToastType = 'info') => {
        const id = ++nextId;
        setToasts((prev) => [...prev, { id, message, type }]);
        setTimeout(() => {
            setToasts((prev) => prev.filter((t) => t.id !== id));
        }, TOAST_DURATION_MS);
    }, []);

    return (
        <ToastContext.Provider value={{ showToast }}>
            {children}
            <div className="toast-container" role="status" aria-live="polite">
                {toasts.map((t) => (
                    <div key={t.id} className={`toast ${t.type}`}>
                        <div className="toast-content">
                            {t.type === 'success' && (
                                <span className="toast-icon toast-icon--success" aria-hidden="true">
                                    ✓
                                </span>
                            )}
                            {t.type === 'error' && (
                                <span className="toast-icon toast-icon--error" aria-hidden="true">
                                    ✕
                                </span>
                            )}
                            {t.message}
                        </div>
                        <div className="toast-progress" />
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
};
