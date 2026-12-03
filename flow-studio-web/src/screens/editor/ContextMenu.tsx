import { useEffect, useRef, type KeyboardEvent } from 'react';
import { t } from '../../i18n';

export interface MenuItem {
    id: string;
    label: string;
    action(): void;
    danger?: boolean;
    /** Keeps the menu open (it changes the menu's content instead). */
    keepOpen?: boolean;
}

export interface ContextMenuProps {
    x: number;
    y: number;
    items: MenuItem[];
    onClose(): void;
}

/** A menu at the pointer: arrow keys move, Enter picks, Esc or a click outside closes, focus returns to the canvas. */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }, [items]);
    useEffect(() => {
        const away = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
        window.addEventListener('pointerdown', away, true);
        return () => window.removeEventListener('pointerdown', away, true);
    }, [onClose]);
    const onKeyDown = (event: KeyboardEvent) => {
        const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            buttons[(index + step + buttons.length) % buttons.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            buttons[event.key === 'Home' ? 0 : buttons.length - 1]?.focus();
        }
    };
    const height = Math.min(items.length * 34 + 12, 420);
    return (
        <div
            ref={ref}
            className="fs-menu"
            role="menu"
            aria-label={t('editor.menu.aria')}
            data-testid="context-menu"
            style={{ left: Math.max(8, Math.min(x, window.innerWidth - 248)), top: Math.max(8, Math.min(y, window.innerHeight - height - 8)) }}
            onKeyDown={onKeyDown}
        >
            {items.map(item => (
                <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    className={item.danger ? 'fs-menu__item is-danger' : 'fs-menu__item'}
                    data-testid={`menu-${item.id}`}
                    onClick={() => {
                        item.action();
                        if (!item.keepOpen) onClose();
                    }}
                >
                    {item.label}
                </button>
            ))}
        </div>
    );
}
