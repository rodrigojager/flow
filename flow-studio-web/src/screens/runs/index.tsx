import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, errorText, type GraphListing } from '../../api/client';
import type { ScreenProps } from '../../app/routes';
import { navigate } from '../../app/router';
import { api } from '../../app/session';
import { Button, Icon } from '../../design';
import { t, useLocale } from '../../i18n';
import { RUN_ORIGINS, RUN_PERIODS, RUN_STATUSES, RunsFilters, type RunPeriod, type RunsFilterState } from './RunsFilters';
import { RunsTable } from './RunsTable';
import { runsApi, type RunOriginKind, type RunStatus, type RunSummary, type RunSummaryPage, type RunSummaryQuery } from './runs-api';
import './runs.css';

/** How often the rows and the header counts refresh while the screen is open. */
const REFRESH_MS = 5_000;
/** Rows asked per page; a refresh asks for every loaded row up to the server's maximum. */
const PAGE_SIZE = 50;
const PAGE_MAX = 200;
/** Typing pause before the search goes to the server. */
const SEARCH_DELAY_MS = 300;
const DAY_MS = 86_400_000;

type Notice = { tone: 'ok' | 'error'; text: string };
interface HeaderCounts { running: number; waiting: number; today: number }
interface LoadedRuns { runs: RunSummary[]; counts: Record<RunStatus, number>; total: number; nextCursor?: string }

const NO_FILTERS: RunsFilterState = { status: 'all', flow: '', origin: '', period: 'all', q: '' };

function filtersFromQuery(query: URLSearchParams): RunsFilterState {
    const status = query.get('status') ?? '';
    const origin = query.get('origin') ?? '';
    const period = query.get('period') ?? '';
    return {
        status: RUN_STATUSES.includes(status as RunStatus) ? (status as RunStatus) : 'all',
        flow: query.get('flow') ?? '',
        origin: RUN_ORIGINS.includes(origin as RunOriginKind) ? (origin as RunOriginKind) : '',
        period: RUN_PERIODS.includes(period as RunPeriod) ? (period as RunPeriod) : NO_FILTERS.period,
        q: query.get('q') ?? ''
    };
}

function addressOf(filters: RunsFilterState): string {
    const params = new URLSearchParams();
    if (filters.status !== 'all') params.set('status', filters.status);
    if (filters.flow) params.set('flow', filters.flow);
    if (filters.origin) params.set('origin', filters.origin);
    if (filters.period !== NO_FILTERS.period) params.set('period', filters.period);
    if (filters.q.trim()) params.set('q', filters.q.trim());
    const text = params.toString();
    return text ? `/runs?${text}` : '/runs';
}

function startOfToday(): Date {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
}

/** Period is the client's: it becomes the `from` of the query. */
function fromOf(period: RunPeriod): string | undefined {
    if (period === 'today') return startOfToday().toISOString();
    if (period === '7d') return new Date(Date.now() - 7 * DAY_MS).toISOString();
    if (period === '30d') return new Date(Date.now() - 30 * DAY_MS).toISOString();
    return undefined;
}

function queryOf(filters: RunsFilterState): RunSummaryQuery {
    return {
        status: filters.status === 'all' ? undefined : filters.status,
        flow: filters.flow || undefined,
        origin: filters.origin || undefined,
        from: fromOf(filters.period),
        q: filters.q.trim() || undefined
    };
}

function isFiltered(filters: RunsFilterState): boolean {
    return addressOf(filters) !== addressOf(NO_FILTERS);
}

function loaded(page: RunSummaryPage): LoadedRuns {
    return { runs: page.runs, counts: page.counts, total: page.total, nextCursor: page.nextCursor };
}

/**
 * Runs (W1): every run of the workspace as the server summarizes it (`GET /api/run-summaries`), with filters kept in
 * the address (`/runs?status=&flow=&origin=&period=&q=`), counts per status, "Load more" and a refresh every 5 seconds.
 */
export default function RunsScreen({ query }: ScreenProps) {
    useLocale();
    // The router hands a new URLSearchParams on every render; the filters change only with the address text.
    const queryText = query.toString();
    const filters = useMemo(() => filtersFromQuery(new URLSearchParams(queryText)), [queryText]);
    const filterKey = addressOf(filters);
    const [search, setSearch] = useState(filters.q);
    const [flows, setFlows] = useState<GraphListing[]>([]);
    const [data, setData] = useState<LoadedRuns>();
    const [header, setHeader] = useState<HeaderCounts>();
    const [notice, setNotice] = useState<Notice>();
    const [loadingMore, setLoadingMore] = useState(false);
    const [confirming, setConfirming] = useState<string>();
    const [busy, setBusy] = useState<string>();
    const [now, setNow] = useState(() => Date.now());
    /** The filters the shown rows belong to; an answer for older filters is dropped. */
    const current = useRef(filterKey);
    current.current = filterKey;
    const rowsShown = useRef(0);
    rowsShown.current = data?.runs.length ?? 0;

    const change = useCallback((patch: Partial<RunsFilterState>) => {
        navigate(addressOf({ ...filters, ...patch }), { replace: true });
    }, [filters]);

    const loadHeader = useCallback(async () => {
        try {
            const [all, today] = await Promise.all([
                runsApi.page({ limit: 1 }),
                runsApi.page({ from: startOfToday().toISOString(), limit: 1 })
            ]);
            setHeader({ running: all.counts.running ?? 0, waiting: all.counts.waiting ?? 0, today: today.total });
        } catch {
            // The list shows the error; the header keeps its plain summary.
        }
    }, []);

    /** The first page, or every loaded row again on a refresh (up to the server's maximum). */
    const loadFirst = useCallback(async (refresh: boolean) => {
        const key = filterKey;
        const limit = refresh ? Math.min(PAGE_MAX, Math.max(PAGE_SIZE, rowsShown.current)) : PAGE_SIZE;
        try {
            const page = await runsApi.page({ ...queryOf(filters), limit });
            if (current.current !== key) return;
            setNow(Date.now());
            setData(previous => {
                if (!refresh || !previous || previous.runs.length <= PAGE_MAX) return loaded(page);
                // More rows loaded than one page can hold: update the ones the refresh saw and keep the rest.
                const fresh = new Map(page.runs.map(run => [run.runId, run]));
                return { ...previous, counts: page.counts, total: page.total, runs: previous.runs.map(run => fresh.get(run.runId) ?? run) };
            });
            if (!refresh) setNotice(undefined);
        } catch (failure) {
            if (current.current !== key) return;
            if (!refresh) setData(undefined);
            setNotice({ tone: 'error', text: t('runs.loadFailed', { error: errorText(failure) }) });
        }
    }, [filters, filterKey]);

    useEffect(() => {
        setData(undefined);
        setConfirming(undefined);
        void loadFirst(false);
        const timer = window.setInterval(() => { void loadFirst(true); }, REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [loadFirst]);

    useEffect(() => {
        void loadHeader();
        const timer = window.setInterval(() => { void loadHeader(); }, REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [loadHeader]);

    useEffect(() => {
        void api().graphs().then(answer => setFlows(answer.graphs), () => setFlows([]));
    }, []);

    // The search box follows the address (a cleared filter, the browser's back) and writes to it after a pause.
    useEffect(() => { setSearch(filters.q); }, [filters.q]);
    useEffect(() => {
        if (search.trim() === filters.q.trim()) return;
        const timer = window.setTimeout(() => change({ q: search }), SEARCH_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [search, filters.q, change]);

    const loadMore = async () => {
        if (!data?.nextCursor) return;
        const key = filterKey;
        setLoadingMore(true);
        try {
            const page = await runsApi.page({ ...queryOf(filters), limit: PAGE_SIZE, cursor: data.nextCursor });
            if (current.current !== key) return;
            setData(previous => {
                const known = new Set(previous?.runs.map(run => run.runId));
                return { ...loaded(page), runs: [...(previous?.runs ?? []), ...page.runs.filter(run => !known.has(run.runId))] };
            });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('runs.loadFailed', { error: errorText(failure) }) });
        } finally {
            setLoadingMore(false);
        }
    };

    const replay = async (run: RunSummary) => {
        setBusy(run.runId);
        try {
            const answer = await api().replayRun(run.runId);
            navigate(`/runs/${encodeURIComponent(answer.run.id)}`);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('runs.notice.replayFailed', { runId: run.runId, error: errorText(failure) }) });
        } finally {
            setBusy(undefined);
        }
    };

    const cancel = async (run: RunSummary) => {
        setBusy(run.runId);
        try {
            await api().cancelRun(run.runId);
            setNotice({ tone: 'ok', text: t('runs.notice.cancelled', { runId: run.runId }) });
        } catch (failure) {
            const text = failure instanceof ApiError && failure.status === 409
                ? t('runs.notice.notRunning', { runId: run.runId })
                : t('runs.notice.cancelFailed', { runId: run.runId, error: errorText(failure) });
            setNotice({ tone: 'error', text });
        } finally {
            setBusy(undefined);
            setConfirming(undefined);
            void loadFirst(true);
            void loadHeader();
        }
    };

    const empty = data !== undefined && data.runs.length === 0 && !isFiltered(filters);

    return (
        <section className="fs-screen fs-runs-screen" data-testid="screen-runs" aria-labelledby="screen-runs-title">
            <header className="fs-screen__head">
                <h1 id="screen-runs-title" className="fs-screen__title">{t('runs.title')}</h1>
            </header>
            <p className="fs-screen__summary fs-runs-summary" data-testid="runs-summary">
                {header ? t('runs.summaryCounts', { ...header }) : t('runs.summary')}
            </p>
            <div className="fs-notice" role="status" aria-live="polite" data-testid="runs-notice" data-tone={notice?.tone}>{notice?.text}</div>

            {empty ? (
                <div className="fs-runs-empty" data-testid="runs-empty">
                    <span className="fs-runs-empty__icon"><Icon name="activity" size={20} /></span>
                    <h2 className="fs-runs-empty__title">{t('runs.empty.title')}</h2>
                    <p className="fs-runs-empty__text">{t('runs.empty.text')}</p>
                    <div className="fs-runs-empty__actions">
                        <Button variant="primary" icon="layers" onClick={() => navigate('/')}>{t('runs.empty.flows')}</Button>
                        <Button icon="grid" onClick={() => navigate('/templates')}>{t('runs.empty.templates')}</Button>
                    </div>
                </div>
            ) : (
                <div className="fs-section">
                    <RunsFilters filters={filters} search={search} onSearch={setSearch} onChange={change} flows={flows} counts={data?.counts} />
                    {data === undefined ? (
                        <p className="fs-hint" role="status">{t('runs.loading')}</p>
                    ) : (
                        <>
                            <RunsTable
                                runs={data.runs}
                                now={now}
                                confirming={confirming}
                                busy={busy}
                                onOpen={run => navigate(`/runs/${encodeURIComponent(run.runId)}`)}
                                onReplay={run => void replay(run)}
                                onAskCancel={run => setConfirming(run?.runId)}
                                onCancel={run => void cancel(run)}
                                onNeedsYou={run => navigate(`/inbox?run=${encodeURIComponent(run.runId)}`)}
                                noResult={(
                                    <span className="fs-runs-noresult__body" data-testid="runs-no-result">
                                        {t('runs.noResult')}
                                        <Button size="sm" onClick={() => navigate('/runs', { replace: true })}>{t('runs.clearFilters')}</Button>
                                    </span>
                                )}
                            />
                            <div className="fs-runs-foot">
                                <p className="fs-hint" data-testid="runs-shown">{t('runs.shown', { shown: data.runs.length, total: data.total })}</p>
                                {data.nextCursor ? (
                                    <Button icon="chevdown" data-testid="runs-load-more" disabled={loadingMore} onClick={() => void loadMore()}>{t('runs.loadMore')}</Button>
                                ) : null}
                            </div>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
