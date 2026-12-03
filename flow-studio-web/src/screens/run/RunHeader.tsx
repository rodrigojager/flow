import type { RunRecord } from '../../api/client';
import { Pill, type PillTone } from '../../design';
import { t } from '../../i18n';
import { formatDuration, type RunMetrics } from './runState';

export const STATUS_TONE: Record<RunRecord['status'], PillTone> = {
    running: 'blue',
    waiting: 'amber',
    completed: 'green',
    failed: 'rose',
    cancelled: 'neutral'
};

function Metric({ label, value, testId }: { label: string; value: string; testId: string }) {
    return (
        <div className="fs-run-metric" data-testid={testId}>
            <dt>{label}</dt>
            <dd className="mono">{value}</dd>
        </div>
    );
}

/** Status chips and the live numbers of the run (use case 38): start, duration, tokens, cost, budget used, steps. */
export function RunHeader({ record, metrics }: { record: RunRecord; metrics: RunMetrics }) {
    const started = new Date(metrics.startedAt);
    return (
        <div className="fs-run-head__meta">
            <div className="fs-run-head__chips">
                <span data-testid="run-status"><Pill tone={STATUS_TONE[record.status]}>{t(`run.status.${record.status}`)}</Pill></span>
                {record.trigger?.kind ? <Pill>{t('run.header.trigger', { kind: record.trigger.kind })}</Pill> : null}
                {record.parentRunId ? <Pill tone="violet">{t('run.header.replayOf', { runId: record.parentRunId.slice(0, 8) })}</Pill> : null}
            </div>
            <dl className="fs-run-metrics">
                <Metric testId="metric-started" label={t('run.header.started')} value={Number.isNaN(started.getTime()) ? '—' : started.toLocaleString()} />
                <Metric testId="metric-duration" label={t('run.header.duration')} value={formatDuration(metrics.durationMs)} />
                <Metric testId="metric-tokens" label={t('run.header.tokens')} value={t('run.header.tokensValue', { input: metrics.inputTokens, output: metrics.outputTokens })} />
                <Metric testId="metric-cost" label={t('run.header.cost')} value={`$${metrics.costUsd.toFixed(4)}`} />
                <Metric
                    testId="metric-budget"
                    label={t('run.header.budget')}
                    value={metrics.budgetUsed === undefined ? t('run.header.noBudget') : `${Math.round(metrics.budgetUsed * 100)}%`}
                />
                <Metric
                    testId="metric-steps"
                    label={t('run.header.steps')}
                    value={metrics.maxSteps ? t('run.header.stepsOf', { steps: metrics.steps, max: metrics.maxSteps }) : String(metrics.steps)}
                />
            </dl>
        </div>
    );
}
