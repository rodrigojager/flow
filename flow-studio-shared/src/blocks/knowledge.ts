import { fileRootsOf } from '../file-roots';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioKnowledgeAnswer, FlowStudioKnowledgeConfig, FlowStudioKnowledgeIndexResult } from '../types';
import { validateBlockConfig } from './common';
import { writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'knowledge.summary': 'Indexes a folder of documents or answers from it',
        'knowledge.folderRequired': 'The Knowledge node "{nodeId}" indexes a folder but has no "folder".',
        'knowledge.questionRequired': 'The Knowledge node "{nodeId}" asks an index but has no "question".',
        'knowledge.questionEmpty': 'The question of the Knowledge node "{nodeId}" is empty once its placeholders are filled.'
    },
    'pt-BR': {
        'knowledge.summary': 'Indexa uma pasta de documentos ou responde a partir dela',
        'knowledge.folderRequired': 'O nó Knowledge "{nodeId}" indexa uma pasta mas não tem "folder".',
        'knowledge.questionRequired': 'O nó Knowledge "{nodeId}" consulta um índice mas não tem "question".',
        'knowledge.questionEmpty': 'A pergunta do nó Knowledge "{nodeId}" fica vazia depois de preenchidos seus marcadores.'
    }
});

/** An index name: lowercase letters, digits and hyphens, the file name of its SQLite file. */
export const KNOWLEDGE_INDEX_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const KNOWLEDGE_DEFAULT_LIMIT = 5;
export const KNOWLEDGE_MAX_LIMIT = 50;

export const KNOWLEDGE_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['operation', 'index', 'outputPath'],
    properties: {
        operation: { enum: ['index', 'ask'] },
        index: { type: 'string', pattern: KNOWLEDGE_INDEX_NAME.source },
        folder: { type: 'string', minLength: 1 },
        patterns: { type: 'array', items: { type: 'string', minLength: 1 } },
        question: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1, maximum: KNOWLEDGE_MAX_LIMIT },
        embeddings: {
            type: 'object', additionalProperties: false, required: ['providerId', 'modelId'],
            properties: { providerId: { type: 'string', minLength: 1 }, modelId: { type: 'string', minLength: 1 } }
        },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** What a simulated Knowledge node writes: an empty index result, or one sample passage. */
function simulatedKnowledge(config: FlowStudioKnowledgeConfig): FlowStudioKnowledgeIndexResult | FlowStudioKnowledgeAnswer {
    if (config.operation === 'index') {
        return { index: config.index, folder: config.folder || '', files: 0, passages: 0, added: 0, changed: 0, removed: 0, embeddings: Boolean(config.embeddings) };
    }
    return {
        index: config.index, question: config.question || '', mode: 'words',
        passages: [{ file: 'sample.md', position: 0, text: 'Simulated passage.', score: 1 }],
        refreshed: { added: 0, changed: 0, removed: 0 }
    };
}

/**
 * Knowledge block (D4): operation `index` indexes the documents of a folder inside the file roots into one SQLite
 * file per index (words always, meaning when the provider has embeddings); operation `ask` refreshes the changed,
 * new and removed files of the index first, then returns the passages that answer a question with their file, page
 * or position and score. Both are `read` effects: indexing rewrites only Flow's own index file. Answering in prose
 * is the job of a following agent step. Simulation writes a sample of its output.
 */
export const knowledgeBlock: FlowStudioBlockHandler = {
    type: 'knowledge',
    configKey: 'knowledge',
    configSchema: KNOWLEDGE_CONFIG_SCHEMA,
    effect: 'read',
    tool: {
        name: 'knowledge',
        description: 'Searches a Knowledge index of documents (built by a Knowledge node or "flow knowledge index") for the passages that answer a question. Returns { index, question, mode, passages: [{ file, page?, position, text, score }], refreshed }, best first; files changed since the last search are re-indexed first. "limit" is the number of passages (default 5, at most 50). Answer from the passages and cite their file and page.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['index', 'question'],
            properties: {
                index: { type: 'string', pattern: KNOWLEDGE_INDEX_NAME.source },
                question: { type: 'string', minLength: 1 },
                limit: { type: 'integer', minimum: 1, maximum: KNOWLEDGE_MAX_LIMIT }
            }
        },
        toConfig(input, fixed) {
            // The question is read from the input through a placeholder, so a model's text is never resolved as a template.
            const config: Record<string, unknown> = {};
            if (input.index !== undefined) config.index = input.index;
            if (input.question !== undefined) config.question = `{{${FLOW_TOOL_INPUT_PATH}.question}}`;
            if (input.limit !== undefined) config.limit = input.limit;
            return { ...config, ...fixed, operation: 'ask', outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Knowledge: operation "index" indexes the documents of "folder" inside the file roots into the named "index" (optional "patterns" globs, default every readable format, and "embeddings" { providerId, modelId } for search by meaning) and gives { index, folder, files, passages, added, changed, removed, embeddings }; operation "ask" refreshes the index, then gives { index, question, mode, passages: [{ file, page?, position, text, score }], refreshed } for "question" (placeholders allowed, "limit" default 5, at most 50); writes the result to outputPath. A following agent step answers from the passages.',
        example: { operation: 'ask', index: 'manuals', question: '{{input.question}}', limit: 5, outputPath: 'passages' }
    },
    validate(node, issue) {
        validateBlockConfig(knowledgeBlock, node, issue);
        const config = node.knowledge;
        if (!config) return;
        if (config.operation === 'index' && !config.folder) {
            issue('error', 'knowledge.folder', t('blocks.knowledge.folderRequired', { nodeId: node.id }), 'knowledge.folder');
        }
        if (config.operation === 'ask' && !config.question) {
            issue('error', 'knowledge.question', t('blocks.knowledge.questionRequired', { nodeId: node.id }), 'knowledge.question');
        }
    },
    async execute(node, context, runtime) {
        const config = node.knowledge as FlowStudioKnowledgeConfig;
        if (runtime.simulation) return { context: writeStatePath(context, config.outputPath, simulatedKnowledge(config)) };
        const service = runtime.services.knowledge;
        if (!service) throw new Error(runtime.t('blocks.serviceMissing', { type: 'knowledge', service: 'knowledge' }));
        const roots = fileRootsOf(runtime.graph, node, runtime.workspaceRoot);
        if (config.operation === 'index') {
            if (!config.folder) throw new Error(runtime.t('blocks.knowledge.folderRequired', { nodeId: node.id }));
            const result = await service.index({
                index: config.index,
                folder: runtime.resolveTemplate(config.folder, context),
                patterns: config.patterns || [],
                ...(config.embeddings ? { embeddings: config.embeddings } : {}),
                roots
            }, runtime.signal);
            return { context: writeStatePath(context, config.outputPath, result) };
        }
        const question = runtime.resolveTemplate(config.question || '', context).trim();
        if (!question) throw new Error(runtime.t('blocks.knowledge.questionEmpty', { nodeId: node.id }));
        const answer = await service.ask({ index: config.index, question, limit: config.limit ?? KNOWLEDGE_DEFAULT_LIMIT, roots }, runtime.signal);
        return { context: writeStatePath(context, config.outputPath, answer) };
    }
};
