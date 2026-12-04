/**
 * The one `[data-jgenui]` root of a jgenui drawing (ADR-0003): its tokens come from the `studio` theme
 * (`studio-theme.css`, read from the Studio's own tokens) and its `data-jgenui-mode` follows the Studio's mode on
 * `<html data-theme>`, kept in step by a MutationObserver. The kit's scoped preflight resets everything inside the root,
 * so only jgenui draws inside it; the element is handed to the children as the portal container, so overlays keep the
 * theme. There is no theme choice.
 */
import { useEffect, useState, type ReactNode } from 'react';
import './studio-theme.css';

export type StudioMode = 'dark' | 'light';

/** The Studio's mode as `app/theme.ts` sets it on the document element. */
export function studioMode(): StudioMode {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function useStudioMode(): StudioMode {
    const [mode, setMode] = useState<StudioMode>(studioMode);
    useEffect(() => {
        const observer = new MutationObserver(() => setMode(studioMode()));
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        setMode(studioMode());
        return () => observer.disconnect();
    }, []);
    return mode;
}

export interface ThemedScopeProps {
    /** Draws inside the root; `portal` is the root element once mounted, for overlays. */
    children(portal: HTMLElement | null): ReactNode;
    className?: string;
}

export function ThemedScope({ children, className }: ThemedScopeProps) {
    const mode = useStudioMode();
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    return (
        <div ref={setRoot} data-jgenui="" data-jgenui-mode={mode} className={className} data-testid="jgenui-scope">
            {children(root)}
        </div>
    );
}
