import React, {
    useState,
    cloneElement,
    useEffect,
    useId,
    useCallback,
    type ReactElement,
} from 'react';
import { createPortal } from 'react-dom';

interface TriggerHTMLProps extends React.HTMLAttributes<HTMLElement> {
    'aria-describedby'?: string;
    'aria-label'?: string;
}

interface TooltipProps {
    content?: string;
    children: ReactElement<TriggerHTMLProps>;
}

const VIEWPORT_PADDING = 12;
const HIDE_GRACE_MS = 100;

export const Tooltip: React.FC<TooltipProps> = ({ content, children }) => {
    const [visible, setVisible] = useState(false);
    const [pointerInside, setPointerInside] = useState(false);
    const [focused, setFocused] = useState(false);
    const [coords, setCoords] = useState<{ x: number; y: number; placeBelow: boolean }>({
        x: 0,
        y: 0,
        placeBelow: false,
    });
    const tooltipId = useId();

    // Delay hiding slightly when pointer leaves trigger so user can hover over tooltip (WCAG 1.4.13)
    useEffect(() => {
        if (pointerInside || focused) {
            return;
        }
        if (!visible) return;

        const timer = setTimeout(() => {
            setVisible(false);
        }, HIDE_GRACE_MS);

        return () => clearTimeout(timer);
    }, [pointerInside, focused, visible]);

    useEffect(() => {
        if (!visible) return;

        const handleScroll = () => {
            setPointerInside(false);
            setVisible(false);
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setPointerInside(false);
                setFocused(false);
                setVisible(false);
            }
        };

        window.addEventListener('scroll', handleScroll, true);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('scroll', handleScroll, true);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [visible]);

    const showForElement = useCallback(
        (el: HTMLElement) => {
            if (!content) return;

            const rect = el.getBoundingClientRect();
            const rawX = rect.left + rect.width / 2;
            const clampedX = Math.max(
                VIEWPORT_PADDING + 40,
                Math.min(window.innerWidth - VIEWPORT_PADDING - 40, rawX)
            );
            const placeBelow = rect.top < 52;
            const y = placeBelow ? rect.bottom + 8 : rect.top - 8;

            setCoords({ x: clampedX, y, placeBelow });
            setVisible(true);
        },
        [content]
    );

    const childOnMouseEnter = children.props.onMouseEnter;
    const childOnMouseLeave = children.props.onMouseLeave;
    const childOnFocus = children.props.onFocus;
    const childOnBlur = children.props.onBlur;

    const handleMouseEnter = useCallback(
        (e: React.MouseEvent<HTMLElement>) => {
            childOnMouseEnter?.(e);
            setPointerInside(true);
            showForElement(e.currentTarget);
        },
        [childOnMouseEnter, showForElement]
    );

    const handleMouseLeave = useCallback(
        (e: React.MouseEvent<HTMLElement>) => {
            setPointerInside(false);
            childOnMouseLeave?.(e);
        },
        [childOnMouseLeave]
    );

    const handleFocus = useCallback(
        (e: React.FocusEvent<HTMLElement>) => {
            childOnFocus?.(e);
            setFocused(true);
            showForElement(e.currentTarget);
        },
        [childOnFocus, showForElement]
    );

    const handleBlur = useCallback(
        (e: React.FocusEvent<HTMLElement>) => {
            setFocused(false);
            setVisible(false);
            childOnBlur?.(e);
        },
        [childOnBlur]
    );

    const repeatsLabel = children.props['aria-label'] === content;

    const triggerProps: TriggerHTMLProps = {
        ...children.props,
        onMouseEnter: handleMouseEnter,
        onMouseLeave: handleMouseLeave,
        onFocus: handleFocus,
        onBlur: handleBlur,
        title: undefined,
        'aria-describedby':
            children.props['aria-describedby'] ||
            (visible && content && !repeatsLabel ? tooltipId : undefined),
    };

    return (
        <>
            {cloneElement(children, triggerProps)}
            {visible &&
                content &&
                createPortal(
                    <div
                        id={tooltipId}
                        role="tooltip"
                        className="custom-tooltip"
                        onMouseEnter={() => setPointerInside(true)}
                        onMouseLeave={() => setPointerInside(false)}
                        style={{
                            left: `${coords.x}px`,
                            top: `${coords.y}px`,
                            transform: coords.placeBelow
                                ? 'translate(-50%, 0)'
                                : 'translate(-50%, -100%)',
                        }}
                    >
                        {content}
                    </div>,
                    document.body
                )}
        </>
    );
};
