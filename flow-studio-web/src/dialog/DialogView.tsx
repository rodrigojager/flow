/**
 * Renders one open dialog (ADR-0002, ADR-0003). Flow draws the countdown, the viewers and the outcome line in its own
 * markup; jgenui's `RecipeView`, with jgenui's base catalog and renderers, draws the recipe (title, message, surface,
 * actions and the field errors of the last answer) inside a `ThemedScope`, in the Studio's look and mode. Actions that
 * validate stay disabled while a check fails; the server checks the answer again (`POST /api/runs/{id}/answer`) and its
 * field errors, or "already answered", show here.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Answer, FieldError as RecipeFieldError } from '@jgenui/core';
import { RecipeView } from '@jgenui/react';
import { ApiError, type AnswerRequest, type FieldError, type OpenDialog, type RunRecord } from '../api/client';
import { api, readSessionToken } from '../app/session';
import { t, useLocale } from '../i18n';
import { ThemedScope } from './ThemedScope';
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
    const lang = useLocale();
    const [busy, setBusy] = useState<string>();
    const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
    const [outcome, setOutcome] = useState<Outcome>();
    const [answered, setAnswered] = useState(false);
    const now = useNow(Boolean(dialog.dueAt) && !answered);

    useEffect(() => {
        setFieldErrors([]);
        setOutcome(undefined);
        setAnswered(false);
    }, [identity]);

    const viewerUrl = useCallback<ViewerUrl>(url => (url.startsWith('/') ? api().url(url, { token: readSessionToken() }) : url), []);

    const submit = useCallback(async (answer: Answer) => {
        const action = dialog.actions.find(item => item.id === answer.action);
        if (busy || answered || !action) return;
        setBusy(action.id);
        setFieldErrors([]);
        setOutcome(undefined);
        try {
            const response = await api().answer(dialog.runId, { action: action.id, data: answer.data, nodeId: dialog.nodeId, channel });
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
    }, [answered, busy, channel, dialog, onAnswered]);

    const dueMs = dialog.dueAt ? Date.parse(dialog.dueAt) - now : undefined;
    return (
        <section className="fs-dialog" data-testid="dialog-view">
            {dueMs !== undefined && Number.isFinite(dueMs) ? (
                <p className="fs-dialog__due" data-testid="dialog-due">
                    {dueMs > 0 ? t('dialog.view.due', { remaining: formatRemaining(dueMs) }) : t('dialog.view.overdue')}
                </p>
            ) : null}
            {dialog.show.length ? (
                <div className="fs-dialog__viewers">
                    {/* The viewers come before the recipe's title: their headings start at its level, never at the page's h1. */}
                    {dialog.show.map((viewer, index) => <Viewer key={`${viewer.kind}-${index}`} viewer={viewer} viewerUrl={viewerUrl} headingLevel={Math.max(headingLevel, 2)} />)}
                </div>
            ) : null}
            <ThemedScope className="fs-dialog__scope">
                {portal => (
                    <RecipeView
                        key={identity}
                        recipe={dialog.recipe}
                        fieldErrors={fieldErrors as RecipeFieldError[]}
                        busy={answered ? true : busy}
                        lang={lang}
                        onAction={answer => void submit(answer)}
                        enterSubmits={enterSubmits}
                        headingLevel={headingLevel}
                        portalContainer={portal}
                    />
                )}
            </ThemedScope>
            {outcome ? <p className={`fs-dialog__outcome fs-dialog__outcome--${outcome.tone}`} role="status" data-testid="dialog-outcome">{outcome.text}</p> : null}
        </section>
    );
}
