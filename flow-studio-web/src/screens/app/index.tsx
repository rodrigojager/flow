/**
 * The packaged app's home page `/app` (G6): the home screen built in the Pack wizard, drawn by jgenui's `RecipeView`
 * inside a `ThemedScope` with the rows of the last completed run, then one `PanelView` per panel that run showed on
 * the app channel. Flow's own markup sits outside the scopes: the Run button (the screen's parameters are the flow's
 * Entry fields, and a dashboard carries no action of its own), the run status line and the link to the Studio.
 * Without a home screen the page goes to the Studio. Opened without `?theme=`, it follows the system's light or dark
 * mode while open. The home screen needs no AI: it is data in the package.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Recipe, RunResult } from '@jgenui/core';
import { RecipeView } from '@jgenui/react';
import type { FlowStudioGraph } from 'flow-studio-shared';
import { errorText, type RunRecord } from '../../api/client';
import { href, navigate } from '../../app/router';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { applyTheme } from '../../app/theme';
import { Button } from '../../design';
import { PanelView, ThemedScope } from '../../dialog';
import { t, useLocale } from '../../i18n';
import { entryFieldsOf } from '../home/entry-fields';
import { packApi, type AppAnswer } from '../pack/pack-api';
import '../dialog/dialog-page.css';
import './app.css';

/** How often a started run's status is read until it ends. */
const POLL_MS = 500;
const ENDED = new Set(['completed', 'failed', 'cancelled', 'waiting']);

/** The parameters a recipe starts with: each parameter's default. */
export function defaultParams(recipe: Recipe): Record<string, unknown> {
    return Object.fromEntries(Object.entries(recipe.params ?? {}).map(([name, spec]) => [name, spec.default]));
}

/** A run without rows, for previews of a home screen before any run. */
export function previewRun(recipe: Recipe): RunResult {
    return { data: {}, params: defaultParams(recipe) };
}

/**
 * The flow input of the home screen's parameters: only Entry fields; a list keeps its first value unless the field is
 * a list, and a number field takes a number.
 */
export function appInput(graph: FlowStudioGraph, params: Record<string, unknown>): Record<string, unknown> {
    const input: Record<string, unknown> = {};
    for (const field of entryFieldsOf(graph)) {
        if (!(field.name in params)) continue;
        let value = params[field.name];
        if (Array.isArray(value) && field.widget !== 'multiselect') value = value[0];
        if ((field.widget === 'number' || field.widget === 'integer') && typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) value = Number(value);
        input[field.name] = value;
    }
    return input;
}

/** A home screen drawn alone (the wizard's preview): the recipe in a `ThemedScope`, with its defaults and no rows. */
export function HomeScreenPreview({ recipe, testId }: { recipe: Recipe; testId?: string }) {
    return (
        <div data-testid={testId}>
            <PanelView shown={{ recipe, run: previewRun(recipe) }} headingLevel={3} />
        </div>
    );
}

/** Follows the system's light or dark mode while the page is open, unless the address chose one with `?theme=`. */
function useSystemMode(): void {
    useEffect(() => {
        if (new URLSearchParams(window.location.search).has('theme') || !window.matchMedia) return;
        const query = window.matchMedia('(prefers-color-scheme: light)');
        const follow = () => applyTheme(query.matches ? 'light' : 'dark');
        query.addEventListener('change', follow);
        return () => query.removeEventListener('change', follow);
    }, []);
}

function timeOf(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

export default function AppScreen(_props: ScreenProps) {
    useSystemMode();
    const lang = useLocale();
    const [app, setApp] = useState<AppAnswer>();
    const [loadError, setLoadError] = useState<string>();
    const [graph, setGraph] = useState<FlowStudioGraph>();
    const params = useRef<Record<string, unknown>>({});
    const [started, setStarted] = useState<RunRecord>();
    const [runError, setRunError] = useState<string>();
    const [starting, setStarting] = useState(false);

    const load = useCallback(async () => {
        try {
            const answer = await packApi.app();
            if (!answer.home) {
                navigate('/', { replace: true });
                return;
            }
            params.current = { ...defaultParams(answer.home), ...(answer.run?.params ?? {}) };
            setApp(answer);
            setLoadError(undefined);
        } catch (failure) {
            setLoadError(errorText(failure));
        }
    }, []);

    useEffect(() => {
        void load();
        void api().graph().then(answer => setGraph(answer.graph), failure => setLoadError(errorText(failure)));
    }, [load]);

    // A started run is followed until it ends; a completed one brings its rows and panels.
    useEffect(() => {
        if (!started || ENDED.has(started.status)) return;
        const timer = window.setTimeout(() => {
            void api().run(started.id).then(answer => {
                setStarted(answer.run);
                if (answer.run.status === 'completed') void load();
            }, failure => setRunError(errorText(failure)));
        }, POLL_MS);
        return () => window.clearTimeout(timer);
    }, [started, load]);

    const run = async () => {
        if (!graph) return;
        setStarting(true);
        setRunError(undefined);
        try {
            const answer = await api().startRun({ graph, input: appInput(graph, params.current) });
            setStarted(answer.run);
        } catch (failure) {
            setRunError(errorText(failure));
        } finally {
            setStarting(false);
        }
    };

    const home = app?.home;
    const running = Boolean(starting || (started && !ENDED.has(started.status)));
    const status = runError
        ? t('app.runFailed', { error: runError })
        : started
            ? started.status === 'failed' ? t('app.runFailed', { error: started.error ?? started.status }) : t('app.runStatus', { status: t(`app.status.${started.status}`) })
            : app?.lastRun ? t('app.lastRun', { time: timeOf(app.lastRun.finishedAt) }) : t('app.noRun');

    return (
        <section className="fs-dialog-page fs-dialog fs-app-home" data-testid="screen-app" aria-labelledby="screen-app-title">
            <h1 id="screen-app-title" className="fs-dialog__title">{app?.name ?? t('app.title')}</h1>
            {loadError ? <p className="fs-dialog__outcome fs-dialog__outcome--error" role="alert">{t('app.loadFailed', { error: loadError })}</p> : null}
            {!app && !loadError ? <p role="status">{t('app.loading')}</p> : null}
            {home ? (
                <>
                    <ThemedScope className="fs-dialog__scope">
                        {portal => (
                            <RecipeView
                                recipe={home}
                                run={app?.run}
                                lang={lang}
                                headingLevel={2}
                                onParamsChange={next => { params.current = next; }}
                                portalContainer={portal}
                            />
                        )}
                    </ThemedScope>
                    <div className="fs-dialog__actions">
                        <Button variant="primary" data-testid="app-run" disabled={!graph || running} onClick={() => void run()}>
                            {running ? t('app.running') : t('app.run')}
                        </Button>
                        <span className="fs-app-home__status" role="status" data-testid="app-status" data-status={started?.status}>{status}</span>
                    </div>
                </>
            ) : null}
            {app?.panels.length ? (
                <div className="fs-app-home__panels" data-testid="app-panels">
                    <h2 className="fs-dialog__title">{t('app.panels')}</h2>
                    {app.panels.map(panel => <PanelView key={panel.panelId} shown={panel} headingLevel={3} />)}
                </div>
            ) : null}
            <p><a className="fs-btn fs-btn--ghost" href={href('/')} data-testid="app-open-studio">{t('app.openStudio')}</a></p>
        </section>
    );
}
