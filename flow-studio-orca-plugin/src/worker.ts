// Opens Flow Studio in an Orca browser tab. One `flow serve` runs per folder and is reused by
// later opens; the launcher finds the running servers, so they survive a worker restart and stop
// with "Flow: Stop Studio" or when the plugin is disabled.
// Orca transpiles this file when it loads: no build step.
import type { OrcaWorkerApi } from 'orca/worker'
import { processStudioLauncher, sameFolder, studioUrl, type StudioLauncher } from './studio-launcher'

const STATUS_ITEM = 'studio'
const STATUS_TEXT = 'Flow'
const STATUS_TOOLTIP = 'Open Flow Studio in a tab'

export class StudioFolderError extends Error {}

/** Where the tab opens (the focused local workspace) and whose flows it shows (the setting,
 *  else that same workspace). */
export async function resolveStudioTarget(orca: OrcaWorkerApi): Promise<{ workspacePath: string; folder: string }> {
  const context = await orca.host.call('workspace.readContext')
  if (!context?.workspaceId) {
    throw new StudioFolderError('Focus a workspace in Orca: the Studio opens as a tab of it.')
  }
  const { workspaces } = await orca.host.call('workspace.list', {})
  const workspace = workspaces.find((candidate) => candidate.id === context.workspaceId)
  if (!workspace) {
    throw new StudioFolderError('Orca did not say where the focused workspace is.')
  }
  if (workspace.hostId !== null && workspace.hostId !== 'local') {
    throw new StudioFolderError('Flow Studio runs only for workspaces on this computer.')
  }
  const configured = String((await orca.settings.get('workspaceFolder')) ?? '').trim()
  return { workspacePath: workspace.path, folder: configured || workspace.path }
}

export function createStudioPlugin(launcher: StudioLauncher) {
  let orcaApi: OrcaWorkerApi | undefined

  /** The status bar item is the only feedback a press on it gets, so failures show there. */
  const showStatus = (running: number, failure?: string) => {
    if (!orcaApi) return
    const update = failure
      ? { id: STATUS_ITEM, text: `${STATUS_TEXT}: error`, tone: 'danger' as const, tooltip: failure }
      : {
          id: STATUS_ITEM,
          text: STATUS_TEXT,
          tone: running ? ('accent' as const) : ('neutral' as const),
          tooltip: running ? `Flow Studio running for ${running} folder(s). Click to open a tab.` : STATUS_TOOLTIP
        }
    void orcaApi.host.call('statusBar.update', update).catch(() => undefined)
  }

  const stopAll = async (): Promise<number> => {
    const studios = await launcher.list()
    for (const studio of studios) await launcher.stop(studio)
    showStatus(0)
    return studios.length
  }

  const activate = (orca: OrcaWorkerApi): void => {
    orcaApi = orca

    orca.commands.register('flow.openStudio', async () => {
      let running = 0
      try {
        const { workspacePath, folder } = await resolveStudioTarget(orca)
        const flowCommand = String((await orca.settings.get('flowCommand')) ?? '').trim() || 'flow'
        const studios = await launcher.list()
        running = studios.length
        let studio = studios.find((candidate) => sameFolder(candidate.folder, folder))
        if (!studio) {
          studio = await launcher.start(folder, flowCommand)
          running += 1
        }
        await launcher.openTab(studioUrl(studio), workspacePath)
        showStatus(running)
        return `Flow Studio opened for ${folder}.`
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        orca.log(`open failed: ${message}`)
        showStatus(running, message)
        await orca.host.call('notifications.show', { title: 'Flow Studio', body: message }).catch(() => undefined)
        return message
      }
    })

    orca.commands.register('flow.stopStudio', async () => {
      const count = await stopAll()
      return count ? `Stopped ${count} Flow Studio server(s).` : 'No Flow Studio server was running.'
    })
  }

  return { activate, deactivate: stopAll }
}

const plugin = createStudioPlugin(processStudioLauncher)

export default plugin.activate
export const deactivate = plugin.deactivate
