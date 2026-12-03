import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import {
    applyGraphRules,
    compileRuleSet,
    explainFlow,
    registerMessages,
    t,
    type FlowStudioAuthorAdapter,
    type FlowStudioGraph,
    type FlowStudioRuleSet
} from 'flow-studio-shared';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { listCommand, templateCommand } from './commands';
import { templateLibraryRoutes } from './routes';

export { FLOW_TEMPLATE_IDS, FLOW_TEMPLATES_DIR, isFlowTemplateId, listFlowTemplates, loadFlowTemplate, type FlowTemplateId, type FlowTemplateSummary } from './shipped';

const messages = {
    en: {
        usage: [
            '  flow templates [--json]',
            '  flow template <template-id> [file] [--inspected] [--json] | [name] [file]   (a shipped or personal template; any other name builds the sample flow, printed as JSON without a file)',
            '  flow template save <graph> --name <name> [--description <text>] [--icon <name>] [--tags <a,b>] [--files <a,b>] [--presets <a,b>] [--connectors <a,b>] [--json]',
            '  flow template export <template-id> [file] [--json]',
            '  flow template import <file|https link> [--json]',
            '  flow template inspect <template-id|file> [--json]',
            '  flow template delete <template-id> [--json]'
        ].join('\n'),
        title: 'Flow templates',
        saved: 'Saved the template "{name}" as {id} in {folder}.',
        exported: 'Exported the template {id} to {file}.',
        imported: 'Imported the template "{name}" as {id}. Nothing ran, no connector was registered and nothing was written into a workspace. What it contains:',
        deleted: 'Deleted the template {id}.',
        filesWritten: 'Wrote the template files: {files}.',
        fileKept: 'Kept the existing file {file}; the template copy was not written.',
        notInspected: '(imported, inspection not confirmed)',
        'origin.shipped': 'shipped with Flow',
        'origin.saved': 'mine',
        'origin.imported': 'imported',
        'inspection.commands': 'Commands it runs',
        'inspection.hosts': 'Hosts it calls',
        'inspection.connectors': 'Connectors and the command that starts each',
        'inspection.secrets': 'Secrets it asks for (by name)',
        'inspection.files': 'Files it brings',
        'inspection.schedule': 'Schedule',
        'inspection.none': '(none)',
        'error.notFound': 'There is no template "{id}" in the library.',
        'error.readOnly': 'The template "{id}" ships with Flow; it cannot be renamed or deleted.',
        'error.nameRequired': 'Give the template a name of 1 to {max} characters.',
        'error.graphRequired': 'Send a "graph", or a "graphPath" inside the workspace.',
        'error.graphInvalid': 'The template graph is not valid: {detail}',
        'error.iconInvalid': 'Unknown icon "{icon}": use a name of the icon set of the Pack wizard.',
        'error.fileInvalid': '{file} is not a file inside the workspace.',
        'error.fileMissing': 'The file {file} does not exist.',
        'error.presetUnknown': 'The graph has no input preset named "{name}".',
        'error.connectorUnknown': 'The workspace has no connector named "{name}".',
        'error.connectorPlainEnv': 'The connector "{name}" sets {variable} as plain text; store it in the vault and reference the secret by name before saving the template.',
        'error.fileProtected': '{file} cannot go along with a template: .env files, .git and .flow-studio hold secrets, hooks and connectors.',
        'error.importRequired': 'Send a template package (application/zip) or { "url": "<https link>" }.',
        'error.archiveInvalid': 'The file is not a template package (a zip file): {detail}',
        'error.entryOutside': 'The package entry "{entry}" points outside the template folder; nothing was imported.',
        'error.tooManyEntries': 'The package has more than {max} entries; nothing was imported.',
        'error.tooLarge': 'The package holds more than {max} MB; nothing was imported.',
        'error.manifestMissing': 'The package has no template.json manifest; nothing was imported.',
        'error.formatInvalid': 'template.json is not a Flow template manifest ("format": "flow-template" with a name and a file list); nothing was imported.',
        'error.hashMismatch': 'The entry "{entry}" does not match the size and hash listed in template.json; nothing was imported.',
        'error.linkInvalid': '"{link}" is not a link.',
        'error.linkScheme': 'Only https links can be imported: {link}',
        'error.linkFailed': 'The link {link} could not be downloaded: {detail}',
        'error.linkTooLarge': 'The link {link} answers more than {max} MB.',
        'error.linkTimeout': 'The link {link} did not answer within {seconds} seconds.',
        'error.inspectionRequired': 'The template "{id}" was imported and its inspection was never confirmed: read what it contains, then confirm to use it (in the terminal: flow template inspect {id}, then --inspected).',
        'error.commandUsage': 'A required argument is missing. Usage:\n{usage}',
        sampleSaved: 'Sample flow "{name}" saved to {file}.',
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
        usage: [
            '  flow templates [--json]',
            '  flow template <id-do-template> [arquivo] [--inspected] [--json] | [nome] [arquivo]   (um template incluído ou pessoal; outro nome cria o fluxo de exemplo, impresso como JSON sem arquivo)',
            '  flow template save <grafo> --name <nome> [--description <texto>] [--icon <nome>] [--tags <a,b>] [--files <a,b>] [--presets <a,b>] [--connectors <a,b>] [--json]',
            '  flow template export <id-do-template> [arquivo] [--json]',
            '  flow template import <arquivo|link https> [--json]',
            '  flow template inspect <id-do-template|arquivo> [--json]',
            '  flow template delete <id-do-template> [--json]'
        ].join('\n'),
        title: 'Modelos de fluxo',
        saved: 'Template "{name}" salvo como {id} em {folder}.',
        exported: 'Template {id} exportado para {file}.',
        imported: 'Template "{name}" importado como {id}. Nada foi executado, nenhum conector foi registrado e nada foi escrito em um workspace. O que ele contém:',
        deleted: 'Template {id} excluído.',
        filesWritten: 'Arquivos do template escritos: {files}.',
        fileKept: 'O arquivo existente {file} foi mantido; a cópia do template não foi escrita.',
        notInspected: '(importado, inspeção não confirmada)',
        'origin.shipped': 'incluído no Flow',
        'origin.saved': 'meu',
        'origin.imported': 'importado',
        'inspection.commands': 'Comandos que executa',
        'inspection.hosts': 'Hosts que chama',
        'inspection.connectors': 'Conectores e o comando que inicia cada um',
        'inspection.secrets': 'Segredos que pede (por nome)',
        'inspection.files': 'Arquivos que traz',
        'inspection.schedule': 'Agendamento',
        'inspection.none': '(nenhum)',
        'error.notFound': 'Não há template "{id}" na biblioteca.',
        'error.readOnly': 'O template "{id}" vem com o Flow; ele não pode ser renomeado nem excluído.',
        'error.nameRequired': 'Dê ao template um nome de 1 a {max} caracteres.',
        'error.graphRequired': 'Envie um "graph" ou um "graphPath" dentro do workspace.',
        'error.graphInvalid': 'O grafo do template não é válido: {detail}',
        'error.iconInvalid': 'Ícone "{icon}" desconhecido: use um nome do conjunto de ícones do assistente de empacotamento.',
        'error.fileInvalid': '{file} não é um arquivo dentro do workspace.',
        'error.fileMissing': 'O arquivo {file} não existe.',
        'error.presetUnknown': 'O grafo não tem um preset de entrada chamado "{name}".',
        'error.connectorUnknown': 'O workspace não tem um conector chamado "{name}".',
        'error.connectorPlainEnv': 'O conector "{name}" define {variable} como texto simples; guarde o valor no cofre e referencie o segredo pelo nome antes de salvar o template.',
        'error.fileProtected': '{file} não pode ir junto com um template: arquivos .env, .git e .flow-studio guardam segredos, hooks e conectores.',
        'error.importRequired': 'Envie um pacote de template (application/zip) ou { "url": "<link https>" }.',
        'error.archiveInvalid': 'O arquivo não é um pacote de template (um arquivo zip): {detail}',
        'error.entryOutside': 'A entrada "{entry}" do pacote aponta para fora da pasta do template; nada foi importado.',
        'error.tooManyEntries': 'O pacote tem mais de {max} entradas; nada foi importado.',
        'error.tooLarge': 'O pacote contém mais de {max} MB; nada foi importado.',
        'error.manifestMissing': 'O pacote não tem o manifesto template.json; nada foi importado.',
        'error.formatInvalid': 'template.json não é um manifesto de template do Flow ("format": "flow-template" com um nome e uma lista de arquivos); nada foi importado.',
        'error.hashMismatch': 'A entrada "{entry}" não confere com o tamanho e o hash listados em template.json; nada foi importado.',
        'error.linkInvalid': '"{link}" não é um link.',
        'error.linkScheme': 'Só links https podem ser importados: {link}',
        'error.linkFailed': 'Não foi possível baixar o link {link}: {detail}',
        'error.linkTooLarge': 'O link {link} responde mais de {max} MB.',
        'error.linkTimeout': 'O link {link} não respondeu em {seconds} segundos.',
        'error.inspectionRequired': 'O template "{id}" foi importado e a sua inspeção nunca foi confirmada: leia o que ele contém e confirme para usá-lo (no terminal: flow template inspect {id}, depois --inspected).',
        'error.commandUsage': 'Falta um argumento obrigatório. Uso:\n{usage}',
        sampleSaved: 'Fluxo de exemplo "{name}" salvo em {file}.',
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

/** Templates (shipped and the personal library, packages and inspection), "Explain this flow" and rule compilation (E10). */
export const templatesFeature: FlowFeature = {
    id: 'templates',
    messages,
    commands: { template: templateCommand, templates: listCommand },
    routes: [...templateLibraryRoutes, explainRoute, compileRulesRoute]
};
