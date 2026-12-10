import { useEffect, useState } from 'react';
import { isRecord } from '../../api/guards';
import { Button, CodeBox, Field, Pill, type PillTone } from '../../design';
import { currentLocale, t } from '../../i18n';
import { TRIGGER_KINDS, type DaemonModuleStatus, type ScheduleOverview } from './model';
import { triggersApi } from './triggers-api';

/** The module names the daemon reports: one per trigger kind, then the tunnel. */
const MODULE_NAMES: readonly string[] = [...TRIGGER_KINDS, 'tunnel'];
const MODULE_TONE: Record<DaemonModuleStatus['state'], PillTone> = { on: 'green', off: 'neutral', error: 'rose' };

/** The label of a module; a name the Studio does not know yet shows as is. */
function moduleLabel(name: string): string {
    return MODULE_NAMES.includes(name) ? t(`triggers.module.${name}`) : name;
}

/** The daemon's parts (one per trigger kind and the tunnel) with their state, in the kind picker's order. */
function ModuleList({ modules }: { modules: unknown }) {
    if (!isRecord(modules)) return null;
    const entries = Object.entries(modules)
        .filter((entry): entry is [string, DaemonModuleStatus] => isRecord(entry[1]) && typeof entry[1].state === 'string')
        .sort(([left], [right]) => (MODULE_NAMES.indexOf(left) >>> 0) - (MODULE_NAMES.indexOf(right) >>> 0));
    if (!entries.length) return null;
    return (
        <ul className="fs-trg-modules" data-testid="daemon-modules" aria-label={t('triggers.daemon.modules')}>
            {entries.map(([name, status]) => (
                <li key={name} data-testid={`daemon-module-${name}`} data-state={status.state}>
                    <span className="fs-trg-modules__name">{moduleLabel(name)}</span>
                    <Pill tone={MODULE_TONE[status.state] ?? 'neutral'}>{t(`triggers.moduleState.${status.state in MODULE_TONE ? status.state : 'off'}`)}</Pill>
                    {status.detail ? <span className="fs-trg-hint">{status.detail}</span> : null}
                </li>
            ))}
        </ul>
    );
}

/** The webhook listener's local port (`flow daemon settings --webhook-port`); the daemon uses it after a restart. */
function WebhookPortSetting({ port, onSaved }: { port: number; onSaved(): void }) {
    const [value, setValue] = useState(String(port));
    const [note, setNote] = useState<{ tone: 'hint' | 'error'; text: string }>();
    const [saving, setSaving] = useState(false);
    useEffect(() => setValue(String(port)), [port]);
    const save = async () => {
        setSaving(true);
        try {
            const answer = await triggersApi.setWebhookPort(Number(value));
            setNote(answer.restartNeeded ? { tone: 'hint', text: t('triggers.daemon.webhookPortRestart') } : undefined);
            onSaved();
        } catch (error) {
            setNote({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
        } finally {
            setSaving(false);
        }
    };
    return (
        <div className="fs-trg-grid" data-testid="daemon-webhook-port">
            <Field label={t('triggers.daemon.webhookPort')} help={note?.tone === 'hint' ? note.text : t('triggers.daemon.webhookPortHelp')} error={note?.tone === 'error' ? note.text : undefined}>
                <input className="fs-input" data-testid="daemon-webhook-port-input" type="number" min={1} max={65535} inputMode="numeric" value={value} onChange={event => setValue(event.target.value)} />
            </Field>
            <div className="fs-trg-actions">
                <Button data-testid="daemon-webhook-port-save" disabled={saving || value === String(port)} onClick={() => void save()}>{t('triggers.daemon.webhookPortSave')}</Button>
            </div>
        </div>
    );
}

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
        <section className="fs-trg-card fs-trg-daemon" data-testid="daemon-card" data-state={state} data-paused={daemon ? String(daemon.paused) : undefined} aria-labelledby="daemon-card-title">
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
                    {daemon.running ? <ModuleList modules={daemon.modules} /> : null}
                    {!overview?.autostart ?<p className="fs-trg-hint">{t('triggers.daemon.autostartHint')} <code className="mono">flow daemon install --autostart</code></p> : null}
                    {overview?.webhookPort !== undefined ? <WebhookPortSetting port={overview.webhookPort} onSaved={onRefresh} /> : null}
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
