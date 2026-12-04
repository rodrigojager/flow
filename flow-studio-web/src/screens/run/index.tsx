/**
 * The run view (W4, use cases 29 to 32 and 37 to 40, PAR-13 to PAR-15): run header with live numbers, the canvas
 * with each block's state and animated active edges, "follow the run", and the panel tabs Live (what needs you,
 * what runs, timeline), Result (artifacts, state, compare), Checkpoints (replay from here), Effects and History, and
 * Panels when the run showed panels (G3).
 * Cancel, replay and resume go through the run API; dialogs are answered with `POST /api/runs/{id}/answer`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError, type ResumeRunRequest, type RunRecord } from '../../api/client';
import { href, navigate } from '../../app/router';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { Button, Pill } from '../../design';
import { EMPTY_SELECTION, GraphCanvas, type GraphCanvasControls, type GraphSelection } from '../../graph';
import { t } from '../../i18n';
import { InteractionCard } from './Interaction';
import { CheckpointsPanel, EffectsPanel, HistoryPanel, LivePanel, ResultPanel } from './Panels';
import { RunHeader } from './RunHeader';
import { RunPanels, runPanels } from './RunPanels';
import { focusNode, openInteraction, runGraphState, runMetrics } from './runState';
import { useRun } from './useRun';
import './run.css';

const TABS = ['live', 'result', 'checkpoints', 'effects', 'history'] as const;
/** Shown after the other tabs, only when the run showed a panel. */
const PANELS_TAB = 'panels';
type Tab = (typeof TABS)[number] | typeof PANELS_TAB;
const HISTORY_LIMIT = 30;

function useClock(active: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [active]);
    return now;
}

export default function RunScreen({ params }: ScreenProps) {
    const runId = params.runId;
    const { record, error, refresh } = useRun(runId);
    const [tab, setTab] = useState<Tab>('live');
    const [follow, setFollow] = useState(true);
    const [selection, setSelection] = useState<GraphSelection>(EMPTY_SELECTION);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string }>();
    const [history, setHistory] = useState<RunRecord[]>([]);
    const controls = useRef<GraphCanvasControls | undefined>(undefined);
    const tabList = useRef<HTMLDivElement>(null);
    const now = useClock(record?.status === 'running');

    const graphState = useMemo(() => (record ? runGraphState(record.graph, record) : undefined), [record]);
    const metrics = useMemo(() => (record ? runMetrics(record, now) : undefined), [record, now]);
    const interaction = useMemo(() => (record ? openInteraction(record) : undefined), [record]);
    const running = useMemo(() => Object.entries(graphState?.nodes ?? {}).filter(([, state]) => state === 'running').map(([id]) => id), [graphState]);
    const focus = record && graphState ? focusNode(record, graphState.nodes) : undefined;
    const graphId = record?.graph.id;
    const hasPanels = useMemo(() => (record ? runPanels(record.events).length > 0 : false), [record]);
    const tabs: readonly Tab[] = hasPanels ? [...TABS, PANELS_TAB] : TABS;

    const loadHistory = useCallback(async () => {
        try {
            const { runs } = await api().runs(HISTORY_LIMIT * 3);
            setHistory(runs.filter(item => !graphId || item.graph?.id === graphId).slice(0, HISTORY_LIMIT));
        } catch {
            setHistory([]);
        }
    }, [graphId]);

    useEffect(() => {
        if (graphId) void loadHistory();
    }, [graphId, record?.status, loadHistory]);

    // Follow the run: keep the active block in view.
    useEffect(() => {
        if (follow && focus) controls.current?.centerOn(focus);
    }, [follow, focus]);

    useEffect(() => {
        if (!hasPanels && tab === PANELS_TAB) setTab('live');
    }, [hasPanels, tab]);

    // A run that starts waiting brings its question forward.
    useEffect(() => {
        if (interaction) setTab('live');
    }, [interaction?.kind, interaction?.nodeId]); // eslint-disable-line react-hooks/exhaustive-deps

    const act = useCallback(async (work: () => Promise<void>, done: string) => {
        setBusy(true);
        setNotice(undefined);
        try {
            await work();
            setNotice({ tone: 'ok', text: done });
        } catch (failure) {
            setNotice({ tone: 'error', text: failure instanceof ApiError || failure instanceof Error ? failure.message : String(failure) });
        } finally {
            setBusy(false);
        }
    }, []);

    const cancel = () => act(async () => {
        await api().cancelRun(runId);
        await refresh({ expectChange: true });
    }, t('run.notice.cancelled'));

    const replay = (checkpointId?: string) => act(async () => {
        const { run } = await api().replayRun(runId, checkpointId);
        navigate(`/runs/${encodeURIComponent(run.id)}`);
    }, t('run.notice.replayed'));

    const resume = (body: ResumeRunRequest) => act(async () => {
        await api().resumeRun(runId, body);
        await refresh({ expectChange: true });
    }, t('run.notice.resumed'));

    const onAnswered = useCallback(() => void refresh({ expectChange: true }), [refresh]);

    const onSelect = useCallback((next: GraphSelection) => {
        setSelection(next);
        if (next.nodes.length && interaction && next.nodes.includes(interaction.nodeId)) setTab('live');
    }, [interaction]);

    const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const index = tabs.indexOf(tab);
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
            : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault();
        setTab(tabs[next]);
        tabList.current?.querySelector<HTMLButtonElement>(`#run-tab-${tabs[next]}`)?.focus();
    };

    const title = <h1 id="screen-run-title" className="fs-screen__title">{t('run.title', { runId })}</h1>;
    if (!record || !graphState || !metrics) {
        return (
            <section className="fs-screen" data-testid="screen-run" aria-labelledby="screen-run-title">
                <header className="fs-screen__head">{title}</header>
                <p className="fs-screen__summary" role={error ? 'alert' : 'status'} data-testid="run-load-status">
                    {error ? (error.notFound ? t('run.notFound', { runId }) : t('run.loadFailed', { detail: error.message })) : t('run.loading')}
                </p>
                {error ? <p><a className="fs-btn fs-btn--ghost" href={href('/runs')}>{t('run.actions.allRuns')}</a></p> : null}
            </section>
        );
    }

    const finished = record.status !== 'running' && record.status !== 'waiting';
    return (
        <section className="fs-run" data-testid="screen-run" aria-labelledby="screen-run-title">
            <header className="fs-run-head">
                <div className="fs-run-head__top">
                    {title}
                    <span className="fs-run-head__flow">{record.graph.name || record.graph.id}</span>
                    <div className="fs-run-head__actions">
                        <Button size="sm" variant="ghost" icon="crosshair" aria-pressed={follow} onClick={() => setFollow(value => !value)} data-testid="follow-toggle">
                            {t('run.actions.follow')}
                        </Button>
                        {record.status === 'running' || record.status === 'waiting' ? (
                            <Button size="sm" variant="danger" icon="square" disabled={busy} onClick={() => void cancel()}>{t('run.actions.cancel')}</Button>
                        ) : null}
                        {finished && record.checkpoints.length ? (
                            <Button size="sm" icon="history" disabled={busy} onClick={() => void replay()}>{t('run.actions.replay')}</Button>
                        ) : null}
                    </div>
                </div>
                <RunHeader record={record} metrics={metrics} />
            </header>
            {notice ? <p className={`fs-run-notice fs-run-notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p> : null}
            <div className="fs-run-body">
                <div className="fs-run-canvas" data-testid="run-canvas">
                    <GraphCanvas
                        graph={record.graph}
                        runState={graphState}
                        selection={selection}
                        onSelect={onSelect}
                        onReady={ready => {
                            controls.current = ready;
                            if (follow && focus) ready.centerOn(focus);
                        }}
                    />
                </div>
                <aside className="fs-run-panel" aria-label={t('run.tabs.aria')}>
                    {interaction ? <InteractionCard record={record} interaction={interaction} resume={resume} busy={busy} onChanged={onAnswered} /> : null}
                    <div className="fs-run-tabs" role="tablist" aria-label={t('run.tabs.aria')} ref={tabList} onKeyDown={onTabKey}>
                        {tabs.map(id => (
                            <button
                                key={id}
                                id={`run-tab-${id}`}
                                type="button"
                                role="tab"
                                aria-selected={tab === id}
                                aria-controls={`run-panel-${id}`}
                                tabIndex={tab === id ? 0 : -1}
                                className={`fs-run-tab${tab === id ? ' is-active' : ''}`}
                                onClick={() => setTab(id)}
                            >
                                {t(`run.tabs.${id}`)}
                                {id === 'live' && interaction ? <span className="fs-run-tab__dot" aria-hidden="true" /> : null}
                            </button>
                        ))}
                    </div>
                    <div id={`run-panel-${tab}`} role="tabpanel" aria-labelledby={`run-tab-${tab}`} tabIndex={0} className="fs-run-tabpanel">
                        {tab === 'live' ? <LivePanel record={record} running={running} /> : null}
                        {tab === 'result' ? <ResultPanel record={record} history={history} /> : null}
                        {tab === 'checkpoints' ? <CheckpointsPanel record={record} busy={busy} onReplay={id => void replay(id)} /> : null}
                        {tab === 'effects' ? <EffectsPanel record={record} /> : null}
                        {tab === 'history' ? <HistoryPanel record={record} history={history} /> : null}
                        {tab === PANELS_TAB ? <RunPanels record={record} /> : null}
                    </div>
                    {record.status === 'waiting' && !interaction ? <Pill tone="amber">{t('run.status.waiting')}</Pill> : null}
                </aside>
            </div>
        </section>
    );
}
