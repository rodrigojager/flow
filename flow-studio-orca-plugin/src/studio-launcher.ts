// Starts, finds and stops the `flow serve` processes this plugin owns, and opens a Studio address
// in an Orca browser tab. Everything here touches processes or the network; the worker gets it as
// a dependency so its tests can replace it.
//
// The process table is the state: each server's token starts with TOKEN_PREFIX, and its folder,
// port and token are read back from its command line. Orca can restart the plugin worker without
// calling `deactivate`, which leaves the servers running; reading them back lets the next worker
// reuse and stop them.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'

const TOKEN_PREFIX = 'orca-flow-studio-'
const READY_TIMEOUT_MS = 30_000
const READY_POLL_MS = 250
const OUTPUT_TAIL_CHARS = 2_000

export type Studio = {
  readonly folder: string
  readonly port: number
  readonly token: string
}

export type StudioLauncher = {
  /** Starts `flow serve` for `folder` and resolves once it answers. */
  readonly start: (folder: string, flowCommand: string) => Promise<Studio>
  /** Every server this plugin started that is still running, whichever worker started it. */
  readonly list: () => Promise<Studio[]>
  readonly stop: (studio: Studio) => Promise<void>
  /** Opens `url` in a browser tab of the Orca workspace at `workspacePath`. */
  readonly openTab: (url: string, workspacePath: string) => Promise<void>
}

const isWindows = process.platform === 'win32'

/** The Studio address, with its session token and Orca's look (`skin=orca`), so the tab looks like part of Orca. */
export const studioUrl = (studio: Studio) => `http://127.0.0.1:${studio.port}/?token=${studio.token}&skin=orca`

/** Whether two folder paths name the same folder (case-insensitive on Windows). */
export function sameFolder(a: string, b: string): boolean {
  const normalize = (path: string) => (isWindows ? resolve(path).toLowerCase() : resolve(path))
  return normalize(a) === normalize(b)
}

/** Quotes one argument for the `cmd.exe` line Node builds with `shell: true`. */
export function quoteForCmd(argument: string): string {
  return /[\s"&|<>^()]/.test(argument) ? `"${argument.replace(/"/g, '""')}"` : argument
}

/** The server a `flow serve` command line describes, when this plugin started it. */
export function parseStudioCommandLine(commandLine: string): Studio | undefined {
  const token = new RegExp(`--token\\s+"?(${TOKEN_PREFIX}[A-Za-z0-9_-]+)`).exec(commandLine)?.[1]
  const port = /--port\s+"?(\d+)/.exec(commandLine)?.[1]
  const folderMatch = /--workspace\s+(?:"([^"]*)"|(\S+))/.exec(commandLine)
  const folder = folderMatch?.[1] ?? folderMatch?.[2]
  if (!token || !port || !folder || !/\bserve\b/.test(commandLine)) return undefined
  return { folder, port: Number(port), token }
}

/** `flow` is an npm shim (`flow.cmd`) on Windows, which only a shell can start. `flow serve`
 *  opens `flow.graph.json` of its working folder, which must be inside the workspace. */
function spawnFlow(flowCommand: string, args: string[], folder: string): ChildProcess {
  const options: SpawnOptions = { cwd: folder, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  if (!isWindows) return spawn(flowCommand, args, options)
  return spawn([flowCommand, ...args].map(quoteForCmd).join(' '), { ...options, shell: true })
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })
}

const delay = (ms: number) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms))

async function isAnswering(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(READY_POLL_MS * 4) })
    return response.ok
  } catch {
    return false
  }
}

function runCommand(command: string, args: string[], env?: Record<string, string>): Promise<{ code: number | null; output: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.once('error', reject)
    child.once('close', (code) => resolveRun({ code, output }))
  })
}

/** Whether `token` has the shape of a session token this plugin generates. */
export function isStudioToken(token: string): boolean {
  return new RegExp(`^${TOKEN_PREFIX}[A-Za-z0-9_-]{8,}$`).test(token)
}

const STUDIO_MARKER = `--token ${TOKEN_PREFIX}`

/**
 * Every process that runs a server this plugin started (the shell and the node process both), with the server its
 * command line describes. The search text is a constant handed to PowerShell through the environment and compared
 * literally, so no value is ever interpolated into the script.
 */
async function studioProcesses(): Promise<{ pid: number; studio: Studio }[]> {
  let entries: { pid: number; commandLine: string }[]
  if (isWindows) {
    const script = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:FLOW_STUDIO_MARKER) -and $_.ProcessId -ne $PID } | ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }'
    const { output } = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { FLOW_STUDIO_MARKER: STUDIO_MARKER })
    entries = parseProcessLines(output, '\t')
  } else {
    const { output } = await runCommand('ps', ['-eo', 'pid=,args='])
    entries = parseProcessLines(output, ' ').filter((entry) => entry.commandLine.includes(STUDIO_MARKER))
  }
  return entries.flatMap(({ pid, commandLine }) => {
    const studio = parseStudioCommandLine(commandLine)
    return studio ? [{ pid, studio }] : []
  })
}

function parseProcessLines(output: string, separator: string): { pid: number; commandLine: string }[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim()
    const at = trimmed.indexOf(separator)
    const pid = Number(trimmed.slice(0, at))
    return at > 0 && Number.isInteger(pid) ? [{ pid, commandLine: trimmed.slice(at + 1) }] : []
  })
}

async function killProcessTree(pid: number): Promise<void> {
  if (isWindows) await runCommand('taskkill', ['/pid', String(pid), '/T', '/F'])
  else await runCommand('kill', [String(pid)])
}

/** The Orca CLI that ships next to the running Orca, or the one on PATH. */
function orcaExecutable(): string {
  const bundled = join(dirname(process.execPath), 'resources', 'bin', isWindows ? 'orca.exe' : 'orca')
  return existsSync(bundled) ? bundled : 'orca'
}

/** The `error.message` of the CLI's JSON answer, or its raw output when it is not JSON. */
export function orcaErrorMessage(output: string): string {
  try {
    const message = JSON.parse(output)?.error?.message
    if (typeof message === 'string' && message) return message
  } catch {
    // not JSON: fall through to the raw output
  }
  return output.trim()
}

export const processStudioLauncher: StudioLauncher = {
  async start(folder, flowCommand) {
    const studio: Studio = { folder, port: await freePort(), token: TOKEN_PREFIX + randomBytes(24).toString('base64url') }
    const child = spawnFlow(flowCommand, ['serve', '--workspace', folder, '--port', String(studio.port), '--token', studio.token], folder)
    let output = ''
    const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-OUTPUT_TAIL_CHARS) }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    let spawnError: Error | undefined
    child.once('error', (error) => { spawnError = error })

    const deadline = Date.now() + READY_TIMEOUT_MS
    while (!(await isAnswering(`http://127.0.0.1:${studio.port}/`))) {
      if (spawnError || child.exitCode !== null) {
        throw new Error(`Flow Studio did not start (${spawnError?.message ?? `exit code ${child.exitCode}`}). ${output.trim()}`)
      }
      if (Date.now() > deadline) {
        await this.stop(studio)
        throw new Error(`Flow Studio did not answer within ${READY_TIMEOUT_MS / 1000} s. ${output.trim()}`)
      }
      await delay(READY_POLL_MS)
    }
    return studio
  },

  async list() {
    const byToken = new Map<string, Studio>()
    for (const { studio } of await studioProcesses()) byToken.set(studio.token, studio)
    return [...byToken.values()]
  },

  // Ends only processes whose command line, read back, carries exactly this token: the shell and the node process
  // both do, and ending each tree ends both. A token of any other shape is refused before anything is listed.
  async stop(studio) {
    if (!isStudioToken(studio.token)) throw new Error('Not a Flow Studio server token.')
    for (const { pid, studio: running } of await studioProcesses()) {
      if (running.token === studio.token) await killProcessTree(pid)
    }
  },

  // The CLI resolves `active` from its own working folder, which for a plugin worker is Orca's
  // install folder; naming the workspace by path is what reaches the focused one.
  async openTab(url, workspacePath) {
    const { code, output } = await runCommand(orcaExecutable(), ['tab', 'create', '--url', url, '--worktree', `path:${workspacePath}`, '--focus', '--json'])
    if (code !== 0) throw new Error(`Orca could not open the tab: ${orcaErrorMessage(output)}`)
  }
}
