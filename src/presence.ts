import { builtinRegistry, type AgentRegistry } from './agent-registry.ts'
import { clip, composeText, FIELD_LIMIT, FORMAT, normalizeText, statusArt, type AgentStatus } from './presence-format.ts'

export type PresenceInput = {
  projectName: string | null
  /** The agent shown on line 1: the one that most recently entered its state. */
  agentType: string | null
  /** The featured agent's model, such as "Claude Opus 5.5", when its session log names it. */
  model?: string | null
  /** Agent rows with state working across every workspace. */
  runningAgentCount: number
  /** Workspaces containing at least one working agent, across the snapshot. */
  activeWorkspaceCount: number
  /** What the featured agent is doing; working when absent. */
  status?: AgentStatus
  /** The featured agent's reasoning effort, when its session log records it. */
  effort?: string | null
  /** Tokens the featured agent's session has used, when its session log records them. */
  tokens?: number | null
  /** Prompts the user sent in that session, when its log records them. */
  prompts?: number | null
  /** Shown as the branch icon's tooltip; the second line carries the folder instead. */
  branchName?: string | null
  repoUrl?: string | null
  startedAt: Date
  /**
   * True when static artwork has been uploaded to the Discord application. Uploaded assets
   * cannot be animated; without them the builder uses the public status GIFs.
   */
  useUploadedArt?: boolean
  /** Replaces the folder, branch and repository with the private label. */
  incognito?: boolean
  /** Names, artwork and model lookup for agent ids; the built-in entries when absent. */
  registry?: AgentRegistry
}

export type PresenceActivity = {
  details: string
  state: string
  startTimestamp?: Date
  largeImageKey?: string
  largeImageUrl?: string
  largeImageText?: string
  smallImageKey?: string
  smallImageUrl?: string
  smallImageText?: string
  buttons?: { label: string; url: string }[]
}

/** The daemon layout: the status scene with the model and session tooltip, and the status badge with the branch tooltip. */
export function buildActivity(input: PresenceInput): PresenceActivity {
  const registry = input.registry ?? builtinRegistry
  const uploaded = input.useUploadedArt === true
  const agent = input.agentType === null ? null : registry.resolve(input.agentType)
  const text = composeText({
    projectName: input.projectName,
    agentName: agent?.name ?? null,
    runningAgentCount: input.runningAgentCount,
    activeWorkspaceCount: input.activeWorkspaceCount,
    ...(input.incognito !== undefined ? { incognito: input.incognito } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
    ...(input.tokens !== undefined ? { tokens: input.tokens } : {}),
    ...(input.prompts !== undefined ? { prompts: input.prompts } : {}),
    ...(input.model !== undefined ? { model: input.model } : {})
  })
  if (agent === null) return { details: text.details, state: text.state, startTimestamp: input.startedAt }
  const branchText = clip(normalizeText(input.incognito ? null : input.branchName), FIELD_LIMIT) || FORMAT.branchFallback
  const art = statusArt(input.status ?? 'working')
  // Discord needs one shape per slot: an asset key or a URL, never both.
  const branchArt = {
    ...(uploaded ? { smallImageKey: registry.branchIcon.asset } : { smallImageUrl: art.badge }),
    smallImageText: branchText
  }
  const agentArt = {
    ...(uploaded && agent.asset ? { largeImageKey: agent.asset } : { largeImageUrl: agent.imageUrl ?? art.scene }),
    // The small icon is taken by the branch here, so the model and the session share this tooltip.
    largeImageText: clip([text.iconText, text.sessionText].filter(Boolean).join(FORMAT.separator), FIELD_LIMIT)
  }
  return {
    details: text.details,
    state: text.state,
    startTimestamp: input.startedAt,
    ...agentArt,
    ...branchArt
  }
}
