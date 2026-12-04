/**
 * What a waiting run asks for, in the Live tab: the dialog (Review card), a gate decision with evidence and memory
 * approvals (PAR-13, PAR-15), or a wait with its signal and live deadline countdown (PAR-13).
 */
import { useEffect, useMemo, useState } from 'react';
import { ApiError, type ResumeRunRequest, type RunRecord } from '../../api/client';
import { api } from '../../app/session';
import { Button, Field, Pill } from '../../design';
import { DialogView, formatRemaining, type DialogData } from '../../dialog';
import { t } from '../../i18n';
import { KeepScreenButton } from './KeepScreenButton';
import {
    collectMemoryCandidates,
    memoryWriteTargets,
    type Interaction,
    type MemoryCandidateItem,
    type MemoryWriteTarget
} from './runState';

type Resume = (body: ResumeRunRequest) => Promise<void>;

// ---------- Dialog ----------

function DialogCard({ record, onChanged }: { record: RunRecord; onChanged(): void }) {
    const [dialog, setDialog] = useState<DialogData>();
    const [error, setError] = useState<string>();
    const checkpointId = record.result?.waiting?.checkpointId;
    useEffect(() => {
        let alive = true;
        setError(undefined);
        api().dialog(record.id)
            .then(response => alive && setDialog(response.dialog as unknown as DialogData))
            .catch(failure => alive && setError(failure instanceof ApiError ? failure.message : String(failure)));
        return () => { alive = false; };
    }, [record.id, checkpointId]);
    if (error) return <p className="fs-run-note fs-run-note--error" role="alert">{error}</p>;
    if (!dialog) return <p className="fs-run-note">{t('run.live.dialogLoading')}</p>;
    const source = dialog.source;
    return (
        <>
            {source?.kind === 'tool' ? <KeepScreenButton runId={record.id} useId={source.useId} /> : null}
            <DialogView dialog={dialog} channel="studio" onAnswered={onChanged} headingLevel={2} />
        </>
    );
}

// ---------- Gate ----------

function memoryKey(item: MemoryCandidateItem): string {
    return `${item.candidate.id}\u0000${String(item.candidate.revision)}\u0000${item.path}`;
}

interface MemoryReview { approved?: boolean; targetId?: string }

function MemoryApprovalReview({ items, reviews, targets, update }: {
    items: MemoryCandidateItem[];
    reviews: Record<string, MemoryReview>;
    targets: MemoryWriteTarget[];
    update(item: MemoryCandidateItem, change: MemoryReview): void;
}) {
    return (
        <section className="fs-run-memory" aria-labelledby="run-memory-title" data-testid="memory-review">
            <header className="fs-run-memory__head">
                <h3 id="run-memory-title">{t('run.memory.title')}</h3>
                <Pill>{t('run.memory.count', { count: items.length })}</Pill>
            </header>
            <p className="fs-run-note">{t('run.memory.notice')}</p>
            {items.map(item => {
                const { candidate } = item;
                const key = memoryKey(item);
                const review = reviews[key] ?? {};
                const eligible = targets.filter(target => !candidate.scope || target.scope === candidate.scope);
                const targetId = review.targetId ?? (eligible.length === 1 ? eligible[0].nodeId : '');
                const allowed = candidate.status === 'candidate' || candidate.status === 'approved';
                const name = candidate.key && candidate.key !== candidate.id ? candidate.key : candidate.id;
                return (
                    <article key={key} className={`fs-run-memory__item${review.approved ? ' is-selected' : ''}`}>
                        <label className="fs-dlg-check">
                            <input
                                type="checkbox"
                                checked={Boolean(review.approved)}
                                disabled={!allowed || !targetId}
                                onChange={event => update(item, { approved: event.target.checked, targetId })}
                            />
                            <span><strong>{name}</strong> <small>{t('run.memory.identity', { revision: String(candidate.revision), status: t(`run.memory.status.${candidate.status}`) })}</small></span>
                        </label>
                        <p className="fs-run-memory__value">{typeof candidate.value === 'string' ? candidate.value.slice(0, 240) : JSON.stringify(candidate.value).slice(0, 240)}</p>
                        <Field label={t('run.memory.target')}>
                            <select className="fs-input" value={targetId} onChange={event => update(item, { targetId: event.target.value, approved: event.target.value ? review.approved : false })}>
                                <option value="">{t('run.memory.targetEmpty')}</option>
                                {eligible.map(target => <option key={target.nodeId} value={target.nodeId}>{`${target.label} · ${target.scope}${target.scopeId ? `:${target.scopeId}` : ''}`}</option>)}
                            </select>
                        </Field>
                        <small className="fs-run-note">{t('run.memory.origin', { path: item.path })}</small>
                        {!allowed ? <p className="fs-run-note">{t('run.memory.notEligible')}</p> : !targetId ? <p className="fs-run-note">{t('run.memory.needTarget')}</p> : null}
                    </article>
                );
            })}
            <p className="fs-run-note">{t('run.memory.footnote')}</p>
        </section>
    );
}

const STANDARD_DECISIONS = new Set(['continue', 'wait', 'fail']);

/** The engine's default decisions are named by the Studio's catalog; author-declared ones keep their label. */
function decisionLabel(decision: { id: string; label: string; decision?: string }): string {
    if (STANDARD_DECISIONS.has(decision.id) && decision.id === decision.decision) return t(`run.gate.${decision.id}`);
    return decision.label || t(`run.gate.${decision.decision === 'fail' ? 'fail' : decision.decision === 'wait' ? 'wait' : 'continue'}`);
}

function GateCard({ record, interaction, resume, busy }: { record: RunRecord; interaction: Extract<Interaction, { kind: 'gate' }>; resume: Resume; busy: boolean }) {
    const [evidence, setEvidence] = useState('');
    const [reviews, setReviews] = useState<Record<string, MemoryReview>>({});
    const [error, setError] = useState<string>();
    const [checking, setChecking] = useState(false);
    const checkpoint = record.checkpoints.find(item => item.id === interaction.checkpointId);
    const items = useMemo(() => collectMemoryCandidates(checkpoint?.context, record.result?.finalContext), [checkpoint, record.result?.finalContext]);
    const targets = useMemo(() => memoryWriteTargets(record.graph, interaction.detail), [record.graph, interaction.detail]);
    useEffect(() => {
        setReviews({});
        setEvidence('');
        setError(undefined);
    }, [interaction.checkpointId]);

    const selected = items.filter(item => reviews[memoryKey(item)]?.approved);
    const targetOf = (item: MemoryCandidateItem) => {
        const eligible = targets.filter(target => !item.candidate.scope || target.scope === item.candidate.scope);
        return targets.find(target => target.nodeId === (reviews[memoryKey(item)]?.targetId ?? (eligible.length === 1 ? eligible[0].nodeId : '')));
    };

    const decide = async (decision: { id: string; decision?: string }) => {
        setError(undefined);
        const text = evidence.trim();
        const artifacts = text
            ? [{ id: `evidence-${Date.now().toString(36)}`, nodeId: interaction.nodeId, kind: 'evidence', name: t('run.gate.evidenceName'), payload: text, createdAt: new Date().toISOString() }]
            : undefined;
        let memoryApprovals: unknown[] = [];
        if (decision.decision === 'continue' && selected.length) {
            setChecking(true);
            try {
                memoryApprovals = await Promise.all(selected.map(async item => {
                    const target = targetOf(item);
                    if (!target) throw new Error(t('run.memory.errorTarget', { id: item.candidate.id }));
                    if (item.candidate.status !== 'candidate' && item.candidate.status !== 'approved') throw new Error(t('run.memory.errorStatus', { id: item.candidate.id }));
                    const { candidateDigest } = await api().memoryCandidateDigest(item.candidate, target.scope);
                    if (typeof candidateDigest !== 'string' || !/^[a-f0-9]{64}$/i.test(candidateDigest)) throw new Error(t('run.memory.errorDigest'));
                    return {
                        id: item.candidate.id, revision: item.candidate.revision, scope: target.scope, scopeId: target.scopeId, storeId: target.storeId,
                        graphId: String(interaction.detail.graphId ?? record.graph.id), nodeId: target.nodeId, candidateDigest: candidateDigest.toLowerCase(),
                        approvedAt: new Date().toISOString(), approvedBy: 'flow-studio-web', evidence: artifacts
                    };
                }));
            } catch (failure) {
                setError(failure instanceof Error ? failure.message : String(failure));
                setChecking(false);
                return;
            }
            setChecking(false);
        }
        await resume({
            gate: {
                decisionId: decision.id,
                ...(decision.decision === 'continue' || decision.decision === 'wait' || decision.decision === 'fail' ? { action: decision.decision } : {}),
                ...(artifacts ? { evidence: artifacts } : {}),
                ...(memoryApprovals.length ? { memoryApprovals } : {})
            }
        });
    };

    const targetMissing = selected.some(item => !targetOf(item));
    return (
        <section className="fs-run-card" aria-labelledby="run-gate-title" data-testid="gate-card">
            <h2 id="run-gate-title" className="fs-run-card__title">{t('run.gate.title')}</h2>
            <p className="fs-run-card__label">{interaction.label}</p>
            {interaction.prompt ? <p className="fs-run-card__prompt">{interaction.prompt}</p> : null}
            {items.length ? <MemoryApprovalReview items={items} reviews={reviews} targets={targets} update={(item, change) => { setError(undefined); setReviews(current => ({ ...current, [memoryKey(item)]: { ...current[memoryKey(item)], ...change } })); }} /> : null}
            <Field label={interaction.requireEvidence ? t('run.gate.evidenceRequired') : t('run.gate.evidence')}>
                <textarea className="fs-input" rows={3} value={evidence} placeholder={t('run.gate.evidencePlaceholder')} onChange={event => setEvidence(event.target.value)} />
            </Field>
            {error ? <p className="fs-run-note fs-run-note--error" role="alert">{error}</p> : null}
            <div className="fs-dialog__actions">
                {interaction.decisions.map(decision => (
                    <Button
                        key={decision.id}
                        variant={decision.decision === 'fail' ? 'danger' : 'primary'}
                        disabled={busy || checking || !decision.decision || (decision.decision === 'continue' && (targetMissing || (interaction.requireEvidence && !evidence.trim())))}
                        onClick={() => void decide(decision)}
                    >
                        {checking && decision.decision === 'continue' ? t('run.gate.checking') : decisionLabel(decision)}
                    </Button>
                ))}
            </div>
        </section>
    );
}

// ---------- Wait ----------

function WaitCard({ interaction, resume, busy }: { interaction: Extract<Interaction, { kind: 'wait' }>; resume: Resume; busy: boolean }) {
    const isEvent = interaction.waitKind === 'event';
    const [signal, setSignal] = useState({ eventName: interaction.eventName ?? '', correlationKey: interaction.correlationKey ?? '' });
    const [now, setNow] = useState(() => Date.now());
    const due = interaction.dueAt ? Date.parse(interaction.dueAt) : Number.NaN;
    useEffect(() => {
        setSignal({ eventName: interaction.eventName ?? '', correlationKey: interaction.correlationKey ?? '' });
    }, [interaction.checkpointId, interaction.eventName, interaction.correlationKey]);
    useEffect(() => {
        if (!Number.isFinite(due)) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [due]);
    const remaining = Number.isFinite(due) ? Math.max(0, due - now) : undefined;
    const countdown = remaining === undefined
        ? t('run.wait.unknown')
        : remaining > 0
            ? t('run.wait.remaining', { remaining: formatRemaining(remaining) })
            : isEvent ? t('run.wait.expired') : t('run.wait.reached');
    return (
        <section className="fs-run-card" aria-labelledby="run-wait-title" data-testid="wait-card">
            <h2 id="run-wait-title" className="fs-run-card__title">{isEvent ? t('run.wait.signalTitle') : t('run.wait.timerTitle')}</h2>
            <p className="fs-run-card__label">{interaction.label}</p>
            {isEvent && interaction.eventName ? <p className="fs-run-note">{t('run.wait.expected', { event: interaction.eventName })}</p> : null}
            {!isEvent ? <p className="fs-run-note">{interaction.waitKind === 'until' ? t('run.wait.untilText') : t('run.wait.durationText')}</p> : null}
            {Number.isFinite(due) ? (
                <p className="fs-run-note">
                    {isEvent
                        ? t('run.wait.deadline', { time: new Date(due).toLocaleString(), action: interaction.onTimeout === 'continue' ? t('run.wait.onTimeoutContinue') : t('run.wait.onTimeoutFail') })
                        : t('run.wait.release', { time: new Date(due).toLocaleString() })}
                </p>
            ) : null}
            <strong className="fs-run-countdown" aria-live="polite" data-testid="wait-countdown">{countdown}</strong>
            {isEvent ? (
                <>
                    <div className="fs-run-grid">
                        <Field label={t('run.wait.event')}><input className="fs-input" value={signal.eventName} onChange={event => setSignal({ ...signal, eventName: event.target.value })} /></Field>
                        <Field label={t('run.wait.correlation')}><input className="fs-input" value={signal.correlationKey} onChange={event => setSignal({ ...signal, correlationKey: event.target.value })} /></Field>
                    </div>
                    <div className="fs-dialog__actions">
                        <Button variant="primary" disabled={busy} onClick={() => void resume({ signal })}>{remaining === 0 ? t('run.wait.checkExpiry') : t('run.wait.sendSignal')}</Button>
                    </div>
                </>
            ) : (
                <div className="fs-dialog__actions">
                    <Button variant="primary" disabled={busy || (remaining !== undefined && remaining > 0)} onClick={() => void resume({ signal: {} })}>
                        {remaining === 0 ? t('run.wait.continueFlow') : t('run.wait.checkDeadline')}
                    </Button>
                </div>
            )}
        </section>
    );
}

export function InteractionCard({ record, interaction, resume, busy, onChanged }: {
    record: RunRecord;
    interaction: Interaction;
    resume: Resume;
    busy: boolean;
    onChanged(): void;
}) {
    return (
        <div className="fs-run-needs" data-testid="needs-you">
            <Pill tone="amber" icon="bell">{t('run.live.needsYou')}</Pill>
            {interaction.kind === 'dialog' ? (
                <section className="fs-run-card" aria-label={t('run.live.reviewCard')} data-testid="review-card">
                    <DialogCard record={record} onChanged={onChanged} />
                </section>
            ) : interaction.kind === 'gate' ? (
                <GateCard record={record} interaction={interaction} resume={resume} busy={busy} />
            ) : (
                <WaitCard interaction={interaction} resume={resume} busy={busy} />
            )}
        </div>
    );
}
