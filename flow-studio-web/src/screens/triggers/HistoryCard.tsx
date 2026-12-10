import { href, navigate } from '../../app/router';
import { Pill, type PillTone } from '../../design';
import { currentLocale, t } from '../../i18n';
import type { TriggerHistoryEntry, TriggerListing } from './model';

const TONE: Record<TriggerHistoryEntry['decision'], PillTone> = {
    ran: 'green',
    'caught-up': 'blue',
    'run-now': 'violet',
    skipped: 'neutral',
    queued: 'blue',
    missed: 'amber',
    'cancelled-previous': 'amber',
    failed: 'rose',
    invalid: 'rose',
    refused: 'rose',
    error: 'rose',
    dropped: 'amber'
};

const HISTORY_ROWS = 30;

function formatTime(iso: string | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function reasonText(reason: string): string {
    if (reason === 'waiting') return t('triggers.history.previousWaiting');
    if (reason === 'running') return t('triggers.history.previousRunning');
    return reason;
}

/** The daemon's decisions for this workspace's triggers, newest first, with the event each one handled. */
export function HistoryCard({ triggers }: { triggers: TriggerListing[] }) {
    const rows = triggers
        .flatMap(listing => listing.history.map(entry => ({ listing, entry })))
        .sort((left, right) => right.entry.at.localeCompare(left.entry.at))
        .slice(0, HISTORY_ROWS);
    return (
        <section className="fs-trg-card fs-trg-history" data-testid="trigger-history" aria-labelledby="trigger-history-title">
            <header className="fs-trg-card__head">
                <h2 id="trigger-history-title" className="fs-trg-card__title">{t('triggers.history.title')}</h2>
            </header>
            {!rows.length ? <p className="fs-trg-hint" data-testid="history-empty">{t('triggers.history.empty')}</p> : (
                <div className="fs-trg-table-wrap">
                    <table className="fs-trg-table">
                        <thead>
                            <tr>
                                <th scope="col">{t('triggers.history.at')}</th>
                                <th scope="col">{t('triggers.history.trigger')}</th>
                                <th scope="col">{t('triggers.history.decision')}</th>
                                <th scope="col">{t('triggers.history.scheduledFor')}</th>
                                <th scope="col">{t('triggers.history.event')}</th>
                                <th scope="col">{t('triggers.history.run')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(({ listing, entry }, index) => (
                                <tr key={`${listing.graph}|${listing.triggerId}|${entry.at}|${index}`} data-testid="history-row" data-decision={entry.decision} data-kind={listing.kind}>
                                    <td>{formatTime(entry.at)}</td>
                                    <td>{listing.graphName} <span className="mono fs-trg-hint">#{listing.triggerId}</span></td>
                                    <td>
                                        <Pill tone={TONE[entry.decision] ?? 'neutral'}>{t(`triggers.decision.${entry.decision}`)}</Pill>
                                        {entry.missed ? <span className="fs-trg-hint"> {t('triggers.history.missed', { count: entry.missed })}</span> : null}
                                        {entry.reason ? <span className="fs-trg-hint"> {reasonText(entry.reason)}</span> : null}
                                    </td>
                                    <td>{formatTime(entry.scheduledFor)}</td>
                                    <td data-testid="history-event">{entry.event ?? ''}</td>
                                    <td>
                                        {entry.runId ? (
                                            <a className="mono" href={href(`/runs/${encodeURIComponent(entry.runId)}`)} onClick={event => { event.preventDefault(); navigate(`/runs/${encodeURIComponent(entry.runId!)}`); }}>
                                                {entry.runId.slice(0, 12)}
                                            </a>
                                        ) : null}
                                        {entry.runStatus ? <span className="fs-trg-hint"> {t(`triggers.runStatus.${entry.runStatus}`)}</span> : null}
                                        {entry.waited ? <span className="fs-trg-hint" data-testid="history-waited"> ({t('triggers.history.waited')})</span> : null}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}
