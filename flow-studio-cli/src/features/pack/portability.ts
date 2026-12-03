import path from 'node:path';
import { t, type FlowStudioGraph, type FlowStudioNode, type FlowStudioRunnerBinding } from '@cybervinci/flow-shared';
import type { FlowMcpWorkspaceConfig } from '../mcp/mcp-service';

/** One finding of the portability report: something that works here but needs a program on the target computer. */
export interface FlowPackPortabilityItem {
    severity: 'warning' | 'info';
    code: 'runner-native' | 'runner-default' | 'runner-command' | 'command' | 'mcp-runtime' | 'mcp-command';
    nodeId?: string;
    subject: string;
    message: string;
    suggestion: string;
}

export interface FlowPackPortabilityReport {
    portable: boolean;
    items: FlowPackPortabilityItem[];
}

const NATIVE_RUNNERS = ['codex', 'cybervinci', 'opencode'];
const MODEL_NODE_TYPES = new Set(['agent', 'report']);
const SCRIPT_RUNTIMES: Record<string, 'node' | 'python'> = { npx: 'node', node: 'node', npm: 'node', pnpm: 'node', bunx: 'node', uvx: 'python', uv: 'python', python: 'python', python3: 'python', pip: 'python', pipx: 'python' };

/** A runner or provider id that names a program installed on this computer (Codex, CyberVinci, OpenCode). */
export function isNativeRunner(id: string | undefined): boolean {
    const value = (id || '').toLowerCase();
    return NATIVE_RUNNERS.some(name => value === name || value.startsWith(`${name}-`) || value.startsWith(`${name}/`));
}

/** Every node of a graph, including workers, judges, inline subgraphs and playbooks and the graph's subgraphs. */
export function graphNodes(graph: FlowStudioGraph): FlowStudioNode[] {
    const nodes: FlowStudioNode[] = [];
    const visit = (node: FlowStudioNode | undefined): void => {
        if (!node) return;
        nodes.push(node);
        visit(node.dynamicParallel?.worker);
        visit(node.tournament?.judge);
        for (const inner of [node.subgraph?.inline, node.playbook?.inline]) inner?.nodes?.forEach(visit);
    };
    graph.nodes.forEach(visit);
    for (const subgraph of Object.values(graph.subgraphs || {})) subgraph.nodes?.forEach(visit);
    return nodes;
}

const programName = (command: string): string => path.basename(command.trim().split(/\s+/)[0] || command).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

function bindingItems(node: FlowStudioNode, binding: FlowStudioRunnerBinding | undefined): FlowPackPortabilityItem[] {
    if (!binding) return [];
    const items: FlowPackPortabilityItem[] = [];
    const native = [binding.runnerId, binding.providerId].find(isNativeRunner);
    if (native) {
        items.push({
            severity: 'warning', code: 'runner-native', nodeId: node.id, subject: native,
            message: t('pack.portabilityRunnerNative', { node: node.id, runner: native }),
            suggestion: t('pack.portabilityUseApiProfile')
        });
    }
    if (binding.command) {
        items.push({
            severity: 'warning', code: 'runner-command', nodeId: node.id, subject: programName(binding.command),
            message: t('pack.portabilityRunnerCommand', { node: node.id, program: programName(binding.command) }),
            suggestion: t('pack.portabilityInstallProgram', { program: programName(binding.command) })
        });
    }
    for (const fallback of binding.fallbacks || []) items.push(...bindingItems(node, fallback));
    return items;
}

function mcpItem(server: string, command: string): FlowPackPortabilityItem {
    const program = programName(command);
    const runtime = SCRIPT_RUNTIMES[program];
    return runtime
        ? {
            severity: 'warning', code: 'mcp-runtime', subject: server,
            message: t('pack.portabilityMcpRuntime', { server, program }),
            suggestion: t(runtime === 'node' ? 'pack.portabilityNeedsNode' : 'pack.portabilityNeedsPython')
        }
        : {
            severity: 'warning', code: 'mcp-command', subject: server,
            message: t('pack.portabilityMcpCommand', { server, program }),
            suggestion: t('pack.portabilityInstallProgram', { program })
        };
}

/**
 * Lists what this graph needs that only this computer may have: runners that are installed programs (Codex,
 * CyberVinci, OpenCode, commands), the default runner of model nodes without a profile, and MCP servers launched by
 * a program (`npx`, `uvx`...). A report without warnings means the app runs on any Windows computer.
 */
export function portabilityReport(graph: FlowStudioGraph, mcpServers: FlowMcpWorkspaceConfig['servers'] = {}): FlowPackPortabilityReport {
    const items: FlowPackPortabilityItem[] = [];
    const hasProfiles = Boolean(graph.modelProfiles?.length);
    for (const node of graphNodes(graph)) {
        const bindings = [node.provider, node.runner].filter(Boolean);
        for (const binding of bindings) items.push(...bindingItems(node, binding));
        if (MODEL_NODE_TYPES.has(node.type) && !bindings.length && !hasProfiles) {
            items.push({
                severity: 'warning', code: 'runner-default', nodeId: node.id, subject: node.id,
                message: t('pack.portabilityRunnerDefault', { node: node.id }),
                suggestion: t('pack.portabilityUseApiProfile')
            });
        }
        const commands = [node.command?.command, ...(node.tools || []).map(tool => tool.command)].filter((value): value is string => Boolean(value));
        for (const command of commands) {
            items.push({
                severity: 'warning', code: 'command', nodeId: node.id, subject: programName(command),
                message: t('pack.portabilityCommand', { node: node.id, program: programName(command) }),
                suggestion: t('pack.portabilityInstallProgram', { program: programName(command) })
            });
        }
    }
    for (const runner of graph.runners || []) {
        if (isNativeRunner(runner.id) || NATIVE_RUNNERS.includes(runner.kind)) {
            items.push({ severity: 'warning', code: 'runner-native', subject: runner.id, message: t('pack.portabilityRunnerDefinition', { runner: runner.id }), suggestion: t('pack.portabilityUseApiProfile') });
        } else if (runner.kind === 'command' && runner.command) {
            items.push({ severity: 'warning', code: 'runner-command', subject: runner.id, message: t('pack.portabilityRunnerDefinition', { runner: runner.id }), suggestion: t('pack.portabilityInstallProgram', { program: programName(runner.command) }) });
        }
    }
    for (const [server, config] of Object.entries(mcpServers)) if (config.command) items.push(mcpItem(server, config.command));
    return { portable: !items.some(item => item.severity === 'warning'), items };
}
