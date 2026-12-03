import { execFile } from 'node:child_process';
import path from 'node:path';
import { t } from 'flow-studio-shared';

/** The current user's Run key: no admin rights needed. */
export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** The Run value of the CLI's daemon; packaged hosts pass their app name through `FLOW_DAEMON_RUN_VALUE`. */
export const DEFAULT_RUN_VALUE = 'FlowDaemon';
const RUN_VALUE_PATTERN = /^[A-Za-z0-9 ._-]{1,64}$/;

export function runValueName(env: NodeJS.ProcessEnv = process.env): string {
    const name = env.FLOW_DAEMON_RUN_VALUE?.trim() || DEFAULT_RUN_VALUE;
    if (!RUN_VALUE_PATTERN.test(name)) throw new Error(t('schedule.runValueName', { name }));
    return name;
}

/** The program and leading arguments that start this CLI: `node <script>`, or the executable alone when packaged. */
export function cliInvocation(): { program: string; args: string[] } {
    const script = process.argv[1];
    return script && /\.(c|m)?js$/i.test(script) ? { program: process.execPath, args: [path.resolve(script)] } : { program: process.execPath, args: [] };
}

const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** The Run value: a hidden PowerShell that starts `flow daemon run --logon` (and keeps a custom config directory). */
export function daemonLaunchCommand(env: NodeJS.ProcessEnv = process.env): string {
    const { program, args } = cliInvocation();
    const configDir = env.FLOW_CONFIG_DIR?.trim();
    const runValue = env.FLOW_DAEMON_RUN_VALUE?.trim();
    const prelude = [
        configDir ? `$env:FLOW_CONFIG_DIR=${psQuote(configDir)};` : '',
        runValue ? `$env:FLOW_DAEMON_RUN_VALUE=${psQuote(runValue)};` : ''
    ].join('');
    const call = `& ${[program, ...args, 'daemon', 'run', '--logon'].map(psQuote).join(' ')}`;
    return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "${prelude}${call}"`;
}

function reg(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise(resolve => {
        execFile('reg.exe', args, { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
            const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (error as unknown as { code: number }).code : 1) : 0;
            resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        });
    });
}

function assertWindows(): void {
    if (process.platform !== 'win32') throw new Error(t('schedule.autostartWindowsOnly'));
}

export async function installAutostart(name: string, command: string): Promise<void> {
    assertWindows();
    const result = await reg(['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', command, '/f']);
    if (result.code !== 0) throw new Error(t('schedule.autostartFailed', { detail: result.stderr.trim() || String(result.code) }));
}

/** Resolves false when the value did not exist. */
export async function uninstallAutostart(name: string): Promise<boolean> {
    assertWindows();
    if (await readAutostart(name) === undefined) return false;
    const result = await reg(['delete', RUN_KEY, '/v', name, '/f']);
    if (result.code !== 0) throw new Error(t('schedule.autostartFailed', { detail: result.stderr.trim() || String(result.code) }));
    return true;
}

/** The command stored in the Run value, or undefined when there is none (or not on Windows). */
export async function readAutostart(name: string): Promise<string | undefined> {
    if (process.platform !== 'win32') return undefined;
    const result = await reg(['query', RUN_KEY, '/v', name]);
    if (result.code !== 0) return undefined;
    const line = result.stdout.split(/\r?\n/).find(item => item.trim().startsWith(name) && /REG_SZ/.test(item));
    const match = line?.match(/REG_SZ\s{4}(.*)$/);
    return match ? match[1] : undefined;
}
