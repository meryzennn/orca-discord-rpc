import format from '../config/presence-format.json' with { type: 'json' }

/**
 * The only place Discord-facing text is composed. The words live in config/presence-format.json;
 * both the plugin and the headless daemon build their lines here, so they cannot drift apart.
 */

export const FORMAT: Readonly<typeof format> = format

export type AgentStatus = keyof typeof format.statuses

/**
 * Public GIFs for a status: the scene for the large icon and the badge for the small one.
 * The base URL names a release tag because Discord caches images by link.
 */
export function statusArt(status: AgentStatus): { scene: string; badge: string } {
  const { art } = FORMAT.statuses[status]
  return { scene: `${FORMAT.artBaseUrl}/status/${art}.gif`, badge: `${FORMAT.artBaseUrl}/icons/${art}.gif` }
}

/** Discord truncates activity fields at 128 characters. */
export const FIELD_LIMIT = 128
/** The folder line leaves room for a trailing workspace summary suffix inside FIELD_LIMIT. */
const FOLDER_LIMIT = 100
/** Discord rejects any activity field shorter than this, and one bad field fails the whole update. */
const FIELD_MIN = 2

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Collapses newlines and runs of spaces; Discord renders them as a broken line. */
export function normalizeText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? ''
}

/**
 * Cuts at a grapheme boundary, so an emoji, flag or ZWJ sequence is kept whole or dropped whole.
 * The budget counts UTF-16 units: a character is never counted as less than Discord counts it.
 */
export function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  let kept = ''
  for (const { segment } of graphemes.segment(value)) {
    if (kept.length + segment.length > limit) break
    kept += segment
  }
  return kept
}

/** An empty string hides the field, which beats a rejected update. */
export function field(value: string): string {
  return value.length >= FIELD_MIN ? value : ''
}

export type TextInput = {
  projectName: string | null
  /** Puts the private label on line 1 and the agent on line 2, without the folder. */
  incognito?: boolean
  /** Display name of the featured agent; null when no agent is open. */
  agentName: string | null
  model?: string | null
  /** Agent rows with state working across every workspace. */
  runningAgentCount: number
  /** Workspaces containing at least one working agent, across the snapshot. */
  activeWorkspaceCount: number
  /** What the featured agent is doing; working when absent. */
  status?: AgentStatus
  /** Reasoning effort, shown after the model. */
  effort?: string | null
  /** Tokens the featured agent's session has used; hidden when unknown. */
  tokens?: number | null
  /** Prompts the user sent in that session; hidden when unknown. */
  prompts?: number | null
}

export type PresenceText = {
  details: string
  state: string
  /** Tooltip for the agent icon: the model and effort when known, else the agent's name. */
  iconText: string
  /** Totals of the featured agent's session; empty when unknown. */
  sessionText: string
}

function countOf(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
}

/** "950", "42k", "3.2M"; empty when there is nothing to show. */
function formatTokens(tokens: number | null | undefined): string {
  const count = countOf(tokens ?? 0)
  if (count === 0) return ''
  if (count < 1000) return String(count)
  // 999,500 rounds up to a million, not to "1000k".
  return count < 999_500 ? `${Math.round(count / 1000)}k` : `${Number((count / 1e6).toFixed(1))}M`
}

/** "This session: 11 prompts · 1.4M tokens", with only the parts that are known. */
export function sessionText({ prompts, tokens }: Pick<TextInput, 'prompts' | 'tokens'>): string {
  const promptCount = countOf(prompts ?? 0)
  const tokenCount = formatTokens(tokens)
  const totals = [
    ...(promptCount ? [`${promptCount} ${promptCount === 1 ? FORMAT.promptOne : FORMAT.promptMany}`] : []),
    ...(tokenCount ? [`${tokenCount} ${FORMAT.tokens}`] : [])
  ]
  return totals.length ? `${FORMAT.sessionPrefix}${totals.join(FORMAT.separator)}` : ''
}

export function composeText(input: TextInput): PresenceText {
  if (input.agentName === null) {
    return { details: FORMAT.noAgentTitle, state: FORMAT.noAgentState, iconText: '', sessionText: '' }
  }
  const count = countOf(input.runningAgentCount)
  const workspaces = countOf(input.activeWorkspaceCount)
  const status = FORMAT.statuses[input.status ?? 'working'].label
  const agentCount = `${count} ${count === 1 ? FORMAT.agentOne : FORMAT.agentMany}`
  const agentSuffix = `${FORMAT.separator}${agentCount}${FORMAT.separator}${status}`
  const agent = field(clip(normalizeText(input.agentName), FIELD_LIMIT))
  const workspaceCount = `${workspaces} ${workspaces === 1 ? FORMAT.workspaceOne : FORMAT.workspaceMany}`
  const folder = field(normalizeText(input.projectName))
  const workspaceSuffix = `${FORMAT.separator}${workspaceCount}`
  const folderLine = folder
    ? clip(`${FORMAT.folderPrefix}${folder}`, Math.min(FOLDER_LIMIT, FIELD_LIMIT - workspaceSuffix.length))
    : ''
  const model = field(normalizeText(input.model))
  const effort = input.effort ? `${FORMAT.separator}${input.effort}` : ''
  const agentLine = agent ? `${clip(agent, FIELD_LIMIT - agentSuffix.length)}${agentSuffix}` : ''
  return {
    details: input.incognito ? FORMAT.privateProject : agentLine,
    state: input.incognito ? agentLine : folderLine ? `${folderLine}${workspaceSuffix}` : workspaceCount,
    iconText: model ? `${clip(model, FIELD_LIMIT - effort.length)}${effort}` : agent,
    sessionText: sessionText(input)
  }
}
