import type { OrcaAgent } from './orca-state.ts'
import type { AgentStatus } from './presence-format.ts'

/** A finished turn counts as the user's turn for this long; after that the agent is idle. */
export const YOUR_TURN_MS = 2 * 60_000

/** Orca reports the same states and tool names for every agent, so no agent needs its own rule. */
export function agentStatus(agent: OrcaAgent | null, mode: AgentStatus | null = null, now = Date.now()): AgentStatus {
  if (agent?.state === 'blocked' || agent?.state === 'waiting') return 'waiting'
  // Orca clears the tool when a prompt is sent, so none yet means the agent is still thinking.
  if (agent?.state === 'working') return mode ?? (agent.toolName ? 'working' : 'thinking')
  if (agent?.state === 'done' && now - (agent.stateStartedAt ?? 0) < YOUR_TURN_MS) return 'waiting'
  return 'idle'
}
