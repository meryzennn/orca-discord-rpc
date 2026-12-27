import { join } from 'node:path'
import type { AgentModelSources, ModelResolver, ModeResolver } from './types.ts'
import { lastModelIn, newestWorkspaceSession, nonEmpty, readLastModel } from './session-files.ts'

const sessionFor = (worktreePath: string, sources: AgentModelSources): string | null =>
  newestWorkspaceSession(join(nonEmpty(sources.env('CODEX_HOME')) ?? join(sources.home, '.codex'), 'sessions'), worktreePath, 'codex')

/** Codex writes the effort of each turn next to its model. */
const EFFORT_FIELD = /"effort":"([^"]+)"/g
const lastEffortIn = (text: string): string | null => [...text.matchAll(EFFORT_FIELD)].at(-1)?.[1] ?? null

export const resolveCodexMode: ModeResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  const effort = log === null ? null : readLastModel(log, lastEffortIn)
  return effort === 'ultra' || effort === 'persistent' ? effort : null
}

export const resolveCodexModel: ModelResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  return log === null ? null : readLastModel(log, lastModelIn)
}
