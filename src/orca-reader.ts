import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { win32 } from 'node:path'
import {
  parseWorktreePs,
  selectActiveWorktree,
  featuredAgent,
  projectNameFor,
  branchNameFor,
  activityCounts
} from './orca-state.ts'
import type { PresenceState } from './presence-controller.ts'
import { findAgentDetails, findAgentModel } from './agent-model.ts'
import type { AgentDetails } from './model-resolvers/types.ts'
import { agentStatus } from './agent-status.ts'

const ORCA_TIMEOUT_MS = 10_000

/**
 * Windows ships both `orca.exe` and an `orca.cmd` shim; spawn the .exe directly so no
 * shell is involved (a shell would concatenate the arguments and warn on deprecation).
 */
const ORCA_COMMAND = process.platform === 'win32' ? 'orca.exe' : 'orca'

export function pluginCliEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, userHome: string): NodeJS.ProcessEnv {
  return {
    ...env,
    ELECTRON_RUN_AS_NODE: '1',
    // Orca's Windows CLI needs this known folder to find its runtime metadata.
    ...(platform === 'win32' && env.APPDATA === undefined
      ? { APPDATA: win32.join(userHome, 'AppData', 'Roaming') }
      : {})
  }
}

export function runOrcaWorktreePs(command: string = ORCA_COMMAND, cliArgs: string[] = [], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...cliArgs, 'worktree', 'ps', '--json'],
      {
        timeout: ORCA_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        signal,
        env: cliArgs.length ? pluginCliEnv(process.env, process.platform, homedir()) : process.env
      },
      (error, stdout, stderr) => {
        if (error) {
          let cliMessage = ''
          try {
            const response = JSON.parse(stdout)
            if (response?.ok === false && typeof response.error?.message === 'string') {
              cliMessage = response.error.message.trim()
            }
          } catch {}
          const diagnostics = [cliMessage, stderr.trim()].filter(message => message && !error.message.includes(message))
          if (diagnostics.length) error.message += `\n${diagnostics.join('\n')}`
          reject(error)
          return
        }
        resolve(stdout)
      }
    )
  })
}

export async function readPresenceState(
  runWorktreePs: () => Promise<string> = runOrcaWorktreePs,
  resolveRepoUrl?: (path: string) => Promise<string | null>,
  findModel: (agentType: string | null, worktreePath: string | null) => string | null = findAgentModel,
  findDetails: (agentType: string | null, worktreePath: string | null) => AgentDetails = findAgentDetails
): Promise<PresenceState | null> {
  const worktrees = parseWorktreePs(await runWorktreePs())
  if (worktrees === null) return null
  const active = selectActiveWorktree(worktrees)
  const path = typeof active?.path === 'string' ? active.path : null
  const featured = featuredAgent(active)
  const agentType = typeof featured?.agentType === 'string' ? featured.agentType : null
  const details = agentType === null ? null : findDetails(agentType, path)
  return {
    projectName: projectNameFor(active),
    // Why the agent type and not a label: the builder owns naming and art for it.
    agentType,
    model: agentType === null ? null : findModel(agentType, path),
    ...activityCounts(worktrees),
    status: agentStatus(featured, details?.mode ?? null),
    effort: details?.effort ?? null,
    tokens: details?.tokens ?? null,
    prompts: details?.prompts ?? null,
    branchName: branchNameFor(active),
    ...(resolveRepoUrl ? { repoUrl: path ? await resolveRepoUrl(path) : null } : {})
  }
}
