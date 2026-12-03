import { Icon } from '../design';
import { t } from '../i18n';
import { href, navigate } from './router';
import { SCREEN_ROUTES, type ScreenRoute } from './routes';

/** The left navigation: one entry per screen route with a `nav` slot, in route order. */
export function NavRail({ current }: { current?: ScreenRoute }) {
    const active = current?.navParent ?? current?.id;
    return (
        <nav className="fs-nav" aria-label={t('shell.nav.label')}>
            <ul>
                {SCREEN_ROUTES.filter(route => route.nav).map(route => (
                    <li key={route.id}>
                        <a
                            className="fs-nav__item"
                            href={href(route.path)}
                            aria-current={route.id === active ? 'page' : undefined}
                            data-testid={`nav-${route.id}`}
                            onClick={event => {
                                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                                event.preventDefault();
                                navigate(route.path);
                            }}
                        >
                            <Icon name={route.nav!.icon} size={15} />
                            <span>{t(`shell.nav.${route.id}`)}</span>
                        </a>
                    </li>
                ))}
            </ul>
        </nav>
    );
}
