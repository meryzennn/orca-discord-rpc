import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '../type-guards.ts'
import type { AgentModelSources, DetailResolver, ModelResolver } from './types.ts'
import { addTokens, lastMatch, lastModelIn, isPrompt, newestOf, nonEmpty, readLastModel, readLastRare, samePath, readTotals } from './session-files.ts'

/** Claude Code names a project folder after its path, with every other character a dash. */
export function claudeProjectSlug(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, '-')
}

function newestClaudeSession(claudeHome: string, worktreePath: string): string | null {
  const projects = join(claudeHome, 'projects')
  if (!existsSync(projects)) {
    return null
  }
  const slug = claudeProjectSlug(worktreePath.replace(/[/\\]+$/, ''))
  const files = readdirSync(projects, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && samePath(entry.name, slug))
    .flatMap((entry) =>
      readdirSync(join(projects, entry.name))
        .filter((name) => name.endsWith('.jsonl'))
        .map((name) => join(projects, entry.name, name))
    )
  return newestOf(files)
}

const sessionFor = (worktreePath: string, sources: AgentModelSources): string | null =>
  newestClaudeSession(nonEmpty(sources.env('CLAUDE_CONFIG_DIR')) ?? join(sources.home, '.claude'), worktreePath)

export const resolveClaudeModel: ModelResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  return log === null ? null : readLastModel(log, lastModelIn)
}

/** Claude Code logs one of these when Ultracode turns on or off; quoted copies are escaped and never match. */
const lastUltraMarkerIn = lastMatch(/"attachment":\{"type":"ultra_effort_(enter|exit)"/g)

/** Why parsed: a tool call can carry an "effort" argument of its own. */
function lastEffortIn(text: string): string | null {
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"effort"')) continue
    try {
      const entry: unknown = JSON.parse(line)
      if (isRecord(entry) && entry.type === 'assistant' && typeof entry.effort === 'string') return entry.effort
    } catch {
      // A reverse-read block may start or end partway through a JSONL record.
    }
  }
  return null
}

export const claudeDetails: DetailResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  if (log === null) return {}
  return {
    mode: readLastRare(log, 'ultra', lastUltraMarkerIn) === 'enter' ? 'ultracode' : null,
    effort: readLastRare(log, 'effort', lastEffortIn),
    ...readTotals(log, (entry) => {
      const { type, message, uuid } = entry
      if (!isRecord(message)) return null
      if (type === 'user') {
        return !entry.isMeta && !entry.isSidechain && !entry.isCompactSummary && isPrompt(message.content) ? 'prompt' : null
      }
      return type === 'assistant' && isRecord(message.usage)
        ? { id: message.id ?? uuid, tokens: addTokens(message.usage, 'input_tokens', 'output_tokens', 'cache_creation_input_tokens') }
        : null
    })
  }
}
