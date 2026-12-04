/**
 * What the canvas knows about each node type: its family (color), its icon and a one-line summary of its config.
 * Display names come from the `graph` bundle (`graph.types.<type>`). The editor's palette groups build on the same
 * families (see `screens/editor/blocks.ts`).
 */
import type { FlowStudioNode, FlowStudioNodeType } from 'flow-studio-shared';
import type { IconName } from '../design/icons';

/** Color families of the v3 mock; each maps to a `--c-*` custom property in graph.css. */
export type NodeFamily = 'trigger' | 'flow' | 'ai' | 'data' | 'interaction' | 'logic' | 'control' | 'orchestration' | 'context' | 'actions' | 'connectors';

export interface NodeTypeMeta {
    family: NodeFamily;
    icon: IconName;
}

export const NODE_TYPE_META: Record<FlowStudioNodeType, NodeTypeMeta> = {
    input: { family: 'flow', icon: 'login' },
    end: { family: 'flow', icon: 'flag' },
    agent: { family: 'ai', icon: 'sparkles' },
    report: { family: 'ai', icon: 'file' },
    http: { family: 'data', icon: 'globe' },
    rss: { family: 'data', icon: 'rss' },
    store: { family: 'data', icon: 'table' },
    chart: { family: 'data', icon: 'chart' },
    dialog: { family: 'interaction', icon: 'form' },
    notify: { family: 'interaction', icon: 'bell' },
    router: { family: 'logic', icon: 'diamond' },
    transform: { family: 'logic', icon: 'braces' },
    gate: { family: 'control', icon: 'shield' },
    wait: { family: 'control', icon: 'clock' },
    loop: { family: 'control', icon: 'repeat' },
    subgraph: { family: 'control', icon: 'grid' },
    fork: { family: 'orchestration', icon: 'fork' },
    join: { family: 'orchestration', icon: 'merge' },
    dynamic_parallel: { family: 'orchestration', icon: 'rows' },
    tournament: { family: 'orchestration', icon: 'trophy' },
    playbook: { family: 'orchestration', icon: 'book' },
    context: { family: 'context', icon: 'layers' },
    memory_write: { family: 'context', icon: 'database' },
    action: { family: 'actions', icon: 'zap' },
    command: { family: 'actions', icon: 'terminal' },
    mcp: { family: 'connectors', icon: 'plug' },
    panel: { family: 'interaction', icon: 'monitor' },
    documents: { family: 'data', icon: 'file' },
    extract: { family: 'ai', icon: 'search' },
    generate_document: { family: 'data', icon: 'newspaper' },
    knowledge: { family: 'data', icon: 'book' },
    database: { family: 'data', icon: 'database' }
};

/** Every node type, in palette order. */
export const NODE_TYPES = Object.keys(NODE_TYPE_META) as FlowStudioNodeType[];

export function nodeTypeMeta(type: string): NodeTypeMeta {
    return NODE_TYPE_META[type as FlowStudioNodeType] ?? { family: 'flow', icon: 'square' };
}

/** A short, technical line under the node name (target, model, path); empty when nothing is configured. */
export function nodeSummary(node: FlowStudioNode): string {
    const binding = node.provider ?? node.runner;
    switch (node.type) {
        case 'agent':
        case 'report':
            return binding?.profileId || binding?.modelId || binding?.providerId || '';
        case 'http': return node.http ? `${node.http.method} ${node.http.url}` : '';
        case 'rss': return node.rss ? `${node.rss.feeds.length} · ${node.rss.outputPath}` : '';
        case 'store': return node.store ? `${node.store.operation} · ${node.store.collection}` : '';
        case 'chart': return node.chart ? `${node.chart.kind} · ${node.chart.data}` : '';
        case 'notify': return node.notify ? node.notify.channels.join(', ') : '';
        case 'dialog': return node.dialog?.title ?? '';
        case 'mcp': return node.mcp ? `${node.mcp.server} · ${node.mcp.tool}` : '';
        case 'panel': return node.panel?.title ?? '';
        case 'documents': return node.documents ? `${node.documents.operation} · ${node.documents.path}` : '';
        case 'extract': return node.extract ? `${Object.keys((node.extract.schema?.properties as Record<string, unknown> | undefined) ?? {}).length} · ${node.extract.from}` : '';
        case 'generate_document': return node.generateDocument ? `${node.generateDocument.format} · ${node.generateDocument.target}` : '';
        case 'knowledge': return node.knowledge ? `${node.knowledge.operation} · ${node.knowledge.index}` : '';
        case 'database': return node.database ? `${node.database.engine}${node.database.changesData ? ' · write' : ''}` : '';
        case 'router': return node.rules ? `${node.rules.combine} · ${node.rules.items.length}` : node.condition ?? '';
        case 'transform': return node.condition ?? '';
        case 'gate': return node.gate?.kind ?? '';
        case 'wait': return node.wait ? [node.wait.kind, node.wait.eventName ?? node.wait.until ?? node.wait.durationMs].filter(Boolean).join(' · ') : '';
        case 'fork': return node.fork ? `${node.fork.branches.length} → ${node.fork.join}` : '';
        case 'join': return node.join?.strategy ?? '';
        case 'loop': return node.loop ? `≤ ${node.loop.maxIterations}` : '';
        case 'subgraph': return node.subgraph?.graphId || node.subgraph?.graphRef || '';
        case 'playbook': return node.playbook?.playbookId ?? '';
        case 'dynamic_parallel': return node.dynamicParallel ? `${node.dynamicParallel.concurrency ?? 1} · ${node.dynamicParallel.worker?.label ?? ''}` : '';
        case 'tournament': return node.tournament ? `${node.tournament.strategy ?? 'single_round'} · ${node.tournament.winnerCount ?? 1}` : '';
        case 'context': return node.context?.outputPath ?? '';
        case 'memory_write': return node.memoryWrite ? `${node.memoryWrite.scope} · ${node.memoryWrite.candidatesFrom}` : '';
        case 'action': return (node.tools ?? []).map(tool => tool.name).join(', ');
        case 'command': return node.command?.command ?? '';
        default: return '';
    }
}
