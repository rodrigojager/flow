/**
 * The dialog page `/dialog/<runId>` (W4): the open dialog of one run alone, without the Studio chrome. The packaged
 * host's small always-on-top window loads it (PLAN-interaction.md): Enter submits the primary action, Esc closes
 * without answering. The host hears `flow-dialog-answered` and `flow-dialog-close` messages on its window.
 * After an answer the page looks again, so a run that opens another dialog shows it here.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, type FlowStudioRunStatus } from '../../api/client';
import { href } from '../../app/router';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { Button } from '../../design';
import { DialogView, type DialogData } from '../../dialog';
import { t } from '../../i18n';
import './dialog-page.css';

type PageState =
    | { kind: 'loading' }
    | { kind: 'open'; dialog: DialogData }
    | { kind: 'closed'; text: string; answeredHere: boolean }
    | { kind: 'error'; text: string };

/** Tells the host window (or an embedding page) what happened. */
function notifyHost(type: 'flow-dialog-answered' | 'flow-dialog-close', runId: string): void {
    const message = { type, runId };
    try {
        if (window.parent && window.parent !== window) window.parent.postMessage(message, '*');
        window.opener?.postMessage(message, '*');
    } catch {
        // A closed opener or a cross-origin parent is not an error for the page.
    }
    window.dispatchEvent(new CustomEvent(type, { detail: message }));
}

function closedText(body: Record<string, unknown> | undefined, runId: string): string {
    const answered = body?.answered as { by?: string; channel?: string; action?: string } | undefined;
    if (answered?.by) return t('dialog.page.answeredBy', { by: answered.by, channel: answered.channel ?? '', action: answered.action ?? '' });
    if (typeof body?.status === 'string') return t('dialog.page.notWaiting', { status: t(`run.status.${body.status as FlowStudioRunStatus}`) });
    return t('dialog.page.notFound', { runId });
}

export default function DialogScreen({ params }: ScreenProps) {
    const runId = params.runId;
    const [state, setState] = useState<PageState>({ kind: 'loading' });

    const load = useCallback(async (answeredHere = false) => {
        try {
            const { dialog } = await api().dialog(runId);
            setState({ kind: 'open', dialog: dialog as unknown as DialogData });
        } catch (error) {
            if (error instanceof ApiError && error.status === 404) {
                setState({ kind: 'closed', text: answeredHere ? t('dialog.page.done') : closedText(error.body, runId), answeredHere });
            } else {
                setState({ kind: 'error', text: t('dialog.page.failed', { detail: error instanceof Error ? error.message : String(error) }) });
            }
        }
    }, [runId]);

    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            notifyHost('flow-dialog-close', runId);
            window.close();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [runId]);

    const onAnswered = useCallback(() => {
        notifyHost('flow-dialog-answered', runId);
        // The run resumes on the server; a following dialog of the same run replaces this one.
        window.setTimeout(() => void load(true), 900);
    }, [load, runId]);

    return (
        <div className="fs-dialog-page" data-testid="screen-dialog">
            {state.kind === 'open' ? (
                <DialogView dialog={state.dialog} channel="app" onAnswered={onAnswered} enterSubmits headingLevel={1} />
            ) : (
                <section className="fs-dialog-page__notice" aria-labelledby="screen-dialog-title">
                    <h1 id="screen-dialog-title" className="fs-dialog__title">{t('dialog.title', { runId })}</h1>
                    <p role={state.kind === 'error' ? 'alert' : 'status'} data-testid="dialog-page-status">
                        {state.kind === 'loading' ? t('dialog.page.loading') : state.text}
                    </p>
                    {state.kind !== 'loading' ? (
                        <div className="fs-dialog__actions">
                            <Button onClick={() => { notifyHost('flow-dialog-close', runId); window.close(); }}>{t('dialog.page.close')}</Button>
                            <a className="fs-btn fs-btn--ghost" href={href(`/runs/${encodeURIComponent(runId)}`)}>{t('dialog.page.openRun')}</a>
                        </div>
                    ) : null}
                </section>
            )}
        </div>
    );
}
