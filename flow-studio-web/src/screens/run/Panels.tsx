/**
 * The run panel tabs (PAR-14): Live (what runs now and the timeline, newest first, colored by kind), Result
 * (artifacts, final state, comparison with another run, raw JSON), Checkpoints (replay from here), Effects and
 * History (the last 30 runs).
 */
import { useEffect, useState } from 'react';
import type { FlowStudioArtifact } from '@cybervinci/flow-shared';
import type { RunComparison, RunRecord } from '../../api/client';
import { href, navigate } from '../../app/router';
import { api } from '../../app/session';
import { CodeBox, Pill } from '../../design';
import { t } from '../../i18n';
import { STATUS_TONE } from './RunHeader';

const shortId = (id: string) => id.slice(0, 8);

function eventFamily(kind: string): string {
    if (kind.endsWith('failed') || kind === 'run.cancelled') return 'bad';
    if (kind.startsWith('dialog') || kind.startsWith('gate') || kind.startsWith('wait')) return 'human';
    if (kind.startsWith('effect')) return 'effect';
    if (kind.endsWith('success') || kind.endsWith('completed') || kind.endsWith('resolved') || kind === 'dialog.answered') return 'good';
    if (kind.startsWith('checkpoint') || kind.startsWith('budget')) return 'meta';
    return 'flow';
}

export function LivePanel({ record, running }: { record: RunRecord; running: string[] }) {
    const events = record.events.slice().reverse();
    const labelOf = (id: string) => record.graph.nodes.find(node => node.id === id)?.label || id;
    return (
        <div className="fs-run-live">
            <section aria-labelledby="run-running-title">
                <h2 id="run-running-title" className="fs-run-section">{t('run.live.running')}</h2>
                {running.length ? (
                    <ul className="fs-run-agents" data-testid="running-nodes">
                        {running.map(id => <li key={id}><span className="fs-run-pulse" aria-hidden="true" />{labelOf(id)}</li>)}
                    </ul>
                ) : <p className="fs-run-note">{t('run.live.noneRunning')}</p>}
            </section>
            <section aria-labelledby="run-timeline-title">
                <h2 id="run-timeline-title" className="fs-run-section">{t('run.live.timeline')}</h2>
                {events.length ? (
                    <ol className="fs-run-timeline" data-testid="run-timeline">
                        {events.map((event, index) => (
                            <li key={`${event.step}-${event.at}-${index}`} className={`fs-run-event fs-run-event--${eventFamily(event.kind)}`}>
                                <time className="mono" dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
                                <span className="fs-run-event__kind mono">{event.kind}</span>
                                <span className="fs-run-event__message">{event.message}</span>
                            </li>
                        ))}
                    </ol>
                ) : <p className="fs-run-note">{t('run.live.noEvents')}</p>}
            </section>
        </div>
    );
}

function ArtifactCard({ artifact }: { artifact: FlowStudioArtifact }) {
    const payload = typeof artifact.payload === 'string' ? artifact.payload : JSON.stringify(artifact.payload, null, 2);
    return (
        <article className="fs-run-artifact">
            <header><strong>{artifact.name}</strong> <Pill>{artifact.kind}</Pill></header>
            <small className="fs-run-note mono">{artifact.nodeId}{artifact.uri ? ` · ${artifact.uri}` : ''}</small>
            {payload ? <pre className="fs-run-artifact__body">{payload.length > 1200 ? `${payload.slice(0, 1200)}…` : payload}</pre> : null}
        </article>
    );
}

function Comparison({ comparison }: { comparison: RunComparison }) {
    const delta = (comparison.delta ?? {}) as Record<string, number>;
    const changed = Array.isArray(comparison.changedContextKeys) ? (comparison.changedContextKeys as string[]) : [];
    const visited = (comparison.visited ?? {}) as { onlyLeft?: string[]; onlyRight?: string[] };
    const left = (comparison.left as { runId?: string } | undefined)?.runId ?? '';
    const right = (comparison.right as { runId?: string } | undefined)?.runId ?? '';
    return (
        <article className="fs-run-compare" data-testid="run-comparison">
            <header><strong>{t('run.result.comparison')}</strong> <small className="mono">{`${shortId(left)} → ${shortId(right)}`}</small></header>
            <dl className="fs-run-metrics">
                {Object.entries(delta).map(([key, value]) => (
                    <div className="fs-run-metric" key={key}>
                        <dt>{t(`run.result.delta.${key}`, { defaultValue: key })}</dt>
                        <dd className="mono">{`${Number(value) >= 0 ? '+' : ''}${Number(value).toFixed(key === 'costUsd' ? 4 : 0)}`}</dd>
                    </div>
                ))}
                <div className="fs-run-metric">
                    <dt>{t('run.result.changedKeys')}</dt>
                    <dd className="mono">{changed.length}</dd>
                </div>
            </dl>
            {changed.length ? <p className="fs-run-note mono">{changed.join(', ')}</p> : null}
            {visited.onlyLeft?.length || visited.onlyRight?.length ? (
                <p className="fs-run-note">{t('run.result.pathDiff', { left: (visited.onlyLeft ?? []).join(', ') || '—', right: (visited.onlyRight ?? []).join(', ') || '—' })}</p>
            ) : null}
        </article>
    );
}

export function ResultPanel({ record, history }: { record: RunRecord; history: RunRecord[] }) {
    const [other, setOther] = useState('');
    const [comparison, setComparison] = useState<RunComparison>();
    const [error, setError] = useState<string>();
    const artifacts = record.result?.artifacts ?? [];
    const others = history.filter(item => item.id !== record.id);
    useEffect(() => {
        if (!other) {
            setComparison(undefined);
            return undefined;
        }
        let alive = true;
        setError(undefined);
        api().compareRuns(other, record.id)
            .then(response => alive && setComparison(response.comparison))
            .catch(failure => alive && setError(failure instanceof Error ? failure.message : String(failure)));
        return () => { alive = false; };
    }, [other, record.id]);
    return (
        <div className="fs-run-result">
            {record.error || record.result?.error ? <p className="fs-run-note fs-run-note--error" role="alert">{record.error || record.result?.error}</p> : null}
            <section aria-labelledby="run-artifacts-title">
                <h2 id="run-artifacts-title" className="fs-run-section">{t('run.result.artifacts')}</h2>
                {artifacts.length ? <div className="fs-run-gallery" data-testid="run-artifacts">{artifacts.map(artifact => <ArtifactCard key={artifact.id} artifact={artifact} />)}</div> : <p className="fs-run-note">{t('run.result.noArtifacts')}</p>}
            </section>
            <section aria-labelledby="run-compare-title">
                <h2 id="run-compare-title" className="fs-run-section">{t('run.result.compare')}</h2>
                {others.length ? (
                    <label className="fs-run-inline">
                        <span>{t('run.result.compareWith')}</span>
                        <select className="fs-input" value={other} onChange={event => setOther(event.target.value)} data-testid="compare-select">
                            <option value="">{t('run.result.compareEmpty')}</option>
                            {others.map(item => <option key={item.id} value={item.id}>{`${shortId(item.id)} · ${t(`run.status.${item.status}`)} · ${new Date(item.createdAt).toLocaleString()}`}</option>)}
                        </select>
                    </label>
                ) : <p className="fs-run-note">{t('run.result.noOtherRuns')}</p>}
                {error ? <p className="fs-run-note fs-run-note--error" role="alert">{error}</p> : null}
                {comparison ? <Comparison comparison={comparison} /> : null}
            </section>
            <section aria-labelledby="run-state-title">
                <h2 id="run-state-title" className="fs-run-section">{t('run.result.state')}</h2>
                <CodeBox label={t('run.result.state')} code={JSON.stringify(record.result?.finalContext ?? record.input ?? {}, null, 2)} />
            </section>
            <details className="fs-run-raw">
                <summary>{t('run.result.raw')}</summary>
                <CodeBox label={t('run.result.raw')} code={JSON.stringify(record.result ?? record, null, 2)} />
            </details>
        </div>
    );
}

export function CheckpointsPanel({ record, onReplay, busy }: { record: RunRecord; onReplay(checkpointId: string): void; busy: boolean }) {
    const checkpoints = record.checkpoints.slice().reverse();
    if (!checkpoints.length) return <p className="fs-run-note">{t('run.checkpoints.empty')}</p>;
    return (
        <ul className="fs-run-list" data-testid="run-checkpoints">
            {checkpoints.map(checkpoint => {
                const replayable = checkpoint.metadata?.replayable !== false;
                return (
                    <li key={checkpoint.id} className="fs-run-row">
                        <Pill>{t(`run.checkpoints.reason.${checkpoint.reason}`)}</Pill>
                        <span className="fs-run-row__main">{record.graph.nodes.find(node => node.id === checkpoint.nodeId)?.label || checkpoint.nodeId}</span>
                        <small className="mono">{new Date(checkpoint.createdAt).toLocaleTimeString()}</small>
                        <code className="mono">{checkpoint.id.slice(0, 12)}</code>
                        <button
                            type="button"
                            className="fs-btn fs-btn--sm fs-btn--ghost"
                            disabled={busy || !replayable}
                            title={replayable ? t('run.checkpoints.replayHint') : String(checkpoint.metadata?.replayBlockedReason ?? '')}
                            onClick={() => onReplay(checkpoint.id)}
                        >
                            {replayable ? t('run.checkpoints.replay') : t('run.checkpoints.internal')}
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

export function EffectsPanel({ record }: { record: RunRecord }) {
    if (!record.effects.length) return <p className="fs-run-note">{t('run.effects.empty')}</p>;
    const tone = (status: string) => (status === 'completed' ? 'green' : status === 'failed' ? 'rose' : status === 'uncertain' ? 'amber' : 'neutral');
    return (
        <ul className="fs-run-list" data-testid="run-effects">
            {record.effects.map(effect => (
                <li key={effect.id} className="fs-run-row">
                    <Pill tone={tone(effect.status)}>{t(`run.effects.status.${effect.status}`)}</Pill>
                    <span className="fs-run-row__main">{effect.toolId || effect.kind}</span>
                    <small className="mono">{effect.nodeId}</small>
                    <code className="mono" title={effect.idempotencyKey}>{effect.idempotencyKey.slice(0, 40)}</code>
                </li>
            ))}
        </ul>
    );
}

export function HistoryPanel({ record, history }: { record: RunRecord; history: RunRecord[] }) {
    if (!history.length) return <p className="fs-run-note">{t('run.history.empty')}</p>;
    return (
        <ul className="fs-run-list" data-testid="run-history">
            {history.map(item => (
                <li key={item.id} className={`fs-run-row${item.id === record.id ? ' is-current' : ''}`}>
                    <Pill tone={STATUS_TONE[item.status]}>{t(`run.status.${item.status}`)}</Pill>
                    <a
                        className="fs-run-row__main mono"
                        href={href(`/runs/${encodeURIComponent(item.id)}`)}
                        aria-current={item.id === record.id ? 'page' : undefined}
                        onClick={event => {
                            if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
                            event.preventDefault();
                            navigate(`/runs/${encodeURIComponent(item.id)}`);
                        }}
                    >
                        {`${shortId(item.id)} · ${item.graph?.name || item.graph?.id || ''}`}
                    </a>
                    <small className="mono">{new Date(item.createdAt).toLocaleString()}</small>
                </li>
            ))}
        </ul>
    );
}
