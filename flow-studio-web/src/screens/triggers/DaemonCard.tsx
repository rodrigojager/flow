import { Button, CodeBox, Pill } from '../../design';
import { currentLocale, t } from '../../i18n';
import type { ScheduleOverview } from './model';

export interface DaemonCardProps {
    overview?: ScheduleOverview;
    busy: boolean;
    onPause(): void;
    onResume(): void;
    onRefresh(): void;
}

function formatTime(iso: string | null | undefined): string {
    if (!iso) return '-';
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'medium' }).format(date);
}

/** The background service: running or stopped, paused or active, start with Windows, and the log tail. */
export function DaemonCard({ overview, busy, onPause, onResume, onRefresh }: DaemonCardProps) {
    const daemon = overview?.daemon;
    const state = !daemon ? 'loading' : daemon.running ? 'running' : 'stopped';
    return (
        <section className="fs-trg-card" data-testid="daemon-card" data-state={state} data-paused={daemon ? String(daemon.paused) : undefined} aria-labelledby="daemon-card-title">
            <header className="fs-trg-card__head">
                <h2 id="daemon-card-title" className="fs-trg-card__title">{t('triggers.daemon.title')}</h2>
                <span className="fs-grow" />
                <Button size="sm" variant="ghost" icon="refresh" iconOnly aria-label={t('triggers.daemon.refresh')} data-testid="daemon-refresh" onClick={onRefresh} />
            </header>
            {!daemon ? <p className="fs-trg-hint" role="status">{t('triggers.loading')}</p> : (
                <>
                    <div className="fs-trg-daemon">
                        <span data-testid="daemon-status">
                            {daemon.running
                                ? <Pill tone="green" icon="activity">{t('triggers.daemon.running', { pid: String(daemon.pid ?? '-') })}</Pill>
                                : <Pill tone="neutral">{t('triggers.daemon.stopped')}</Pill>}
                        </span>
                        <span data-testid="daemon-paused">
                            {daemon.paused ? <Pill tone="amber">{t('triggers.daemon.paused')}</Pill> : <Pill tone="blue">{t('triggers.daemon.active')}</Pill>}
                        </span>
                        <span data-testid="daemon-autostart" data-autostart={String(Boolean(overview?.autostart))}>
                            <Pill tone={overview?.autostart ? 'green' : 'neutral'}>{t(overview?.autostart ? 'triggers.daemon.autostartOn' : 'triggers.daemon.autostartOff')}</Pill>
                        </span>
                    </div>
                    {daemon.running ? (
                        <dl className="fs-trg-facts">
                            <dt>{t('triggers.daemon.since')}</dt><dd data-testid="daemon-since">{formatTime(daemon.startedAt)}</dd>
                            <dt>{t('triggers.daemon.lastTick')}</dt><dd data-testid="daemon-last-tick">{formatTime(daemon.lastTickAt)}</dd>
                        </dl>
                    ) : (
                        <p className="fs-trg-hint" data-testid="daemon-start-hint">{t('triggers.daemon.startHint')} <code className="mono">flow daemon install</code></p>
                    )}
                    {!overview?.autostart ? <p className="fs-trg-hint">{t('triggers.daemon.autostartHint')} <code className="mono">flow daemon install --autostart</code></p> : null}
                    {overview && !overview.registered ? <p className="fs-trg-hint" data-testid="daemon-unregistered">{t('triggers.daemon.unregistered')}</p> : null}
                    <div className="fs-trg-actions">
                        {daemon.paused
                            ? <Button variant="primary" icon="play" data-testid="daemon-resume" disabled={busy} onClick={onResume}>{t('triggers.daemon.resumeAll')}</Button>
                            : <Button icon="pause" data-testid="daemon-pause" disabled={busy} onClick={onPause}>{t('triggers.daemon.pauseAll')}</Button>}
                    </div>
                    <details className="fs-trg-log" data-testid="daemon-log">
                        <summary>{t('triggers.daemon.log')}</summary>
                        {overview?.log?.length ? <CodeBox label={t('triggers.daemon.log')} code={overview.log.join('\n')} /> : <p className="fs-trg-hint">{t('triggers.daemon.logEmpty')}</p>}
                    </details>
                </>
            )}
        </section>
    );
}
