import { existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Recipe } from '@jgenui/core';
import { t, type FlowStudioGraph } from 'flow-studio-shared';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { packAppActionsRoute } from './app-actions';
import { buildRuntimeExecutable, locateHostTemplate, locateRuntimeBundle, setHostResources, writePackage } from './assemble';
import { buildIco, iconColorArgb, PACK_ICON_GRADIENTS, PACK_ICON_SHAPES, PACK_ICON_SIZES } from './icon';
import {
    appFileName, collectWorkspaceFiles, createManifest, parsePackOptions, requiredSecrets, usedMcpServers,
    PACK_RUNTIME_ENTRY, type FlowPackFile, type FlowPackManifest, type FlowPackOptions, type FlowPackSecret
} from './manifest';
import { portabilityReport, type FlowPackPortabilityReport } from './portability';
import {
    appAnswer, checkedHomeScreen, generateHomeScreen, generatorTarget, lastCompletedRun, readHomeScreenFile, workspaceHomeScreen,
    HOME_SCREEN_FILE
} from './home-screen';

/** What a pack produced (or, for a dry run, would produce). */
export interface FlowPackResult {
    ok: true;
    dryRun: boolean;
    file?: string;
    /** Bytes of the produced executable. */
    size?: number;
    /** Bytes of the runtime as stored in the payload (gzip in shared mode). */
    runtimeSize?: number;
    /** Everything but the carried runtime: host, flow and manifest. */
    appSize?: number;
    manifest: Omit<FlowPackManifest, 'files'> & { files?: FlowPackManifest['files'] };
    files: string[];
    secrets: FlowPackSecret[];
    report: FlowPackPortabilityReport;
    iconSvg: string;
    command: string;
}

const quote = (value: string): string => (/^[A-Za-z0-9._\-/\\:,]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`);

/** The `flow pack` command line equivalent to the options (shown by the Pack wizard). */
export function packCommandLine(options: FlowPackOptions): string {
    const parts = ['flow', 'pack', quote(path.relative(options.workspaceRoot, options.graphPath) || options.graphPath), '--name', quote(options.name)];
    if (options.icon.kind === 'library') parts.push('--icon', options.icon.id, '--color', String(options.icon.color), '--shape', options.icon.shape);
    else parts.push('--icon', 'icon.svg');
    if (options.autostart) parts.push('--autostart');
    if (!options.tray) parts.push('--no-tray');
    if (!options.notify) parts.push('--no-notify');
    if (options.contextMenu.length) parts.push('--context-menu', options.contextMenu.join(','));
    if (options.panel !== 'edit') parts.push('--panel', options.panel);
    if (options.data !== 'empty') parts.push('--data', options.data);
    if (options.homeScreen) parts.push('--home-screen', 'file' in options.homeScreen ? quote(path.relative(options.workspaceRoot, options.homeScreen.file) || options.homeScreen.file) : 'home.json');
    parts.push(options.output === 'portable' ? '--portable' : '--installer');
    if (options.output === 'installer') parts.push('--runtime', options.runtime);
    parts.push('--out', quote(path.relative(options.workspaceRoot, options.outDir) || '.'));
    return parts.join(' ');
}

async function readGraph(graphPath: string): Promise<FlowStudioGraph> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(await fs.readFile(graphPath, 'utf8'));
    } catch (error) {
        throw new Error(t('pack.graphUnreadable', { graph: graphPath, detail: error instanceof Error ? error.message : String(error) }));
    }
    const graph = parsed as FlowStudioGraph;
    if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes) || typeof graph.id !== 'string') {
        throw new Error(t('pack.graphUnreadable', { graph: graphPath, detail: 'nodes' }));
    }
    return graph;
}

/** The executable's file name: `<App name> Setup.exe` for an installer, `<App name>.exe` for a portable app. */
export function packOutputFile(options: FlowPackOptions): string {
    const base = appFileName(options.name);
    return path.join(options.outDir, options.output === 'portable' ? `${base}.exe` : `${base} Setup.exe`);
}

/**
 * Packs a flow as a Windows app: portability report, secret names, files that go along, icon, then (unless
 * `dryRun`) the runtime executable assembled from the running Node, the host template with the app's icon and
 * version info, and the payload with the manifest. Secret values are never read.
 */
export async function packApp(options: FlowPackOptions, dryRun = false): Promise<FlowPackResult> {
    const graph = await readGraph(options.graphPath);
    const report = portabilityReport(graph, await usedMcpServers(graph, options.workspaceRoot));
    const secrets = await requiredSecrets(graph, options.workspaceRoot);
    const workspaceFiles = await collectWorkspaceFiles(options, graph);
    if (options.homeScreen) {
        const recipe = 'file' in options.homeScreen ? await readHomeScreenFile(options.homeScreen.file, graph) : checkedHomeScreen(options.homeScreen.recipe, graph);
        const entry = `workspace/${HOME_SCREEN_FILE}`;
        workspaceFiles.push({ path: entry, data: Buffer.from(`${JSON.stringify({ recipe }, null, 2)}\n`) });
    }
    const { svg, ico } = await buildIco(options.icon);
    const bundle = dryRun ? await locateRuntimeBundle().catch(() => undefined) : await locateRuntimeBundle();
    const flowVersion = bundle?.info.version || '0.0.0';
    const manifest = createManifest(options, graph, flowVersion, secrets, iconColorArgb(options.icon));
    const base = { ok: true as const, secrets, report, iconSvg: svg, command: packCommandLine(options) };
    if (dryRun) return { ...base, dryRun: true, manifest, files: [`runtime/${PACK_RUNTIME_ENTRY}`, ...workspaceFiles.map(file => file.path)] };

    const host = locateHostTemplate();
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-pack-'));
    try {
        const runtimeExe = path.join(workDir, PACK_RUNTIME_ENTRY);
        await buildRuntimeExecutable(bundle!, runtimeExe, workDir);
        const outFile = packOutputFile(options);
        const hostBytes = await setHostResources(await fs.readFile(host), ico, {
            productName: options.name,
            fileDescription: options.name,
            companyName: options.publisher,
            version: options.appVersion,
            originalFilename: path.basename(outFile)
        });
        const runtimeFile: FlowPackFile = { path: `runtime/${PACK_RUNTIME_ENTRY}`, source: runtimeExe, gzip: options.runtime === 'shared' };
        const written = await writePackage(outFile, hostBytes, [runtimeFile, ...workspaceFiles], manifest);
        const runtimeSize = written.stored[runtimeFile.path];
        return {
            ...base, dryRun: false, file: outFile, size: written.size, runtimeSize, appSize: written.size - runtimeSize,
            manifest: written.manifest, files: written.manifest.files.map(file => file.path)
        };
    } finally {
        await fs.rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

const megabytes = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

function printResult(result: FlowPackResult): void {
    const lines: string[] = [];
    lines.push(result.report.items.length ? t('pack.reportHeader') : t('pack.reportPortable'));
    for (const item of result.report.items) lines.push(`  ${item.severity === 'warning' ? '!' : '-'} ${item.message} ${item.suggestion}`);
    lines.push(result.secrets.length ? t('pack.secretsHeader', { names: result.secrets.map(secret => secret.name).join(', ') }) : t('pack.secretsNone'));
    if (result.file) {
        lines.push(t('pack.produced', { file: result.file, size: megabytes(result.size || 0) }));
        if (result.manifest.runtime.mode === 'shared') lines.push(t('pack.sharedSizes', { app: megabytes(result.appSize || 0), runtime: megabytes(result.runtimeSize || 0) }));
    } else {
        lines.push(t('pack.dryRunDone', { command: result.command }));
    }
    process.stdout.write(`${lines.join('\n')}\n`);
}

const PACK_FLAGS = ['autostart', 'tray', 'notify', 'installer', 'portable', 'dry-run', 'json'] as const;
const PACK_VALUES = [
    'name', 'icon', 'color', 'shape', 'context-menu', 'panel', 'data', 'runtime', 'out', 'app-version', 'app-id', 'publisher', 'workspace',
    'home-screen', 'message', 'model', 'recipe'
] as const;

/**
 * The command's own options, read from the command line: the CLI's shared option list only carries the options of
 * the other commands. Flags accept `--no-<flag>` (`--no-tray`, `--no-notify`).
 */
export function parsePackArguments(argv: string[]): { positionals: string[]; values: Record<string, unknown> } {
    const options: Record<string, { type: 'boolean' | 'string' }> = {};
    for (const name of PACK_FLAGS) options[name] = { type: 'boolean' };
    for (const name of PACK_VALUES) options[name] = { type: 'string' };
    const parsed = parseArgs({ args: argv, options, strict: false, allowPositionals: true, allowNegative: true });
    return { positionals: parsed.positionals, values: parsed.values as Record<string, unknown> };
}

const runPackCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'pack');
    const { positionals, values } = parsePackArguments(commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining);
    if (positionals[0] === 'home-screen') return runHomeScreenCommand(positionals[1], values, values.json === true || ctx.options.json === true);
    const graphArg = positionals[0] || remaining[0];
    if (!graphArg) throw new Error(t('pack.commandUsage'));
    const graphPath = path.resolve(graphArg);
    const workspaceRoot = path.resolve(typeof values.workspace === 'string' ? values.workspace : path.dirname(graphPath));
    const out = path.resolve(typeof values.out === 'string' ? values.out : 'dist');
    const icon = typeof values.icon === 'string' && /\.svg$/i.test(values.icon) ? path.resolve(values.icon) : values.icon;
    const options = parsePackOptions({ ...values, out, icon }, graphPath, workspaceRoot);
    const result = await packApp(options, values['dry-run'] === true);
    if (values.json === true || ctx.options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else printResult(result);
};

/**
 * `flow pack home-screen <graph.json> --message <text> --model <provider/model> [--recipe <home.json>] [--json]`: builds
 * (or, with `--recipe`, changes) a home screen and prints `{ recipe }`, the file `--home-screen` takes. Exits 1 on failure.
 */
async function runHomeScreenCommand(graphArg: string | undefined, values: Record<string, unknown>, json: boolean): Promise<void> {
    const message = typeof values.message === 'string' ? values.message : '';
    const target = generatorTarget(values.model);
    if (!graphArg || !message.trim() || !target) throw new Error(t('pack.homeCommandUsage'));
    const graph = await readGraph(path.resolve(graphArg));
    const recipe = typeof values.recipe === 'string' ? await readHomeScreenFile(path.resolve(values.recipe), graph) : undefined;
    const outcome = await generateHomeScreen({ graph, message, target, ...(recipe ? { recipe } : {}) });
    if (!outcome.ok) {
        if (json) process.stdout.write(`${JSON.stringify(outcome)}\n`);
        else process.stderr.write(`${outcome.message}\n`);
        process.exitCode = 1;
        return;
    }
    process.stdout.write(`${JSON.stringify(json ? outcome : { recipe: outcome.recipe }, null, 2)}\n`);
}

/** The graph of a request body: a graph object, or a workspace-relative path; the server's graph when absent. */
async function requestGraph(value: unknown, root: string, graphPath: string): Promise<FlowStudioGraph> {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const graph = value as FlowStudioGraph;
        if (!Array.isArray(graph.nodes) || typeof graph.id !== 'string') throw new Error(t('pack.graphUnreadable', { graph: 'graph', detail: 'nodes' }));
        return graph;
    }
    const file = typeof value === 'string' && value.trim() ? path.resolve(root, value) : graphPath;
    const relative = path.relative(root, file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(t('pack.graphOutsideWorkspace', { graph: String(value), workspace: root }));
    return readGraph(file);
}

/**
 * `POST /api/pack/home-screen` `{ graph, message, recipe?, model }`: one turn of the Pack assistant. `model` is the
 * Studio's AI authoring profile (`{ providerId, modelId }`); the last completed run of the flow describes its rows.
 */
const homeScreenRoute: FlowRouteHandler = async ({ method, pathname, body, sendJson, feature, graphPath, manager }) => {
    if (pathname !== '/api/pack/home-screen' || method !== 'POST') return false;
    const request = (await body()) || {};
    try {
        const graph = await requestGraph(request.graph, feature.workspaceRoot, graphPath);
        const last = await lastCompletedRun(manager, graph.id);
        const state = last?.result?.finalContext && typeof last.result.finalContext === 'object' ? last.result.finalContext as Record<string, unknown> : undefined;
        const outcome = await generateHomeScreen({
            graph,
            message: typeof request.message === 'string' ? request.message : '',
            target: generatorTarget(request.model),
            ...(request.recipe && typeof request.recipe === 'object' ? { recipe: request.recipe as Recipe } : {}),
            ...(state ? { lastState: state } : {})
        });
        sendJson(outcome.ok ? 200 : 422, outcome);
    } catch (error) {
        sendJson(400, { ok: false, message: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

/** `GET /api/app`: the packaged app's home: its name, home screen, the last completed run's rows and its app panels. */
const appRoute: FlowRouteHandler = async ({ method, pathname, sendJson, feature, graphPath, manager }) => {
    if (pathname !== '/api/app' || method !== 'GET') return false;
    try {
        const graph = await readGraph(graphPath);
        const [home, last] = await Promise.all([workspaceHomeScreen(feature.workspaceRoot), lastCompletedRun(manager, graph.id)]);
        sendJson(200, appAnswer(graph, home, last));
    } catch (error) {
        sendJson(500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

/** `POST /api/pack`: the body holds the same options as the command (camelCase or kebab-case), `graph` and `dryRun`. */
const packRoute: FlowRouteHandler = async ({ method, pathname, body, sendJson, feature, graphPath }) => {
    if (pathname === '/api/pack' && method === 'GET') {
        sendJson(200, { ok: true, gradients: PACK_ICON_GRADIENTS, shapes: PACK_ICON_SHAPES, sizes: PACK_ICON_SIZES });
        return true;
    }
    if (pathname !== '/api/pack' || method !== 'POST') return false;
    const request = (await body()) || {};
    try {
        const root = feature.workspaceRoot;
        const graph = typeof request.graph === 'string' && request.graph.trim() ? path.resolve(root, request.graph) : graphPath;
        const relative = path.relative(root, graph);
        if (!graph || relative.startsWith('..') || path.isAbsolute(relative) || !existsSync(graph) || !statSync(graph).isFile()) {
            sendJson(400, { ok: false, error: t('pack.graphOutsideWorkspace', { graph: String(request.graph ?? graph), workspace: root }) });
            return true;
        }
        const options = parsePackOptions(request, graph, root);
        sendJson(200, await packApp(options, request.dryRun === true));
    } catch (error) {
        sendJson(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

/** `flow pack` and `POST /api/pack`: a flow packaged as a Windows installer or portable app. */
export const packFeature: FlowFeature = {
    id: 'pack',
    messages: {
        en: {
            title: 'Windows app packaging',
            commandUsage: 'Usage: flow pack <graph.json> --name "<App name>" [--icon <library-id> --color <0-9> --shape rounded|circle|square | --icon <file.svg>] [--autostart] [--no-tray] [--no-notify] [--context-menu .pdf,.txt] [--panel edit|follow] [--data empty|copy] [--home-screen <home.json>] [--installer | --portable] [--runtime embedded|shared] [--app-version 1.0.0] [--publisher <text>] [--out ./dist] [--dry-run] [--json]',
            nameRequired: 'The app needs a name (--name), up to {max} characters, usable as a file name.',
            versionInvalid: 'The app version "{version}" must look like 1.2.3.',
            outputConflict: 'Choose --installer or --portable, not both.',
            portableEmbedded: 'A portable app always embeds its runtime: remove --runtime shared.',
            optionInvalid: 'The option {option} does not accept "{value}". Use one of: {allowed}.',
            extensionInvalid: 'The context menu extension "{extension}" is invalid (example: .pdf).',
            contextMenuNeedsFile: 'The context menu needs an Entry field of kind file in the flow (x-flow-widget: file).',
            graphUnreadable: 'Could not read the graph {graph}: {detail}',
            graphOutsideWorkspace: 'The graph {graph} must be a file inside the workspace {workspace}.',
            iconFileMissing: 'The icon file {file} does not exist.',
            iconUnknown: 'The icon "{icon}" is not in the icon library.',
            iconSetMissing: 'The icon library was not found (looked in: {paths}). Build the CLI with its runtime.',
            colorInvalid: 'The icon color must be a palette index from 0 to {max}.',
            shapeInvalid: 'The icon shape "{shape}" is invalid. Use rounded, circle or square.',
            iconNotSvg: 'The icon file is not an SVG image.',
            iconTooLarge: 'The SVG icon is larger than {max} bytes.',
            iconNotSquare: 'The icon must be square; it renders at {width} x {height}.',
            runtimeMissing: 'The Flow runtime bundle was not found (looked in: {paths}). Build it with: npm run build:runtime --workspace flow-studio-cli',
            hostMissing: 'The Flow app host template was not found (looked in: {paths}). Build it with: npm run build:host',
            runtimeFromSea: 'flow pack must run from Node.js (the npm package), not from a packaged Flow runtime.',
            notAPackage: 'The file {file} is not a packaged Flow app.',
            secretProvider: 'API key of {provider}',
            secretHttp: 'Credential of the HTTP block {node}',
            secretTelegram: 'Telegram bot token',
            secretSmtp: 'E-mail (SMTP) password',
            secretMcp: 'Credential of the MCP server {server}',
            portabilityRunnerNative: 'The node {node} uses {runner}, a program installed on this computer.',
            portabilityRunnerDefault: 'The node {node} has no model profile, so it uses the default runner of the computer it runs on.',
            portabilityRunnerCommand: 'The node {node} runs its model through the program {program}.',
            portabilityRunnerDefinition: 'The runner {runner} is a program installed on this computer.',
            portabilityCommand: 'The node {node} runs the program {program}.',
            portabilityMcpRuntime: 'The MCP server {server} is started with {program}.',
            portabilityMcpCommand: 'The MCP server {server} is started by the program {program}.',
            portabilityUseApiProfile: 'Switch it to an API profile (a provider reached by API key).',
            portabilityInstallProgram: 'The target computer needs {program} installed.',
            portabilityNeedsNode: 'The target computer needs Node.js installed.',
            portabilityNeedsPython: 'The target computer needs Python (uv) installed.',
            reportHeader: 'Portability report:',
            reportPortable: 'Portability report: the app runs on any Windows computer.',
            secretsHeader: 'Secrets asked on first run: {names}',
            secretsNone: 'Secrets asked on first run: none.',
            produced: 'App written: {file} ({size} MB).',
            sharedSizes: 'App part: {app} MB; compressed runtime for the first install: {runtime} MB.',
            dryRunDone: 'Dry run: nothing written. Command: {command}',
            homeCommandUsage: 'Usage: flow pack home-screen <graph.json> --message "<what the home screen shows>" --model <provider/model> [--recipe <home.json>] [--json]',
            homeMessageRequired: 'Say what the home screen should show.',
            homeModelMissing: 'Choose a model profile reached by API key for the assistant.',
            homeFailed: 'The home screen could not be built: {message}',
            homeFileMissing: 'The home screen file {file} does not exist.',
            homeUnreadable: 'Could not read the home screen {file}: {detail}',
            homeInvalid: 'The home screen is not valid for this flow: {problems}'
        },
        'pt-BR': {
            title: 'Empacotamento de apps para Windows',
            commandUsage: 'Uso: flow pack <grafo.json> --name "<Nome do app>" [--icon <id-da-biblioteca> --color <0-9> --shape rounded|circle|square | --icon <arquivo.svg>] [--autostart] [--no-tray] [--no-notify] [--context-menu .pdf,.txt] [--panel edit|follow] [--data empty|copy] [--home-screen <home.json>] [--installer | --portable] [--runtime embedded|shared] [--app-version 1.0.0] [--publisher <texto>] [--out ./dist] [--dry-run] [--json]',
            nameRequired: 'O app precisa de um nome (--name), com até {max} caracteres, que sirva como nome de arquivo.',
            versionInvalid: 'A versão do app "{version}" deve ter o formato 1.2.3.',
            outputConflict: 'Escolha --installer ou --portable, não os dois.',
            portableEmbedded: 'Um app portátil sempre embute o runtime: remova --runtime shared.',
            optionInvalid: 'A opção {option} não aceita "{value}". Use uma destas: {allowed}.',
            extensionInvalid: 'A extensão do menu de contexto "{extension}" é inválida (exemplo: .pdf).',
            contextMenuNeedsFile: 'O menu de contexto precisa de um campo de arquivo na Entrada do fluxo (x-flow-widget: file).',
            graphUnreadable: 'Não foi possível ler o grafo {graph}: {detail}',
            graphOutsideWorkspace: 'O grafo {graph} deve ser um arquivo dentro do workspace {workspace}.',
            iconFileMissing: 'O arquivo de ícone {file} não existe.',
            iconUnknown: 'O ícone "{icon}" não está na biblioteca de ícones.',
            iconSetMissing: 'A biblioteca de ícones não foi encontrada (procurado em: {paths}). Gere o CLI com o runtime.',
            colorInvalid: 'A cor do ícone deve ser um índice da paleta de 0 a {max}.',
            shapeInvalid: 'O formato de ícone "{shape}" é inválido. Use rounded, circle ou square.',
            iconNotSvg: 'O arquivo de ícone não é uma imagem SVG.',
            iconTooLarge: 'O ícone SVG passa de {max} bytes.',
            iconNotSquare: 'O ícone deve ser quadrado; ele é desenhado em {width} x {height}.',
            runtimeMissing: 'O pacote do runtime do Flow não foi encontrado (procurado em: {paths}). Gere-o com: npm run build:runtime --workspace flow-studio-cli',
            hostMissing: 'O modelo de host de apps do Flow não foi encontrado (procurado em: {paths}). Gere-o com: npm run build:host',
            runtimeFromSea: 'O flow pack deve rodar pelo Node.js (o pacote npm), não por um runtime empacotado do Flow.',
            notAPackage: 'O arquivo {file} não é um app empacotado do Flow.',
            secretProvider: 'Chave de API de {provider}',
            secretHttp: 'Credencial do bloco HTTP {node}',
            secretTelegram: 'Token do bot do Telegram',
            secretSmtp: 'Senha do e-mail (SMTP)',
            secretMcp: 'Credencial do servidor MCP {server}',
            portabilityRunnerNative: 'O nó {node} usa {runner}, um programa instalado neste computador.',
            portabilityRunnerDefault: 'O nó {node} não tem perfil de modelo, então usa o executor padrão do computador onde rodar.',
            portabilityRunnerCommand: 'O nó {node} chama o modelo pelo programa {program}.',
            portabilityRunnerDefinition: 'O executor {runner} é um programa instalado neste computador.',
            portabilityCommand: 'O nó {node} executa o programa {program}.',
            portabilityMcpRuntime: 'O servidor MCP {server} é iniciado com {program}.',
            portabilityMcpCommand: 'O servidor MCP {server} é iniciado pelo programa {program}.',
            portabilityUseApiProfile: 'Troque para um perfil de API (um provedor acessado por chave de API).',
            portabilityInstallProgram: 'O computador de destino precisa ter {program} instalado.',
            portabilityNeedsNode: 'O computador de destino precisa ter o Node.js instalado.',
            portabilityNeedsPython: 'O computador de destino precisa ter o Python (uv) instalado.',
            reportHeader: 'Relatório de portabilidade:',
            reportPortable: 'Relatório de portabilidade: o app roda em qualquer computador com Windows.',
            secretsHeader: 'Segredos pedidos na primeira execução: {names}',
            secretsNone: 'Segredos pedidos na primeira execução: nenhum.',
            produced: 'App gerado: {file} ({size} MB).',
            sharedSizes: 'Parte do app: {app} MB; runtime comprimido para a primeira instalação: {runtime} MB.',
            dryRunDone: 'Simulação: nada foi gravado. Comando: {command}',
            homeCommandUsage: 'Uso: flow pack home-screen <grafo.json> --message "<o que a tela inicial mostra>" --model <provedor/modelo> [--recipe <home.json>] [--json]',
            homeMessageRequired: 'Diga o que a tela inicial deve mostrar.',
            homeModelMissing: 'Escolha um perfil de modelo acessado por chave de API para o assistente.',
            homeFailed: 'Não foi possível montar a tela inicial: {message}',
            homeFileMissing: 'O arquivo da tela inicial {file} não existe.',
            homeUnreadable: 'Não foi possível ler a tela inicial {file}: {detail}',
            homeInvalid: 'A tela inicial não é válida para este fluxo: {problems}'
        }
    },
    commands: { pack: runPackCommand },
    routes: [packRoute, homeScreenRoute, appRoute, packAppActionsRoute]
};
