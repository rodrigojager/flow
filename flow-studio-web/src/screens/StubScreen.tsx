import type { ReactNode } from 'react';
import { Pill } from '../design';
import { t } from '../i18n';
import type { ScreenId } from '../app/routes';

/**
 * Placeholder of a screen whose slice has not landed yet: its title and what it will hold, from the screen's own
 * bundle (`<id>.title`, `<id>.summary`). The owning slice replaces the screen's `index.tsx`.
 */
export function StubScreen({ id, children }: { id: ScreenId; children?: ReactNode }) {
    return (
        <section className="fs-screen" data-testid={`screen-${id}`} aria-labelledby={`screen-${id}-title`}>
            <header className="fs-screen__head">
                <h1 id={`screen-${id}-title`} className="fs-screen__title">{t(`${id}.title`)}</h1>
                <Pill tone="violet">{t('shell.comingSoon')}</Pill>
            </header>
            <p className="fs-screen__summary">{t(`${id}.summary`)}</p>
            {children}
        </section>
    );
}
