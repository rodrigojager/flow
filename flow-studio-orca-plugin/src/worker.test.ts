// Runs the worker's commands as Orca would, with a launcher that starts no process.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { isStudioToken, orcaErrorMessage, parseStudioCommandLine, processStudioLauncher, quoteForCmd, type Studio, type StudioLauncher } from './studio-launcher'
import { createStudioPlugin } from './worker'

const CAPABILITIES = ['workspace:read', 'notifications:show', 'settings:own']
const COMMANDS = ['flow.openStudio', 'flow.stopStudio']

type FakeLauncher = StudioLauncher & { running: Studio[]; started: string[]; opened: string[] }

/** Keeps the "running" servers in memory, as the process table would. */
function fakeLauncher(running: Studio[] = []): FakeLauncher {
  const started: string[] = []
  const opened: string[] = []
  return {
    running,
    started,
    opened,
    async start(folder: string) {
      started.push(folder)
      const studio = { folder, port: 1000 + started.length, token: `t${started.length}` }
      running.push(studio)
      return studio
    },
    async list() { return [...running] },
    async stop(studio: Studio) { running.splice(running.indexOf(studio), 1) },
    async openTab(url: string, workspacePath: string) { opened.push(`${workspacePath} ${url}`) }
  }
}

const focusedWorkspace = (hostId: string | null = 'local') => ({
  'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'flows', terminals: [] },
  'workspace.list': {
    workspaces: [{ id: 'w1', kind: 'folder', name: 'flows', path: 'D:\\flows', branch: null, hostId }],
    truncated: false
  }
})

async function mount(launcher: FakeLauncher, options: Parameters<typeof mockHost>[0] = {}) {
  const plugin = createStudioPlugin(launcher)
  const host = mockHost({ capabilities: CAPABILITIES, ...options })
  return mountWorker({ default: plugin.activate, deactivate: plugin.deactivate }, { host, commands: COMMANDS })
}

const lastStatus = (worker: Awaited<ReturnType<typeof mount>>) =>
  worker.host.calls.filter((call) => call.method === 'statusBar.update').at(-1)?.params as { tone?: string; tooltip?: string }

test('opens the Studio for the focused workspace and reuses its server', async () => {
  const launcher = fakeLauncher()
  const worker = await mount(launcher, { results: focusedWorkspace() })
  assert.equal(await worker.command('flow.openStudio'), 'Flow Studio opened for D:\\flows.')
  await worker.command('flow.openStudio')
  assert.deepEqual(launcher.started, ['D:\\flows'])
  assert.deepEqual(launcher.opened, [
    'D:\\flows http://127.0.0.1:1001/?token=t1&skin=orca',
    'D:\\flows http://127.0.0.1:1001/?token=t1&skin=orca'
  ])
  assert.equal(lastStatus(worker).tone, 'accent')
  await worker.deactivate()
  assert.deepEqual(launcher.running, [])
})

test('reuses a server an earlier worker started', async () => {
  const launcher = fakeLauncher([{ folder: 'd:\\FLOWS', port: 4000, token: 'old' }])
  const worker = await mount(launcher, { results: focusedWorkspace() })
  await worker.command('flow.openStudio')
  assert.deepEqual(launcher.started, [])
  assert.deepEqual(launcher.opened, ['D:\\flows http://127.0.0.1:4000/?token=old&skin=orca'])
  await worker.deactivate()
})

test('the configured folder wins, and the tab still opens in the focused workspace', async () => {
  const launcher = fakeLauncher()
  const worker = await mount(launcher, { results: focusedWorkspace(), settings: { workspaceFolder: 'E:\\my flows' } })
  await worker.command('flow.openStudio')
  assert.deepEqual(launcher.started, ['E:\\my flows'])
  assert.deepEqual(launcher.opened, ['D:\\flows http://127.0.0.1:1001/?token=t1&skin=orca'])
  await worker.deactivate()
})

test('explains on the status bar instead of starting when no local workspace is focused', async () => {
  const launcher = fakeLauncher()
  const remote = await mount(launcher, { results: focusedWorkspace('ssh:box') })
  assert.equal(await remote.command('flow.openStudio'), 'Flow Studio runs only for workspaces on this computer.')
  await remote.deactivate()

  const none = await mount(launcher, { results: { 'workspace.readContext': null } })
  assert.match(String(await none.command('flow.openStudio')), /Focus a workspace in Orca/)
  assert.equal(none.host.callsOf('notifications.show').length, 1)
  assert.equal(lastStatus(none).tone, 'danger')
  assert.match(String(lastStatus(none).tooltip), /Focus a workspace in Orca/)
  assert.deepEqual(none.refusals, [])
  assert.deepEqual(launcher.started, [])
  await none.deactivate()
})

test('stop ends every running server', async () => {
  const launcher = fakeLauncher()
  const worker = await mount(launcher, { results: focusedWorkspace() })
  assert.equal(await worker.command('flow.stopStudio'), 'No Flow Studio server was running.')
  await worker.command('flow.openStudio')
  assert.equal(await worker.command('flow.stopStudio'), 'Stopped 1 Flow Studio server(s).')
  assert.deepEqual(launcher.running, [])
  await worker.deactivate()
})

test('reads a server back from its command line, and only the ones this plugin started', () => {
  const shell = 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c "flow serve --workspace "D:\\my flows" --port 52170 --token orca-flow-studio-Ab_9-x""'
  assert.deepEqual(parseStudioCommandLine(shell), { folder: 'D:\\my flows', port: 52170, token: 'orca-flow-studio-Ab_9-x' })
  const node = '"node" "C:\\npm\\flow-studio-cli\\lib\\index.js" serve --workspace D:\\flow --port 61757 --token orca-flow-studio-zz'
  assert.deepEqual(parseStudioCommandLine(node), { folder: 'D:\\flow', port: 61757, token: 'orca-flow-studio-zz' })
  assert.equal(parseStudioCommandLine('node index.js serve --workspace D:\\flow --port 4790 --token handmade'), undefined)
})

test('a failed tab shows the CLI error message, not its whole JSON answer', () => {
  const answer = JSON.stringify({ ok: false, error: { code: 'selector_not_found', message: 'No Orca workspace matched.' } })
  assert.equal(orcaErrorMessage(answer), 'No Orca workspace matched.')
  assert.equal(orcaErrorMessage('plain failure\n'), 'plain failure')
})

test('quotes cmd arguments that hold spaces or shell characters', () => {
  assert.equal(quoteForCmd('serve'), 'serve')
  assert.equal(quoteForCmd('D:\\my flows'), '"D:\\my flows"')
  assert.equal(quoteForCmd('a&b'), '"a&b"')
})

// A forged token once widened the process search to every process, and stop ended them all (Orca included).
test('stop refuses a token this plugin could not have generated, before listing any process', async () => {
  assert.equal(isStudioToken('orca-flow-studio-Ab_9-xYz0'), true)
  for (const forged of ["x*' ; Write-Output PWNED ; '", 'orca-flow-studio-', 'orca-flow-studio-ab*', 'orca-flow-studio-abcdefgh"; calc']) {
    assert.equal(isStudioToken(forged), false, forged)
    await assert.rejects(processStudioLauncher.stop({ folder: 'x', port: 1, token: forged }), /Not a Flow Studio server token/)
  }
})
