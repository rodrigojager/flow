import { existsSync, readFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
    applyGraphRules,
    compileRuleSet,
    explainFlow,
    flowStudioInputKind,
    registerMessages,
    t,
    type FlowStudioAuthorAdapter,
    type FlowStudioGraph,
    type FlowStudioInputKind,
    type FlowStudioRuleSet
} from '@cybervinci/flow-shared';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';

/** The shipped templates, in the order the Flows home lists them; each is `templates/<id>.graph.json` of the CLI package. */
export const FLOW_TEMPLATE_IDS = ['news-monitor', 'pdf-study-notes', 'code-change-review'] as const;
export type FlowTemplateId = typeof FLOW_TEMPLATE_IDS[number];

/** `src/features/templates` and `lib/features/templates` both sit three levels below the package root. */
export const FLOW_TEMPLATES_DIR = path.resolve(__dirname, '..', '..', '..', 'templates');

export interface FlowTemplateSummary {
    id: FlowTemplateId;
    name: string;
    description: string;
    inputKind: FlowStudioInputKind;
    scheduled: boolean;
    tags: string[];
    graph: FlowStudioGraph;
}

const messages = {
    en: {
        title: 'Flow templates',
        unknown: 'Unknown template "{id}". Templates: {ids}.',
        exists: 'The file {file} already exists; choose another file.',
        created: 'Created "{name}" from the template {id} in {file}.',
        listEmpty: 'No templates are installed.',
        rulesRequired: 'Send "rules" ({ combine, items }) or a "graph".',
        explainFailed: 'The flow could not be explained: {detail}',
        graphRequired: 'Send a "graph" or start the server with a graph file.',
        'common.start': 'Start',
        'common.done': 'Done',
        'common.discarded': 'Discarded',
        'common.comment': 'Comment for a new version',
        'common.approve': 'Approve',
        'common.redo': 'Redo',
        'common.discard': 'Discard',
        'common.yes': 'yes',
        'common.no': 'no',
        'newsMonitor.name': 'News monitor',
        'newsMonitor.description': 'Every 30 minutes from 06:00 to 23:00, reads three news feeds, keeps only new articles, writes a bulletin with a chart by source, asks you to review it and notifies you when there is news.',
        'newsMonitor.readFeeds': 'Read the feeds',
        'newsMonitor.filterNew': 'Keep new articles',
        'newsMonitor.hasNews': 'Has news?',
        'newsMonitor.summarize': 'Translate and summarize',
        'newsMonitor.summarizeArticle': 'Summarize one article',
        'newsMonitor.summarizePrompt': 'Translate this news article into English when it is in another language and summarize it in two sentences. Keep names, numbers, the source and the link.',
        'newsMonitor.bulletin': 'Write the bulletin',
        'newsMonitor.bulletinPrompt': 'Write a short news bulletin in Markdown from these summaries, grouped by source, each item with its link. When the reviewer left a comment below, apply it.',
        'newsMonitor.chart': 'News by source',
        'newsMonitor.review': 'Review the bulletin',
        'newsMonitor.reviewTitle': 'Send this news bulletin?',
        'newsMonitor.reviewMessage': 'Read the bulletin and the chart. Approve to send it, ask for a new version with a comment, or discard it. Without an answer in 15 minutes it is approved.',
        'newsMonitor.bulletinViewer': 'Bulletin',
        'newsMonitor.notify': 'Send the bulletin',
        'newsMonitor.notifyTitle': 'News bulletin',
        'newsMonitor.save': 'Remember the articles',
        'newsMonitor.noNews': 'No news',
        'pdfStudyNotes.name': 'PDF study notes',
        'pdfStudyNotes.description': 'Reads a PDF you choose, writes a summary and flashcards, asks you to review them and saves the notes.',
        'pdfStudyNotes.pdfField': 'PDF file',
        'pdfStudyNotes.pdfHelp': 'The PDF to study, inside this workspace.',
        'pdfStudyNotes.focusField': 'Focus',
        'pdfStudyNotes.focusHelp': 'Optional: a topic or chapter to focus on.',
        'pdfStudyNotes.readPdf': 'Read the PDF',
        'pdfStudyNotes.writeNotes': 'Write summary and flashcards',
        'pdfStudyNotes.notesPrompt': 'Read the PDF file named below and write study notes in Markdown: a summary of the main ideas, then at least ten flashcards as question and answer pairs. Follow the focus when one is given. When the reviewer left a comment below, apply it.',
        'pdfStudyNotes.review': 'Review the notes',
        'pdfStudyNotes.reviewTitle': 'Keep these study notes?',
        'pdfStudyNotes.reviewMessage': 'Read the summary and the flashcards. Approve to save them, ask for a new version with a comment, or discard them.',
        'pdfStudyNotes.notesViewer': 'Study notes',
        'pdfStudyNotes.saveNotes': 'Save the notes',
        'pdfStudyNotes.reportPrompt': 'Return these approved study notes as the final Markdown notes file, unchanged except for formatting.',
        'codeChangeReview.name': 'Code change review',
        'codeChangeReview.description': 'Reads the uncommitted changes of a Git repository, reviews each changed file, shows you the diff with the findings and writes a review report.',
        'codeChangeReview.repositoryField': 'Repository folder',
        'codeChangeReview.repositoryHelp': 'The Git repository to review; the default is this workspace.',
        'codeChangeReview.readDiff': 'Read the changes',
        'codeChangeReview.splitFiles': 'Split by file',
        'codeChangeReview.reviewFiles': 'Review each file',
        'codeChangeReview.reviewFile': 'Review one file',
        'codeChangeReview.filePrompt': 'Review this change to one file. List bugs, risky changes and missing tests, each with the line and a suggested fix; say so when the change looks fine. When the reviewer left a comment below, apply it.',
        'codeChangeReview.review': 'Review the findings',
        'codeChangeReview.reviewTitle': 'Accept this code review?',
        'codeChangeReview.reviewMessage': 'Check the diff and the findings. Approve to write the report, ask for a new review with a comment, or discard it.',
        'codeChangeReview.diffViewer': 'Changes',
        'codeChangeReview.report': 'Write the review report',
        'codeChangeReview.reportPrompt': 'Write a code review report in Markdown from these per-file findings: a short verdict, then the findings grouped by file and ordered by severity.'
    },
    'pt-BR': {
        title: 'Modelos de fluxo',
        unknown: 'Modelo "{id}" desconhecido. Modelos: {ids}.',
        exists: 'O arquivo {file} já existe; escolha outro arquivo.',
        created: '"{name}" criado a partir do modelo {id} em {file}.',
        listEmpty: 'Nenhum modelo está instalado.',
        rulesRequired: 'Envie "rules" ({ combine, items }) ou um "graph".',
        explainFailed: 'Não foi possível explicar o fluxo: {detail}',
        graphRequired: 'Envie um "graph" ou inicie o servidor com um arquivo de grafo.',
        'common.start': 'Início',
        'common.done': 'Concluído',
        'common.discarded': 'Descartado',
        'common.comment': 'Comentário para uma nova versão',
        'common.approve': 'Aprovar',
        'common.redo': 'Refazer',
        'common.discard': 'Descartar',
        'common.yes': 'sim',
        'common.no': 'não',
        'newsMonitor.name': 'Monitor de notícias',
        'newsMonitor.description': 'A cada 30 minutos, das 06:00 às 23:00, lê três feeds de notícias, mantém só os artigos novos, escreve um boletim com um gráfico por fonte, pede a sua revisão e avisa você quando há notícias.',
        'newsMonitor.readFeeds': 'Ler os feeds',
        'newsMonitor.filterNew': 'Manter artigos novos',
        'newsMonitor.hasNews': 'Tem notícias?',
        'newsMonitor.summarize': 'Traduzir e resumir',
        'newsMonitor.summarizeArticle': 'Resumir um artigo',
        'newsMonitor.summarizePrompt': 'Traduza este artigo de notícia para o português do Brasil quando estiver em outro idioma e resuma-o em duas frases. Mantenha nomes, números, a fonte e o link.',
        'newsMonitor.bulletin': 'Escrever o boletim',
        'newsMonitor.bulletinPrompt': 'Escreva um boletim de notícias curto em Markdown a partir destes resumos, agrupado por fonte, cada item com o seu link. Quando o revisor deixou um comentário abaixo, aplique-o.',
        'newsMonitor.chart': 'Notícias por fonte',
        'newsMonitor.review': 'Revisar o boletim',
        'newsMonitor.reviewTitle': 'Enviar este boletim de notícias?',
        'newsMonitor.reviewMessage': 'Leia o boletim e o gráfico. Aprove para enviá-lo, peça uma nova versão com um comentário ou descarte-o. Sem resposta em 15 minutos, ele é aprovado.',
        'newsMonitor.bulletinViewer': 'Boletim',
        'newsMonitor.notify': 'Enviar o boletim',
        'newsMonitor.notifyTitle': 'Boletim de notícias',
        'newsMonitor.save': 'Guardar os artigos',
        'newsMonitor.noNews': 'Sem notícias',
        'pdfStudyNotes.name': 'Notas de estudo de PDF',
        'pdfStudyNotes.description': 'Lê um PDF que você escolhe, escreve um resumo e flashcards, pede a sua revisão e salva as notas.',
        'pdfStudyNotes.pdfField': 'Arquivo PDF',
        'pdfStudyNotes.pdfHelp': 'O PDF a estudar, dentro deste workspace.',
        'pdfStudyNotes.focusField': 'Foco',
        'pdfStudyNotes.focusHelp': 'Opcional: um tema ou capítulo em que focar.',
        'pdfStudyNotes.readPdf': 'Ler o PDF',
        'pdfStudyNotes.writeNotes': 'Escrever resumo e flashcards',
        'pdfStudyNotes.notesPrompt': 'Leia o arquivo PDF indicado abaixo e escreva notas de estudo em Markdown: um resumo das ideias principais e depois pelo menos dez flashcards como pares de pergunta e resposta. Siga o foco quando houver um. Quando o revisor deixou um comentário abaixo, aplique-o.',
        'pdfStudyNotes.review': 'Revisar as notas',
        'pdfStudyNotes.reviewTitle': 'Guardar estas notas de estudo?',
        'pdfStudyNotes.reviewMessage': 'Leia o resumo e os flashcards. Aprove para salvá-los, peça uma nova versão com um comentário ou descarte-os.',
        'pdfStudyNotes.notesViewer': 'Notas de estudo',
        'pdfStudyNotes.saveNotes': 'Salvar as notas',
        'pdfStudyNotes.reportPrompt': 'Devolva estas notas de estudo aprovadas como o arquivo final de notas em Markdown, sem mudanças além da formatação.',
        'codeChangeReview.name': 'Revisão de mudanças de código',
        'codeChangeReview.description': 'Lê as mudanças não commitadas de um repositório Git, revisa cada arquivo alterado, mostra a você o diff com os achados e escreve um relatório de revisão.',
        'codeChangeReview.repositoryField': 'Pasta do repositório',
        'codeChangeReview.repositoryHelp': 'O repositório Git a revisar; o padrão é este workspace.',
        'codeChangeReview.readDiff': 'Ler as mudanças',
        'codeChangeReview.splitFiles': 'Separar por arquivo',
        'codeChangeReview.reviewFiles': 'Revisar cada arquivo',
        'codeChangeReview.reviewFile': 'Revisar um arquivo',
        'codeChangeReview.filePrompt': 'Revise esta mudança em um arquivo. Liste bugs, mudanças arriscadas e testes ausentes, cada um com a linha e uma correção sugerida; diga quando a mudança parece correta. Quando o revisor deixou um comentário abaixo, aplique-o.',
        'codeChangeReview.review': 'Revisar os achados',
        'codeChangeReview.reviewTitle': 'Aceitar esta revisão de código?',
        'codeChangeReview.reviewMessage': 'Confira o diff e os achados. Aprove para escrever o relatório, peça uma nova revisão com um comentário ou descarte-a.',
        'codeChangeReview.diffViewer': 'Mudanças',
        'codeChangeReview.report': 'Escrever o relatório de revisão',
        'codeChangeReview.reportPrompt': 'Escreva um relatório de revisão de código em Markdown a partir destes achados por arquivo: um veredito curto e depois os achados agrupados por arquivo e ordenados por gravidade.'
    }
};

// Registered here as well as through FEATURES, so the template helpers work when imported on their own.
registerMessages('templates', messages);

export function isFlowTemplateId(id: string | undefined): id is FlowTemplateId {
    return FLOW_TEMPLATE_IDS.includes(id as FlowTemplateId);
}

/** Replaces each `$t{key}` token of the template's strings with the message `templates.<key>` in the current locale. */
function localize(value: unknown): unknown {
    if (typeof value === 'string') return value.replace(/\$t\{([\w.-]+)\}/g, (_token, key: string) => t(`templates.${key}`));
    if (Array.isArray(value)) return value.map(localize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, localize(item)]));
    return value;
}

/** The local IANA time zone, which a schedule created from a template uses. */
function systemTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/**
 * A template as a ready graph: strings in the current locale, routers with their generated conditions and every
 * schedule in `timeZone` (default: the system time zone).
 */
export function loadFlowTemplate(id: string, timeZone = systemTimeZone()): FlowStudioGraph {
    if (!isFlowTemplateId(id)) throw new Error(t('templates.unknown', { id, ids: FLOW_TEMPLATE_IDS.join(', ') }));
    const raw = JSON.parse(readFileSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`), 'utf-8')) as FlowStudioGraph;
    const graph = applyGraphRules(localize(raw) as FlowStudioGraph);
    return graph.triggers ? { ...graph, triggers: graph.triggers.map(trigger => ({ ...trigger, schedule: { ...trigger.schedule, tz: timeZone } })) } : graph;
}

export function listFlowTemplates(): FlowTemplateSummary[] {
    return FLOW_TEMPLATE_IDS.filter(id => existsSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`))).map(id => {
        const graph = loadFlowTemplate(id);
        return {
            id,
            name: graph.name,
            description: graph.description || '',
            inputKind: flowStudioInputKind(graph),
            scheduled: Boolean(graph.triggers?.some(trigger => trigger.enabled)),
            tags: graph.tags || [],
            graph
        };
    });
}

/** `flow template <id> [file]`: writes a new graph from a template; never overwrites an existing file. */
async function createFromTemplate(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const id = remaining[0];
    const graph = loadFlowTemplate(id);
    const target = path.resolve(ctx.workspaceRoot, remaining[1] || ctx.options.out || `${id}.graph.json`);
    if (existsSync(target)) throw new Error(t('templates.exists', { file: target }));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(graph, null, 2)}\n`, 'utf-8');
    process.stdout.write(`${t('templates.created', { name: graph.name, id, file: target })}\n`);
}

/** `flow templates`: lists the shipped templates (`--json` for the full summaries). */
async function listCommand(_remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const templates = listFlowTemplates();
    if (ctx.options.json) {
        process.stdout.write(`${JSON.stringify(templates.map(({ graph: _graph, ...summary }) => summary), null, 2)}\n`);
        return;
    }
    if (!templates.length) process.stdout.write(`${t('templates.listEmpty')}\n`);
    for (const template of templates) process.stdout.write(`${template.id}  ${template.name}\n    ${template.description}\n`);
}

function isRuleSet(value: unknown): value is FlowStudioRuleSet {
    return Boolean(value) && typeof value === 'object' && Array.isArray((value as FlowStudioRuleSet).items);
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The author adapter of `flow serve` (the same one `/api/author` uses); none in simulated mode. */
function explainAdapter(ctx: FlowFeatureContext): FlowStudioAuthorAdapter | undefined {
    if (ctx.options.simulate) return undefined;
    // Loaded lazily: cli.ts imports the feature list.
    const cli = require('../../cli') as typeof import('../../cli');
    return cli.resolveAuthorAdapter(ctx.workspaceRoot, undefined, ctx.options['author-exec']);
}

const templatesRoute: FlowRouteHandler = async ({ method, pathname, sendJson }) => {
    if (method !== 'GET' || pathname !== '/api/templates') return false;
    sendJson(200, { templates: listFlowTemplates() });
    return true;
};

const explainRoute: FlowRouteHandler = async ({ method, pathname, sendJson, body, graphPath, feature }) => {
    if (method !== 'POST' || pathname !== '/api/explain') return false;
    const payload = await body();
    let graph = payload?.graph as FlowStudioGraph | undefined;
    if (!graph && graphPath && existsSync(graphPath)) graph = JSON.parse(await fs.readFile(graphPath, 'utf-8')) as FlowStudioGraph;
    if (!graph || !Array.isArray(graph.nodes)) {
        sendJson(400, { ok: false, error: t('templates.graphRequired') });
        return true;
    }
    const adapter = explainAdapter(feature);
    try {
        sendJson(200, { ok: true, text: await explainFlow(graph, adapter), source: adapter ? 'ai' : 'outline' });
    } catch (error) {
        sendJson(502, { ok: false, error: t('templates.explainFailed', { detail: errorText(error) }) });
    }
    return true;
};

/** `{ rules }` returns the generated `condition`; `{ graph }` returns the graph as saving writes it. */
const compileRulesRoute: FlowRouteHandler = async ({ method, pathname, sendJson, body }) => {
    if (method !== 'POST' || pathname !== '/api/rules/compile') return false;
    const payload = await body();
    try {
        if (isRuleSet(payload?.rules)) sendJson(200, { ok: true, condition: compileRuleSet(payload.rules) });
        else if (payload?.graph && Array.isArray((payload.graph as FlowStudioGraph).nodes)) sendJson(200, { ok: true, graph: applyGraphRules(payload.graph as FlowStudioGraph) });
        else sendJson(400, { ok: false, error: t('templates.rulesRequired') });
    } catch (error) {
        sendJson(400, { ok: false, error: errorText(error) });
    }
    return true;
};

/** Templates, "Explain this flow" and rule compilation (E10). */
export const templatesFeature: FlowFeature = {
    id: 'templates',
    messages,
    commands: { template: createFromTemplate, templates: listCommand },
    routes: [templatesRoute, explainRoute, compileRulesRoute]
};
