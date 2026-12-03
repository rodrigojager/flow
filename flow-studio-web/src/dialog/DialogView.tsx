/**
 * Renders one open dialog (ADR-0002, ADR-0003): title, message, viewers, the A2UI surface with the Flow catalog,
 * and the Flow-declared actions. Actions that validate stay disabled while a renderer check fails; the server
 * checks the answer again (`POST /api/runs/{id}/answer`) and its field errors, or "already answered", show here.
 */
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { A2uiSurface } from '@a2ui/react';
import { ApiError, type AnswerRequest, type FieldError, type OpenDialog, type RunRecord } from '../api/client';
import { api, readSessionToken } from '../app/session';
import { Button } from '../design';
import { t } from '../i18n';
import { DialogValidityContext, type DialogValidity } from './catalog';
import { buildSurface, surfaceData } from './surface';
import { Viewer, type DialogViewer, type ViewerUrl } from './Viewers';
import './dialog.css';

export interface DialogAction {
    id: string;
    label: string;
    style?: 'primary' | 'danger' | 'default';
    skipValidation?: boolean;
    validates?: boolean;
}

/** The dialog as `GET /api/runs/{id}/dialog` returns it. */
export type DialogData = Omit<OpenDialog, 'show' | 'actions'> & { show: DialogViewer[]; actions: DialogAction[] };

export interface DialogViewProps {
    dialog: DialogData;
    /** `studio` from the run view, `app` from the packaged host's window. */
    channel: AnswerRequest['channel'];
    onAnswered?(run: RunRecord | undefined): void;
    /** Enter submits the primary action (outside multi-line fields); used by the dialog page. */
    enterSubmits?: boolean;
    /** Heading level of the title (the dialog page is the page, the run view nests it). */
    headingLevel?: 1 | 2 | 3;
}

type Outcome = { tone: 'ok' | 'error'; text: string };

const skipsChecks = (action: DialogAction) => action.skipValidation === true || action.validates === false;

export function primaryAction(actions: DialogAction[]): DialogAction | undefined {
    return actions.find(action => action.style === 'primary') ?? actions[0];
}

function useNow(active: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [active]);
    return now;
}

/** "1h 2m", "3m 4s", "5s". */
export function formatRemaining(ms: number): string {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
}

export function DialogView({ dialog, channel, onAnswered, enterSubmits, headingLevel = 2 }: DialogViewProps) {
    const identity = `${dialog.runId}:${dialog.nodeId}:${dialog.openedAt}`;
    // The surface is built once per opened dialog; it owns the data model the person edits.
    const built = useMemo(() => buildSurface(dialog.surface), [identity]); // eslint-disable-line react-hooks/exhaustive-deps
    const [invalid, setInvalid] = useState<Record<string, true>>({});
    const [busy, setBusy] = useState<string>();
    const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
    const [outcome, setOutcome] = useState<Outcome>();
    const [answered, setAnswered] = useState(false);
    const now = useNow(Boolean(dialog.dueAt) && !answered);

    useEffect(() => {
        setInvalid({});
        setFieldErrors([]);
        setOutcome(undefined);
        setAnswered(false);
    }, [identity]);

    const validity = useMemo<DialogValidity>(() => ({
        report(key, valid) {
            setInvalid(current => {
                if (valid === !current[key]) return current;
                const next = { ...current };
                if (valid) delete next[key];
                else next[key] = true;
                return next;
            });
        }
    }), []);
    const checksFail = Object.keys(invalid).length > 0;
    const viewerUrl = useCallback<ViewerUrl>(url => (url.startsWith('/') ? api().url(url, { token: readSessionToken() }) : url), []);

    const submit = useCallback(async (action: DialogAction) => {
        if (busy || answered) return;
        if (!skipsChecks(action) && checksFail) return;
        setBusy(action.id);
        setFieldErrors([]);
        setOutcome(undefined);
        try {
            const response = await api().answer(dialog.runId, { action: action.id, data: surfaceData(built.surface, dialog.surface?.dataModel), nodeId: dialog.nodeId, channel });
            setAnswered(true);
            setOutcome({ tone: 'ok', text: t('dialog.view.answered', { action: action.label }) });
            onAnswered?.(response.ok ? response.run : undefined);
        } catch (error) {
            if (error instanceof ApiError && error.status === 422) {
                setFieldErrors(error.errors);
                setOutcome({ tone: 'error', text: t('dialog.view.invalid') });
            } else if (error instanceof ApiError && error.status === 409) {
                setAnswered(true);
                setOutcome({ tone: 'error', text: error.message });
                onAnswered?.(undefined);
            } else {
                setOutcome({ tone: 'error', text: t('dialog.view.failed', { detail: error instanceof Error ? error.message : String(error) }) });
            }
        } finally {
            setBusy(undefined);
        }
    }, [answered, built.surface, busy, channel, checksFail, dialog, onAnswered]);

    const primary = primaryAction(dialog.actions);
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (!enterSubmits || event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || !primary) return;
        const target = event.target as HTMLElement;
        if (target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON' || target.tagName === 'A') return;
        event.preventDefault();
        void submit(primary);
    };

    const dueMs = dialog.dueAt ? Date.parse(dialog.dueAt) - now : undefined;
    const Heading = `h${headingLevel}` as 'h2';
    const titleId = `dialog-title-${dialog.nodeId}`;
    return (
        <section className="fs-dialog" aria-labelledby={titleId} data-testid="dialog-view" onKeyDown={onKeyDown}>
            <header className="fs-dialog__head">
                <Heading id={titleId} className="fs-dialog__title">{dialog.title}</Heading>
                {dueMs !== undefined && Number.isFinite(dueMs) ? (
                    <span className="fs-dialog__due" data-testid="dialog-due">
                        {dueMs > 0 ? t('dialog.view.due', { remaining: formatRemaining(dueMs) }) : t('dialog.view.overdue')}
                    </span>
                ) : null}
            </header>
            {dialog.message ? <p className="fs-dialog__message">{dialog.message}</p> : null}
            {dialog.show.length ? (
                <div className="fs-dialog__viewers">
                    {dialog.show.map((viewer, index) => <Viewer key={`${viewer.kind}-${index}`} viewer={viewer} viewerUrl={viewerUrl} headingLevel={headingLevel + 1} />)}
                </div>
            ) : null}
            {built.surface ? (
                <DialogValidityContext.Provider value={validity}>
                    <div className="fs-dialog__surface" data-testid="dialog-surface">
                        <A2uiSurface key={identity} surface={built.surface} />
                    </div>
                </DialogValidityContext.Provider>
            ) : null}
            {built.problems.length ? (
                <div className="fs-dialog__problems" role="alert">
                    <strong>{t('dialog.view.surfaceProblems')}</strong>
                    <ul>{built.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
                </div>
            ) : null}
            {fieldErrors.length ? (
                <ul className="fs-dialog__errors" role="alert" data-testid="dialog-field-errors">
                    {fieldErrors.map((error, index) => <li key={index}>{error.field ? <strong>{error.field}: </strong> : null}{error.message}</li>)}
                </ul>
            ) : null}
            <footer className="fs-dialog__actions">
                {dialog.actions.map(action => (
                    <Button
                        key={action.id}
                        variant={action.style === 'primary' ? 'primary' : action.style === 'danger' ? 'danger' : 'default'}
                        disabled={answered || Boolean(busy) || (!skipsChecks(action) && checksFail)}
                        onClick={() => void submit(action)}
                        data-action={action.id}
                    >
                        {busy === action.id ? t('dialog.view.sending') : action.label}
                    </Button>
                ))}
                {checksFail && !answered ? <span className="fs-dialog__hint">{t('dialog.view.checksPending')}</span> : null}
            </footer>
            {outcome ? <p className={`fs-dialog__outcome fs-dialog__outcome--${outcome.tone}`} role="status" data-testid="dialog-outcome">{outcome.text}</p> : null}
        </section>
    );
}

