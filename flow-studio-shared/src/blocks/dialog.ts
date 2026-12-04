import { registerMessages, t } from '../i18n';
import { dialogSurfaceProblems } from '../dialog/index';
import type {
    FlowStudioBlockHandler,
    FlowStudioBlockRuntime,
    FlowStudioContext,
    FlowStudioDialogConfig,
    FlowStudioDialogRequest,
    FlowStudioDialogShowKind,
    FlowStudioInteractionEnvelope
} from '../types';
import { validateBlockConfig } from './common';
import { readStatePath, writeStatePath } from './store';
import { isRecord } from '../guards';

registerMessages('blocks', {
    en: {
        'dialog.summary': 'Asks a person through a form or a review',
        'dialog.actionDuplicate': 'The Dialog node "{nodeId}" has more than one action with id "{actionId}".',
        'dialog.actionNext': 'The Dialog node "{nodeId}" action "{actionId}" goes to "{next}", which does not exist.',
        'dialog.onTimeoutUnknown': 'The Dialog node "{nodeId}" applies "{action}" on timeout, which is not one of its actions.',
        'dialog.onTimeoutMissing': 'The Dialog node "{nodeId}" has a timeout but no "onTimeout" action: the run fails when it expires.',
        'dialog.surface': 'The Dialog node "{nodeId}" surface: {component}: {problem}.',
        'dialog.openFailed': 'Dialog "{label}" could not be announced on every channel: {detail}'
    },
    'pt-BR': {
        'dialog.summary': 'Pergunta a uma pessoa por um formulário ou uma revisão',
        'dialog.actionDuplicate': 'O nó Dialog "{nodeId}" tem mais de uma ação com o id "{actionId}".',
        'dialog.actionNext': 'A ação "{actionId}" do nó Dialog "{nodeId}" vai para "{next}", que não existe.',
        'dialog.onTimeoutUnknown': 'O nó Dialog "{nodeId}" aplica "{action}" ao expirar, que não é uma de suas ações.',
        'dialog.onTimeoutMissing': 'O nó Dialog "{nodeId}" tem prazo, mas não tem ação "onTimeout": a execução falha quando ele expira.',
        'dialog.surface': 'Superfície do nó Dialog "{nodeId}": {component}: {problem}.',
        'dialog.openFailed': 'O diálogo "{label}" não pôde ser anunciado em todos os canais: {detail}'
    }
});

export const DIALOG_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['title', 'surface', 'actions', 'channels', 'outputPath'],
    properties: {
        title: { type: 'string', minLength: 1 },
        message: { type: 'string' },
        show: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false, required: ['kind', 'from'],
                properties: {
                    kind: { enum: ['text', 'markdown', 'image', 'video', 'audio', 'table', 'chart', 'diff', 'pdf', 'html'] },
                    from: { type: 'string', minLength: 1 },
                    title: { type: 'string' }
                }
            }
        },
        surface: {
            type: 'object', additionalProperties: false, required: ['components'],
            properties: {
                components: { type: 'array', items: { type: 'object' } },
                dataModel: { type: 'object' }
            }
        },
        actions: {
            type: 'array', minItems: 1,
            items: {
                type: 'object', additionalProperties: false, required: ['id', 'label'],
                properties: {
                    id: { type: 'string', minLength: 1 }, label: { type: 'string', minLength: 1 },
                    style: { enum: ['primary', 'danger', 'default'] }, next: { type: 'string', minLength: 1 },
                    decision: { enum: ['continue', 'fail'] }, skipValidation: { type: 'boolean' }
                }
            }
        },
        channels: { type: 'array', minItems: 1, items: { enum: ['app', 'studio', 'telegram', 'cli'] }, uniqueItems: true },
        timeoutMs: { type: 'integer', minimum: 1 },
        onTimeout: { type: 'string', minLength: 1 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** A resolved viewer: text kinds carry `text`, table and chart carry `data`, media carry the file `path` and its `url`. */
export interface FlowDialogViewer {
    kind: FlowStudioDialogShowKind;
    title?: string;
    text?: string;
    data?: unknown;
    path?: string;
    url?: string;
}

const TEXT_VIEWERS = new Set<FlowStudioDialogShowKind>(['text', 'markdown', 'diff']);
const DATA_VIEWERS = new Set<FlowStudioDialogShowKind>(['table', 'chart']);
const RESOLVED_KEYS = new Set(['label', 'text', 'placeholder', 'description']);


/** URL of a dialog viewer file on the local server (served with range requests). */
export function dialogFileUrl(runId: string, index: number): string {
    return `/api/runs/${encodeURIComponent(runId)}/dialog/files/${index}`;
}

function filePathOf(value: unknown): string | undefined {
    if (typeof value === 'string') return value.trim() || undefined;
    if (Array.isArray(value)) return value.map(filePathOf).find(Boolean);
    if (isRecord(value)) {
        for (const key of ['path', 'file', 'uri']) if (typeof value[key] === 'string' && (value[key] as string).trim()) return (value[key] as string).trim();
        if (Array.isArray(value.files)) return filePathOf(value.files);
    }
    return undefined;
}

/** Each `from` is a state path, or a text with `{{placeholders}}`. */
export function resolveDialogViewers(config: FlowStudioDialogConfig, context: FlowStudioContext, runtime: Pick<FlowStudioBlockRuntime, 'resolveTemplate' | 'runId'>): FlowDialogViewer[] {
    return (config.show || []).map((item, index) => {
        const value = item.from.includes('{{') ? runtime.resolveTemplate(item.from, context) : readStatePath(context, item.from);
        const viewer: FlowDialogViewer = { kind: item.kind, ...(item.title ? { title: runtime.resolveTemplate(item.title, context) } : {}) };
        if (TEXT_VIEWERS.has(item.kind)) viewer.text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2);
        else if (DATA_VIEWERS.has(item.kind)) viewer.data = value ?? null;
        else {
            const file = filePathOf(value);
            if (file) Object.assign(viewer, { path: file, url: /^https?:\/\//i.test(file) ? file : dialogFileUrl(runtime.runId, index) });
        }
        return viewer;
    });
}

function resolveStrings(value: unknown, resolve: (text: string) => string, key?: string): unknown {
    if (typeof value === 'string') return key && RESOLVED_KEYS.has(key) ? resolve(value) : value;
    if (Array.isArray(value)) return value.map(item => resolveStrings(item, resolve, key === 'options' ? undefined : key));
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, resolveStrings(item, resolve, name)]));
    return value;
}

/** The dialog with its placeholders filled from state: title, message, action labels and component texts. */
export function resolveDialogConfig(config: FlowStudioDialogConfig, context: FlowStudioContext, runtime: Pick<FlowStudioBlockRuntime, 'resolveTemplate'>): FlowStudioDialogConfig {
    const resolve = (text: string): string => runtime.resolveTemplate(text, context);
    return {
        ...JSON.parse(JSON.stringify(config)) as FlowStudioDialogConfig,
        title: resolve(config.title),
        ...(config.message !== undefined ? { message: resolve(config.message) } : {}),
        actions: config.actions.map(action => ({ ...action, label: resolve(action.label) })),
        surface: {
            ...config.surface,
            components: (config.surface.components || []).map(component => resolveStrings(component, resolve) as Record<string, unknown>),
            ...(config.surface.dataModel ? { dataModel: JSON.parse(JSON.stringify(config.surface.dataModel)) as Record<string, unknown> } : {})
        }
    };
}

/** `by` of the answer a simulation without a dialog service gives. */
export const DIALOG_SIMULATION_BY = 'simulation';

/**
 * Simulation without a dialog service answers at once and deterministically: the first primary action (else the
 * first action that does not fail the run) with the surface's data model, recorded like a real answer.
 */
function simulatedAnswer(nodeId: string, config: FlowStudioDialogConfig, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): { context: FlowStudioContext; nextNodeId?: string } {
    const action = config.actions.find(item => item.style === 'primary') || config.actions.find(item => item.decision !== 'fail') || config.actions[0];
    const answer = { action: action.id, data: JSON.parse(JSON.stringify(config.surface.dataModel || {})) as Record<string, unknown>, by: DIALOG_SIMULATION_BY, at: new Date().toISOString(), channel: 'studio' as const };
    runtime.addArtifact({ kind: 'evidence', name: runtime.t('dialog.evidence.name'), payload: answer, mimeType: 'application/json' });
    runtime.emit('dialog.answered', runtime.t('dialog.event.answered', { title: runtime.resolveTemplate(config.title, context), action: action.label, by: answer.by, channel: answer.channel }), { ...answer, nodeId });
    if (action.decision === 'fail') throw new Error(runtime.t('dialog.error.failAction', { nodeId, action: action.id }));
    return { context: writeStatePath(context, config.outputPath, answer), ...(action.next ? { nextNodeId: action.next } : {}) };
}

/**
 * Dialog block (E9). It resolves the dialog (placeholders and viewers), announces it through
 * `FlowStudioDialogService.opened` and pauses the run with a `dialog` interaction. The engine validates the
 * answer when the run resumes, records it at `outputPath` and as evidence, and routes by the chosen action.
 * Without a dialog service a real run fails with `blocks.serviceMissing`; a simulation answers at once
 * (`simulatedAnswer`). The CLI always provides the service, so its simulations wait for a real answer.
 */
export const dialogBlock: FlowStudioBlockHandler = {
    type: 'dialog',
    configKey: 'dialog',
    configSchema: DIALOG_CONFIG_SCHEMA,
    effect: 'none',
    authoring: {
        summary: 'Dialog: pauses the run and asks a person through an A2UI form on the jgenui base catalog (one "root" component reaching every other; inputs bound only with {"@path": "/field"} to a key declared in surface.dataModel, functions only as {"@call": "name", "args": {...}}; checks in "@checks"; every ChoicePicker declares "variant": "mutuallyExclusive" for one option or "multipleSelection" for several; a ChoicePicker also accepts a value typed by the person unless it sets "acceptTypedValue": false); actions route with "next" or fail with decision "fail"; the answer { action, data, by, at, channel, typed? } goes to outputPath, "typed" mapping a field key to its typed values; channels app, studio, telegram, cli; timeoutMs with onTimeout naming an action.',
        example: {
            title: 'Approve the bulletin?',
            surface: {
                components: [
                    { id: 'root', component: 'Column', children: ['channel', 'comment'] },
                    {
                        id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
                        options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }]
                    },
                    { id: 'comment', component: 'TextField', label: 'Comment', value: { '@path': '/comment' } }
                ],
                dataModel: { channel: [], comment: '' }
            },
            actions: [{ id: 'approve', label: 'Approve', style: 'primary', decision: 'continue' }, { id: 'discard', label: 'Discard', style: 'danger', decision: 'fail' }],
            channels: ['app', 'studio'],
            outputPath: 'review.answer'
        }
    },
    validate(node, issue, graph) {
        validateBlockConfig(dialogBlock, node, issue);
        const config = node.dialog;
        if (!isRecord(config)) return;
        const actions = Array.isArray(config.actions) ? config.actions.filter(isRecord) : [];
        const ids = new Set<string>();
        const nodeIds = new Set((graph.nodes || []).map(item => item.id));
        actions.forEach((action, index) => {
            if (ids.has(action.id)) issue('error', 'dialog.action', t('blocks.dialog.actionDuplicate', { nodeId: node.id, actionId: action.id }), `dialog.actions.${index}.id`);
            ids.add(action.id);
            if (action.next && !nodeIds.has(action.next)) issue('error', 'dialog.action', t('blocks.dialog.actionNext', { nodeId: node.id, actionId: action.id, next: action.next }), `dialog.actions.${index}.next`);
        });
        if (config.onTimeout && !ids.has(config.onTimeout)) issue('error', 'dialog.onTimeout', t('blocks.dialog.onTimeoutUnknown', { nodeId: node.id, action: config.onTimeout }), 'dialog.onTimeout');
        if (config.timeoutMs && !config.onTimeout) issue('warning', 'dialog.onTimeout', t('blocks.dialog.onTimeoutMissing', { nodeId: node.id }), 'dialog.onTimeout');
        if (isRecord(config.surface) && Array.isArray(config.surface.components)) {
            for (const problem of dialogSurfaceProblems(config as Pick<FlowStudioDialogConfig, 'surface'>)) {
                issue('error', 'dialog.surface', t('blocks.dialog.surface', { nodeId: node.id, component: problem.path, problem: problem.message }), `dialog.${problem.path}`);
            }
        }
    },
    async execute(node, context, runtime) {
        const config = node.dialog as FlowStudioDialogConfig;
        if (!runtime.services.dialog) {
            if (!runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'dialog', service: 'dialog' }));
            return simulatedAnswer(node.id, config, context, runtime);
        }
        const dialog = resolveDialogConfig(config, context, runtime);
        const show = resolveDialogViewers(config, context, runtime);
        const openedAt = new Date().toISOString();
        const dueAt = config.timeoutMs ? new Date(Date.now() + config.timeoutMs).toISOString() : undefined;
        const request: FlowStudioDialogRequest = {
            runId: runtime.runId, nodeId: node.id, graphId: runtime.graph.id, dialog,
            resolved: { title: dialog.title, ...(dialog.message !== undefined ? { message: dialog.message } : {}), show }
        };
        try {
            await runtime.services.dialog?.opened(request);
        } catch (error) {
            runtime.emit('node.output', runtime.t('blocks.dialog.openFailed', { label: node.label, detail: error instanceof Error ? error.message : String(error) }), { channels: config.channels });
        }
        const detail = { dialog, show, openedAt, ...(dueAt ? { dueAt } : {}) };
        runtime.emit('dialog.opened', runtime.t('dialog.event.opened', { title: dialog.title }), { ...detail, channels: config.channels });
        const interaction: FlowStudioInteractionEnvelope = {
            type: 'dialog', graphId: runtime.graph.id, nodeId: node.id, label: dialog.title,
            ...(dueAt ? { dueAt, timeoutMs: config.timeoutMs } : {})
        };
        return runtime.pause(interaction, detail);
    }
};
