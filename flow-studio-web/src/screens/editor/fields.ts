/**
 * What each inspector shows, as data: one list of fields per node type (Configure tab) and the shared Run tab.
 * A field names a GraphSpec path (`http.url`); its label is `editor.fields.<path with "_" for ".">` (inside an
 * object list, `editor.fields.<item>_<path>`). Enum options are GraphSpec values and are shown as they are written.
 */
import type { FlowStudioNodeType } from 'flow-studio-shared';

export type FieldSpec =
    | { kind: 'text' | 'textarea' | 'code' | 'number' | 'toggle' | 'list' | 'map' | 'json'; path: string; label?: string; required?: boolean }
    | { kind: 'select' | 'segmented'; path: string; label?: string; options: readonly string[]; optional?: boolean }
    | { kind: 'chips'; path: string; label?: string; options: readonly string[] }
    /** A node id of this graph (`nodes`: several). */
    | { kind: 'node' | 'nodes'; path: string; label?: string }
    /** A model profile id known to the Studio. */
    | { kind: 'profile'; path: string; label?: string }
    /** A list of objects edited as cards. */
    | { kind: 'objects'; path: string; label?: string; item: string; fields: FieldSpec[]; create(index: number): Record<string, unknown> }
    /** The no-code rule builder: `router` writes `rules` and `condition`, `where` writes a Data filter. */
    | { kind: 'rules'; path: string; label?: string; mode: 'router' | 'where' }
    /** The `ChoicePicker` components of a dialog surface, each with its "Accept a typed value" switch. */
    | { kind: 'choiceInputs'; path: string; label?: string }
    /** The tools an agent step may call natively, one checkbox each (MCP servers on demand). */
    | { kind: 'agentTools'; path: string; label?: string }
    | { kind: 'section'; label: string };

const EFFECTS = ['none', 'read', 'write', 'command', 'network', 'message', 'deploy', 'custom'] as const;
const SCOPES = ['ide', 'workspace', 'project', 'workflow', 'run', 'agent'] as const;
const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'] as const;
const TIERS = ['default', 'fast', 'flex'] as const;

const MODEL: FieldSpec[] = [
    { kind: 'section', label: 'model' },
    { kind: 'profile', path: 'provider.profileId' },
    { kind: 'text', path: 'provider.providerId' },
    { kind: 'text', path: 'provider.modelId' },
    { kind: 'segmented', path: 'provider.reasoningEffort', options: EFFORTS, optional: true },
    { kind: 'segmented', path: 'provider.serviceTier', options: TIERS, optional: true }
];

const RAG: FieldSpec[] = [
    { kind: 'section', label: 'rag' },
    { kind: 'textarea', path: 'rag.markdown' },
    { kind: 'text', path: 'rag.filePath' },
    { kind: 'number', path: 'rag.maxBytes' }
];

const TOOLS: FieldSpec = {
    kind: 'objects',
    path: 'tools',
    item: 'tool',
    fields: [
        { kind: 'text', path: 'id', required: true },
        { kind: 'text', path: 'name', required: true },
        { kind: 'text', path: 'command', required: true },
        { kind: 'list', path: 'args' },
        { kind: 'select', path: 'effect', options: EFFECTS, optional: true },
        { kind: 'text', path: 'idempotencyKey' },
        { kind: 'number', path: 'timeoutMs' },
        { kind: 'list', path: 'requiredPermissions' }
    ],
    create: index => ({ id: `tool-${index + 1}`, name: '', command: '', args: [], effect: 'read', requiredPermissions: ['tool:read'] })
};

export const NODE_FIELDS: Record<FlowStudioNodeType, FieldSpec[]> = {
    input: [{ kind: 'json', path: 'input.schema' }],
    end: [],
    agent: [
        { kind: 'textarea', path: 'prompt' }, ...MODEL, ...RAG, { kind: 'section', label: 'tools' }, TOOLS, { kind: 'segmented', path: 'toolExecMode', options: ['first', 'all'], optional: true },
        { kind: 'agentTools', path: 'agentTools' }, { kind: 'number', path: 'maxToolCalls' }
    ],
    report: [{ kind: 'textarea', path: 'prompt' }, ...MODEL, ...RAG],
    action: [TOOLS, { kind: 'segmented', path: 'toolExecMode', options: ['first', 'all'], optional: true }],
    command: [
        { kind: 'text', path: 'command.command', required: true },
        { kind: 'list', path: 'command.args' },
        { kind: 'text', path: 'command.cwd' },
        { kind: 'select', path: 'command.effect', options: EFFECTS, optional: true },
        { kind: 'text', path: 'command.idempotencyKey' },
        { kind: 'number', path: 'command.timeoutMs' },
        { kind: 'list', path: 'command.requiredPermissions' }
    ],
    context: [
        { kind: 'textarea', path: 'context.query' },
        { kind: 'chips', path: 'context.scopes', options: SCOPES },
        { kind: 'list', path: 'context.statePaths' },
        { kind: 'list', path: 'context.filePaths' },
        { kind: 'list', path: 'context.tags' },
        { kind: 'number', path: 'context.maxItems' },
        { kind: 'number', path: 'context.maxBytes' },
        { kind: 'text', path: 'context.outputPath' },
        { kind: 'text', path: 'context.scopeId' },
        { kind: 'toggle', path: 'context.required' }
    ],
    memory_write: [
        { kind: 'select', path: 'memoryWrite.scope', options: SCOPES },
        { kind: 'text', path: 'memoryWrite.candidatesFrom', required: true },
        { kind: 'list', path: 'memoryWrite.candidateIds' },
        { kind: 'select', path: 'memoryWrite.kind', options: ['fact', 'decision', 'preference', 'instruction', 'summary'], optional: true },
        { kind: 'segmented', path: 'memoryWrite.onEmpty', options: ['skip', 'fail'], optional: true },
        { kind: 'text', path: 'memoryWrite.storeId' },
        { kind: 'text', path: 'memoryWrite.scopeId' },
        { kind: 'text', path: 'memoryWrite.outputPath' },
        { kind: 'text', path: 'memoryWrite.idempotencyKey' }
    ],
    playbook: [
        { kind: 'text', path: 'playbook.playbookId', required: true },
        { kind: 'text', path: 'playbook.graphId' },
        { kind: 'text', path: 'playbook.graphRef' },
        { kind: 'map', path: 'playbook.input' },
        { kind: 'json', path: 'playbook.parameters' },
        { kind: 'map', path: 'playbook.output' },
        { kind: 'toggle', path: 'playbook.isolated' },
        { kind: 'text', path: 'playbook.idempotencyKey' }
    ],
    dynamic_parallel: [
        { kind: 'code', path: 'dynamicParallel.itemsFrom', required: true },
        { kind: 'text', path: 'dynamicParallel.itemVariable' },
        { kind: 'number', path: 'dynamicParallel.concurrency' },
        { kind: 'number', path: 'dynamicParallel.maxItems' },
        { kind: 'select', path: 'dynamicParallel.failurePolicy', options: ['fail_fast', 'best_effort', 'threshold'], optional: true },
        { kind: 'number', path: 'dynamicParallel.failureThreshold' },
        { kind: 'select', path: 'dynamicParallel.joinStrategy', options: ['collect', 'best_effort', 'require_all'], optional: true },
        { kind: 'text', path: 'dynamicParallel.outputPath' },
        { kind: 'json', path: 'dynamicParallel.worker' }
    ],
    tournament: [
        { kind: 'code', path: 'tournament.candidatesFrom', required: true },
        { kind: 'select', path: 'tournament.strategy', options: ['single_round', 'bracket', 'round_robin'], optional: true },
        { kind: 'list', path: 'tournament.criteria' },
        { kind: 'number', path: 'tournament.winnerCount' },
        { kind: 'number', path: 'tournament.maxComparisons' },
        { kind: 'select', path: 'tournament.tieBreaker', options: ['judge_again', 'score_total', 'first_candidate'], optional: true },
        { kind: 'number', path: 'tournament.maxTieRounds' },
        { kind: 'toggle', path: 'tournament.blind' },
        { kind: 'list', path: 'tournament.identityFields' },
        { kind: 'text', path: 'tournament.outputPath' },
        { kind: 'json', path: 'tournament.judge' }
    ],
    router: [{ kind: 'rules', path: 'rules', mode: 'router' }],
    transform: [{ kind: 'code', path: 'condition', label: 'expression' }],
    fork: [
        { kind: 'nodes', path: 'fork.branches' },
        { kind: 'node', path: 'fork.join' },
        { kind: 'number', path: 'fork.maxConcurrency' }
    ],
    join: [
        { kind: 'segmented', path: 'join.strategy', options: ['all', 'any', 'quorum', 'majority'] },
        { kind: 'number', path: 'join.quorum' },
        { kind: 'toggle', path: 'join.cancelRemaining' },
        { kind: 'code', path: 'join.reducer' }
    ],
    gate: [
        { kind: 'segmented', path: 'gate.kind', options: ['human', 'deterministic', 'ai', 'policy', 'composite'] },
        { kind: 'textarea', path: 'gate.prompt' },
        { kind: 'code', path: 'gate.expression' },
        {
            kind: 'objects', path: 'gate.rules', item: 'gateRule',
            fields: [
                { kind: 'text', path: 'id', required: true },
                { kind: 'code', path: 'expression', required: true },
                { kind: 'text', path: 'message' },
                { kind: 'select', path: 'severity', options: ['info', 'warning', 'blocker'], optional: true }
            ],
            create: index => ({ id: `rule-${index + 1}`, expression: 'true', severity: 'blocker' })
        },
        { kind: 'json', path: 'gate.children' },
        { kind: 'select', path: 'gate.combine', options: ['all', 'any', 'majority'], optional: true },
        { kind: 'section', label: 'reviewer' },
        { kind: 'profile', path: 'gate.reviewer.profileId' },
        { kind: 'text', path: 'gate.reviewer.providerId' },
        { kind: 'text', path: 'gate.reviewer.modelId' },
        { kind: 'section', label: 'gateDecision' },
        { kind: 'toggle', path: 'gate.requireEvidence' },
        { kind: 'number', path: 'gate.timeoutMs' },
        { kind: 'segmented', path: 'gate.onTimeout', options: ['continue', 'wait', 'fail'], optional: true },
        {
            kind: 'objects', path: 'gateDecisions', item: 'decision',
            fields: [
                { kind: 'text', path: 'id', required: true },
                { kind: 'text', path: 'label', required: true },
                { kind: 'segmented', path: 'decision', options: ['continue', 'wait', 'fail'] },
                { kind: 'node', path: 'toNodeId' },
                { kind: 'text', path: 'note' }
            ],
            create: index => ({ id: `decision-${index + 1}`, label: '', decision: 'continue' })
        }
    ],
    wait: [
        { kind: 'segmented', path: 'wait.kind', options: ['duration', 'until', 'event'] },
        { kind: 'number', path: 'wait.durationMs' },
        { kind: 'text', path: 'wait.until' },
        { kind: 'text', path: 'wait.eventName' },
        { kind: 'text', path: 'wait.correlationKey' },
        { kind: 'number', path: 'wait.timeoutMs' },
        { kind: 'segmented', path: 'wait.onTimeout', options: ['continue', 'fail'], optional: true }
    ],
    subgraph: [
        { kind: 'text', path: 'subgraph.graphId' },
        { kind: 'text', path: 'subgraph.graphRef' },
        { kind: 'map', path: 'subgraph.input' },
        { kind: 'map', path: 'subgraph.output' },
        { kind: 'toggle', path: 'subgraph.isolated' }
    ],
    loop: [
        { kind: 'node', path: 'loop.bodyStart' },
        { kind: 'code', path: 'loop.condition', required: true },
        { kind: 'number', path: 'loop.maxIterations' },
        { kind: 'code', path: 'loop.breakWhen' }
    ],
    http: [
        { kind: 'select', path: 'http.method', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        { kind: 'text', path: 'http.url', required: true },
        { kind: 'map', path: 'http.headers' },
        { kind: 'textarea', path: 'http.body' },
        { kind: 'section', label: 'auth' },
        { kind: 'text', path: 'http.auth.vaultKey' },
        { kind: 'select', path: 'http.auth.scheme', options: ['bearer', 'header', 'basic'], optional: true },
        { kind: 'text', path: 'http.auth.header' },
        { kind: 'section', label: 'response' },
        { kind: 'segmented', path: 'http.responseAs', options: ['json', 'text', 'file'] },
        { kind: 'text', path: 'http.extract.jsonPath' },
        { kind: 'text', path: 'http.extract.css' },
        { kind: 'text', path: 'http.extract.attr' },
        { kind: 'text', path: 'http.fileName' },
        { kind: 'text', path: 'http.outputPath', required: true }
    ],
    rss: [
        { kind: 'list', path: 'rss.feeds' },
        { kind: 'number', path: 'rss.maxItems' },
        { kind: 'toggle', path: 'rss.sinceLastRun' },
        { kind: 'toggle', path: 'rss.discover' },
        { kind: 'chips', path: 'rss.fields', options: ['title', 'link', 'published', 'summary', 'source', 'author'] },
        { kind: 'text', path: 'rss.outputPath', required: true }
    ],
    store: [
        { kind: 'text', path: 'store.collection', required: true },
        { kind: 'select', path: 'store.operation', options: ['insert', 'find', 'filterNew', 'update', 'remove'] },
        { kind: 'text', path: 'store.key' },
        { kind: 'text', path: 'store.from' },
        { kind: 'rules', path: 'store.where', mode: 'where' },
        { kind: 'number', path: 'store.retentionDays' },
        { kind: 'text', path: 'store.outputPath' }
    ],
    chart: [
        { kind: 'segmented', path: 'chart.kind', options: ['bar', 'line', 'pie', 'area', 'table'] },
        { kind: 'text', path: 'chart.data', required: true },
        { kind: 'text', path: 'chart.groupBy' },
        { kind: 'text', path: 'chart.value' },
        { kind: 'text', path: 'chart.series' },
        { kind: 'text', path: 'chart.title' },
        { kind: 'chips', path: 'chart.formats', options: ['png', 'svg', 'html'] },
        { kind: 'number', path: 'chart.width' },
        { kind: 'number', path: 'chart.height' },
        { kind: 'text', path: 'chart.outputPath', required: true }
    ],
    notify: [
        { kind: 'chips', path: 'notify.channels', options: ['windows', 'telegram', 'email'] },
        { kind: 'text', path: 'notify.title', required: true },
        { kind: 'textarea', path: 'notify.body' },
        { kind: 'list', path: 'notify.attach' },
        { kind: 'segmented', path: 'notify.when', options: ['always', 'changes', 'failure'] },
        { kind: 'text', path: 'notify.changesFrom' },
        { kind: 'list', path: 'notify.email.to' },
        {
            kind: 'objects', path: 'notify.actions', item: 'notifyAction',
            fields: [
                { kind: 'text', path: 'id', required: true },
                { kind: 'text', path: 'label', required: true },
                { kind: 'segmented', path: 'opens', options: ['panel', 'dialog', 'url'] },
                { kind: 'text', path: 'url' }
            ],
            create: index => ({ id: `action-${index + 1}`, label: '', opens: 'panel' })
        }
    ],
    dialog: [
        { kind: 'text', path: 'dialog.title', required: true },
        { kind: 'textarea', path: 'dialog.message' },
        {
            kind: 'objects', path: 'dialog.show', item: 'show',
            fields: [
                { kind: 'select', path: 'kind', options: ['text', 'markdown', 'image', 'video', 'audio', 'table', 'chart', 'diff', 'pdf', 'html'] },
                { kind: 'text', path: 'from', required: true },
                { kind: 'text', path: 'title' }
            ],
            create: () => ({ kind: 'markdown', from: '' })
        },
        { kind: 'json', path: 'dialog.surface' },
        { kind: 'choiceInputs', path: 'dialog.surface', label: 'dialog_choiceInputs' },
        {
            kind: 'objects', path: 'dialog.actions', item: 'dialogAction',
            fields: [
                { kind: 'text', path: 'id', required: true },
                { kind: 'text', path: 'label', required: true },
                { kind: 'segmented', path: 'style', options: ['primary', 'default', 'danger'], optional: true },
                { kind: 'segmented', path: 'decision', options: ['continue', 'fail'], optional: true },
                { kind: 'node', path: 'next' },
                { kind: 'toggle', path: 'skipValidation' }
            ],
            create: index => ({ id: `action-${index + 1}`, label: '' })
        },
        { kind: 'chips', path: 'dialog.channels', options: ['app', 'studio', 'telegram', 'cli'] },
        { kind: 'number', path: 'dialog.timeoutMs' },
        { kind: 'text', path: 'dialog.onTimeout' },
        { kind: 'text', path: 'dialog.outputPath', required: true }
    ],
    mcp: [
        { kind: 'text', path: 'mcp.server', required: true },
        { kind: 'text', path: 'mcp.tool', required: true },
        { kind: 'map', path: 'mcp.args' },
        { kind: 'segmented', path: 'mcp.permission', options: ['read', 'write', 'network'] },
        { kind: 'text', path: 'mcp.outputPath', required: true }
    ],
    panel: [
        { kind: 'text', path: 'panel.id' },
        { kind: 'text', path: 'panel.title', required: true },
        { kind: 'json', path: 'panel.surface' },
        { kind: 'map', path: 'panel.data' },
        { kind: 'chips', path: 'panel.channels', options: ['studio', 'app'] }
    ],
    documents: [
        { kind: 'segmented', path: 'documents.operation', options: ['read', 'convert'] },
        { kind: 'text', path: 'documents.path', required: true },
        { kind: 'segmented', path: 'documents.to', options: ['pdf', 'docx', 'csv', 'xlsx'], optional: true },
        { kind: 'text', path: 'documents.target' },
        { kind: 'text', path: 'documents.sheet' },
        { kind: 'text', path: 'documents.outputPath', required: true }
    ],
    extract: [
        { kind: 'json', path: 'extract.schema' },
        { kind: 'text', path: 'extract.from', required: true },
        { kind: 'number', path: 'extract.threshold' },
        { kind: 'textarea', path: 'extract.instructions' },
        { kind: 'toggle', path: 'extract.review' },
        { kind: 'chips', path: 'extract.channels', options: ['app', 'studio', 'telegram', 'cli'] },
        { kind: 'section', label: 'model' },
        { kind: 'profile', path: 'extract.provider.profileId' },
        { kind: 'text', path: 'extract.provider.providerId' },
        { kind: 'text', path: 'extract.provider.modelId' },
        { kind: 'text', path: 'extract.outputPath', required: true }
    ],
    generate_document: [
        { kind: 'segmented', path: 'generateDocument.format', options: ['pdf', 'docx', 'xlsx', 'pptx'] },
        { kind: 'textarea', path: 'generateDocument.template' },
        { kind: 'text', path: 'generateDocument.templatePath' },
        { kind: 'json', path: 'generateDocument.sheets' },
        { kind: 'text', path: 'generateDocument.target', required: true },
        { kind: 'text', path: 'generateDocument.outputPath', required: true }
    ],
    knowledge: [
        { kind: 'segmented', path: 'knowledge.operation', options: ['index', 'ask'] },
        { kind: 'text', path: 'knowledge.index', required: true },
        { kind: 'text', path: 'knowledge.folder' },
        { kind: 'list', path: 'knowledge.patterns' },
        { kind: 'textarea', path: 'knowledge.question' },
        { kind: 'number', path: 'knowledge.limit' },
        { kind: 'text', path: 'knowledge.embeddings.providerId' },
        { kind: 'text', path: 'knowledge.embeddings.modelId' },
        { kind: 'text', path: 'knowledge.outputPath', required: true }
    ],
    database: [
        { kind: 'segmented', path: 'database.engine', options: ['sqlite', 'postgres', 'sqlserver', 'mysql'] },
        { kind: 'section', label: 'connection' },
        { kind: 'text', path: 'database.connection.file' },
        { kind: 'text', path: 'database.connection.host' },
        { kind: 'number', path: 'database.connection.port' },
        { kind: 'text', path: 'database.connection.database' },
        { kind: 'text', path: 'database.connection.user' },
        { kind: 'text', path: 'database.connection.passwordSecret' },
        { kind: 'toggle', path: 'database.connection.ssl' },
        { kind: 'section', label: 'statement' },
        { kind: 'code', path: 'database.statement', required: true },
        { kind: 'map', path: 'database.params' },
        { kind: 'number', path: 'database.rowLimit' },
        { kind: 'toggle', path: 'database.changesData' },
        { kind: 'text', path: 'database.outputPath', required: true }
    ]
};

/** Fields every node has at the top of Configure. */
export const COMMON_TOP: FieldSpec[] = [
    { kind: 'text', path: 'label', required: true },
    { kind: 'textarea', path: 'description' }
];

/** Fields every node has at the bottom of Configure. */
export const COMMON_BOTTOM: FieldSpec[] = [
    { kind: 'section', label: 'outputs' },
    { kind: 'map', path: 'outputs' }
];

/** The Run tab: how the block runs. */
export const RUN_FIELDS: FieldSpec[] = [
    { kind: 'node', path: 'next' },
    { kind: 'number', path: 'timeoutMs' },
    { kind: 'section', label: 'permissions' },
    { kind: 'list', path: 'permissions.allow' },
    { kind: 'list', path: 'permissions.requireApproval' },
    { kind: 'list', path: 'permissions.fileRoots' },
    { kind: 'list', path: 'permissions.networkHosts' },
    { kind: 'section', label: 'budget' },
    { kind: 'number', path: 'budget.maxCostUsd' },
    { kind: 'number', path: 'budget.maxOutputTokens' },
    { kind: 'number', path: 'budget.maxSteps' },
    { kind: 'number', path: 'budget.maxDurationMs' }
];

/** The On error section of every node (Run tab): retries, then what happens, where to go, the default output. */
export const ON_ERROR_FIELDS: FieldSpec[] = [
    { kind: 'section', label: 'onError' },
    { kind: 'number', path: 'onError.retry.times' },
    { kind: 'number', path: 'onError.retry.delayMs' },
    { kind: 'segmented', path: 'onError.retry.backoff', options: ['fixed', 'exponential'], optional: true },
    { kind: 'segmented', path: 'onError.then', options: ['stop', 'continue', 'goto'], optional: true },
    { kind: 'node', path: 'onError.goto' },
    { kind: 'json', path: 'onError.output' }
];

/** Label key of a field inside `editor.fields`. */
export function fieldLabelKey(spec: Exclude<FieldSpec, { kind: 'section' }>, item?: string): string {
    const base = spec.label ?? spec.path.replace(/\./g, '_');
    return item ? `${item}_${base}` : base;
}

/** Every label key the specs use (the catalog test checks they exist). */
export function allFieldLabelKeys(): string[] {
    const keys = new Set<string>();
    const visit = (specs: FieldSpec[], item?: string) => {
        for (const spec of specs) {
            if (spec.kind === 'section') continue;
            keys.add(fieldLabelKey(spec, item));
            if (spec.kind === 'objects') visit(spec.fields, spec.item);
        }
    };
    for (const specs of [...Object.values(NODE_FIELDS), COMMON_TOP, COMMON_BOTTOM, RUN_FIELDS, ON_ERROR_FIELDS]) visit(specs);
    return [...keys].sort();
}

export function allSectionKeys(): string[] {
    const keys = new Set<string>();
    for (const specs of [...Object.values(NODE_FIELDS), COMMON_TOP, COMMON_BOTTOM, RUN_FIELDS, ON_ERROR_FIELDS]) for (const spec of specs) if (spec.kind === 'section') keys.add(spec.label);
    return [...keys].sort();
}
