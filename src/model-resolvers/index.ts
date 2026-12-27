import type { DetailResolver, ModelResolver } from './types.ts'
import { antigravityDetails, resolveAntigravityModel } from './antigravity.ts'
import { claudeDetails, resolveClaudeModel } from './claude.ts'
import { codexDetails, resolveCodexModel } from './codex.ts'
import { ompDetails, piDetails, resolveOmpModel, resolvePiModel } from './omp.ts'

/** Keyed by the `modelResolver` id used in config/agents.json and in a user's `agents` map. */
const MODEL_RESOLVERS: Record<string, ModelResolver> = {
  claude: resolveClaudeModel,
  codex: resolveCodexModel,
  omp: resolveOmpModel,
  pi: resolvePiModel,
  antigravity: resolveAntigravityModel
}

const DETAIL_RESOLVERS: Record<string, DetailResolver> = {
  claude: claudeDetails, codex: codexDetails, omp: ompDetails, pi: piDetails, antigravity: antigravityDetails
}

/** Why hasOwn: the id comes from user config, and "constructor" must not resolve to Object's. */
export function modelResolverFor(id: string): ModelResolver | null {
  return Object.hasOwn(MODEL_RESOLVERS, id) ? MODEL_RESOLVERS[id] ?? null : null
}

export function detailResolverFor(id: string): DetailResolver | null {
  return Object.hasOwn(DETAIL_RESOLVERS, id) ? DETAIL_RESOLVERS[id] ?? null : null
}
