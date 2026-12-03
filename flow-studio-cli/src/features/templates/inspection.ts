import { entryFields, entrySchema, type FlowStudioGraph, type FlowStudioRunnerBinding, type FlowStudioTrigger } from 'flow-studio-shared';
import { describeMcpEnv, mcpCommandLine } from '../mcp/mcp-service';
import { graphNodes } from '../pack/portability';
import { needsInspection, templateConnectors, templateFiles, templateGraph, type FlowTemplate } from './library';
import { graphSummary } from './shipped';

/** What a template asks for before its first run, shown everywhere a template is listed. */
export interface FlowTemplateNeeds {
    schedule: boolean;
    inputs: Array<{ name: string; required: boolean }>;
    secrets: string[];
    connectors: string[];
}

/** Everything a template would run, call, start, ask for or bring: read before an imported template is used. */
export interface FlowTemplateInspection {
    commands: string[];
    hosts: string[];
    connectors: Array<{ id: string; command: string }>;
    secrets: string[];
    files: string[];
    schedule: string[];
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].filter(Boolean).sort();

function graphSecrets(graph: FlowStudioGraph, template: FlowTemplate): string[] {
    const secrets = graphNodes(graph).map(node => node.http?.auth?.vaultKey || '');
    for (const server of Object.values(templateConnectors(template))) {
        for (const item of describeMcpEnv(server.env)) if (item.secret) secrets.push(item.secret);
    }
    return sorted(secrets);
}

export function templateNeeds(template: FlowTemplate): FlowTemplateNeeds {
    const graph = templateGraph(template);
    return {
        schedule: Boolean(graph.triggers?.some(trigger => trigger.enabled)),
        inputs: entryFields(entrySchema(graph)).map(field => ({ name: field.name, required: field.required && !field.hasDefault })),
        secrets: graphSecrets(graph, template),
        connectors: sorted(graphNodes(graph).map(node => node.mcp?.server || ''))
    };
}

function bindingCommands(binding: FlowStudioRunnerBinding | undefined): string[] {
    if (!binding) return [];
    return [binding.command || '', ...(binding.fallbacks || []).flatMap(bindingCommands)];
}

/** The host of a link; a link whose host is a `{{placeholder}}` is shown as written. */
function hostOf(link: string): string {
    try {
        return new URL(link).host;
    } catch {
        return link.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0] || link;
    }
}

/** One line per trigger: a schedule's times, or the kind of any other trigger. */
function scheduleText(trigger: FlowStudioTrigger): string {
    if (trigger.kind !== 'schedule') return [trigger.kind, trigger.enabled ? '' : '(disabled)'].filter(Boolean).join(' ');
    const { every, cron, window, days, tz } = trigger.schedule;
    return [
        every ? `every ${every}` : `cron ${cron || ''}`.trim(),
        window ? `${window.from}-${window.to}` : '',
        days?.length ? `days ${days.join(',')}` : '',
        tz,
        trigger.enabled ? '' : '(disabled)'
    ].filter(Boolean).join(' ');
}

export function inspectTemplate(template: FlowTemplate): FlowTemplateInspection {
    const graph = templateGraph(template);
    const nodes = graphNodes(graph);
    const commands = nodes.flatMap(node => [
        node.command ? mcpCommandLine({ command: node.command.command, args: node.command.args }) : '',
        ...(node.tools || []).map(tool => mcpCommandLine({ command: tool.command, args: tool.args })),
        ...bindingCommands(node.runner),
        ...bindingCommands(node.provider)
    ]);
    commands.push(...(graph.runners || []).map(runner => runner.command || ''));
    const hosts = [
        ...nodes.map(node => node.http?.url ? hostOf(node.http.url) : ''),
        ...nodes.flatMap(node => (node.rss?.feeds || []).map(hostOf)),
        ...(graph.permissions?.networkHosts || [])
    ];
    return {
        commands: [...new Set(commands.filter(Boolean))],
        hosts: sorted(hosts),
        connectors: Object.entries(templateConnectors(template)).sort(([a], [b]) => a.localeCompare(b)).map(([id, server]) => ({ id, command: mcpCommandLine(server) })),
        secrets: graphSecrets(graph, template),
        files: templateFiles(template),
        schedule: (graph.triggers || []).map(scheduleText)
    };
}

/**
 * A template as `GET /api/templates` and `flow templates --json` list it: the fields the Flows home reads (`id`,
 * `name`, `description`, `inputKind`, `scheduled`, `tags`, `graph`), then `icon`, `origin`, `needs` and `inspected`.
 */
export function templateListing(template: FlowTemplate) {
    const graph = templateGraph(template);
    const { manifest } = template;
    return {
        id: template.id,
        ...graphSummary(graph),
        name: manifest.name,
        description: manifest.description,
        tags: manifest.tags,
        graph,
        icon: manifest.icon,
        origin: template.shipped ? 'shipped' as const : manifest.origin.kind,
        ...(manifest.origin.source ? { source: manifest.origin.source } : {}),
        createdAt: manifest.createdAt,
        needs: templateNeeds(template),
        inspected: !needsInspection(template)
    };
}

export type FlowTemplateListing = ReturnType<typeof templateListing>;
