import { useEffect, useState } from 'react';
import { ApiError, type HealthResponse } from '../api/client';
import { Pill } from '../design';
import { t } from '../i18n';
import { href, navigate } from './router';
import type { ScreenRoute } from './routes';
import { api } from './session';

type Connection = { state: 'checking' } | { state: 'connected'; health: HealthResponse } | { state: 'unauthorized' } | { state: 'offline' };

export function TopBar({ current }: { current?: ScreenRoute }) {
    const [connection, setConnection] = useState<Connection>({ state: 'checking' });
    useEffect(() => {
        let alive = true;
        api().health().then(
            health => alive && setConnection({ state: 'connected', health }),
            error => alive && setConnection({ state: error instanceof ApiError && error.status === 401 ? 'unauthorized' : 'offline' })
        );
        return () => { alive = false; };
    }, []);

    return (
        <header className="fs-top">
            <a
                className="fs-brand"
                href={href('/')}
                onClick={event => { event.preventDefault(); navigate('/'); }}
                aria-label={t('shell.brandHome')}
            >
                <span className="fs-logo" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round">
                        <circle cx="5" cy="7" r="2.2" fill="#fff" />
                        <circle cx="19" cy="7" r="2.2" fill="#fff" />
                        <circle cx="12" cy="18" r="2.2" fill="#fff" />
                        <path d="M7 7h10M6 9l5 7M18 9l-5 7" />
                    </svg>
                </span>
                <span className="fs-word">{t('shell.product')}</span>
            </a>
            <span className="fs-vsep" aria-hidden="true" />
            <span className="fs-crumb" data-testid="screen-crumb">{current ? t(`shell.nav.${current.id}`) : t('shell.notFound.title')}</span>
            <span className="fs-grow" />
            <span data-testid="connection" data-state={connection.state}>
                {connection.state === 'connected' ? (
                    <Pill tone="green" icon="check">{t('shell.connection.connected')}</Pill>
                ) : connection.state === 'unauthorized' ? (
                    <Pill tone="rose" icon="lock">{t('shell.connection.unauthorized')}</Pill>
                ) : connection.state === 'offline' ? (
                    <Pill tone="amber" icon="alert">{t('shell.connection.offline')}</Pill>
                ) : (
                    <Pill>{t('shell.connection.checking')}</Pill>
                )}
            </span>
        </header>
    );
}
