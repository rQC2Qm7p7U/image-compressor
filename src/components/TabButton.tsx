import React, { type ReactNode } from 'react';
import { playUISound } from '../lib/audio';

interface TabButtonProps {
    id: string;
    controlsId: string;
    active: boolean;
    onClick: () => void;
    icon: ReactNode;
    label: string;
    count?: number;
}

export const TabButton: React.FC<TabButtonProps> = ({
    id,
    controlsId,
    active,
    onClick,
    icon,
    label,
    count,
}) => {
    return (
        <button
            id={id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={controlsId}
            tabIndex={active ? 0 : -1}
            onClick={() => {
                playUISound('click');
                onClick();
            }}
            className={`tab-btn${active ? ' active' : ''}`}
        >
            <span aria-hidden="true" className="tab-btn__icon">
                {icon}
            </span>
            <span>{label}</span>
            {count !== undefined && <span className="tab-btn__badge">{count}</span>}
        </button>
    );
};
