import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { FlowStudioNode, FlowStudioTrigger, FlowStudioTriggerKind } from 'flow-studio-shared';
import { Icon, type IconName } from '../design';
import { t } from '../i18n';
import { nodeSummary, nodeTypeMeta } from './catalog';
import type { NodeHandledMark, NodeRunStatus } from './model';

const HANDLED_ICON: Record<NodeHandledMark, IconName> = { retried: 'repeat', continued: 'chevron', routed: 'fork' };

export type FlowNodeData = {
    node: FlowStudioNode;
    isStart: boolean;
    status?: NodeRunStatus;
    issue?: 'error' | 'warning';
    /** How `onError` handled this node's failure in the run shown. */
    handled?: NodeHandledMark;
};

export type TriggerNodeData = { trigger: FlowStudioTrigger };

export type FlowCanvasNode = Node<FlowNodeData, 'flow'>;
export type TriggerCanvasNode = Node<TriggerNodeData, 'trigger'>;

/** One GraphSpec node: family color, icon, type, name, config summary, start and run-state marks. */
export function FlowNodeCard({ data, selected }: NodeProps<FlowCanvasNode>) {
    const { node, isStart, status, issue, handled } = data;
    const meta = nodeTypeMeta(node.type);
    const summary = nodeSummary(node);
    const typeName = t(`graph.types.${node.type}`);
    const classes = ['fs-gnode', `fs-fam-${meta.family}`, selected && 'is-selected', status && `is-${status}`, issue && `has-${issue}`].filter(Boolean).join(' ');
    return (
        <article className={classes} data-testid={`node-${node.id}`} data-node-type={node.type} aria-label={t('graph.nodeAria', { type: typeName, name: node.label })}>
            <Handle type="target" position={Position.Left} className="fs-ghandle" />
            <header className="fs-gnode__head">
                <span className="fs-gnode__tile" aria-hidden="true"><Icon name={meta.icon} size={13} /></span>
                <span className="fs-gnode__type">{typeName}</span>
                {isStart ? <span className="fs-gnode__badge" title={t('graph.start')}><Icon name="start" size={11} label={t('graph.start')} /></span> : null}
                {status ? <span className={`fs-gnode__status fs-gnode__status--${status}`} title={t(`graph.status.${status}`)} /> : null}
                {handled ? <span className={`fs-gnode__handled fs-gnode__handled--${handled}`} data-testid={`node-handled-${node.id}`} data-handled={handled} title={t(`graph.handled.${handled}`)}><Icon name={HANDLED_ICON[handled]} size={11} label={t(`graph.handled.${handled}`)} /></span> : null}
                {issue ? <Icon name="alert" size={12} className={`fs-gnode__issue fs-gnode__issue--${issue}`} label={t(`graph.issue.${issue}`)} /> : null}
            </header>
            <strong className="fs-gnode__name">{node.label || node.id}</strong>
            {summary ? <span className="fs-gnode__meta mono">{summary}</span> : null}
            <Handle type="source" position={Position.Right} className="fs-ghandle" />
        </article>
    );
}

/** The icon of each trigger kind, on the canvas, in the Triggers tab and in the inspector. */
export const TRIGGER_KIND_ICON: Record<FlowStudioTriggerKind, IconName> = {
    schedule: 'clock',
    webhook: 'link',
    folder: 'folder',
    run: 'repeat',
    email: 'mail',
    git: 'fork',
    logon: 'login',
    telegram: 'send'
};

/** What starts the flow, in one line, and a detail under it (time zone, branch, pattern...). */
export function triggerWhen(trigger: FlowStudioTrigger): { when: string; detail: string } {
    switch (trigger.kind) {
        case 'schedule': {
            const { schedule } = trigger;
            return { when: schedule.cron ? schedule.cron : schedule.every ? t('graph.trigger.every', { every: schedule.every }) : '', detail: schedule.tz };
        }
        case 'webhook': return { when: (trigger.webhook.methods ?? ['POST']).join(', '), detail: t(`graph.trigger.check.${trigger.webhook.check}`) };
        case 'folder': return { when: trigger.folder.path, detail: trigger.folder.pattern ?? '*' };
        case 'run': return { when: t('graph.trigger.afterRun', { graph: trigger.run.graph }), detail: (trigger.run.statuses ?? ['completed']).map(status => t(`graph.status.${status}`)).join(', ') };
        case 'email': return { when: trigger.email.host, detail: trigger.email.mailbox ?? 'INBOX' };
        case 'git': return { when: trigger.git.repository, detail: trigger.git.branch };
        case 'logon': return { when: t('graph.trigger.atLogon'), detail: '' };
        case 'telegram': return { when: trigger.telegram?.command ? `/run ${trigger.telegram.command}` : t('graph.trigger.telegramDefault'), detail: '' };
    }
}

/** The trigger card attached to the start node; it is graph-level config, not a node. */
export function TriggerCard({ data, selected }: NodeProps<TriggerCanvasNode>) {
    const { trigger } = data;
    const { when, detail } = triggerWhen(trigger);
    const kind = t(`graph.trigger.kind.${trigger.kind}`);
    return (
        <article className={['fs-gtrigger', selected && 'is-selected', !trigger.enabled && 'is-off'].filter(Boolean).join(' ')} data-testid={`trigger-${trigger.id}`} data-kind={trigger.kind} aria-label={t('graph.trigger.aria', { kind, when })}>
            <header className="fs-gnode__head">
                <span className="fs-gnode__tile" aria-hidden="true"><Icon name={TRIGGER_KIND_ICON[trigger.kind] ?? 'zap'} size={13} /></span>
                <span className="fs-gnode__type">{kind}</span>
                {!trigger.enabled ? <span className="fs-gnode__off">{t('graph.trigger.off')}</span> : null}
            </header>
            <strong className="fs-gnode__name mono">{when}</strong>
            {detail ? <span className="fs-gnode__meta">{detail}</span> : null}
            <Handle type="source" position={Position.Right} className="fs-ghandle" isConnectable={false} />
        </article>
    );
}

export const NODE_COMPONENTS = { flow: FlowNodeCard, trigger: TriggerCard };
