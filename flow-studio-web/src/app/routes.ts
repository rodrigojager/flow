import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { IconName } from '../design/icons';

/** What a screen receives from the router. */
export interface ScreenProps {
    params: Record<string, string>;
    query: URLSearchParams;
}

export type ScreenId =
    | 'home' | 'runs' | 'run' | 'inbox' | 'triggers' | 'templates' | 'connectors' | 'models' | 'vault' | 'pack' | 'settings'
    | 'editor' | 'dialog' | 'panels' | 'app';

export interface ScreenRoute {
    id: ScreenId;
    /** Path pattern; `:name` segments become params. */
    path: string;
    /** `shell` screens sit inside the top bar and navigation; `bare` screens render alone (the host's dialog and panels pages). */
    chrome: 'shell' | 'bare';
    /** Present when the screen has an entry in the navigation, in this order. Its label is `shell.nav.<id>`. */
    nav?: { icon: IconName };
    /** Navigation entry highlighted while this screen is open. */
    navParent?: ScreenId;
    /** The path the e2e test opens to reach the screen (with sample params). */
    sample: string;
    component: LazyExoticComponent<ComponentType<ScreenProps>>;
}

/** Every screen of PLAN-studio.md. Each screen lives in `src/screens/<id>/index.tsx` with its bundle in `src/i18n/<locale>/<id>.json`. */
export const SCREEN_ROUTES: ScreenRoute[] = [
    { id: 'home', path: '/', chrome: 'shell', nav: { icon: 'layers' }, sample: '/', component: lazy(() => import('../screens/home')) },
    { id: 'runs', path: '/runs', chrome: 'shell', nav: { icon: 'activity' }, sample: '/runs', component: lazy(() => import('../screens/runs')) },
    { id: 'run', path: '/runs/:runId', chrome: 'shell', navParent: 'runs', sample: '/runs/sample-run', component: lazy(() => import('../screens/run')) },
    { id: 'inbox', path: '/inbox', chrome: 'shell', nav: { icon: 'bell' }, sample: '/inbox', component: lazy(() => import('../screens/inbox')) },
    { id: 'triggers', path: '/schedules', chrome: 'shell', nav: { icon: 'clock' }, sample: '/schedules', component: lazy(() => import('../screens/triggers')) },
    { id: 'templates', path: '/templates', chrome: 'shell', nav: { icon: 'grid' }, sample: '/templates', component: lazy(() => import('../screens/templates')) },
    { id: 'connectors', path: '/connectors', chrome: 'shell', nav: { icon: 'plug' }, sample: '/connectors', component: lazy(() => import('../screens/connectors')) },
    { id: 'models', path: '/models', chrome: 'shell', nav: { icon: 'cpu' }, sample: '/models', component: lazy(() => import('../screens/models')) },
    { id: 'vault', path: '/vault', chrome: 'shell', nav: { icon: 'key' }, sample: '/vault', component: lazy(() => import('../screens/vault')) },
    { id: 'pack', path: '/pack', chrome: 'shell', nav: { icon: 'package' }, sample: '/pack', component: lazy(() => import('../screens/pack')) },
    { id: 'settings', path: '/settings', chrome: 'shell', nav: { icon: 'sliders' }, sample: '/settings', component: lazy(() => import('../screens/settings')) },
    { id: 'editor', path: '/editor', chrome: 'shell', navParent: 'home', sample: '/editor', component: lazy(() => import('../screens/editor')) },
    { id: 'dialog', path: '/dialog/:runId', chrome: 'bare', sample: '/dialog/sample-run', component: lazy(() => import('../screens/dialog')) },
    { id: 'panels', path: '/panels/:runId', chrome: 'bare', sample: '/panels/sample-run', component: lazy(() => import('../screens/panels')) },
    { id: 'app', path: '/app', chrome: 'bare', sample: '/app', component: lazy(() => import('../screens/app')) }
];
