import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowStudioGraph, FlowStudioModelProfile } from 'flow-studio-shared';
import { errorText, type GraphListing } from '../../api/client';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { Button, CodeBox } from '../../design';
import { t } from '../../i18n';
import { CargoStep } from './CargoStep';
import { GenerateStep, type ActionNotice } from './GenerateStep';
import { HomeStep } from './HomeStep';
import { NameStep } from './NameStep';
import { packApi } from './pack-api';
import { WindowsPreview } from './WindowsPreview';
import { WindowsStep } from './WindowsStep';
import {
    apiProfiles, DEFAULT_PACK_FORM, FALLBACK_GRADIENTS, hasFileEntry, libraryIconSvg, packRequestBody, parseExtensions,
    svgDataUrl, switchNodeToProfile, type PackForm, type PackResult
} from './model';
import './pack.css';

/** Wait after the last change before the options are checked with the server (dry run). */
const CHECK_DELAY_MS = 250;

const STEPS = ['name', 'home', 'cargo', 'windows', 'generate'] as const;

/** The dry run of the current options: its result, or the server's refusal. */
interface Check { key: string; result?: PackResult; error?: string }

function timeOf(iso: string | null | undefined): string | undefined {
    if (!iso) return undefined;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? undefined : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Pack wizard (P3, G6): name and icon, the home screen (the Pack assistant), what goes along, Windows options and
 * Generate, next to a live Windows preview.
 * Every change is checked with `POST /api/pack` as a dry run, which also returns the equivalent `flow pack` command
 * and the sanitized copy of an uploaded SVG (never previewed before the server cleaned it). Generate calls the same
 * route for real, so the wizard and `flow pack` produce the same files. Deep link: `/pack?graph=<workspace path>`.
 */
export default function PackScreen({ query }: ScreenProps) {
    const [graphs, setGraphs] = useState<GraphListing[]>();
    const [path, setPath] = useState<string | undefined>(query.get('graph') ?? undefined);
    const [graph, setGraph] = useState<FlowStudioGraph>();
    const [graphVersion, setGraphVersion] = useState(0);
    const [loadError, setLoadError] = useState<string>();
    const [gradients, setGradients] = useState<Array<readonly [string, string]>>(FALLBACK_GRADIENTS);
    const [profiles, setProfiles] = useState<FlowStudioModelProfile[]>([]);
    const [form, setForm] = useState<PackForm>(DEFAULT_PACK_FORM);
    const nameTouched = useRef(false);
    const [step, setStep] = useState(0);
    const stepId = STEPS[step];
    const [check, setCheck] = useState<Check>();
    const [paused, setPaused] = useState(false);
    const [elapsed, setElapsed] = useState<number>();
    const [produced, setProduced] = useState<PackResult>();
    const [generateError, setGenerateError] = useState<string>();
    const [action, setAction] = useState<ActionNotice>();
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        void packApi.info().then(info => { if (info.gradients?.length) setGradients(info.gradients); }, () => undefined);
        void api().profiles().then(answer => setProfiles(apiProfiles(answer.profiles ?? [])), () => setProfiles([]));
        void api().graphs().then(answer => {
            setGraphs(answer.graphs);
            setPath(current => (current && answer.graphs.some(item => item.path === current) ? current : answer.graphs[0]?.path));
        }, failure => {
            setGraphs([]);
            setLoadError(t('pack.loadFailed', { error: errorText(failure) }));
        });
    }, []);

    useEffect(() => {
        if (!path) return;
        let live = true;
        void api().graph(path).then(answer => {
            if (!live) return;
            setGraph(answer.graph);
            if (!nameTouched.current) setForm(current => ({ ...current, name: answer.graph.name || answer.graph.id }));
        }, failure => { if (live) setLoadError(t('pack.loadFailed', { error: errorText(failure) })); });
        return () => { live = false; };
    }, [path, graphVersion]);

    const change = useCallback((patch: Partial<PackForm>) => {
        if (patch.name !== undefined) nameTouched.current = true;
        setForm(current => ({ ...current, ...patch }));
    }, []);

    const fileEntry = hasFileEntry(graph);
    const effectiveForm = useMemo(() => (fileEntry ? form : { ...form, contextMenu: false }), [form, fileEntry]);
    const checkKey = path ? JSON.stringify([packRequestBody(effectiveForm, path, true), graphVersion]) : '';

    // Dry run of the current options, a moment after the last change; stale answers are dropped by their key.
    useEffect(() => {
        if (!path || !checkKey) return;
        let live = true;
        const timer = window.setTimeout(() => {
            void packApi.pack(packRequestBody(effectiveForm, path, true)).then(
                result => { if (live) setCheck({ key: checkKey, result }); },
                failure => { if (live) setCheck({ key: checkKey, error: errorText(failure) }); }
            );
        }, CHECK_DELAY_MS);
        return () => { live = false; window.clearTimeout(timer); };
    }, [checkKey, path, effectiveForm]);

    const current = check?.key === checkKey ? check : undefined;
    const lastResult = current?.result ?? check?.result;

    // The uploaded SVG is shown only as the server returned it sanitized for this very upload.
    const [sanitized, setSanitized] = useState<{ source: string; url: string }>();
    useEffect(() => {
        if (form.iconSource === 'svg' && form.uploadedSvg && current?.result) setSanitized({ source: form.uploadedSvg, url: svgDataUrl(current.result.iconSvg) });
    }, [current, form.iconSource, form.uploadedSvg]);
    const iconUrl = form.iconSource === 'library'
        ? svgDataUrl(libraryIconSvg(form.icon, gradients[form.color] ?? FALLBACK_GRADIENTS[0], form.shape))
        : sanitized && sanitized.source === form.uploadedSvg ? sanitized.url : undefined;
    const sanitizing = form.iconSource === 'svg' && Boolean(form.uploadedSvg) && !iconUrl && !current?.error;

    const name = form.name.trim() || t('pack.defaultName');
    const listing = graphs?.find(item => item.path === path);
    const activeTriggers = (graph?.triggers ?? []).filter(trigger => trigger.enabled !== false).length;
    const extensions = parseExtensions(form.extensions);

    // Elapsed seconds while Generate runs.
    const building = elapsed !== undefined;
    useEffect(() => {
        if (!building) return;
        const timer = window.setInterval(() => setElapsed(value => (value === undefined ? value : value + 1)), 1000);
        return () => window.clearInterval(timer);
    }, [building]);

    const generate = async () => {
        if (!path) return;
        setProduced(undefined);
        setGenerateError(undefined);
        setAction(undefined);
        setElapsed(0);
        try {
            setProduced(await packApi.pack(packRequestBody(effectiveForm, path, false)));
        } catch (failure) {
            setGenerateError(errorText(failure));
        } finally {
            setElapsed(undefined);
        }
    };

    const reveal = async () => {
        if (!produced?.file) return;
        setBusy(true);
        try {
            const answer = await packApi.reveal(produced.file);
            setAction({ tone: 'ok', text: answer.opened ? t('pack.generate.folderOpened', { folder: answer.folder }) : t('pack.generate.folderIs', { folder: answer.folder }) });
        } catch (failure) {
            setAction({ tone: 'error', text: errorText(failure) });
        } finally {
            setBusy(false);
        }
    };

    const selfTest = async () => {
        if (!produced?.file) return;
        setBusy(true);
        setAction({ tone: 'info', text: t('pack.generate.testing') });
        try {
            const { report } = await packApi.selfTest(produced.file);
            setAction(report.ok
                ? { tone: 'ok', text: t('pack.generate.testPassed', { status: String(report.status ?? 'completed') }) }
                : { tone: 'error', text: t('pack.generate.testFailed', { error: String(report.error ?? report.status ?? JSON.stringify(report)) }) });
        } catch (failure) {
            setAction({ tone: 'error', text: t('pack.generate.testFailed', { error: errorText(failure) }) });
        } finally {
            setBusy(false);
        }
    };

    const switchProfile = async (nodeId: string, profile: FlowStudioModelProfile) => {
        if (!path) return;
        setBusy(true);
        try {
            const fresh = (await api().graph(path)).graph;
            await api().saveGraph(switchNodeToProfile(fresh, nodeId, profile), path);
            setGraphVersion(version => version + 1);
            setAction({ tone: 'ok', text: t('pack.cargo.switched', { node: nodeId, profile: profile.name || profile.id }) });
        } catch (failure) {
            setAction({ tone: 'error', text: errorText(failure) });
        } finally {
            setBusy(false);
        }
    };

    if (graphs !== undefined && !graphs.length) {
        return (
            <section className="fs-screen" data-testid="screen-pack" aria-labelledby="screen-pack-title">
                <h1 id="screen-pack-title" className="fs-screen__title">{t('pack.title')}</h1>
                <p className="fs-screen__summary" data-testid="pack-no-flows">{loadError ?? t('pack.noFlows')}</p>
            </section>
        );
    }

    return (
        <section className="fs-pack" data-testid="screen-pack" aria-labelledby="screen-pack-title">
            <aside className="fs-pack-steps">
                <h1 id="screen-pack-title" className="fs-pack-steps__title">{t('pack.title')}</h1>
                <p className="fs-pack-steps__sub">{t('pack.summary')}</p>
                {graphs === undefined ? <p role="status">{t('pack.loading')}</p> : (
                    <label className="fs-field">
                        <span className="fs-field__label">{t('pack.flow')}</span>
                        <select className="fs-input" data-testid="pack-flow" value={path ?? ''} onChange={event => { setPath(event.target.value); setProduced(undefined); setForm(current => ({ ...current, homeScreen: undefined })); }}>
                            {graphs.map(item => <option key={item.path} value={item.path}>{`${item.name} (${item.path})`}</option>)}
                        </select>
                    </label>
                )}
                <nav aria-label={t('pack.steps.label')}>
                    <ol className="fs-pack-steplist">
                        {STEPS.map((id, index) => (
                            <li key={id}>
                                <button type="button" className="fs-pack-step" aria-current={index === step ? 'step' : undefined} data-done={index < step ? 'true' : undefined} data-testid={`pack-step-tab-${id}`} onClick={() => setStep(index)}>
                                    <span className="fs-pack-step__n">{index + 1}</span>{t(`pack.steps.${id}`)}
                                </button>
                            </li>
                        ))}
                    </ol>
                </nav>
                <span className="fs-pack-steps__spacer" />
                <span className="fs-label">{t('pack.cli.label')}</span>
                <div data-testid="pack-cli">
                    <CodeBox wrap label={t('pack.cli.label')} code={lastResult?.command ?? t('pack.cli.pending')} />
                </div>
            </aside>

            <div className="fs-pack-main">
                {loadError ? <p className="fs-field__error" role="alert">{loadError}</p> : null}
                {current?.error ? <p className="fs-field__error" role="alert" data-testid="pack-check-error">{current.error}</p> : null}
                {!current && path ? <p className="fs-pack-checking" role="status" data-testid="pack-checking">{t('pack.checking')}</p> : null}

                {stepId === 'name' ? <NameStep form={form} change={change} gradients={gradients} iconUrl={iconUrl} sanitizing={sanitizing} /> : null}
                {stepId === 'home' && path ? <HomeStep key={path} form={form} change={change} graphPath={path} profiles={profiles} /> : null}
                {stepId === 'cargo' && path ? <CargoStep form={form} change={change} graphPath={path} graph={graph} result={lastResult} profiles={profiles} busy={busy} onSwitch={(nodeId, profile) => void switchProfile(nodeId, profile)} /> : null}
                {stepId === 'windows' ? <WindowsStep form={form} change={change} name={name} scheduleCount={activeTriggers} fileEntry={fileEntry} /> : null}
                {stepId === 'generate' ? (
                    <GenerateStep
                        form={form}
                        change={change}
                        name={name}
                        iconUrl={iconUrl}
                        elapsed={elapsed}
                        produced={produced}
                        error={generateError}
                        action={action}
                        canGenerate={Boolean(current?.result)}
                        actionBusy={busy}
                        onGenerate={() => void generate()}
                        onReveal={() => void reveal()}
                        onTest={() => void selfTest()}
                    />
                ) : null}
                {stepId !== 'generate' && action ? <p className="fs-pack-action" role="status" data-tone={action.tone} data-testid="pack-action">{action.text}</p> : null}

                <div className="fs-pack-nav">
                    {step > 0 ? <Button data-testid="pack-back" onClick={() => setStep(step - 1)}>{t('pack.steps.back')}</Button> : null}
                    {step < STEPS.length - 1 ? <Button variant="primary" data-testid="pack-next" onClick={() => setStep(step + 1)}>{t('pack.steps.next')}</Button> : null}
                </div>
            </div>

            <WindowsPreview
                form={effectiveForm}
                name={name}
                iconUrl={iconUrl}
                extensions={extensions}
                schedule={{ count: activeTriggers, next: timeOf(listing?.nextRun) }}
                paused={paused}
                onTogglePause={() => setPaused(value => !value)}
            />
        </section>
    );
}
