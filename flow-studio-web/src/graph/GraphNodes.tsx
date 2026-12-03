import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { FlowStudioNode, FlowStudioTrigger } from '@cybervinci/flow-shared';
import { Icon } from '../design';
import { t } from '../i18n';
import { nodeSummary, nodeTypeMeta } from './catalog';
import type { NodeRunStatus } from './model';

export type FlowNodeData = {
    node: FlowStudioNode;
    isStart: boolean;
    status?: NodeRunStatus;
    issue?: 'error' | 'warning';
};

export type TriggerNodeData = { trigger: FlowStudioTrigger };

export type FlowCanvasNode = Node<FlowNodeData, 'flow'>;
export type TriggerCanvasNode = Node<TriggerNodeData, 'trigger'>;

/** One GraphSpec node: family color, icon, type, name, config summary, start and run-state marks. */
export function FlowNodeCard({ data, selected }: NodeProps<FlowCanvasNode>) {
    const { node, isStart, status, issue } = data;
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
                {issue ? <Icon name="alert" size={12} className={`fs-gnode__issue fs-gnode__issue--${issue}`} label={t(`graph.issue.${issue}`)} /> : null}
            </header>
            <strong className="fs-gnode__name">{node.label || node.id}</strong>
            {summary ? <span className="fs-gnode__meta mono">{summary}</span> : null}
            <Handle type="source" position={Position.Right} className="fs-ghandle" />
        </article>
    );
}

/** The trigger card attached to the start node; it is graph-level config, not a node. */
export function TriggerCard({ data, selected }: NodeProps<TriggerCanvasNode>) {
    const { trigger } = data;
    const schedule = trigger.schedule;
    const when = schedule.cron ? schedule.cron : schedule.every ? t('graph.trigger.every', { every: schedule.every }) : '';
    return (
        <article className={['fs-gtrigger', selected && 'is-selected', !trigger.enabled && 'is-off'].filter(Boolean).join(' ')} data-testid={`trigger-${trigger.id}`} aria-label={t('graph.trigger.aria', { when })}>
            <header className="fs-gnode__head">
                <span className="fs-gnode__tile" aria-hidden="true"><Icon name="clock" size={13} /></span>
                <span className="fs-gnode__type">{t('graph.trigger.title')}</span>
                {!trigger.enabled ? <span className="fs-gnode__off">{t('graph.trigger.off')}</span> : null}
            </header>
            <strong className="fs-gnode__name mono">{when}</strong>
            <span className="fs-gnode__meta">{schedule.tz}</span>
            <Handle type="source" position={Position.Right} className="fs-ghandle" isConnectable={false} />
        </article>
    );
}

export const NODE_COMPONENTS = { flow: FlowNodeCard, trigger: TriggerCard };
