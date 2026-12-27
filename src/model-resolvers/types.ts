import type { AgentStatus } from '../presence-format.ts'

export type AgentModelSources = {
  env: (name: string) => string | undefined
  home: string
}

/**
 * Reads one agent's saved session metadata and returns the raw model id for a workspace, or
 * null when none is recorded. May throw on an unreadable log; the caller swallows and logs it.
 */
export type ModelResolver = (worktreePath: string, sources: AgentModelSources) => string | null

export type AgentDetails = {
  /** A mode shown in place of the working status. */
  mode: AgentStatus | null
  /** The reasoning effort, in the agent's own words. */
  effort: string | null
  /**
   * Tokens the session has used: input, output and cache writes. Cache reads are left out,
   * since they repeat the whole conversation on every request.
   */
  tokens: number | null
  /** Prompts the user sent in the session. */
  prompts: number | null
}

/** What else the session log says; same contract as ModelResolver, and an absent field is unknown. */
export type DetailResolver = (worktreePath: string, sources: AgentModelSources) => Partial<AgentDetails>
