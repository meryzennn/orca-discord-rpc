import { builtinRegistry } from './agent-registry.ts'
import { sanitizeRepoWebUrl } from './git-remote.ts'
import { composeText, FORMAT, statusArt } from './presence-format.ts'
import type { PresenceActivity, PresenceInput } from './presence.ts'

/** The plugin layout: the status scene with the session totals on the large icon and the status badge on the small one. */
export function buildPluginActivity(input: PresenceInput): PresenceActivity {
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
  const art = statusArt(input.status ?? 'working')
  const activity: PresenceActivity = {
    details: text.details, state: text.state, startTimestamp: input.startedAt,
    largeImageText: text.sessionText || FORMAT.brand,
    ...(uploaded ? { largeImageKey: registry.orcaIcon.asset } : { largeImageUrl: art.scene })
  }
  // An image the user set for the agent wins over the status badge.
  if (uploaded && agent.asset) activity.smallImageKey = agent.asset
  else activity.smallImageUrl = agent.imageUrl ?? art.badge
  activity.smallImageText = text.iconText
  if (!input.incognito) {
    const repoUrl = sanitizeRepoWebUrl(input.repoUrl)
    if (repoUrl) activity.buttons = [{ label: FORMAT.repositoryButton, url: repoUrl }]
  }
  return activity
}
