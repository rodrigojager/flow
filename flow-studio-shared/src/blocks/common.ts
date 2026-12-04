import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import { registerMessages, t } from '../i18n';
import type {
    FlowStudioBlockHandler,
    FlowStudioBlockIssueWriter,
    FlowStudioNode
} from '../types';

registerMessages('blocks', {
    en: {
        paletteGroup: 'Connectors and dialogs',
        serviceMissing: 'The {type} block needs the host service "{service}", which this run does not provide.',
        configMissing: 'The {type} node "{nodeId}" needs its "{configKey}" settings.',
        configInvalid: 'The {type} node "{nodeId}" has invalid settings at {path}: {detail}.'
    },
    'pt-BR': {
        paletteGroup: 'Conectores e diálogos',
        serviceMissing: 'O bloco {type} precisa do serviço "{service}" do host, que esta execução não fornece.',
        configMissing: 'O nó {type} "{nodeId}" precisa das configurações "{configKey}".',
        configInvalid: 'O nó {type} "{nodeId}" tem configurações inválidas em {path}: {detail}.'
    }
});

const ajv = new Ajv2020({ allErrors: true, strict: false });
const compiled = new WeakMap<Record<string, unknown>, ValidateFunction>();

/**
 * Checks that the node carries its config and that the config matches `configSchema`.
 * Every handler calls it before its own semantic checks.
 */
export function validateBlockConfig(handler: Pick<FlowStudioBlockHandler, 'type' | 'configKey' | 'configSchema'>, node: FlowStudioNode, issue: FlowStudioBlockIssueWriter): void {
    const config = (node as unknown as Record<string, unknown>)[handler.configKey];
    if (config === undefined) {
        issue('error', `${handler.type}.config`, t('blocks.configMissing', { type: handler.type, nodeId: node.id, configKey: handler.configKey }), handler.configKey);
        return;
    }
    let validate = compiled.get(handler.configSchema);
    if (!validate) {
        validate = ajv.compile(handler.configSchema);
        compiled.set(handler.configSchema, validate);
    }
    if (validate(config)) return;
    for (const error of validate.errors || []) {
        const path = `${handler.configKey}${error.instancePath || ''}`;
        issue('error', `${handler.type}.config`, t('blocks.configInvalid', { type: handler.type, nodeId: node.id, path, detail: error.message || 'invalid' }), path);
    }
}

/** The listed keys of `source` that hold a value: what a tool form takes from the model's input. */
export function pickDefined(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    return Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}

/** Network host rule shared by the engine's network tools and the HTTP and RSS blocks: '*', an exact host, or '*.domain'. */
export function hostMatchesPattern(host: string, pattern: string): boolean {
    const normalizedHost = host.toLocaleLowerCase();
    const normalizedPattern = pattern.toLocaleLowerCase();
    return normalizedPattern === '*'
        || normalizedPattern === normalizedHost
        || (normalizedPattern.startsWith('*.') && normalizedHost.endsWith(normalizedPattern.slice(1)));
}
