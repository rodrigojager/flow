import { createHash } from 'node:crypto';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_RESULT_PATH } from '../types';
import type {
    FlowStudioBlockHandler,
    FlowStudioBlockRuntime,
    FlowStudioBlockToolForm,
    FlowStudioContext,
    FlowStudioEffectKind,
    FlowStudioGraph,
    FlowStudioHttpConfig,
    FlowStudioHttpRequest,
    FlowStudioHttpResponse,
    FlowStudioNode
} from '../types';
import { hostMatchesPattern, pickDefined, validateBlockConfig } from './common';
import { writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'http.summary': 'Calls an HTTP API or reads a web page',
        'http.urlInvalid': 'The {type} node "{nodeId}" has an invalid address "{url}": use an http or https URL.',
        'http.hostDynamic': 'The {type} node "{nodeId}" builds the host of "{url}" from placeholders; write the host literally so it can be checked against permissions.networkHosts.',
        'http.hostNotAllowed': 'The {type} node "{nodeId}" calls host "{host}", which is not listed in permissions.networkHosts.',
        'http.authHeaderRequired': 'The HTTP node "{nodeId}" uses auth scheme "header" and needs "auth.header" (the header name).',
        'http.fileNameOnlyForFile': 'The HTTP node "{nodeId}" sets "fileName", which is used only when responseAs is "file".',
        'http.jsonPathNeedsJson': 'The HTTP node "{nodeId}" uses extract.jsonPath, which needs responseAs "json".',
        'http.cssNeedsText': 'The HTTP node "{nodeId}" uses extract.css, which needs responseAs "text".',
        'http.attrNeedsCss': 'The HTTP node "{nodeId}" sets extract.attr without extract.css.',
        'http.bodyWithoutMethod': 'The HTTP node "{nodeId}" sends a body with {method}, which servers usually ignore.',
        'http.failed': 'The HTTP node "{nodeId}" received status {status} from {host}.'
    },
    'pt-BR': {
        'http.summary': 'Chama uma API HTTP ou lê uma página da web',
        'http.urlInvalid': 'O nó {type} "{nodeId}" tem um endereço inválido "{url}": use uma URL http ou https.',
        'http.hostDynamic': 'O nó {type} "{nodeId}" monta o host de "{url}" com placeholders; escreva o host literalmente para que ele seja conferido com permissions.networkHosts.',
        'http.hostNotAllowed': 'O nó {type} "{nodeId}" chama o host "{host}", que não está listado em permissions.networkHosts.',
        'http.authHeaderRequired': 'O nó HTTP "{nodeId}" usa o esquema de autenticação "header" e precisa de "auth.header" (o nome do cabeçalho).',
        'http.fileNameOnlyForFile': 'O nó HTTP "{nodeId}" define "fileName", que só é usado quando responseAs é "file".',
        'http.jsonPathNeedsJson': 'O nó HTTP "{nodeId}" usa extract.jsonPath, que precisa de responseAs "json".',
        'http.cssNeedsText': 'O nó HTTP "{nodeId}" usa extract.css, que precisa de responseAs "text".',
        'http.attrNeedsCss': 'O nó HTTP "{nodeId}" define extract.attr sem extract.css.',
        'http.bodyWithoutMethod': 'O nó HTTP "{nodeId}" envia um body com {method}, que os servidores costumam ignorar.',
        'http.failed': 'O nó HTTP "{nodeId}" recebeu o status {status} de {host}.'
    }
});

export const HTTP_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['method', 'url', 'responseAs', 'outputPath'],
    properties: {
        method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        url: { type: 'string', minLength: 1 },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        auth: {
            type: 'object', additionalProperties: false, required: ['vaultKey', 'scheme'],
            properties: { vaultKey: { type: 'string', minLength: 1 }, scheme: { enum: ['bearer', 'header', 'basic'] }, header: { type: 'string', minLength: 1 } }
        },
        body: { anyOf: [{ type: 'string' }, { type: 'object' }] },
        responseAs: { enum: ['json', 'text', 'file'] },
        extract: {
            type: 'object', additionalProperties: false,
            properties: { jsonPath: { type: 'string' }, css: { type: 'string' }, attr: { type: 'string' } }
        },
        fileName: { type: 'string', minLength: 1 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

const PLACEHOLDER = /\{\{[^}]*\}\}/g;

/**
 * Same rule as the engine's network tools: at least one of the graph and node `networkHosts` lists is set,
 * and the host (with or without port) matches every list that is set.
 */
export function networkHostAllowedFor(url: URL, graph: FlowStudioGraph, node: FlowStudioNode): boolean {
    const layers = [graph.permissions?.networkHosts, node.permissions?.networkHosts].filter((list): list is string[] => Boolean(list?.length));
    if (!layers.length) return false;
    return layers.every(patterns => patterns.some(pattern => hostMatchesPattern(url.host, pattern) || hostMatchesPattern(url.hostname, pattern)));
}

function parseHttpUrl(text: string): URL | undefined {
    try {
        const url = new URL(text);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
    } catch {
        return undefined;
    }
}

type IssueWriter = Parameters<FlowStudioBlockHandler['validate']>[1];

/**
 * Static check of an address that may hold placeholders: the scheme and host must be literal and allowed.
 * Placeholders after the host are replaced by a neutral value only to parse the URL.
 */
export function validateNetworkUrl(type: string, node: FlowStudioNode, graph: FlowStudioGraph, url: string, path: string, issue: IssueWriter): void {
    const authority = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] || '';
    if (url.startsWith('{{') || authority.includes('{{')) {
        issue('error', `${type}.hostDynamic`, t('blocks.http.hostDynamic', { type, nodeId: node.id, url }), path);
        return;
    }
    const parsed = parseHttpUrl(url.replace(PLACEHOLDER, 'x'));
    if (!parsed) {
        issue('error', `${type}.url`, t('blocks.http.urlInvalid', { type, nodeId: node.id, url }), path);
        return;
    }
    if (!networkHostAllowedFor(parsed, graph, node)) {
        issue('error', `${type}.hostNotAllowed`, t('blocks.http.hostNotAllowed', { type, nodeId: node.id, host: parsed.host }), path);
    }
}

/** Run-time check of a resolved address; placeholders may have changed it, so it is checked again. */
export function assertNetworkUrl(type: string, node: FlowStudioNode, runtime: FlowStudioBlockRuntime, url: string): URL {
    const parsed = parseHttpUrl(url);
    if (!parsed) throw new Error(runtime.t('blocks.http.urlInvalid', { type, nodeId: node.id, url }));
    if (!networkHostAllowedFor(parsed, runtime.graph, node)) throw new Error(runtime.t('blocks.http.hostNotAllowed', { type, nodeId: node.id, host: parsed.host }));
    return parsed;
}

export function shortDigest(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function resolveDeep(value: unknown, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): unknown {
    if (typeof value === 'string') return runtime.resolveTemplate(value, context);
    if (Array.isArray(value)) return value.map(item => resolveDeep(item, context, runtime));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, resolveDeep(item, context, runtime)]));
    }
    return value;
}

function buildRequest(config: FlowStudioHttpConfig, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): FlowStudioHttpRequest {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(config.headers || {})) headers[name] = runtime.resolveTemplate(value, context);
    let body: string | undefined;
    if (typeof config.body === 'string') body = runtime.resolveTemplate(config.body, context);
    else if (config.body !== undefined) {
        body = JSON.stringify(resolveDeep(config.body, context, runtime));
        if (!Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    }
    return {
        method: config.method,
        url: runtime.resolveTemplate(config.url, context),
        headers,
        ...(body !== undefined ? { body } : {}),
        // Only the vault key name travels; the service resolves the value.
        ...(config.auth ? { auth: { secret: config.auth.vaultKey, scheme: config.auth.scheme, ...(config.auth.header ? { header: config.auth.header } : {}) } } : {}),
        responseAs: config.responseAs,
        ...(config.fileName ? { fileName: config.fileName } : {}),
        ...(config.extract ? { extract: { ...config.extract } } : {}),
        runId: runtime.runId
    };
}

/** A GET only reads; any other method, or one not chosen yet (a tool listing), may change something on the server. */
function httpEffect(config: FlowStudioHttpConfig | undefined): FlowStudioEffectKind {
    return typeof config?.method === 'string' && config.method.toUpperCase() === 'GET' ? 'read' : 'network';
}

/** The HTTP block as an agent tool: the model chooses the request; the listing may fix any field (auth, extract). */
export const HTTP_TOOL_FORM: FlowStudioBlockToolForm = {
    name: 'http',
    description: 'Sends one HTTP request to an allowed host and returns the response body (JSON or page text). GET only reads; other methods may change data on the server.',
    inputSchema: {
        type: 'object', additionalProperties: false, required: ['method', 'url'],
        properties: {
            method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
            url: { type: 'string', description: 'Absolute http or https URL.' },
            headers: { type: 'object', additionalProperties: { type: 'string' } },
            body: { description: 'Request body: a text, or an object sent as JSON.', anyOf: [{ type: 'string' }, { type: 'object' }] },
            responseAs: { type: 'string', enum: ['json', 'text'], description: 'json (default) or text (the page text).' }
        }
    },
    toConfig(input, fixed) {
        const picked = pickDefined(input, ['method', 'url', 'headers', 'body', 'responseAs']);
        return { responseAs: 'json', ...picked, ...fixed, outputPath: FLOW_TOOL_RESULT_PATH };
    }
};

/** The fixed response of a simulated run, so flows can be tried without network access. */
export const HTTP_SIMULATED_JSON = { sample: true, items: [{ id: 1, title: 'Sample item' }, { id: 2, title: 'Another sample item' }] };
export const HTTP_SIMULATED_TEXT = 'Sample page text.';

function simulate(config: FlowStudioHttpConfig): FlowStudioHttpResponse {
    if (config.responseAs === 'json') {
        return { status: 200, headers: { 'content-type': 'application/json' }, json: HTTP_SIMULATED_JSON, ...(config.extract?.jsonPath ? { extracted: [] } : {}) };
    }
    if (config.responseAs === 'text') return { status: 200, headers: { 'content-type': 'text/plain' }, text: HTTP_SIMULATED_TEXT, ...(config.extract?.css ? { extracted: [] } : {}) };
    return { status: 200, headers: {}, text: HTTP_SIMULATED_TEXT };
}

/** What the node writes to `outputPath`: the extracted value, else the body, else a reference to the file. */
function outputOf(node: FlowStudioNode, config: FlowStudioHttpConfig, response: FlowStudioHttpResponse, runtime: FlowStudioBlockRuntime): unknown {
    if (response.file) {
        const name = config.fileName || response.file.path.split(/[\\/]/).pop() || `${node.id}.bin`;
        const artifact = runtime.addArtifact({
            kind: 'file', name, payload: { path: response.file.path, status: response.status },
            uri: response.file.path, digest: response.file.digest, ...(response.file.mimeType ? { mimeType: response.file.mimeType } : {})
        });
        return { status: response.status, file: response.file.path, digest: response.file.digest, mimeType: response.file.mimeType, artifactId: artifact.id };
    }
    if (response.extracted !== undefined) return response.extracted;
    return config.responseAs === 'json' ? response.json : response.text;
}

/**
 * HTTP block (E3): one request to an allowed host through `FlowStudioHttpService`.
 * Placeholders resolve in the URL, header values and body; the auth vault key name is passed, never its value.
 * A 4xx or 5xx response fails inside the effect, so the node's `onError.retry` repeats a GET (a read effect); other
 * methods are network effects and are never repeated. Bodies above FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES come back as a file, kept as an artifact.
 * Simulation without a service returns HTTP_SIMULATED_JSON or HTTP_SIMULATED_TEXT.
 */
export const httpBlock: FlowStudioBlockHandler = {
    type: 'http',
    configKey: 'http',
    configSchema: HTTP_CONFIG_SCHEMA,
    effect: 'network',
    effectOf: node => httpEffect(node.http),
    tool: HTTP_TOOL_FORM,
    authoring: {
        summary: 'HTTP: calls an API or reads a page on an allowed host (permissions.networkHosts, plus allow "tool:network"); placeholders in url, headers and body; auth.vaultKey names a Flow secret; responseAs json, text (page text) or file; extract.jsonPath (json) or extract.css with optional attr (text) returns a list; writes the result to outputPath.',
        example: { method: 'GET', url: 'https://api.example.com/items?q={{query}}', responseAs: 'json', extract: { jsonPath: '$.items[*].title' }, outputPath: 'http.items' }
    },
    validate(node, issue, graph) {
        validateBlockConfig(httpBlock, node, issue);
        const config = node.http;
        if (!config || typeof config.url !== 'string') return;
        validateNetworkUrl('http', node, graph, config.url, 'http.url', issue);
        if (config.auth?.scheme === 'header' && !config.auth.header) issue('error', 'http.authHeader', t('blocks.http.authHeaderRequired', { nodeId: node.id }), 'http.auth.header');
        if (config.fileName && config.responseAs !== 'file') issue('warning', 'http.fileName', t('blocks.http.fileNameOnlyForFile', { nodeId: node.id }), 'http.fileName');
        if (config.extract?.jsonPath && config.responseAs !== 'json') issue('error', 'http.extract', t('blocks.http.jsonPathNeedsJson', { nodeId: node.id }), 'http.extract.jsonPath');
        if (config.extract?.css && config.responseAs !== 'text') issue('error', 'http.extract', t('blocks.http.cssNeedsText', { nodeId: node.id }), 'http.extract.css');
        if (config.extract?.attr && !config.extract.css) issue('error', 'http.extract', t('blocks.http.attrNeedsCss', { nodeId: node.id }), 'http.extract.attr');
        if (config.body !== undefined && (config.method === 'GET' || config.method === 'DELETE')) {
            issue('warning', 'http.body', t('blocks.http.bodyWithoutMethod', { nodeId: node.id, method: config.method }), 'http.body');
        }
    },
    async execute(node, context, runtime) {
        const config = node.http as FlowStudioHttpConfig;
        const service = runtime.services.http;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'http', service: 'http' }));
        const request = buildRequest(config, context, runtime);
        const url = assertNetworkUrl('http', node, runtime, request.url);
        await runtime.authorize('tool:network');
        const { runId: _runId, ...identity } = request;
        const response = await runtime.withEffect(
            httpEffect(config),
            `http:${runtime.runId}:${node.id}:${shortDigest(identity)}`,
            async () => {
                const received = service ? await service.request(request, runtime.signal) : simulate(config);
                if (received.status >= 400) throw new Error(runtime.t('blocks.http.failed', { nodeId: node.id, status: received.status, host: url.host }));
                return received;
            }
        );
        return { context: writeStatePath(context, config.outputPath, outputOf(node, config, response, runtime)) };
    }
};
