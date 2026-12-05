/**
 * The right-hand inspector: the selected node (Configure, Run and JSON tabs), the selected edge, the selected trigger,
 * or the flow itself when nothing is selected.
 */
import { useEffect, useMemo, useState } from 'react';
import { Tabs } from 'radix-ui';
import type { FlowStudioEdge, FlowStudioGraph, FlowStudioNode, FlowStudioTrigger, FlowStudioValidationIssue } from 'flow-studio-shared';
import { Button, Field, Icon, Segmented, Toggle } from '../../design';
import { t } from '../../i18n';
import { href, navigate } from '../../app/router';
import { edgeKeys, nodeTypeMeta, type NodeFamily } from '../../graph';
import { TRIGGER_KIND_ICON } from '../../graph/GraphNodes';
import { FieldEnvironmentProvider, FieldList, NodeFieldList, type FieldEnvironment } from './FieldControls';
import { COMMON_BOTTOM, COMMON_TOP, NODE_FIELDS, RUN_FIELDS, type FieldSpec } from './fields';
import { OnErrorSection } from './OnErrorSection';
import { OnFailureSection } from './OnFailureSection';
import { updateEdge, updateNode, updateTrigger } from './graphOps';
import { useEditor } from './store';

export interface NodeActions {
    duplicate(id: string): void;
    setStart(id: string): void;
    remove(): void;
}

type Bag = Record<string, unknown>;

function nodeIssues(graph: FlowStudioGraph, issues: FlowStudioValidationIssue[], nodeId: string): FlowStudioValidationIssue[] {
    const index = graph.nodes.findIndex(node => node.id === nodeId);
    const pattern = new RegExp(`(?:^|/)nodes/${index}(?:/|$)`);
    return issues.filter(issue => pattern.test(issue.path) && !issue.path.includes('subgraphs/'));
}

function NodeJson({ node, onApply }: { node: FlowStudioNode; onApply(next: FlowStudioNode): void }) {
    const serialized = JSON.stringify(node, null, 2);
    const [text, setText] = useState(serialized);
    const [error, setError] = useState<string>();
    useEffect(() => { setText(serialized); setError(undefined); }, [serialized]);
    const apply = () => {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            setError(t('editor.inspector.jsonInvalid'));
            return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return setError(t('editor.inspector.jsonNotObject'));
        const next = parsed as FlowStudioNode;
        if (next.id !== node.id) return setError(t('editor.inspector.idLocked', { id: node.id }));
        if (typeof next.type !== 'string') return setError(t('editor.inspector.typeRequired'));
        setError(undefined);
        onApply(next);
    };
    return (
        <div className="fs-fields">
            <Field label={t('editor.inspector.nodeJson')} help={t('editor.inspector.nodeJsonHelp')} error={error}>
                <textarea className="fs-input mono fs-code fs-code--tall" data-testid="node-json" spellCheck={false} value={text} onChange={event => setText(event.target.value)} />
            </Field>
            <div className="fs-row">
                <Button size="sm" variant="primary" icon="check" data-testid="node-json-apply" onClick={apply}>{t('editor.inspector.applyJson')}</Button>
                <Button size="sm" variant="ghost" icon="undo" onClick={() => { setText(serialized); setError(undefined); }}>{t('editor.inspector.resetJson')}</Button>
            </div>
        </div>
    );
}

export function NodeInspector({ node, graph, environment, actions }: { node: FlowStudioNode; graph: FlowStudioGraph; environment: FieldEnvironment; actions: NodeActions }) {
    const [tab, setTab] = useState('configure');
    const validation = useEditor(state => state.validation);
    const issues = useMemo(() => nodeIssues(graph, [...(validation?.errors ?? []), ...(validation?.warnings ?? [])], node.id), [graph, validation, node.id]);
    const meta = nodeTypeMeta(node.type);
    const specs: FieldSpec[] = NODE_FIELDS[node.type] ?? [];
    const commit = useEditor(state => state.commit);
    return (
        <FieldEnvironmentProvider value={environment}>
            <section className="fs-insp" data-testid="node-inspector" data-node-id={node.id} data-node-type={node.type} aria-label={t('editor.inspector.nodeAria', { name: node.label })}>
                <header className={`fs-insp__head fs-fam-${meta.family}`}>
                    <span className="fs-insp__tile" aria-hidden="true"><Icon name={meta.icon} size={16} /></span>
                    <div className="fs-insp__title">
                        <h2 className="fs-insp__name">{node.label || node.id}</h2>
                        <div className="fs-insp__sub">{t(`graph.types.${node.type}`)} · <span className="mono" data-testid="node-id">{node.id}</span>{node.id === graph.start ? <> · {t('graph.start')}</> : null}</div>
                    </div>
                    <div className="fs-insp__acts">
                        <Button size="sm" variant="ghost" icon="copy" iconOnly aria-label={t('editor.actions.duplicate')} title={t('editor.actions.duplicate')} data-testid="node-duplicate" onClick={() => actions.duplicate(node.id)} />
                        <Button size="sm" variant="ghost" icon="start" iconOnly aria-label={t('editor.actions.setStart')} title={t('editor.actions.setStart')} data-testid="node-set-start" disabled={node.id === graph.start} onClick={() => actions.setStart(node.id)} />
                        <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={t('editor.actions.remove')} title={t('editor.actions.remove')} data-testid="node-remove" onClick={actions.remove} />
                    </div>
                </header>
                <Tabs.Root value={tab} onValueChange={setTab} className="fs-tabs">
                    <Tabs.List className="fs-tabs__list" aria-label={t('editor.inspector.tabs')}>
                        <Tabs.Trigger value="configure" className="fs-tabs__tab" data-testid="tab-configure">{t('editor.inspector.configure')}</Tabs.Trigger>
                        <Tabs.Trigger value="run" className="fs-tabs__tab" data-testid="tab-run">{t('editor.inspector.run')}</Tabs.Trigger>
                        <Tabs.Trigger value="json" className="fs-tabs__tab" data-testid="tab-json">{t('editor.inspector.json')}</Tabs.Trigger>
                    </Tabs.List>
                    <div className="fs-insp__body">
                        <Tabs.Content value="configure" className="fs-tabs__panel" data-testid="panel-configure">
                            {node.needs?.length ? (
                                <div className="fs-note" data-testid="node-needs">
                                    <b>{t('editor.needs.title')}</b>
                                    <ul>{node.needs.map(need => <li key={need} data-testid={`node-need-${need}`}>{t(`editor.needs.items.${need}`)}</li>)}</ul>
                                </div>
                            ) : null}
                            <NodeFieldList specs={[...COMMON_TOP, ...specs, ...COMMON_BOTTOM]} node={node as unknown as Bag} />
                        </Tabs.Content>
                        <Tabs.Content value="run" className="fs-tabs__panel" data-testid="panel-run">
                            <NodeFieldList specs={RUN_FIELDS} node={node as unknown as Bag} />
                            <OnErrorSection node={node} environment={environment} />
                        </Tabs.Content>
                        <Tabs.Content value="json" className="fs-tabs__panel" data-testid="panel-json">
                            <NodeJson node={node} onApply={next => commit(graph => updateNode(graph, node.id, next))} />
                        </Tabs.Content>
                    </div>
                </Tabs.Root>
                <footer className="fs-insp__foot" data-testid="node-issues">
                    {issues.length ? (
                        <ul className="fs-issues">
                            {issues.map((issue, index) => (
                                <li key={index} className={`fs-issue fs-issue--${issue.kind}`}><Icon name="alert" size={12} /> {issue.message}</li>
                            ))}
                        </ul>
                    ) : validation ? (
                        <span className="fs-ok"><Icon name="check" size={12} /> {t('editor.inspector.nodeValid')}</span>
                    ) : (
                        <span className="fs-muted">{t('editor.inspector.shortcutHint')}</span>
                    )}
                </footer>
            </section>
        </FieldEnvironmentProvider>
    );
}

export function EdgeInspector({ edge, edgeKey, graph }: { edge: FlowStudioEdge; edgeKey: string; graph: FlowStudioGraph }) {
    const commit = useEditor(state => state.commit);
    const select = useEditor(state => state.select);
    const label = (id: string) => graph.nodes.find(node => node.id === id)?.label ?? id;
    const set = (patch: Partial<FlowStudioEdge>, field: string) => {
        const next = { ...edge, ...patch } as FlowStudioEdge & Bag;
        for (const key of Object.keys(patch)) if (next[key] === undefined || next[key] === '') delete next[key];
        // The edge key changes only when the edge has no id and its ends change; neither happens here.
        commit(current => updateEdge(current, edgeKey, next), { coalesce: `edge:${edgeKey}:${field}` });
    };
    return (
        <section className="fs-insp" data-testid="edge-inspector" aria-label={t('editor.edge.aria')}>
            <header className="fs-insp__head">
                <span className="fs-insp__tile" aria-hidden="true"><Icon name="link" size={16} /></span>
                <div className="fs-insp__title">
                    <h2 className="fs-insp__name">{t('editor.edge.title')}</h2>
                    <div className="fs-insp__sub">{label(edge.from)} → {label(edge.to)}</div>
                </div>
                <div className="fs-insp__acts">
                    <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={t('editor.edge.remove')} title={t('editor.edge.remove')} data-testid="edge-remove" onClick={() => {
                        commit(current => updateEdge(current, edgeKey, undefined));
                        select({ nodes: [], edges: [], triggers: [] });
                    }} />
                </div>
            </header>
            <div className="fs-insp__body fs-fields">
                <Field label={t('editor.edge.label')}><input className="fs-input" data-testid="edge-label" value={edge.label ?? ''} onChange={event => set({ label: event.target.value }, 'label')} /></Field>
                <Field label={t('editor.edge.guard')} help={t('editor.edge.guardHelp')}><textarea className="fs-input mono fs-code" data-testid="edge-guard" rows={3} spellCheck={false} value={edge.guard ?? ''} onChange={event => set({ guard: event.target.value }, 'guard')} /></Field>
                <Field label={t('editor.edge.priority')}><input className="fs-input" type="number" data-testid="edge-priority" value={edge.priority ?? ''} onChange={event => set({ priority: event.target.value === '' ? undefined : Number(event.target.value) }, 'priority')} /></Field>
                <div className="fs-ifield">
                    <span className="fs-field__label">{t('editor.edge.direction')}</span>
                    <Segmented
                        label={t('editor.edge.direction')}
                        testId="edge-direction"
                        value={edge.outcome ?? 'forward'}
                        options={[{ value: 'forward', label: t('editor.edge.forward') }, { value: 'back', label: t('editor.edge.back') }]}
                        onChange={outcome => set({ outcome: outcome === 'forward' ? undefined : outcome }, 'outcome')}
                    />
                </div>
            </div>
        </section>
    );
}

const SCHEDULE_TRIGGER_FIELDS: FieldSpec[] = [
    { kind: 'toggle', path: 'enabled' },
    { kind: 'text', path: 'schedule.every' },
    { kind: 'text', path: 'schedule.cron' },
    { kind: 'text', path: 'schedule.tz', required: true },
    { kind: 'segmented', path: 'overlap', options: ['skip', 'queue', 'cancel'] },
    { kind: 'segmented', path: 'catchUp', options: ['ignore', 'once'] },
    { kind: 'segmented', path: 'mode', options: ['real', 'simulate'] },
    { kind: 'text', path: 'inputPreset' }
];

/** The fields every kind shares; the kind's own fields are edited in the Triggers tab. */
const SHARED_TRIGGER_FIELDS: FieldSpec[] = [
    { kind: 'toggle', path: 'enabled' },
    { kind: 'segmented', path: 'overlap', options: ['skip', 'queue', 'cancel'] },
    { kind: 'segmented', path: 'mode', options: ['real', 'simulate'] },
    { kind: 'text', path: 'inputPreset' }
];

/** The Triggers tab's deep link to this trigger of the graph file being edited. */
function triggersTabPath(file: string | undefined, triggerId: string): string {
    const query = new URLSearchParams({ ...(file ? { graph: file } : {}), trigger: triggerId });
    return `/schedules?${query.toString()}`;
}

export function TriggerInspector({ trigger, environment }: { trigger: FlowStudioTrigger; environment: FieldEnvironment }) {
    const commit = useEditor(state => state.commit);
    const select = useEditor(state => state.select);
    const file = useEditor(state => state.file);
    const kind = t(`graph.trigger.kind.${trigger.kind}`);
    const isSchedule = trigger.kind === 'schedule';
    const link = triggersTabPath(file, trigger.id);
    return (
        <FieldEnvironmentProvider value={environment}>
            <section className="fs-insp" data-testid="trigger-inspector" data-kind={trigger.kind} aria-label={kind}>
                <header className="fs-insp__head fs-fam-trigger">
                    <span className="fs-insp__tile" aria-hidden="true"><Icon name={TRIGGER_KIND_ICON[trigger.kind] ?? 'zap'} size={16} /></span>
                    <div className="fs-insp__title">
                        <h2 className="fs-insp__name">{kind}</h2>
                        <div className="fs-insp__sub mono">{trigger.id}</div>
                    </div>
                    <div className="fs-insp__acts">
                        <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={t('editor.actions.remove')} data-testid="trigger-remove" onClick={() => {
                            commit(graph => updateTrigger(graph, trigger.id, undefined));
                            select({ nodes: [], edges: [], triggers: [] });
                        }} />
                    </div>
                </header>
                <div className="fs-insp__body">
                    <p className="fs-note">{t(isSchedule ? 'editor.trigger.note' : 'editor.trigger.eventNote', { kind })}</p>
                    {/* A draft not saved yet has no file: the Triggers tab would open another flow. */}
                    {!isSchedule && !file ? <p className="fs-note" data-testid="trigger-open-tab-later">{t('editor.trigger.openTabAfterSave')}</p> : null}
                    {!isSchedule && file ? (
                        <a data-testid="trigger-open-tab" href={href(link)} onClick={event => { event.preventDefault(); navigate(link); }}>
                            {t('editor.trigger.openTab', { kind })}
                        </a>
                    ) : null}
                    <FieldList specs={isSchedule ? SCHEDULE_TRIGGER_FIELDS : SHARED_TRIGGER_FIELDS} item="trigger" target={trigger as unknown as Bag} onChange={(next, path) => commit(graph => updateTrigger(graph, trigger.id, next as unknown as FlowStudioTrigger), { coalesce: `trigger:${trigger.id}:${path}` })} />
                </div>
            </section>
        </FieldEnvironmentProvider>
    );
}

export function GraphInspector({ graph, onEditSpec }: { graph: FlowStudioGraph; onEditSpec(): void }) {
    const commit = useEditor(state => state.commit);
    const set = (patch: Partial<FlowStudioGraph>, field: string) => commit(current => {
        const next = { ...current, ...patch } as FlowStudioGraph & Bag;
        for (const key of Object.keys(patch)) if (next[key] === undefined) delete next[key];
        return next;
    }, { coalesce: `graph:${field}` });
    const counts = useMemo(() => {
        const families = new Map<NodeFamily, number>();
        for (const node of graph.nodes) families.set(nodeTypeMeta(node.type).family, (families.get(nodeTypeMeta(node.type).family) ?? 0) + 1);
        return families;
    }, [graph.nodes]);
    return (
        <section className="fs-insp" data-testid="graph-inspector" aria-label={t('editor.flow.aria')}>
            <header className="fs-insp__head">
                <span className="fs-insp__tile" aria-hidden="true"><Icon name="layers" size={16} /></span>
                <div className="fs-insp__title">
                    <h2 className="fs-insp__name">{graph.name || graph.id}</h2>
                    <div className="fs-insp__sub">{t('editor.flow.counts', { nodes: graph.nodes.length, edges: edgeKeys(graph.edges).length })}</div>
                </div>
            </header>
            <div className="fs-insp__body fs-fields">
                <p className="fs-note">{t('editor.flow.hint')}</p>
                <Field label={t('editor.flow.name')}><input className="fs-input" data-testid="graph-name" value={graph.name} onChange={event => set({ name: event.target.value }, 'name')} /></Field>
                <Field label={t('editor.flow.id')}><input className="fs-input mono" data-testid="graph-id" value={graph.id} onChange={event => set({ id: event.target.value }, 'id')} /></Field>
                <Field label={t('editor.flow.description')}><textarea className="fs-input" data-testid="graph-description" rows={3} value={graph.description ?? ''} onChange={event => set({ description: event.target.value || undefined }, 'description')} /></Field>
                <Field label={t('editor.flow.start')}>
                    <select className="fs-input" data-testid="graph-start" value={graph.start} onChange={event => set({ start: event.target.value }, 'start')}>
                        {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.label} ({node.id})</option>)}
                    </select>
                </Field>
                <div className="fs-ifield">
                    <Toggle checked={graph.state?.strictWrites === true} onChange={strictWrites => set({ state: { ...(graph.state ?? {}), strictWrites } }, 'strictWrites')}>{t('editor.flow.strictWrites')}</Toggle>
                </div>
                <h3 className="fs-label fs-isection">{t('editor.flow.families')}</h3>
                <ul className="fs-familylist">
                    {[...counts.entries()].map(([family, count]) => <li key={family} className={`fs-fam-${family}`}><span className="fs-dot" />{t(`editor.palette.groups.${family}`)} <b>{count}</b></li>)}
                </ul>
                <OnFailureSection graph={graph} onChange={(onFailure, field) => set({ onFailure }, `onFailure:${field}`)} />
                <Button icon="braces" data-testid="open-graphspec" onClick={onEditSpec}>{t('editor.spec.open')}</Button>
            </div>
        </section>
    );
}
