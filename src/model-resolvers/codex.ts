import { join } from 'node:path'
import { isRecord } from '../type-guards.ts'
import type { AgentModelSources, DetailResolver, ModelResolver } from './types.ts'
import { addTokens, isPrompt, lastMatch, lastModelIn, newestWorkspaceSession, nonEmpty, readLastModel, readLastRare, readTotals } from './session-files.ts'

const sessionFor = (worktreePath: string, sources: AgentModelSources): string | null =>
  newestWorkspaceSession(join(nonEmpty(sources.env('CODEX_HOME')) ?? join(sources.home, '.codex'), 'sessions'), worktreePath, 'codex')

/** Codex writes the effort of each turn next to its model. */
const lastEffortIn = lastMatch(/"effort":"([^"]+)"/g)

export const resolveCodexModel: ModelResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  return log === null ? null : readLastModel(log, lastModelIn)
}

/** Codex keeps a running total for the session; its input includes cache reads. */
const lastUsageIn = lastMatch(/"total_token_usage":(\{[^{}]*\})/g)

function tokensIn(log: string): number | null {
  const json = readLastRare(log, 'tokens', lastUsageIn)
  if (json === null) return null
  const usage = JSON.parse(json) as Record<string, unknown>
  return Math.max(0, addTokens(usage, 'input_tokens', 'output_tokens') - addTokens(usage, 'cached_input_tokens')) || null
}

export const codexDetails: DetailResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  if (log === null) return {}
  const effort = readLastModel(log, lastEffortIn)
  const { prompts } = readTotals(log, ({ type, payload }) =>
    type === 'response_item' && isRecord(payload) && payload.role === 'user' && isPrompt(payload.content) ? 'prompt' : null)
  return { mode: effort === 'ultra' || effort === 'persistent' ? effort : null, effort, prompts, tokens: tokensIn(log) }
}
