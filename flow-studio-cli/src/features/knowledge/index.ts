import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { KNOWLEDGE_DEFAULT_LIMIT, KNOWLEDGE_MAX_LIMIT, t, type FlowStudioFileRoots } from 'flow-studio-shared';
import { print, printJson } from '../../print';
import type { FlowFeature, FlowFeatureContext } from '../types';
import { FlowKnowledgeService } from './knowledge-service';

/** The CLI reads inside the workspace; a folder is relative to the current folder. */
function workspaceRoots(ctx: FlowFeatureContext): FlowStudioFileRoots {
    return { workspaceRoot: ctx.workspaceRoot, graph: [ctx.workspaceRoot] };
}

/** One passage as a line: its rank, file, page or position, score and the start of its text. */
function passageLine(passage: { file: string; page?: number; position: number; text: string; score: number }, rank: number): string {
    const where = passage.page !== undefined ? t('knowledge.page', { page: passage.page }) : t('knowledge.position', { position: passage.position });
    const text = passage.text.replace(/\s+/g, ' ');
    return `${rank}. ${passage.file} (${where}, ${passage.score.toFixed(4)})\n   ${text.length > 240 ? `${text.slice(0, 240)}…` : text}`;
}

/**
 * `flow knowledge index <name> --folder <dir> [--pattern <glob>]... [--embeddings <provider>/<model>] [--json]` and
 * `flow knowledge ask <name> <question> [--limit <n>] [--json]`.
 */
const knowledgeCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'knowledge');
    const { values, positionals } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: {
            folder: { type: 'string' }, pattern: { type: 'string', multiple: true }, embeddings: { type: 'string' },
            limit: { type: 'string' }, json: { type: 'boolean' }, workspace: { type: 'string' }
        },
        strict: false,
        allowPositionals: true
    });
    const json = values.json === true || ctx.options.json === true;
    const fail = (error: string) => {
        if (json) printJson({ ok: false, error });
        else print(error);
        process.exitCode = 1;
    };
    const [operation, index, ...words] = positionals;
    const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
    const service = new FlowKnowledgeService({ workspaceRoot: ctx.workspaceRoot });
    const roots = workspaceRoots(ctx);
    const signal = new AbortController().signal;
    if (operation === 'index') {
        const folder = text(values.folder);
        if (!index || !folder || words.length) return fail(t('knowledge.usage'));
        const patterns = (Array.isArray(values.pattern) ? values.pattern : []).filter((item): item is string => typeof item === 'string' && item.length > 0);
        const model = text(values.embeddings);
        const slash = model ? model.indexOf('/') : -1;
        if (model && (slash <= 0 || slash === model.length - 1)) return fail(t('knowledge.embeddingsOption', { value: model }));
        try {
            const result = await service.index({
                index, folder: path.resolve(folder), patterns,
                ...(model ? { embeddings: { providerId: model.slice(0, slash), modelId: model.slice(slash + 1) } } : {}),
                roots
            }, signal);
            if (json) printJson({ ok: true, result });
            else {
                print(t('knowledge.indexed', { ...result }));
                for (const warning of result.warnings || []) print(t('knowledge.warning', { warning }));
            }
        } catch (error) {
            fail(error instanceof Error ? error.message : String(error));
        }
        return;
    }
    if (operation !== 'ask' || !index || !words.length) return fail(t('knowledge.usage'));
    const limitText = text(values.limit);
    const limit = limitText === undefined ? KNOWLEDGE_DEFAULT_LIMIT : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > KNOWLEDGE_MAX_LIMIT) return fail(t('knowledge.limitInvalid', { value: limitText ?? '', max: KNOWLEDGE_MAX_LIMIT }));
    try {
        const answer = await service.ask({ index, question: words.join(' '), limit, roots }, signal);
        if (json) printJson({ ok: true, answer });
        else if (!answer.passages.length) print(t('knowledge.noPassages'));
        else answer.passages.forEach((passage, rank) => print(passageLine(passage, rank + 1)));
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
};

/** Knowledge (D4): the knowledge service for the Knowledge block, and `flow knowledge index` and `ask`. */
export const knowledgeFeature: FlowFeature = {
    id: 'knowledge',
    messages: {
        en: {
            usage: '  flow knowledge index <name> --folder <folder> [--pattern <glob>]... [--embeddings <provider>/<model>] [--json] [--workspace <folder>]\n  flow knowledge ask <name> <question> [--limit <n>] [--json] [--workspace <folder>]',
            indexed: 'Index "{index}" of {folder}: {files} files, {passages} passages ({added} added, {changed} changed, {removed} removed).',
            warning: 'Warning: {warning}',
            page: 'page {page}',
            position: 'passage {position}',
            noPassages: 'No passage matches the question.',
            limitInvalid: 'The limit "{value}" is not a whole number from 1 to {max}.',
            embeddingsOption: 'The embeddings model "{value}" must be written <provider>/<model>.',
            indexInvalid: 'The index name "{index}" must be lowercase letters, digits and hyphens (at most 64), starting with a letter or digit.',
            indexMissing: 'The Knowledge index "{index}" does not exist yet: index a folder into it first.',
            noWorkspace: 'A Knowledge index lives in a workspace, and this run has none.',
            notFolder: '"{folder}" is not a folder.',
            fileUnreadable: 'The file "{file}" could not be read and is left out of the index: {detail}',
            embeddingsUnsupported: 'The provider "{provider}" has no embeddings API Flow can call (OpenAI-compatible or Google), so the index "{index}" searches by words only.',
            embeddingsInvalid: 'The provider "{provider}" answered the embeddings request without one vector per text.'
        },
        'pt-BR': {
            usage: '  flow knowledge index <nome> --folder <pasta> [--pattern <glob>]... [--embeddings <provedor>/<modelo>] [--json] [--workspace <pasta>]\n  flow knowledge ask <nome> <pergunta> [--limit <n>] [--json] [--workspace <pasta>]',
            indexed: 'Índice "{index}" de {folder}: {files} arquivos, {passages} trechos ({added} adicionados, {changed} alterados, {removed} removidos).',
            warning: 'Aviso: {warning}',
            page: 'página {page}',
            position: 'trecho {position}',
            noPassages: 'Nenhum trecho corresponde à pergunta.',
            limitInvalid: 'O limite "{value}" não é um número inteiro de 1 a {max}.',
            embeddingsOption: 'O modelo de embeddings "{value}" deve ser escrito <provedor>/<modelo>.',
            indexInvalid: 'O nome de índice "{index}" deve ter letras minúsculas, dígitos e hifens (no máximo 64), começando por letra ou dígito.',
            indexMissing: 'O índice de conhecimento "{index}" ainda não existe: indexe uma pasta nele primeiro.',
            noWorkspace: 'Um índice de conhecimento fica num workspace, e esta execução não tem nenhum.',
            notFolder: '"{folder}" não é uma pasta.',
            fileUnreadable: 'O arquivo "{file}" não pôde ser lido e ficou fora do índice: {detail}',
            embeddingsUnsupported: 'O provedor "{provider}" não tem uma API de embeddings que o Flow saiba chamar (compatível com OpenAI ou Google), então o índice "{index}" busca só por palavras.',
            embeddingsInvalid: 'O provedor "{provider}" respondeu ao pedido de embeddings sem um vetor por texto.'
        }
    },
    services: ctx => ({ knowledge: new FlowKnowledgeService({ workspaceRoot: ctx.workspaceRoot }) }),
    commands: { knowledge: knowledgeCommand }
};

export { FlowKnowledgeService, globPattern, matchesPatterns, type FlowKnowledgeServiceOptions } from './knowledge-service';
export { FlowKnowledgeStore, knowledgeIndexPath, type FlowKnowledgeMeta } from './index-store';
export { documentPassages, splitWords, PASSAGE_OVERLAP, PASSAGE_WORDS } from './passages';
export { cosine, cosineRanks, fuseRanks, ftsQuery, questionWords, RRF_K } from './ranking';
export { createEmbedder, embeddingsSupported, type FlowEmbedder } from './embeddings';
