import { join } from 'node:path'
import { isRecord } from '../type-guards.ts'
import type { AgentModelSources, DetailResolver, ModelResolver } from './types.ts'
import { addTokens, isPrompt, lastMatch, newestWorkspaceSession, nonEmpty, readLastModel, readLastRare, readTotals } from './session-files.ts'

/**
 * Why not a plain "model" scan: OMP records model changes as their own entries, separately
 * from replies, and logs auxiliary usage (such as a judge model) that must not replace the
 * conversation model.
 */
function lastOmpModelIn(text: string): string | null {
  let last: string | null = null
  for (const line of text.split('\n')) {
    try {
      const entry: unknown = JSON.parse(line)
      if (entry === null || typeof entry !== 'object' || !('type' in entry)) continue
      let model: unknown = null
      // Pi, which OMP is a fork of, names the field modelId.
      if (entry.type === 'model_change') model = 'model' in entry ? entry.model : 'modelId' in entry ? entry.modelId : null
      else if (entry.type === 'message' && 'message' in entry) {
        const message = entry.message
        if (message !== null && typeof message === 'object' && 'role' in message &&
          message.role === 'assistant' && 'model' in message) model = message.model
      }
      if (typeof model === 'string' && model.trim() && !model.startsWith('<')) last = model
    } catch {
      // A reverse-read block may start or end partway through a JSONL record.
    }
  }
  return last
}

const sessionFor = (home: string, worktreePath: string, sources: AgentModelSources): string | null => {
  const agentDir = nonEmpty(sources.env('PI_CODING_AGENT_DIR')) ?? join(sources.home, home, 'agent')
  return newestWorkspaceSession(join(agentDir, 'sessions'), worktreePath, 'omp')
}

const modelFrom = (home: string): ModelResolver => (worktreePath, sources) => {
  const log = sessionFor(home, worktreePath, sources)
  return log === null ? null : readLastModel(log, lastOmpModelIn)
}

const lastThinkingLevelIn = lastMatch(/"type":"thinking_level_change"[^\n]*?"thinkingLevel":"([^"]+)"/g)

const detailsFrom = (home: string): DetailResolver => (worktreePath, sources) => {
  const log = sessionFor(home, worktreePath, sources)
  if (log === null) return {}
  return {
    effort: readLastRare(log, 'effort', lastThinkingLevelIn),
    ...readTotals(log, ({ type, message, id }) => {
      if (type !== 'message' || !isRecord(message)) return null
      if (message.role === 'user') return isPrompt(message.content) ? 'prompt' : null
      return message.role === 'assistant' && isRecord(message.usage)
        ? { id, tokens: addTokens(message.usage, 'input', 'output', 'cacheWrite') }
        : null
    })
  }
}

export const resolveOmpModel = modelFrom('.omp')
export const ompDetails = detailsFrom('.omp')
export const resolvePiModel = modelFrom('.pi')
export const piDetails = detailsFrom('.pi')
