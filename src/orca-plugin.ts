import { tmpdir } from 'node:os'
import { createDiscordIpcClient } from './discord-ipc.ts'
import { createAgentRegistry } from './agent-registry.ts'
import { findAgentDetails, findAgentModel } from './agent-model.ts'
import { loadConfig, readConfigFile, type ConfigFile } from './config.ts'
import { configPath } from './paths.ts'
import { createDiscordPresence } from './discord.ts'
import { readPresenceState, runOrcaWorktreePs } from './orca-reader.ts'
import { readRepoUrl } from './git-remote.ts'
import { createPluginSession, type PluginSession } from './plugin-session.ts'
import type { PresenceRuntimeStatus } from './runtime.ts'
import { bundledCliArgs, pluginDiscordPaths } from './plugin-platform.ts'
import { updateInstalledPlugin, type PluginUpdateResult } from './update.ts'

type Disposable = { dispose(): void }
export type PluginApi = {
  log(message: string): void
  settings: {
    get(key: string): Promise<unknown>
    set(key: string, value: boolean): Promise<unknown>
    onDidChange(handler: (event: { key: string }) => void): Disposable
  }
  commands: { register(id: string, handler: () => Promise<unknown>): Disposable }
  events: { on(event: 'workspace.changed' | 'agent.status.changed', handler: () => void): Disposable }
  host: { call(method: 'statusBar.update', params: Record<string, string>): Promise<unknown> }
}

export function createPluginLifecycle(
  orca: PluginApi,
  legacy: ConfigFile | null,
  startSession: (enabled: boolean, incognito: boolean, signal: AbortSignal,
    onStatus: (status: PresenceRuntimeStatus) => void) => PluginSession,
  updatePlugin: () => Promise<PluginUpdateResult> = () => updateInstalledPlugin(
    process.execPath, bundledCliArgs(process.execPath, process.platform))
): { activate(): Promise<void>; deactivate(): Promise<void> } {
  const readerAbort = new AbortController()
  const report = (error: unknown): void => orca.log(error instanceof Error ? error.message : String(error))
  let session: PluginSession | null = null
  const subscriptions: Disposable[] = []
  let stopping = false
  let starting: Promise<void> | null = null
  let shutdown: Promise<void> | null = null
  let settingsWork = Promise.resolve<unknown>(undefined)
  let updateWork: Promise<void> | null = null
  const queueSetting = (operation: () => Promise<unknown>): Promise<unknown> => {
    const job = settingsWork.then(async () => { if (!stopping) return operation() })
    settingsWork = job.catch(report)
    return job
  }
  const toggleSetting = (key: 'enabled' | 'incognito'): Promise<unknown> => queueSetting(async () => {
    const value = await orca.settings.get(key)
    if (stopping) return
    if (typeof value !== 'boolean' && (key === 'incognito' || value != null)) {
      throw new Error(`${key} setting must be boolean`)
    }
    return orca.settings.set(key, value === false)
  })
  const updateIncognito = (value: boolean): void => {
    if (stopping) return
    void orca.host.call('statusBar.update', {
      id: 'incognito', text: value ? 'Incognito On' : 'Incognito Off',
      tooltip: value ? 'Incognito on: project and repository hidden. Click to turn off.'
        : 'Incognito off: click to hide project and repository.'
    }).catch(report)
  }
  const requestUpdate = async (): Promise<string | undefined> => {
    if (stopping) return
    if (updateWork) return 'An RPC update is already running. See Logs below.'
    orca.log('Checking for RPC updates.')
    // Return before the host command deadline; installation may replace this worker.
    updateWork = Promise.resolve().then(updatePlugin).then(result => {
      if (stopping) return
      const message = result.status === 'updated' ? 'Updated RPC to version ' + result.version + '.'
        : result.status === 'up-to-date' ? 'RPC is up to date (version ' + result.version + ').'
          : 'RPC version ' + result.version + ' is pinned. Install a version tag or branch to follow updates.'
      orca.log(message)
    }).catch(error => {
      if (!stopping) report(error)
    }).finally(() => { updateWork = null })
    return 'Checking for RPC updates. See Logs below.'
  }
  const deactivate = (): Promise<void> => {
    if (shutdown) return shutdown
    stopping = true
    readerAbort.abort()
    const current = session
    session = null
    for (const subscription of subscriptions.splice(0)) {
      try { subscription.dispose() } catch (error) { report(error) }
    }
    shutdown = current?.stop() ?? Promise.resolve()
    return shutdown
  }
  return {
    activate: () => {
      if (starting) return starting
      if (stopping) return Promise.resolve()
      starting = (async () => {
        let incognito = await orca.settings.get('incognito')
        if (stopping) return
        if (incognito == null) {
          const migrated = legacy?.incognito === true
          incognito = migrated
          await orca.settings.set('incognito', migrated)
          if (stopping) return
        }
        if (typeof incognito !== 'boolean') throw new Error('Incognito setting must be boolean')
        const enabled = await orca.settings.get('enabled')
        if (stopping) return
        if (enabled != null && typeof enabled !== 'boolean') throw new Error('Enabled setting must be boolean')
        const current = startSession(enabled !== false, incognito, readerAbort.signal, status => {
          if (stopping) return
          const text = status.paused ? 'RPC paused' : status.discordConnected ? 'RPC' : 'RPC waiting'
          const tooltip = status.paused ? 'Discord Rich Presence paused: click to resume'
            : status.lastError ?? 'Discord Rich Presence: click to pause or resume'
          void orca.host.call('statusBar.update', {
            id: 'presence', text, tooltip
          }).catch(report)
        })
        session = current
        updateIncognito(incognito)
        const refresh = (): void => { if (!stopping) void current.refresh().catch(report) }
        subscriptions.push(orca.commands.register('presence.toggle', () => toggleSetting('enabled')))
        subscriptions.push(orca.commands.register('presence.incognito.toggle', () => toggleSetting('incognito')))
        subscriptions.push(orca.commands.register('presence.update', requestUpdate))
        subscriptions.push(orca.events.on('workspace.changed', refresh))
        subscriptions.push(orca.events.on('agent.status.changed', refresh))
        subscriptions.push(orca.settings.onDidChange(({ key }) => {
          if (key !== 'enabled' && key !== 'incognito') return
          void queueSetting(async () => {
            const value = await orca.settings.get(key)
            if (stopping) return
            if (typeof value !== 'boolean') throw new Error(`${key} setting must be boolean`)
            // Forward privacy intent before a resumed poll finishes; the session orders its own work.
            void (key === 'enabled' ? current.setEnabled(value) : current.setIncognito(value)).catch(report)
            if (key === 'incognito') updateIncognito(value)
          })
        }))
        refresh()
      })().catch(async error => {
        await deactivate().catch(report)
        throw error
      })
      return starting
    },
    deactivate
  }
}

let lifecycle: ReturnType<typeof createPluginLifecycle> | null = null

export default async function activate(orca: PluginApi): Promise<void> {
  const log = (message: string): void => orca.log(message)
  const legacy = readConfigFile(configPath(), log)
  const config = loadConfig({ env: {}, readConfigFile: () => legacy })
  const registry = createAgentRegistry({ overrides: config.agents, log })
  const cliArgs = bundledCliArgs(process.execPath, process.platform)
  const uid = process.getuid?.()
  const runtimeDirectory = process.platform === 'linux'
    ? process.env.XDG_RUNTIME_DIR || (uid === undefined ? undefined : `/run/user/${uid}`)
    : undefined
  const paths = pluginDiscordPaths(process.platform, tmpdir(), runtimeDirectory)
  const current = createPluginLifecycle(orca, legacy, (enabled, incognito, signal, onStatus) => createPluginSession({
    config, registry, enabled, incognito, onStatus, log,
    readState: () => readPresenceState(
      () => runOrcaWorktreePs(process.execPath, cliArgs, signal), path => readRepoUrl(path, signal),
      (agentType, path) => findAgentModel(agentType, path, undefined, registry),
      (agentType, path) => findAgentDetails(agentType, path, undefined, registry, config.showTokens)
    ),
    transport: createDiscordPresence(config.clientId, clientId => createDiscordIpcClient(clientId, paths))
  }), () => updateInstalledPlugin(process.execPath, cliArgs))
  lifecycle = current
  await current.activate()
}

export async function deactivate(): Promise<void> {
  const current = lifecycle
  lifecycle = null
  await current?.deactivate()
}
