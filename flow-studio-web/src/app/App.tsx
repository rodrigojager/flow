import { Suspense } from 'react';
import { t, useLocale } from '../i18n';
import { NavRail } from './NavRail';
import { NotFound } from './NotFound';
import { matchRoute, useLocation } from './router';
import { TopBar } from './TopBar';

export function App() {
    useLocale();
    const location = useLocation();
    const match = matchRoute(location.pathname, location.search);
    const Screen = match?.route.component;
    const content = Screen ? (
        <Suspense fallback={<div className="fs-loading" role="status">{t('shell.loading')}</div>}>
            <Screen params={match.params} query={match.query} />
        </Suspense>
    ) : (
        <NotFound />
    );

    if (match?.route.chrome === 'bare') return <main className="fs-bare">{content}</main>;

    return (
        <div className="fs-app">
            <a className="fs-skip" href="#fs-main">{t('shell.skipToContent')}</a>
            <TopBar current={match?.route} />
            <div className="fs-body">
                <NavRail current={match?.route} />
                <main id="fs-main" className="fs-main" tabIndex={-1}>
                    {content}
                </main>
            </div>
        </div>
    );
}
