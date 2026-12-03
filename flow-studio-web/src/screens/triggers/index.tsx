import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowStudioGraph, FlowStudioTrigger } from '@cybervinci/flow-shared';
import { ApiError, errorText, type GraphListing } from '../../api/client';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { Button, Pill } from '../../design';
import { EMPTY_SELECTION, GraphCanvas, type GraphSelection } from '../../graph';
import { t } from '../../i18n';
import { DaemonCard } from './DaemonCard';
import { HistoryCard } from './HistoryCard';
import { formFromTrigger, freshTriggerId, newTrigger, replaceTrigger, triggerFromForm, type ScheduleForm, type ScheduleOverview } from './model';
import { formatInZone, ScheduleFormCard } from './ScheduleForm';
import './triggers.css';

/** How often the daemon card and the next runs refresh while the screen is open. */
const REFRESH_MS = 10_000;

type Notice = { tone: 'ok' | 'error'; text: string };

/** Field-level messages of a refused save (the server's validator), else the error itself. */
function saveErrors(error: unknown): string[] {
    if (error instanceof ApiError && error.errors.length) return error.errors.map(issue => issue.message);
    return [errorText(error)];
}

/**
 * Schedules (W5): the triggers of a flow with their schedule editor, the next runs and generated cron as the server
 * computes them (`GET /api/schedule`, never in the browser), the background service card and the trigger history.
 * Deep link: `/schedules?graph=<workspace-relative path>&trigger=<id>`.
 */
export default function TriggersScreen({ query }: ScreenProps) {
    const [graphs, setGraphs] = useState<GraphListing[]>();
    const [path, setPath] = useState<string | undefined>(query.get('graph') ?? undefined);
    const [graph, setGraph] = useState<FlowStudioGraph>();
    /** The saved id of the trigger in the form; undefined with `isNew`. */
    const [selected, setSelected] = useState<string | undefined>(query.get('trigger') ?? undefined);
    const [isNew, setIsNew] = useState(false);
    const [form, setForm] = useState<ScheduleForm>();
    const [dirty, setDirty] = useState(false);
    const [presets, setPresets] = useState<string[]>([]);
    const [overview, setOverview] = useState<ScheduleOverview>();
    const [errors, setErrors] = useState<string[]>([]);
    const [notice, setNotice] = useState<Notice>();
    const [busy, setBusy] = useState(false);
    /** The trigger of the deep link, picked once when its flow loads. */
    const wantedTrigger = useRef<string | undefined>(query.get('trigger') ?? undefined);

    const loadOverview = useCallback(async () => {
        try {
            setOverview(await api().schedule() as unknown as ScheduleOverview);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('triggers.loadFailed', { error: errorText(failure) }) });
        }
    }, []);

    const loadGraphs = useCallback(async () => {
        try {
            const listed = (await api().graphs()).graphs;
            setGraphs(listed);
            setPath(current => (current && listed.some(item => item.path === current) ? current : (listed.find(item => item.triggers.length) ?? listed[0])?.path));
        } catch (failure) {
            setGraphs([]);
            setNotice({ tone: 'error', text: t('triggers.loadFailed', { error: errorText(failure) }) });
        }
    }, []);

    useEffect(() => {
        void loadGraphs();
        void loadOverview();
        const timer = window.setInterval(() => { void loadOverview(); }, REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [loadGraphs, loadOverview]);

    const edit = useCallback((trigger: FlowStudioTrigger | undefined, options: { isNew?: boolean } = {}) => {
        setIsNew(Boolean(options.isNew));
        setSelected(options.isNew ? undefined : trigger?.id);
        setForm(trigger ? formFromTrigger(trigger) : undefined);
        setDirty(Boolean(options.isNew));
        setErrors([]);
    }, []);

    // Loading a flow: its graph file and its input presets; the trigger of the deep link, else the first one.
    useEffect(() => {
        if (!path) {
            setGraph(undefined);
            setForm(undefined);
            return;
        }
        let live = true;
        void (async () => {
            try {
                const loaded = (await api().graph(path)).graph;
                if (!live) return;
                setGraph(loaded);
                const triggers = loaded.triggers ?? [];
                const wanted = wantedTrigger.current;
                wantedTrigger.current = undefined;
                edit(triggers.find(trigger => trigger.id === wanted) ?? triggers[0]);
                const names = await api().presets(loaded.id).then(answer => answer.presets.map(preset => preset.name), () => []);
                if (live) setPresets(names);
            } catch (failure) {
                if (live) setNotice({ tone: 'error', text: t('triggers.loadFailed', { error: errorText(failure) }) });
            }
        })();
        return () => { live = false; };
    }, [path, edit]);

    const triggers = useMemo(() => graph?.triggers ?? [], [graph]);
    const listingOf = useCallback((id: string | undefined) => overview?.triggers.find(item => item.graph === path && item.triggerId === id), [overview, path]);
    const base = triggers.find(trigger => trigger.id === selected);

    const change = (patch: Partial<ScheduleForm>) => {
        setForm(current => (current ? { ...current, ...patch } : current));
        setDirty(true);
    };

    const writeTriggers = async (next: FlowStudioTrigger[]): Promise<FlowStudioGraph> => {
        if (!graph || !path) throw new Error(t('triggers.noFlow'));
        const { triggers: _drop, ...rest } = graph;
        const updated: FlowStudioGraph = next.length ? { ...rest, triggers: next } : rest;
        await api().saveGraph(updated, path);
        setGraph(updated);
        return updated;
    };

    const save = async () => {
        if (!form || !graph) return;
        const trigger = triggerFromForm(form, base);
        if (!trigger.id) return setErrors([t('triggers.form.idRequired')]);
        if (triggers.some(item => item.id === trigger.id && item.id !== selected)) return setErrors([t('triggers.form.idTaken', { id: trigger.id })]);
        setBusy(true);
        setErrors([]);
        try {
            await writeTriggers(replaceTrigger(triggers, isNew ? undefined : selected, trigger));
            edit(trigger);
            setNotice({ tone: 'ok', text: t('triggers.saved', { id: trigger.id }) });
            await Promise.all([loadOverview(), loadGraphs()]);
        } catch (failure) {
            setErrors(saveErrors(failure));
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!selected) return;
        setBusy(true);
        try {
            const updated = await writeTriggers(triggers.filter(trigger => trigger.id !== selected));
            edit(updated.triggers?.[0]);
            setNotice({ tone: 'ok', text: t('triggers.removed', { id: selected }) });
            await Promise.all([loadOverview(), loadGraphs()]);
        } catch (failure) {
            setNotice({ tone: 'error', text: saveErrors(failure).join(' ') });
        } finally {
            setBusy(false);
        }
    };

    const runNow = async () => {
        if (!selected || !path) return;
        setBusy(true);
        try {
            const answer = await api().runScheduleNow({ graph: path, trigger: selected });
            const entry = answer.entry as { runId?: unknown } | undefined;
            const runId = typeof entry?.runId === 'string' ? entry.runId : undefined;
            setNotice({ tone: 'ok', text: runId ? t('triggers.runStarted', { runId }) : t('triggers.runRequested') });
            await loadOverview();
        } catch (failure) {
            setNotice({ tone: 'error', text: failure instanceof ApiError && failure.status === 503 ? t('triggers.daemonNeeded') : errorText(failure) });
        } finally {
            setBusy(false);
        }
    };

    const setPaused = async (paused: boolean) => {
        setBusy(true);
        try {
            if (paused) await api().pauseSchedule();
            else await api().resumeSchedule();
            setNotice({ tone: 'ok', text: t(paused ? 'triggers.daemon.pausedNotice' : 'triggers.daemon.resumedNotice') });
            await loadOverview();
        } catch (failure) {
            setNotice({ tone: 'error', text: errorText(failure) });
        } finally {
            setBusy(false);
        }
    };

    const selection: GraphSelection = useMemo(() => ({ ...EMPTY_SELECTION, triggers: selected ? [selected] : [] }), [selected]);
    const onCanvasSelect = (next: GraphSelection) => {
        const id = next.triggers.length === 1 ? next.triggers[0] : undefined;
        const picked = id ? triggers.find(trigger => trigger.id === id) : undefined;
        if (picked && picked.id !== selected) edit(picked);
    };

    const workspaceTriggers = overview?.triggers ?? [];

    return (
        <section className="fs-screen fs-trg" data-testid="screen-triggers" aria-labelledby="screen-triggers-title">
            <header className="fs-screen__head">
                <h1 id="screen-triggers-title" className="fs-screen__title">{t('triggers.title')}</h1>
            </header>
            <p className="fs-screen__summary">{t('triggers.summary')}</p>
            <div className="fs-trg-notice" role="status" aria-live="polite" data-testid="triggers-notice" data-tone={notice?.tone}>{notice?.text}</div>

            <div className="fs-trg-layout">
                <aside className="fs-trg-side">
                    <section className="fs-trg-card" aria-labelledby="trigger-list-title">
                        <label className="fs-field__label" htmlFor="trigger-flow">{t('triggers.flow')}</label>
                        {graphs === undefined ? <p className="fs-trg-hint" role="status">{t('triggers.loading')}</p> : graphs.length ? (
                            <select id="trigger-flow" className="fs-input" data-testid="trigger-flow" value={path ?? ''} onChange={event => setPath(event.target.value)}>
                                {graphs.map(item => <option key={item.path} value={item.path}>{`${item.name} (${item.path})`}</option>)}
                            </select>
                        ) : <p className="fs-trg-hint" data-testid="no-flows">{t('triggers.noFlows')}</p>}
                        <h2 id="trigger-list-title" className="fs-trg-card__title">{t('triggers.list.title')}</h2>
                        {graph && !triggers.length && !isNew ? <p className="fs-trg-hint" data-testid="no-triggers">{t('triggers.list.empty')}</p> : null}
                        <ul className="fs-trg-list" data-testid="trigger-list">
                            {triggers.map(trigger => {
                                const listing = listingOf(trigger.id);
                                return (
                                    <li key={trigger.id}>
                                        <button type="button" className="fs-trg-item" aria-current={!isNew && trigger.id === selected ? 'true' : undefined} data-testid={`trigger-item-${trigger.id}`} onClick={() => edit(trigger)}>
                                            <span className="fs-trg-item__name mono">{trigger.id}</span>
                                            {trigger.enabled === false ? <Pill>{t('triggers.list.off')}</Pill> : <Pill tone="green">{t('triggers.list.on')}</Pill>}
                                            <span className="fs-trg-item__meta">
                                                {listing?.nextRuns[0] ? t('triggers.list.next', { time: formatInZone(listing.nextRuns[0], listing.tz) }) : listing?.cron ?? ''}
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                        <Button icon="plus" data-testid="trigger-add" disabled={!graph || busy} onClick={() => edit(newTrigger(freshTriggerId(triggers)), { isNew: true })}>{t('triggers.list.add')}</Button>
                    </section>
                    {graph ? (
                        <div className="fs-trg-canvas" data-testid="trigger-canvas" aria-label={t('triggers.canvas')}>
                            <GraphCanvas graph={graph} selection={selection} onSelect={onCanvasSelect} />
                        </div>
                    ) : null}
                </aside>

                <div className="fs-trg-main">
                    {form ? (
                        <ScheduleFormCard
                            key={isNew ? 'new' : selected}
                            form={form}
                            onChange={change}
                            presets={presets}
                            listing={isNew ? undefined : listingOf(selected)}
                            dirty={dirty}
                            isNew={isNew}
                            busy={busy}
                            errors={errors}
                            onSave={() => void save()}
                            onRemove={() => void remove()}
                            onRunNow={() => void runNow()}
                        />
                    ) : (
                        <section className="fs-trg-card fs-trg-empty" data-testid="schedule-empty">
                            <p className="fs-trg-hint">{graph ? t('triggers.pickOrAdd') : t('triggers.pickFlow')}</p>
                        </section>
                    )}
                </div>
            </div>

            <div className="fs-trg-bottom">
                <DaemonCard overview={overview} busy={busy} onPause={() => void setPaused(true)} onResume={() => void setPaused(false)} onRefresh={() => void loadOverview()} />
                <HistoryCard triggers={workspaceTriggers} />
            </div>
        </section>
    );
}
