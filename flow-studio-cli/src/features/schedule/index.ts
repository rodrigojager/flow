import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isRecord, nextRuns, t, type FlowStudioGraph, type FlowStudioScheduleTrigger } from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { DEFAULT_WEBHOOK_PORT, isValidWebhookPort, readDaemonSettings, writeDaemonSettings } from '../triggers/settings';
import { findGraphFiles } from '../input/graphs';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { cliInvocation, daemonLaunchCommand, installAutostart, readAutostart, runValueName, uninstallAutostart } from './autostart';
import { daemonRequest, readControlInfo } from './control';
import { fileClock, runDaemon, systemClock } from './daemon';
import {
    compiledCron,
    findScheduledGraphs,
    forgetWorkspace,
    listTriggers,
    readLogTail,
    readRegistry,
    readState,
    registerWorkspace,
    workspaceKey,
    writeState,
    type FlowTriggerListing
} from './registry';

const DAEMON_START_TIMEOUT_MS = 15_000;
const DAEMON_STOP_TIMEOUT_MS = 10_000;
const DEFAULT_LOG_LINES = 100;
const DEFAULT_NEXT_COUNT = 5;
const MAX_NEXT_COUNT = 100;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Starts `flow daemon run` detached and hidden; resolves the PID once its control endpoint is up. */
async function startDaemonInBackground(): Promise<number> {
    const { program, args } = cliInvocation();
    const child = spawn(program, [...args, 'daemon', 'run'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
    child.unref();
    const deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const info = await readControlInfo();
        if (info && (await daemonRequest('GET', '/status'))?.status === 200) return info.pid;
        await sleep(100);
    }
    throw new Error(t('schedule.daemonStartTimeout'));
}

/** Asks the daemon to stop; resolves true when one was running. */
async function stopDaemon(): Promise<boolean> {
    const answer = await daemonRequest('POST', '/stop');
    if (!answer) return false;
    const deadline = Date.now() + DAEMON_STOP_TIMEOUT_MS;
    while (Date.now() < deadline && await readControlInfo()) await sleep(100);
    return true;
}

async function setPaused(paused: boolean): Promise<{ running: boolean }> {
    const answer = await daemonRequest('POST', paused ? '/pause' : '/resume');
    if (answer?.status === 200) return { running: true };
    const state = await readState();
    state.paused = paused;
    await writeState(state);
    return { running: false };
}

function describeEntry(entry: FlowTriggerListing['history'][number]): string {
    const status = entry.waited ? `${entry.runStatus || ''} (${t('schedule.waitedForYou')})` : entry.runStatus || '';
    return [entry.at, entry.decision, entry.scheduledFor || '', entry.runId || '', status, entry.reason || ''].filter(Boolean).join('  ');
}

async function runDaemonCommand(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const action = remaining[0]?.toLowerCase();
    switch (action) {
        case 'run': {
            if (ctx.options.clock && process.env.FLOW_TEST_HOOKS !== '1') throw new Error(t('schedule.clockRefused'));
            await runDaemon(ctx.options, ctx.options.clock ? fileClock(path.resolve(ctx.options.clock)) : systemClock);
            return;
        }
        case 'install': {
            if (ctx.options.autostart) {
                const name = runValueName();
                await installAutostart(name, daemonLaunchCommand());
                print(t('schedule.autostartInstalled', { name }));
            }
            const running = await readControlInfo().then(info => info && daemonRequest('GET', '/status').then(answer => answer?.status === 200 ? info.pid : undefined));
            print(running ? t('schedule.daemonAlreadyRunning', { pid: running }) : t('schedule.daemonStartedBackground', { pid: await startDaemonInBackground() }));
            return;
        }
        case 'uninstall': {
            const name = runValueName();
            const removed = process.platform === 'win32' ? await uninstallAutostart(name) : false;
            print(t(removed ? 'schedule.autostartRemoved' : 'schedule.autostartAbsent', { name }));
            print(t(await stopDaemon() ? 'schedule.daemonStopped' : 'schedule.daemonNotRunning'));
            return;
        }
        case 'status': {
            const answer = await daemonRequest('GET', '/status');
            const autostart = await readAutostart(runValueName());
            const payload = answer?.status === 200 ? answer.payload : { ok: true, running: false, paused: (await readState()).paused, workspaces: (await readRegistry()).workspaces };
            if (ctx.options.json) {
                printJson({ ...payload, autostart: autostart ?? null });
                return;
            }
            print(payload.running
                ? t('schedule.daemonStatusRunning', { pid: String(payload.pid), since: String(payload.startedAt), lastTick: String(payload.lastTickAt ?? '-') })
                : t('schedule.daemonNotRunning'));
            print(t(payload.paused ? 'schedule.statusPaused' : 'schedule.statusActive'));
            print(t(autostart ? 'schedule.autostartOn' : 'schedule.autostartOff', { name: runValueName() }));
            const workspaces = Array.isArray(payload.workspaces) ? payload.workspaces as string[] : [];
            print(t('schedule.workspacesHeader', { count: workspaces.length }));
            for (const workspace of workspaces) print(`  ${workspace}`);
            return;
        }
        case 'pause':
        case 'resume': {
            const { running } = await setPaused(action === 'pause');
            print(t(action === 'pause' ? 'schedule.paused' : 'schedule.resumed'));
            if (!running) print(t('schedule.daemonNotRunning'));
            return;
        }
        case 'register':
        case 'forget': {
            const target = path.resolve(remaining[1] || ctx.workspaceRoot);
            if (action === 'register') {
                const stat = await fs.stat(target).catch(() => undefined);
                if (!stat?.isDirectory()) throw new Error(t('schedule.workspaceMissing', { workspace: target }));
                print(t(await registerWorkspace(target) ? 'schedule.registered' : 'schedule.alreadyRegistered', { workspace: target }));
            } else {
                print(t(await forgetWorkspace(target) ? 'schedule.forgotten' : 'schedule.notRegistered', { workspace: target }));
            }
            return;
        }
        case 'log': {
            const lines = await readLogTail(ctx.options.count && ctx.options.count > 0 ? ctx.options.count : DEFAULT_LOG_LINES);
            print(lines.length ? lines.join('\n') : t('schedule.logEmpty'));
            return;
        }
        case 'settings': {
            const settings = await readDaemonSettings();
            const port = ctx.options['webhook-port'];
            if (port !== undefined) {
                if (!isValidWebhookPort(port)) throw new Error(t('schedule.webhookPortInvalid'));
                settings.webhookPort = port;
                await writeDaemonSettings(settings);
            }
            if (ctx.options.json) {
                printJson({ ok: true, ...settings, ...(port !== undefined ? { restartNeeded: Boolean(await readControlInfo()) } : {}) });
                return;
            }
            print(t('schedule.settingsWebhookPort', { port: settings.webhookPort, default: DEFAULT_WEBHOOK_PORT }));
            if (port !== undefined && await readControlInfo()) print(t('schedule.settingsRestart'));
            return;
        }
        default:
            throw new Error(action ? `${t('schedule.unknownAction', { action })} ${t('schedule.daemonUsage')}` : t('schedule.daemonUsage'));
    }
}

/** A graph argument is a graph file or a graph id of the workspace. */
export async function resolveGraph(argument: string | undefined, ctx: FlowFeatureContext): Promise<{ file: string; graph: FlowStudioGraph }> {
    if (!argument) throw new Error(t('schedule.scheduleUsage'));
    const candidates = [path.resolve(argument), path.resolve(ctx.workspaceRoot, argument)];
    for (const candidate of candidates) {
        if (await fs.stat(candidate).then(stat => stat.isFile(), () => false)) {
            return { file: candidate, graph: JSON.parse(await fs.readFile(candidate, 'utf8')) as FlowStudioGraph };
        }
    }
    for (const file of await findGraphFiles(ctx.workspaceRoot)) {
        const graph = await fs.readFile(file, 'utf8').then(text => JSON.parse(text) as FlowStudioGraph, () => undefined);
        if (isRecord(graph) && graph.id === argument) return { file, graph };
    }
    throw new Error(t('schedule.graphNotFound', { graph: argument }));
}

export function findTrigger(graph: FlowStudioGraph, triggerId: string | undefined): NonNullable<FlowStudioGraph['triggers']>[number] {
    const trigger = (graph.triggers || []).find(item => isRecord(item) && item.id === triggerId);
    if (!triggerId || !trigger) throw new Error(t('schedule.triggerNotFound', { graph: graph.id, trigger: String(triggerId) }));
    return trigger;
}

/** The registered workspace of a graph: the command's workspace when the graph is inside it, else the graph's folder. */
export function workspaceOf(file: string, ctx: FlowFeatureContext): string {
    const relative = path.relative(path.resolve(ctx.workspaceRoot), file);
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? path.resolve(ctx.workspaceRoot) : path.dirname(file);
}

async function runScheduleCommand(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const action = remaining[0]?.toLowerCase() || 'list';
    switch (action) {
        case 'list': {
            const registry = await readRegistry();
            const daemon = await daemonRequest('GET', '/status');
            const state = await readState();
            const triggers = (await listTriggers([...registry.workspaces, ctx.workspaceRoot], state, new Date())).filter(item => item.kind === 'schedule');
            if (ctx.options.json) {
                printJson({ daemon: { running: daemon?.status === 200, paused: state.paused }, triggers });
                return;
            }
            if (!triggers.length) {
                print(t('schedule.listNone'));
                return;
            }
            for (const item of triggers) {
                print(`${item.workspace}  ${item.graph}#${item.triggerId}  ${t(item.enabled ? 'schedule.enabled' : 'schedule.disabled')}  ${item.cron ?? '-'}  ${item.tz}`);
                if (item.invalid) print(`  ${t('schedule.logInvalid', { reason: item.invalid })}`);
                print(`  ${t('schedule.nextRuns', { times: item.nextRuns.join(', ') || '-' })}`);
                const last = item.history[item.history.length - 1];
                if (last) print(`  ${t('schedule.lastDecision', { entry: describeEntry(last) })}`);
            }
            return;
        }
        case 'enable':
        case 'disable': {
            const { file, graph } = await resolveGraph(remaining[1], ctx);
            const trigger = findTrigger(graph, remaining[2]);
            trigger.enabled = action === 'enable';
            await fs.writeFile(file, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');
            print(t(action === 'enable' ? 'schedule.triggerEnabled' : 'schedule.triggerDisabled', { graph: graph.id, trigger: trigger.id }));
            if (action === 'enable') {
                const workspace = workspaceOf(file, ctx);
                if (await registerWorkspace(workspace)) print(t('schedule.registered', { workspace }));
            }
            return;
        }
        case 'next': {
            const { graph } = await resolveGraph(remaining[1], ctx);
            const found = findTrigger(graph, remaining[2]);
            if (found.kind !== 'schedule') throw new Error(t('schedule.notASchedule', { trigger: found.id, kind: found.kind }));
            const trigger: FlowStudioScheduleTrigger = found;
            const count = ctx.options.count ?? DEFAULT_NEXT_COUNT;
            if (!Number.isInteger(count) || count < 1 || count > MAX_NEXT_COUNT) throw new Error(t('schedule.countInvalid', { max: MAX_NEXT_COUNT }));
            const cron = compiledCron(trigger);
            const times = nextRuns(trigger, new Date(), count).map(date => date.toISOString());
            if (ctx.options.json) {
                printJson({ graph: graph.id, trigger: trigger.id, cron, tz: trigger.schedule.tz, next: times });
                return;
            }
            print(t('schedule.cronLine', { cron: cron ?? '-', tz: trigger.schedule.tz }));
            const local = new Intl.DateTimeFormat(undefined, { timeZone: trigger.schedule.tz, dateStyle: 'medium', timeStyle: 'short' });
            for (const time of times) print(`${time}  (${local.format(new Date(time))})`);
            return;
        }
        default:
            throw new Error(`${t('schedule.unknownAction', { action })} ${t('schedule.scheduleUsage')}`);
    }
}

const sameWorkspace = (left: string, right: string): boolean => workspaceKey(left) === workspaceKey(right);

/** `GET /api/schedule`: this workspace's triggers with next runs and history, and the daemon status. */
const scheduleStatusRoute: FlowRouteHandler = async ({ method, pathname, feature, sendJson }) => {
    if (method !== 'GET' || pathname !== '/api/schedule') return false;
    const answer = await daemonRequest('GET', '/status');
    const running = answer?.status === 200;
    const state = await readState();
    const registered = (await readRegistry()).workspaces.some(item => sameWorkspace(item, feature.workspaceRoot));
    // The daemon lists registered workspaces only; an unregistered one is listed here so its schedules still show.
    const triggers = running && registered && Array.isArray(answer.payload.triggers)
        ? (answer.payload.triggers as FlowTriggerListing[]).filter(item => sameWorkspace(item.workspace, feature.workspaceRoot))
        : await listTriggers([feature.workspaceRoot], state, new Date());
    sendJson(200, {
        ok: true,
        daemon: running
            ? { running: true, pid: answer.payload.pid, paused: answer.payload.paused, lastTickAt: answer.payload.lastTickAt, startedAt: answer.payload.startedAt, modules: answer.payload.modules ?? {} }
            : { running: false, paused: state.paused },
        registered,
        triggers,
        // For the Studio's daemon card (W5): the Run value as `flow daemon status` reads it, and the log tail.
        webhookPort: (await readDaemonSettings()).webhookPort,
        autostart: await Promise.resolve().then(() => readAutostart(runValueName())).then(value => value !== undefined, () => false),
        log: await readLogTail(20).catch(() => [])
    });
    return true;
};

/** `POST /api/schedule/settings` (`{ webhookPort }`): `flow daemon settings --webhook-port` for the Studio. */
const daemonSettingsRoute: FlowRouteHandler = async ({ method, pathname, sendJson, body }) => {
    if (method !== 'POST' || pathname !== '/api/schedule/settings') return false;
    const port = (await body())?.webhookPort;
    if (!isValidWebhookPort(port)) {
        sendJson(400, { ok: false, error: t('schedule.webhookPortInvalid') });
        return true;
    }
    const settings = await readDaemonSettings();
    settings.webhookPort = port;
    await writeDaemonSettings(settings);
    sendJson(200, { ok: true, webhookPort: port, restartNeeded: Boolean(await readControlInfo()) });
    return true;
};

/** `POST /api/schedule/pause|resume|run-now` (run-now body: `{ graph, trigger }`). */
const scheduleControlRoute: FlowRouteHandler = async ({ method, pathname, feature, sendJson, body }) => {
    const match = pathname.match(/^\/api\/schedule\/(pause|resume|run-now)$/);
    if (method !== 'POST' || !match) return false;
    if (match[1] !== 'run-now') {
        const paused = match[1] === 'pause';
        const { running } = await setPaused(paused);
        sendJson(200, { ok: true, paused, running });
        return true;
    }
    const payload = await body();
    const answer = await daemonRequest('POST', '/run-now', { workspace: feature.workspaceRoot, graph: payload?.graph, trigger: payload?.trigger });
    if (!answer) {
        sendJson(503, { ok: false, error: t('schedule.daemonNotRunning') });
        return true;
    }
    sendJson(answer.status === 200 && answer.payload.ok === false ? 409 : answer.status, answer.payload);
    return true;
};

/** The `schedule` feature: `flow daemon`, `flow schedule`, the schedule routes, and workspace registration on serve. */
export const scheduleFeature: FlowFeature = {
    id: 'schedule',
    messages: {
        en: {
            title: 'Schedules and the background service',
            daemonUsage: 'Usage: flow daemon run [--logon] | install [--autostart] | uninstall | status [--json] | pause | resume | register <path> | forget <path> | log [--count <lines>] | settings [--webhook-port <n>] [--json]',
            scheduleUsage: 'Usage: flow schedule list [--json] | enable <graph> <trigger> | disable <graph> <trigger> | next <graph> <trigger> [--count 5] [--json]',
            unknownAction: 'Unknown action "{action}".',
            clockRefused: 'The --clock option is for automated tests and needs FLOW_TEST_HOOKS=1.',
            lockFailed: 'Could not take the daemon lock {file}.',
            daemonAlreadyRunning: 'The Flow daemon is already running (PID {pid}).',
            daemonStarted: 'Flow daemon started (PID {pid}).',
            daemonStartedBackground: 'Flow daemon started in the background (PID {pid}).',
            daemonStartTimeout: 'The Flow daemon did not start in time; read its log with: flow daemon log',
            daemonStopped: 'Flow daemon stopped.',
            daemonNotRunning: 'The Flow daemon is not running.',
            daemonStatusRunning: 'The Flow daemon is running (PID {pid}) since {since}; last tick {lastTick}.',
            statusPaused: 'Schedules are paused.',
            statusActive: 'Schedules are active.',
            autostartOn: 'Starts with Windows (Run value "{name}").',
            autostartOff: 'Does not start with Windows (no Run value "{name}").',
            autostartInstalled: 'The daemon now starts with Windows (Run value "{name}").',
            autostartRemoved: 'Removed the Run value "{name}": the daemon no longer starts with Windows.',
            autostartAbsent: 'There was no Run value "{name}".',
            autostartWindowsOnly: 'Starting with the system is only available on Windows.',
            autostartFailed: 'Could not change the Run key: {detail}',
            runValueName: 'The Run value name "{name}" is invalid; use letters, digits, spaces, ".", "_" or "-".',
            workspacesHeader: '{count, plural, =0 {No registered workspaces.} one {# registered workspace:} other {# registered workspaces:}}',
            paused: 'All schedules are paused.',
            resumed: 'All schedules are active again.',
            registered: 'Registered the workspace {workspace} with the daemon.',
            alreadyRegistered: 'The workspace {workspace} was already registered.',
            forgotten: 'The daemon no longer schedules the workspace {workspace}.',
            notRegistered: 'The workspace {workspace} was not registered.',
            workspaceMissing: 'The workspace folder {workspace} does not exist.',
            logEmpty: 'The daemon log is empty.',
            graphNotFound: 'No graph file or graph id "{graph}" in this workspace.',
            triggerNotFound: 'The graph "{graph}" has no trigger "{trigger}".',
            triggerEnabled: 'Enabled the trigger "{trigger}" of "{graph}".',
            triggerDisabled: 'Disabled the trigger "{trigger}" of "{graph}".',
            countInvalid: '--count must be a whole number from 1 to {max}.',
            cronLine: 'Cron: {cron} ({tz})',
            listNone: 'No triggers in the registered workspaces or in this workspace.',
            enabled: 'enabled',
            disabled: 'disabled',
            nextRuns: 'Next: {times}',
            lastDecision: 'Last: {entry}',
            waitedForYou: 'waited for you',
            runNowUsage: 'Run now needs "workspace", "graph" and "trigger".',
            presetMissing: 'The input preset "{preset}" of the graph "{graphId}" does not exist.',
            cancelledByOverlap: 'Cancelled by the schedule: a new scheduled run replaced it (overlap "cancel").',
            notifyTitle: 'Flow schedule {trigger}',
            notifyFailed: 'The scheduled run of "{graph}" failed: {error}',
            notifyNeedsYou: 'The scheduled run of "{graph}" is waiting for you.',
            logStart: 'daemon started (PID {pid}, {clock} clock)',
            logStop: 'daemon stopped (PID {pid})',
            logResumed: 'clock jumped from {from} to {to} (resume from sleep); ticking now',
            logInvalid: 'disabled until the graph validates: {reason}',
            logValidAgain: 'the graph validates again; trigger enabled',
            logMissed: '{count, plural, one {# scheduled time missed} other {# scheduled times missed}}',
            logWaiting: 'run {runId} is waiting for you',
            logFinished: 'run {runId} ended: {status}',
            logSkipped: 'skipped {scheduledFor}: run {runId} is still {status}',
            logQueued: 'queued {scheduledFor} after run {runId}',
            logCancelled: 'cancelled the previous run {runId}',
            logStarted: 'started run {runId} for {scheduledFor}',
            logPaused: 'all schedules paused',
            logResumedAll: 'all schedules resumed',
            logPausedSkip: 'skipped {scheduledFor}: triggers are paused',
            logDropped: 'dropped {event}: {limit} events are already queued',
            moduleActionUnknown: 'The daemon module "{name}" has no action "{action}".',
            runNowScheduleOnly: 'Run now is for schedules; use Test for the trigger "{trigger}".',
            notASchedule: 'The trigger "{trigger}" is a {kind} trigger, not a schedule.',
            webhookPortInvalid: '--webhook-port must be a whole number from 0 to 65535 (0 picks a free port).',
            settingsWebhookPort: 'Webhook port: {port} (default {default}).',
            settingsRestart: 'Restart the daemon to use the new port: flow daemon uninstall, then flow daemon install.'
        },
        'pt-BR': {
            title: 'Agendamentos e o serviço em segundo plano',
            daemonUsage: 'Uso: flow daemon run [--logon] | install [--autostart] | uninstall | status [--json] | pause | resume | register <caminho> | forget <caminho> | log [--count <linhas>] | settings [--webhook-port <n>] [--json]',
            scheduleUsage: 'Uso: flow schedule list [--json] | enable <grafo> <gatilho> | disable <grafo> <gatilho> | next <grafo> <gatilho> [--count 5] [--json]',
            unknownAction: 'Ação desconhecida "{action}".',
            clockRefused: 'A opção --clock é para testes automatizados e exige FLOW_TEST_HOOKS=1.',
            lockFailed: 'Não foi possível obter a trava do daemon {file}.',
            daemonAlreadyRunning: 'O daemon do Flow já está em execução (PID {pid}).',
            daemonStarted: 'Daemon do Flow iniciado (PID {pid}).',
            daemonStartedBackground: 'Daemon do Flow iniciado em segundo plano (PID {pid}).',
            daemonStartTimeout: 'O daemon do Flow não iniciou a tempo; leia o log com: flow daemon log',
            daemonStopped: 'Daemon do Flow parado.',
            daemonNotRunning: 'O daemon do Flow não está em execução.',
            daemonStatusRunning: 'O daemon do Flow está em execução (PID {pid}) desde {since}; último ciclo {lastTick}.',
            statusPaused: 'Os agendamentos estão pausados.',
            statusActive: 'Os agendamentos estão ativos.',
            autostartOn: 'Inicia com o Windows (valor Run "{name}").',
            autostartOff: 'Não inicia com o Windows (sem valor Run "{name}").',
            autostartInstalled: 'O daemon agora inicia com o Windows (valor Run "{name}").',
            autostartRemoved: 'Valor Run "{name}" removido: o daemon não inicia mais com o Windows.',
            autostartAbsent: 'Não havia valor Run "{name}".',
            autostartWindowsOnly: 'Iniciar com o sistema só está disponível no Windows.',
            autostartFailed: 'Não foi possível alterar a chave Run: {detail}',
            runValueName: 'O nome do valor Run "{name}" é inválido; use letras, dígitos, espaços, ".", "_" ou "-".',
            workspacesHeader: '{count, plural, =0 {Nenhum workspace registrado.} one {# workspace registrado:} other {# workspaces registrados:}}',
            paused: 'Todos os agendamentos foram pausados.',
            resumed: 'Todos os agendamentos estão ativos novamente.',
            registered: 'Workspace {workspace} registrado no daemon.',
            alreadyRegistered: 'O workspace {workspace} já estava registrado.',
            forgotten: 'O daemon não agenda mais o workspace {workspace}.',
            notRegistered: 'O workspace {workspace} não estava registrado.',
            workspaceMissing: 'A pasta do workspace {workspace} não existe.',
            logEmpty: 'O log do daemon está vazio.',
            graphNotFound: 'Nenhum arquivo de grafo ou id de grafo "{graph}" neste workspace.',
            triggerNotFound: 'O grafo "{graph}" não tem o gatilho "{trigger}".',
            triggerEnabled: 'Gatilho "{trigger}" de "{graph}" ativado.',
            triggerDisabled: 'Gatilho "{trigger}" de "{graph}" desativado.',
            countInvalid: '--count deve ser um número inteiro de 1 a {max}.',
            cronLine: 'Cron: {cron} ({tz})',
            listNone: 'Nenhum gatilho nos workspaces registrados nem neste workspace.',
            enabled: 'ativado',
            disabled: 'desativado',
            nextRuns: 'Próximas: {times}',
            lastDecision: 'Última: {entry}',
            waitedForYou: 'esperou por você',
            runNowUsage: 'Executar agora precisa de "workspace", "graph" e "trigger".',
            presetMissing: 'O preset de entrada "{preset}" do grafo "{graphId}" não existe.',
            cancelledByOverlap: 'Cancelada pelo agendamento: uma nova execução agendada a substituiu (sobreposição "cancel").',
            notifyTitle: 'Agendamento do Flow {trigger}',
            notifyFailed: 'A execução agendada de "{graph}" falhou: {error}',
            notifyNeedsYou: 'A execução agendada de "{graph}" está esperando por você.',
            logStart: 'daemon iniciado (PID {pid}, relógio {clock})',
            logStop: 'daemon parado (PID {pid})',
            logResumed: 'o relógio saltou de {from} para {to} (retorno da suspensão); executando o ciclo agora',
            logInvalid: 'desativado até o grafo validar: {reason}',
            logValidAgain: 'o grafo valida novamente; gatilho ativado',
            logMissed: '{count, plural, one {# horário agendado perdido} other {# horários agendados perdidos}}',
            logWaiting: 'a execução {runId} está esperando por você',
            logFinished: 'a execução {runId} terminou: {status}',
            logSkipped: '{scheduledFor} ignorado: a execução {runId} ainda está {status}',
            logQueued: '{scheduledFor} enfileirado após a execução {runId}',
            logCancelled: 'execução anterior {runId} cancelada',
            logStarted: 'execução {runId} iniciada para {scheduledFor}',
            logPaused: 'todos os agendamentos pausados',
            logResumedAll: 'todos os agendamentos retomados',
            logPausedSkip: '{scheduledFor} ignorado: os gatilhos estão pausados',
            logDropped: '{event} descartado: {limit} eventos já estão na fila',
            moduleActionUnknown: 'O módulo do daemon "{name}" não tem a ação "{action}".',
            runNowScheduleOnly: 'Executar agora é para agendamentos; use Testar para o gatilho "{trigger}".',
            notASchedule: 'O gatilho "{trigger}" é do tipo {kind}, não um agendamento.',
            webhookPortInvalid: '--webhook-port deve ser um número inteiro de 0 a 65535 (0 escolhe uma porta livre).',
            settingsWebhookPort: 'Porta dos webhooks: {port} (padrão {default}).',
            settingsRestart: 'Reinicie o daemon para usar a nova porta: flow daemon uninstall e depois flow daemon install.'
        }
    },
    commands: { daemon: runDaemonCommand, schedule: runScheduleCommand },
    routes: [scheduleStatusRoute, daemonSettingsRoute, scheduleControlRoute],
    async onServerStart(_server, ctx) {
        // `flow serve` registers its workspace when it has schedules, so the daemon runs them with the Studio closed.
        if ((await findScheduledGraphs(ctx.workspaceRoot).catch(() => [])).length) await registerWorkspace(ctx.workspaceRoot).catch(() => undefined);
    }
};
