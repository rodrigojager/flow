import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorText, type ResumeRunRequest, type RunRecord } from '../../api/client';
import { href, navigate } from '../../app/router';
import { api } from '../../app/session';
import { Icon } from '../../design';
import { DialogView, type DialogData } from '../../dialog';
import { t } from '../../i18n';
import { InteractionCard } from '../run/Interaction';
import { KeepScreenButton } from '../run/KeepScreenButton';
import { openInteraction, type Interaction } from '../run/runState';
import { dueText, inboxKindPill } from './InboxList';
import type { InboxItem } from './inbox-api';

type Notice = { tone: 'error' | 'answered'; text: string };

/** A form or a review: the run's open dialog, answered by the shared dialog renderer. */
function DialogItem({ item, onDone }: { item: InboxItem; onDone(): void }) {
    const [dialog, setDialog] = useState<DialogData>();
    const [error, setError] = useState<string>();
    useEffect(() => {
        let alive = true;
        api().dialog(item.runId)
            .then(response => { if (alive) setDialog(response.dialog as unknown as DialogData); })
            .catch(failure => { if (alive) setError(errorText(failure)); });
        return () => { alive = false; };
    }, [item.runId]);
    // A run answers with the resumed record; a late answer (409) keeps the panel, where the dialog shows who answered.
    const onAnswered = useCallback((run: RunRecord | undefined) => { if (run) onDone(); }, [onDone]);
    if (error) return <p className="fs-inbox-note fs-inbox-note--error" role="alert">{error}</p>;
    if (!dialog) return <p className="fs-inbox-note">{t('inbox.panel.loading')}</p>;
    const source = dialog.source;
    return (
        <>
            {source?.kind === 'tool' ? (
                <>
                    <p className="fs-inbox-note" data-testid="inbox-generated-hint">{t('inbox.panel.generatedHint')}</p>
                    <KeepScreenButton runId={item.runId} useId={source.useId} />
                </>
            ) : null}
            <DialogView dialog={dialog} channel="studio" onAnswered={onAnswered} headingLevel={2} />
        </>
    );
}

/** A gate: the run view's gate card, resumed through the run's resume route. */
function GateItem({ item, onDone }: { item: InboxItem; onDone(): void }) {
    // The record is read once: the card keeps the question while the item stays selected, so a late decision
    // reaches the server and reports that the gate was already decided.
    const [loaded, setLoaded] = useState<{ record: RunRecord; interaction?: Interaction }>();
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice>();
    useEffect(() => {
        let alive = true;
        api().run(item.runId)
            .then(({ run }) => { if (alive) setLoaded({ record: run, interaction: openInteraction(run) }); })
            .catch(failure => { if (alive) setNotice({ tone: 'error', text: errorText(failure) }); });
        return () => { alive = false; };
    }, [item.runId]);

    const resume = useCallback(async (body: ResumeRunRequest) => {
        setBusy(true);
        setNotice(undefined);
        try {
            await api().resumeRun(item.runId, body);
            onDone();
        } catch (failure) {
            const current = await api().run(item.runId).then(response => response.run).catch(() => undefined);
            const stillOpen = current ? openInteraction(current) : undefined;
            const asked = loaded?.interaction?.kind === 'gate' ? loaded.interaction.checkpointId : undefined;
            const decided = failure instanceof ApiError && current !== undefined && (stillOpen?.kind !== 'gate' || stillOpen.checkpointId !== asked);
            setNotice(decided
                ? { tone: 'answered', text: t('inbox.panel.alreadyDecided', { detail: failure.message }) }
                : { tone: 'error', text: t('inbox.panel.failed', { detail: errorText(failure) }) });
        } finally {
            setBusy(false);
        }
    }, [item.runId, loaded, onDone]);

    if (!loaded) {
        return notice
            ? <p className="fs-notice" data-tone="error" role="alert">{notice.text}</p>
            : <p className="fs-hint">{t('inbox.panel.loading')}</p>;
    }
    if (!loaded.interaction) return <p className="fs-hint" role="status">{t('inbox.panel.gone')}</p>;
    return (
        <>
            <InteractionCard record={loaded.record} interaction={loaded.interaction} resume={resume} busy={busy || notice?.tone === 'answered'} onChanged={onDone} />
            {notice ? (
                <p className="fs-notice" data-tone={notice.tone === 'error' ? 'error' : undefined} role="alert" data-testid="inbox-notice">
                    {notice.text}
                </p>
            ) : null}
        </>
    );
}

/** The selected item, answered in place, with its flow, step and a link to its run. */
export function InboxItemPanel({ item, now, onDone }: { item: InboxItem; now: number; onDone(item: InboxItem): void }) {
    const done = useCallback(() => onDone(item), [item, onDone]);
    const due = dueText(item.dueAt, now);
    const runPath = `/runs/${encodeURIComponent(item.runId)}`;
    return (
        <section className="fs-inbox-panel" aria-label={t('inbox.panel.label', { title: item.title })} data-testid="inbox-panel">
            <header className="fs-inbox-panel__head">
                {inboxKindPill(item.kind)}
                <span className="fs-inbox-panel__where">{t('inbox.list.where', { flow: item.flowName, step: item.stepLabel })}</span>
                <code className="fs-inbox-panel__run">{item.runId.slice(0, 8)}</code>
                {due ? <span className={`fs-inbox-due${due.urgent ? ' fs-inbox-due--urgent' : ''}`}>{due.text}</span> : null}
                <span className="fs-grow" />
                <a
                    className="fs-inbox-open"
                    href={href(runPath)}
                    data-testid="inbox-open-run"
                    onClick={event => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                        event.preventDefault();
                        navigate(runPath);
                    }}
                >
                    {t('inbox.panel.openRun')}
                    <Icon name="chevron" size={12} />
                </a>
            </header>
            {item.kind === 'gate' ? <GateItem item={item} onDone={done} /> : <DialogItem item={item} onDone={done} />}
        </section>
    );
}
