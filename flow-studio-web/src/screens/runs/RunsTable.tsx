import type { ReactNode } from 'react';
import { Button, Icon, Pill, type IconName } from '../../design';
import { currentLocale, t } from '../../i18n';
import { TRIGGER_KIND_ICON } from '../../graph/GraphNodes';
import { STATUS_TONE } from '../run/RunHeader';
import type { RunOrigin, RunOriginKind, RunSummary } from './runs-api';

const ORIGIN_ICON: Record<RunOriginKind, IconName> = { manual: 'pointer', api: 'code', failure: 'alert', ...TRIGGER_KIND_ICON };

function exactTime(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'medium' });
}

/** "2 minutes ago", "yesterday", in the Studio's language. */
function relativeTime(iso: string, now: number): string {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return iso;
    const seconds = Math.round((time - now) / 1000);
    const format = new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' });
    const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [['day', 86_400], ['hour', 3_600], ['minute', 60]];
    for (const [unit, size] of units) if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
    return format.format(seconds, 'second');
}

function duration(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    if (total < 60) return t('runs.cell.seconds', { seconds: total });
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return t('runs.cell.minutes', { minutes, seconds: String(total % 60).padStart(2, '0') });
    return t('runs.cell.hours', { hours: Math.floor(minutes / 60), minutes: String(minutes % 60).padStart(2, '0') });
}

function cost(value: number): string {
    return t('runs.cell.cost', { cost: value.toFixed(value > 0 && value < 0.01 ? 4 : 3) });
}

/** The origin cell: the kind, the trigger's name, the event summary and a Test mark. */
function OriginCell({ origin }: { origin: RunOrigin }) {
    const label = t(`runs.origin.${origin.kind}`);
    const trigger = 'name' in origin ? origin : undefined;
    return (
        <div className="fs-runs-origin" data-origin={origin.kind} data-test={trigger?.test ? 'true' : undefined} title={label}>
            <Icon name={ORIGIN_ICON[origin.kind] ?? 'pointer'} size={13} />
            <div>
                <div>
                    {label}
                    {trigger?.name ? <> <span className="mono">{trigger.name}</span></> : null}
                    {trigger?.test ? <> <Pill tone="violet">{t('runs.origin.test')}</Pill></> : null}
                </div>
                {trigger?.event ? <small data-testid="run-origin-event">{trigger.event}</small> : null}
            </div>
        </div>
    );
}

export interface RunsTableProps {
    runs: RunSummary[];
    /** Milliseconds of the last refresh, for the relative start times. */
    now: number;
    /** The running run whose cancel asks for a confirmation. */
    confirming?: string;
    /** The run whose action is in flight. */
    busy?: string;
    onOpen(run: RunSummary): void;
    onReplay(run: RunSummary): void;
    onAskCancel(run: RunSummary | undefined): void;
    onCancel(run: RunSummary): void;
    onNeedsYou(run: RunSummary): void;
    /** Shown as the only row when `runs` is empty (a filter with no result). */
    noResult?: ReactNode;
}

/** The runs of one or more pages: status, flow and run id, start, duration, steps, cost, origin and actions. */
export function RunsTable({ runs, now, confirming, busy, onOpen, onReplay, onAskCancel, onCancel, onNeedsYou, noResult }: RunsTableProps) {
    const actions = (run: RunSummary) => {
        const disabled = busy === run.runId;
        const open = (
            <Button size="sm" onClick={() => onOpen(run)} aria-label={t('runs.action.openNamed', { runId: run.runId })}>{t('runs.action.open')}</Button>
        );
        if (run.status === 'running') {
            if (confirming === run.runId) {
                return (
                    <div className="fs-runs-confirm" role="group" aria-label={t('runs.action.confirmCancel')} data-testid="runs-confirm-cancel">
                        <span>{t('runs.action.confirmCancel')}</span>
                        <Button size="sm" variant="danger" disabled={disabled} onClick={() => onCancel(run)}>{t('runs.action.confirmYes')}</Button>
                        <Button size="sm" variant="ghost" onClick={() => onAskCancel(undefined)}>{t('runs.action.confirmNo')}</Button>
                    </div>
                );
            }
            return (
                <>
                    {open}
                    <Button size="sm" variant="danger" icon="square" onClick={() => onAskCancel(run)} aria-label={t('runs.action.cancelNamed', { runId: run.runId })}>{t('runs.action.cancel')}</Button>
                </>
            );
        }
        if (run.status === 'waiting') {
            return (
                <>
                    <button type="button" className="fs-runs-link fs-runs-need" onClick={() => onNeedsYou(run)} aria-label={t('runs.action.needsYouNamed', { runId: run.runId })}>
                        <Icon name="bell" size={13} />{t('runs.action.needsYou')}
                    </button>
                    {open}
                </>
            );
        }
        return (
            <>
                {open}
                <Button size="sm" icon="refresh" disabled={disabled} onClick={() => onReplay(run)} aria-label={t('runs.action.replayNamed', { runId: run.runId })}>{t('runs.action.replay')}</Button>
            </>
        );
    };

    return (
        <div className="fs-table-wrap">
            <table className="fs-table" data-testid="runs-table">
                <thead>
                    <tr>
                        <th scope="col">{t('runs.column.status')}</th>
                        <th scope="col">{t('runs.column.flow')}</th>
                        <th scope="col">{t('runs.column.started')}</th>
                        <th scope="col" className="fs-runs-col-duration">{t('runs.column.duration')}</th>
                        <th scope="col" className="fs-runs-col-steps">{t('runs.column.steps')}</th>
                        <th scope="col" className="fs-runs-col-cost">{t('runs.column.cost')}</th>
                        <th scope="col">{t('runs.column.origin')}</th>
                        <th scope="col"><span className="sr-only">{t('runs.column.actions')}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {runs.length ? runs.map(run => {
                        const tone = STATUS_TONE[run.status] ?? 'neutral';
                        const percent = run.stepsTotal ? Math.min(100, Math.round((run.stepsDone / run.stepsTotal) * 100)) : 0;
                        return (
                            <tr key={run.runId} data-testid={`run-row-${run.runId}`} data-status={run.status}>
                                <td>
                                    <Pill tone={tone}>
                                        {run.status === 'running' ? <span className="fs-runs-spin" aria-hidden="true" /> : null}
                                        {t(`runs.status.${run.status}`)}
                                    </Pill>
                                </td>
                                <th scope="row" className="fs-runs-flow">
                                    <div className="fs-runs-flow__name">{run.flowName}</div>
                                    <div className="fs-runs-flow__id mono">{run.runId}</div>
                                    {run.status === 'failed' && run.error ? <div className="fs-runs-flow__err" data-testid="run-error">{run.error}</div> : null}
                                </th>
                                <td className="fs-runs-started"><time dateTime={run.startedAt} title={exactTime(run.startedAt)}>{relativeTime(run.startedAt, now)}</time></td>
                                <td className="fs-runs-num fs-runs-col-duration">{duration(run.durationMs)}</td>
                                <td className="fs-runs-col-steps">
                                    <span className="fs-runs-steps" aria-label={t('runs.cell.stepsLabel', { done: run.stepsDone, total: run.stepsTotal })}>
                                        <span className="fs-runs-steps__bar" aria-hidden="true"><i data-tone={tone} style={{ width: `${percent}%` }} /></span>
                                        <span aria-hidden="true">{t('runs.cell.steps', { done: run.stepsDone, total: run.stepsTotal })}</span>
                                    </span>
                                </td>
                                <td className="fs-runs-num fs-runs-col-cost">{cost(run.costUsd)}</td>
                                <td><OriginCell origin={run.origin} /></td>
                                <td><div className="fs-runs-actions">{actions(run)}</div></td>
                            </tr>
                        );
                    }) : (
                        <tr className="fs-runs-noresult"><td colSpan={8}>{noResult}</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}
