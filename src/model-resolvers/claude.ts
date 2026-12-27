import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentModelSources, ModelResolver, ModeResolver } from './types.ts'
import { lastModelIn, MODEL_OVERLAP_BYTES, newestOf, nonEmpty, readLastModel, samePath } from './session-files.ts'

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
const ULTRA_MARKER = /"attachment":\{"type":"ultra_effort_(enter|exit)"/g
const lastUltraMarkerIn = (text: string): string | null => [...text.matchAll(ULTRA_MARKER)].at(-1)?.[1] ?? null

/** Most sessions have no marker at all, so each poll reads only what the log gained since the last one. */
let scanned: { log: string; size: number; marker: string | null } | null = null

export const resolveClaudeMode: ModeResolver = (worktreePath, sources) => {
  const log = sessionFor(worktreePath, sources)
  if (log === null) return null
  const { size } = statSync(log)
  const known = scanned?.log === log && scanned.size <= size ? scanned : null
  const marker = readLastModel(log, lastUltraMarkerIn, known ? Math.max(0, known.size - MODEL_OVERLAP_BYTES) : 0) ?? known?.marker ?? null
  scanned = { log, size, marker }
  return marker === 'enter' ? 'ultracode' : null
}
