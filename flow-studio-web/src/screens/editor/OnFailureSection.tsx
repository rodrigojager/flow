/**
 * The On failure section of the flow settings (ADR-0019): the channels to notify, the e-mail recipients and the flow
 * to start (from `GET /api/graphs`) when a run of this flow fails.
 */
import { useEffect, useState } from 'react';
import type { FlowStudioGraph, FlowStudioNotifyChannel, FlowStudioOnFailure } from 'flow-studio-shared';
import type { GraphListing } from '../../api/client';
import { api } from '../../app/session';
import { Chips, Field } from '../../design';
import { t } from '../../i18n';

const CHANNELS: readonly FlowStudioNotifyChannel[] = ['windows', 'telegram', 'email'];

/** `onFailure` without empty parts; undefined when nothing is left. */
export function normalizeOnFailure(onFailure: FlowStudioOnFailure): FlowStudioOnFailure | undefined {
    const next: FlowStudioOnFailure = {};
    if (onFailure.notify?.length) next.notify = onFailure.notify;
    if (onFailure.notify?.includes('email') && onFailure.email?.to?.length) next.email = { to: onFailure.email.to };
    if (onFailure.startFlow) next.startFlow = onFailure.startFlow;
    return Object.keys(next).length ? next : undefined;
}

export function OnFailureSection({ graph, onChange }: { graph: FlowStudioGraph; onChange(next: FlowStudioOnFailure | undefined, field: string): void }) {
    const current = graph.onFailure ?? {};
    const [flows, setFlows] = useState<GraphListing[]>([]);
    useEffect(() => {
        let alive = true;
        api().graphs().then(answer => { if (alive) setFlows(answer.graphs); }, () => { if (alive) setFlows([]); });
        return () => { alive = false; };
    }, []);
    const set = (patch: Partial<FlowStudioOnFailure>, field: string) => onChange(normalizeOnFailure({ ...current, ...patch }), field);
    const others = flows.filter(flow => flow.id !== graph.id);
    const recipients = current.email?.to ?? [];
    return (
        <div className="fs-fields" data-testid="on-failure-section">
            <h3 className="fs-label fs-isection">{t('editor.onFailure.title')}</h3>
            <p className="fs-note">{t('editor.onFailure.help')}</p>
            <div className="fs-ifield" data-testid="on-failure-notify">
                <span className="fs-field__label">{t('editor.onFailure.notify')}</span>
                <Chips
                    label={t('editor.onFailure.notify')}
                    options={CHANNELS.map(channel => ({ value: channel, label: t(`editor.onFailure.channels.${channel}`) }))}
                    selected={current.notify ?? []}
                    onChange={notify => set({ notify }, 'notify')}
                />
            </div>
            {current.notify?.includes('email') ? (
                <Field label={t('editor.onFailure.emailTo')} help={t('editor.inspector.onePerLine')}>
                    <textarea className="fs-input mono" data-testid="on-failure-email" rows={2} spellCheck={false} value={recipients.join('\n')} onChange={event => {
                        // A trailing empty line stays while typing, as in the other one-per-line fields.
                        const to = event.target.value.split('\n').map(line => line.trimEnd()).filter((line, index, all) => line || index < all.length - 1);
                        set({ email: { to } }, 'email');
                    }} />
                </Field>
            ) : null}
            <Field label={t('editor.onFailure.startFlow')}>
                <select className="fs-input" data-testid="on-failure-start-flow" value={current.startFlow ?? ''} onChange={event => set({ startFlow: event.target.value || undefined }, 'startFlow')}>
                    <option value="">{t('editor.onFailure.noFlow')}</option>
                    {current.startFlow && !others.some(flow => flow.id === current.startFlow) ? <option value={current.startFlow}>{current.startFlow}</option> : null}
                    {others.map(flow => <option key={flow.path} value={flow.id}>{flow.name} ({flow.id})</option>)}
                </select>
            </Field>
        </div>
    );
}
