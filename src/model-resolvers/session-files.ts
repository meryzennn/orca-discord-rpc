import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isRecord } from '../type-guards.ts'

/** Scan backwards in small blocks so long turns don't hide their model metadata. */
export const TAIL_BYTES = 64 * 1024
export const MODEL_OVERLAP_BYTES = 1024
/** Why so small: Codex writes the folder near the start of its first line. */
const HEAD_BYTES = 16 * 1024
/** Only recent sessions can be live; avoid reading every stored transcript. */
const SESSIONS_SCANNED = 50

/** Matches only a real JSON key; a model name quoted inside a message is escaped and never matches. */
const MODEL_FIELD = /"model":"([^"]+)"/g
const CWD_FIELD = /"cwd":("(?:[^"\\]|\\.)*")/

const IS_WINDOWS = process.platform === 'win32'

export function lastModelIn(text: string): string | null {
  let last: string | null = null
  for (const match of text.matchAll(MODEL_FIELD)) {
    const value = match[1] ?? ''
    // Why skipped: Claude Code marks its own injected messages as "<synthetic>".
    if (!value.startsWith('<')) {
      last = value
    }
  }
  return last
}

export function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined
}

/** Why case-insensitive only on Windows: there one folder can appear as both D: and d:. */
export function samePath(a: string, b: string): boolean {
  return IS_WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function newestOf(files: string[]): string | null {
  let best: string | null = null
  let bestAt = -Infinity
  for (const file of files) {
    const at = statSync(file).mtimeMs
    if (at > bestAt) {
      best = file
      bestAt = at
    }
  }
  return best
}

/** Newest recent session whose recorded `cwd` is the workspace, for the Codex and OMP layouts. */
export function newestWorkspaceSession(sessions: string, worktreePath: string, layout: 'codex' | 'omp'): string | null {
  if (!existsSync(sessions)) {
    return null
  }
  const wanted = normalizePath(worktreePath)
  const names = layout === 'codex'
    ? readdirSync(sessions, { recursive: true, encoding: 'utf8' })
      .filter(name => basename(name).startsWith('rollout-') && name.endsWith('.jsonl'))
    : readdirSync(sessions, { withFileTypes: true }).flatMap(bucket => bucket.isDirectory()
      ? readdirSync(join(sessions, bucket.name), { withFileTypes: true })
        .filter(file => file.isFile() && file.name.endsWith('.jsonl'))
        .map(file => join(bucket.name, file.name))
      : [])
  const recent = names
    .map((name) => {
      const file = join(sessions, name)
      return { file, at: statSync(file).mtimeMs }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, SESSIONS_SCANNED)
  for (const { file } of recent) {
    const cwd = CWD_FIELD.exec(readSlice(file, 'head', HEAD_BYTES))?.[1]
    if (cwd !== undefined && samePath(normalizePath(JSON.parse(cwd) as string), wanted)) {
      return file
    }
  }
  return null
}

/** Searches backwards from the end of the file, down to byte `from`. */
export function readLastModel(path: string, parse: (text: string) => string | null, from = 0): string | null {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const buffer = Buffer.alloc(Math.min(size - from, TAIL_BYTES))
    let position = Math.max(from, size - TAIL_BYTES)
    while (true) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - position), position)
      const model = parse(buffer.toString('utf8', 0, read))
      if (model !== null || position === from) return model
      // Overlap keeps an identifier split across block boundaries intact.
      position = Math.max(from, position - TAIL_BYTES + MODEL_OVERLAP_BYTES)
    }
  } finally { closeSync(fd) }
}

function readSlice(path: string, end: 'head' | 'tail', bytes: number): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const length = Math.min(bytes, size)
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, end === 'tail' ? size - length : 0)
    return buffer.toString('utf8', 0, read)
  } finally {
    closeSync(fd)
  }
}

const lastFound = new Map<string, { size: number; value: string | null }>()

/**
 * readLastModel for a rare record that may be missing or far back: a poll reads only what the
 * append-only log gained since the last one. `name` separates different searches of one log.
 */
export function readLastRare(log: string, name: string, parse: (text: string) => string | null): string | null {
  const key = `${name}:${log}`
  const { size } = statSync(log)
  const seen = lastFound.get(key)
  const known = seen && seen.size <= size ? seen : null
  const value = readLastModel(log, parse, known ? Math.max(0, known.size - MODEL_OVERLAP_BYTES) : 0) ?? known?.value ?? null
  lastFound.set(key, { size, value })
  return value
}

/** The first capture group of the last match. */
export function lastMatch(pattern: RegExp): (text: string) => string | null {
  return text => [...text.matchAll(pattern)].at(-1)?.[1] ?? null
}

const SUM_CHUNK_BYTES = 1024 * 1024

/** Adds the named token fields of a usage record; a missing or invalid one counts as zero. */
export function addTokens(usage: Record<string, unknown>, ...fields: string[]): number {
  return fields.reduce((sum, name) => {
    const value = usage[name]
    return sum + (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0)
  }, 0)
}

/** What has been summed so far, per log, so a poll reads only the lines added since the last one. */
const sums = new Map<string, { offset: number; total: number; id: unknown; counted: number }>()

/**
 * Sums the usage of every reply in an append-only log. One reply can span several consecutive
 * lines that repeat its usage under the same id; it counts once, at its highest figure.
 */
export function sumUsage(
  log: string,
  usageOf: (entry: Record<string, unknown>) => { id: unknown; tokens: number } | null
): number | null {
  const fd = openSync(log, 'r')
  try {
    const size = fstatSync(fd).size
    let sum = sums.get(log)
    if (!sum || sum.offset > size) sums.set(log, sum = { offset: 0, total: 0, id: null, counted: 0 })
    let length = SUM_CHUNK_BYTES
    while (sum.offset < size) {
      const buffer = Buffer.alloc(Math.min(length, size - sum.offset))
      const read = readSync(fd, buffer, 0, buffer.length, sum.offset)
      const end = buffer.lastIndexOf(10, read - 1)
      if (read === 0 || end < 0) {
        // An unfinished last line waits for the next poll; a line longer than the chunk needs a bigger one.
        if (read === 0 || sum.offset + read >= size) break
        length *= 2
        continue
      }
      for (const line of buffer.toString('utf8', 0, end).split('\n')) {
        if (!line.includes('_tokens"') && !line.includes('"usage"')) continue
        let entry: unknown
        try { entry = JSON.parse(line) } catch { continue }
        const usage = isRecord(entry) ? usageOf(entry) : null
        if (usage === null) continue
        if (usage.id === undefined || usage.id !== sum.id) { sum.id = usage.id; sum.counted = 0 }
        if (usage.tokens > sum.counted) { sum.total += usage.tokens - sum.counted; sum.counted = usage.tokens }
      }
      sum.offset += end + 1
    }
    return sum.total || null
  } finally { closeSync(fd) }
}
