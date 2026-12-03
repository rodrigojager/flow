import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const VERSION_TIMEOUT_MS = 10_000;
/** How long the agent may take to report its local API and its public address. */
const AGENT_OPEN_TIMEOUT_MS = 25_000;
const API_POLL_MS = 200;

const isWindows = process.platform === 'win32';

/** A variable of `env`, matched without case on Windows (where `Path` and `PATH` are the same variable). */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
    if (!isWindows) return env[name];
    const key = Object.keys(env).find(item => item.toLowerCase() === name.toLowerCase());
    return key ? env[key] : undefined;
}

/** File names the agent can have: `ngrok` elsewhere; on Windows `ngrok` with each `PATHEXT` extension, `.exe` first. */
function agentFileNames(env: NodeJS.ProcessEnv): string[] {
    if (!isWindows) return ['ngrok'];
    const extensions = (envValue(env, 'PATHEXT') || '.EXE;.CMD;.BAT').split(';').map(item => item.trim().toLowerCase()).filter(Boolean);
    const ordered = ['.exe', ...extensions.filter(item => item !== '.exe')];
    return ordered.map(extension => `ngrok${extension}`);
}

/** The folders searched, in order: the PATH, then the usual install folders of the agent on Windows. */
function agentFolders(env: NodeJS.ProcessEnv): string[] {
    const fromPath = (envValue(env, 'PATH') || '').split(path.delimiter).map(item => item.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
    const localAppData = envValue(env, 'LOCALAPPDATA');
    const userProfile = envValue(env, 'USERPROFILE');
    const programData = envValue(env, 'ProgramData');
    const usual = isWindows ? [
        localAppData && path.join(localAppData, 'ngrok'),
        localAppData && path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
        userProfile && path.join(userProfile, 'scoop', 'shims'),
        programData && path.join(programData, 'chocolatey', 'bin')
    ] : [];
    return [...fromPath, ...usual.filter((item): item is string => Boolean(item))];
}

const isScript = (file: string): boolean => /\.(cmd|bat)$/i.test(file);

/** Starts the agent; a `.cmd` or `.bat` shim runs through the shell, with fixed arguments only. */
function spawnAgent(agentPath: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
    return isScript(agentPath)
        ? spawn(`"${agentPath}"`, args, { env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        : spawn(agentPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/** `ngrok version` of one file; undefined when it does not answer like the agent. */
function agentVersion(agentPath: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    return new Promise(resolve => {
        const command = isScript(agentPath) ? `"${agentPath}"` : agentPath;
        execFile(command, ['version'], { env, timeout: VERSION_TIMEOUT_MS, windowsHide: true, shell: isScript(agentPath) }, (error, stdout) => {
            if (error) return resolve(undefined);
            resolve(/ngrok version\s+v?(\d+\.\d+\.\d+[^\s]*)/i.exec(String(stdout))?.[1]);
        });
    });
}

const isFile = (file: string): Promise<boolean> => fs.stat(file).then(stat => stat.isFile(), () => false);

/** The installed ngrok agent: the first file named like the agent that answers `ngrok version`. */
export async function findNgrokAgent(env: NodeJS.ProcessEnv): Promise<{ path: string; version: string } | undefined> {
    const seen = new Set<string>();
    for (const folder of agentFolders(env)) {
        for (const name of agentFileNames(env)) {
            const candidate = path.join(folder, name);
            const key = isWindows ? candidate.toLowerCase() : candidate;
            if (seen.has(key)) continue;
            seen.add(key);
            if (!await isFile(candidate)) continue;
            const version = await agentVersion(candidate, env);
            if (version) return { path: candidate, version };
        }
    }
    return undefined;
}

/** Stops the agent and, on Windows, the processes it started (a shim runs the agent as a grandchild). */
async function killAgent(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    if (isWindows && child.pid) {
        await new Promise<void>(resolve => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
    } else {
        child.kill('SIGTERM');
    }
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5_000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

interface AgentTunnel { public_url?: unknown; proto?: unknown; config?: { addr?: unknown } }

/** The public address of the tunnel forwarding `port`, read from the agent's local API; https first. */
async function readPublicUrl(apiAddress: string, port: number): Promise<string | undefined> {
    const response = await fetch(`http://${apiAddress}/api/tunnels`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return undefined;
    const payload = await response.json() as { tunnels?: AgentTunnel[] };
    const tunnels = (payload.tunnels || []).filter(item => typeof item.public_url === 'string'
        && (typeof item.config?.addr !== 'string' || item.config.addr.endsWith(`:${port}`)));
    const chosen = tunnels.find(item => String(item.public_url).startsWith('https:')) || tunnels[0];
    return chosen ? String(chosen.public_url) : undefined;
}

/**
 * Starts the agent forwarding `127.0.0.1:<port>` (`ngrok http 127.0.0.1:<port> --log stdout --log-format json`). The
 * agent uses its own configured token and picks a free local API address when 4040 is busy; the address is read from
 * its "starting web service" log line, and the public address from that API. `onExit` is told when the agent ends
 * after it opened.
 */
export function startNgrokAgent(agentPath: string, port: number, onExit?: (detail: string) => void): Promise<{ url: string; close(): Promise<void> }> {
    const child = spawnAgent(agentPath, ['http', `127.0.0.1:${port}`, '--log', 'stdout', '--log-format', 'json'], process.env);
    let lastProblem = '';
    let apiAddress: string | undefined;
    let opened = false;
    let closing = false;
    const read = (chunk: Buffer | string): void => {
        for (const line of String(chunk).split(/\r?\n/).map(item => item.trim()).filter(Boolean)) {
            let record: Record<string, unknown> | undefined;
            try {
                const parsed = JSON.parse(line) as unknown;
                record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined;
            } catch {
                lastProblem = line;
                continue;
            }
            if (!record) continue;
            if (record.msg === 'starting web service' && typeof record.addr === 'string') apiAddress = record.addr;
            const level = String(record.lvl || '');
            if (level === 'eror' || level === 'crit' || typeof record.err === 'string' && record.err !== '<nil>') {
                lastProblem = String(record.err && record.err !== '<nil>' ? record.err : record.msg || line);
            }
        }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    const close = async (): Promise<void> => {
        closing = true;
        await killAgent(child);
    };
    return new Promise((resolve, reject) => {
        let settled = false;
        const fail = (detail: string): void => {
            if (settled) return;
            settled = true;
            void close().finally(() => reject(new Error(detail)));
        };
        child.once('error', error => fail(error.message));
        child.once('exit', code => {
            if (!opened) return fail(lastProblem || `exit ${code ?? '?'}`);
            if (!closing) onExit?.(lastProblem || `exit ${code ?? '?'}`);
        });
        const deadline = Date.now() + AGENT_OPEN_TIMEOUT_MS;
        const poll = async (): Promise<void> => {
            if (settled) return;
            if (Date.now() > deadline) return fail(lastProblem || 'timed out waiting for the public address');
            if (apiAddress) {
                const url = await readPublicUrl(apiAddress, port).catch(() => undefined);
                if (url) {
                    opened = true;
                    settled = true;
                    return resolve({ url, close });
                }
            }
            setTimeout(() => void poll(), API_POLL_MS);
        };
        void poll();
    });
}
