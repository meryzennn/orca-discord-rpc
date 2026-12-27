import { sessionText, type AgentStatus } from './presence-format.ts'
import { buildActivity, type PresenceActivity, type PresenceInput } from './presence.ts'

export type PresenceState = {
  projectName: string | null
  /** The agent shown on the first line: the one that most recently entered its state. */
  agentType: string | null
  /** The featured agent's model, when its session log names it. */
  model?: string | null
  /** Agent rows with state working across every workspace. */
  runningAgentCount: number
  /** Workspaces containing at least one working agent, across the snapshot. */
  activeWorkspaceCount: number
  /** What the featured agent is doing; working when absent. */
  status?: AgentStatus
  /** The featured agent's reasoning effort, when its session log records it. */
  effort?: string | null
  /** Tokens the featured agent's session has used, when its session log records them. */
  tokens?: number | null
  /** Prompts the user sent in that session, when its log records them. */
  prompts?: number | null
  /** Shown as the branch icon's tooltip. */
  branchName: string | null
  repoUrl?: string | null
}

export type PresenceControllerDeps = {
  readState: () => Promise<PresenceState | null>
  /** Resolves false when the update did not reach Discord (not running yet), so the next tick retries. */
  apply: (activity: PresenceActivity) => Promise<boolean>
  clear: () => Promise<boolean>
  /** Bumps on every socket drop, so a restarted Discord gets the current state re-pushed. */
  connectionEpoch?: () => number
  /** Whether the bundled art is uploaded to the Discord application. */
  useUploadedArt?: boolean
  buildActivity?: (input: PresenceInput) => PresenceActivity
  now?: () => Date
}

export type PresenceController = {
  poll: () => Promise<void>
  /**
   * Forgets what was last sent, so the next poll pushes again.
   * Why: an activity that was cleared — by a pause, a stop, or Discord restarting — is
   * no longer displayed, so the unchanged state must be sent a second time.
   * Preserve the session clock for presentation-only changes such as privacy toggles.
   */
  reset: (preserveSession?: boolean) => void
}

/** New session totals alone are sent at most this often: Discord allows about 5 updates per 20 seconds. */
const TOTALS_REFRESH_MS = 10_000

/**
 * Dedups polling into Discord updates while keeping the elapsed session clock.
 *
 * A failed apply is deliberately not remembered: Discord is often started after Orca,
 * and a remembered failure would leave the profile blank until the state changed.
 */
export function createPresenceController(deps: PresenceControllerDeps): PresenceController {
  const now = deps.now ?? (() => new Date())
  let lastKey: string | null = null
  let lastTotals = ''
  let lastPushAt = 0
  let sessionStartedAt: Date | null = null
  let lastEpoch = deps.connectionEpoch?.() ?? 0

  return {
    async poll(): Promise<void> {
      // Why: after a reconnect the activity Discord holds is gone, so the same state must count as new.
      const epoch = deps.connectionEpoch?.() ?? lastEpoch
      if (epoch !== lastEpoch) {
        lastEpoch = epoch
        lastKey = null
      }

      let state: PresenceState | null
      try {
        state = await deps.readState()
      } catch {
        // Why swallowed: the Orca CLI may be missing or mid-update; the next tick retries.
        return
      }

      if (!state) {
        if (lastKey === '__none__') {
          return
        }
        if (await deps.clear().catch(() => false)) {
          lastKey = '__none__'
          sessionStartedAt = null
        }
        return
      }

      const key = JSON.stringify({
        project: state.projectName,
        agent: state.agentType,
        model: state.model ?? null,
        effort: state.effort ?? null,
        count: state.runningAgentCount,
        workspaces: state.activeWorkspaceCount,
        status: state.status ?? null,
        branch: state.branchName,
        repo: state.repoUrl ?? null
      })
      const totals = sessionText(state)
      if (key === lastKey && (totals === lastTotals || now().getTime() - lastPushAt < TOTALS_REFRESH_MS)) {
        return
      }

      const startedAt = sessionStartedAt ?? now()
      const activity = (deps.buildActivity ?? buildActivity)({
        projectName: state.projectName,
        agentType: state.agentType,
        model: state.model ?? null,
        runningAgentCount: state.runningAgentCount,
        activeWorkspaceCount: state.activeWorkspaceCount,
        status: state.status,
        effort: state.effort ?? null,
        tokens: state.tokens ?? null,
        prompts: state.prompts ?? null,
        branchName: state.branchName,
        repoUrl: state.repoUrl ?? null,
        startedAt,
        ...(deps.useUploadedArt !== undefined ? { useUploadedArt: deps.useUploadedArt } : {})
      })
      if (await deps.apply(activity).catch(() => false)) {
        lastKey = key
        lastTotals = totals
        lastPushAt = now().getTime()
        sessionStartedAt = startedAt
      }
    },
    reset(preserveSession = false): void {
      lastKey = null
      if (!preserveSession) sessionStartedAt = null
    }
  }
}
