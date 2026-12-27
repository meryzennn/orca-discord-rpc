import { it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { composeText, FORMAT, statusArt, type AgentStatus } from './presence-format.ts'

const input = {
  projectName: 'sample', agentName: 'Codex', model: 'selected-model',
  runningAgentCount: 3, activeWorkspaceCount: 2
}

it('renders exact global counts, including zero and singular forms, with status', () => {
  for (const [runningAgentCount, activeWorkspaceCount, details, state] of [
    [0, 0, 'Codex · 0 agents · Working', '📁 sample · 0 workspaces'],
    [1, 1, 'Codex · 1 agent · Working', '📁 sample · 1 workspace'],
    [3, 2, 'Codex · 3 agents · Working', '📁 sample · 2 workspaces']
  ] as const) {
    assert.deepEqual(composeText({ ...input, runningAgentCount, activeWorkspaceCount }), {
      details, state, iconText: 'selected-model'
    })
  }
  assert.equal(
    composeText({ ...input, runningAgentCount: 1, activeWorkspaceCount: 1, status: 'idle' }).details,
    'Codex · 1 agent · Idle'
  )
})

it('names every status and ships looping art for it', () => {
  const labels: Record<AgentStatus, string> = {
    working: 'Working', thinking: 'Thinking', waiting: 'Your turn', idle: 'Idle',
    ultracode: 'Ultracode', ultra: 'Ultra', persistent: 'Persistent'
  }
  assert.deepEqual(Object.keys(FORMAT.statuses).sort(), Object.keys(labels).sort())
  for (const [status, label] of Object.entries(labels) as [AgentStatus, string][]) {
    assert.equal(composeText({ ...input, status }).details, `Codex · 3 agents · ${label}`)
    for (const url of Object.values(statusArt(status))) {
      assert.ok(url.length <= 256 && url.startsWith(`${FORMAT.artBaseUrl}/`), url)
      const gif = readFileSync(new URL(`../assets${url.slice(FORMAT.artBaseUrl.length)}`, import.meta.url))
      assert.equal(gif.toString('latin1', 0, 6), 'GIF89a')
      // The NETSCAPE block with a zero count means "repeat forever".
      const loop = gif.indexOf('NETSCAPE2.0')
      assert.ok(loop > 0 && gif.readUInt16LE(loop + 13) === 0, url)
    }
  }
})

it('normalizes invalid numbers without inventing an agent', () => {
  for (const count of [NaN, Infinity, -Infinity, -1]) {
    const text = composeText({ ...input, runningAgentCount: count, activeWorkspaceCount: count })
    assert.equal(text.details, 'Codex · 0 agents · Working')
    assert.equal(text.state, '📁 sample · 0 workspaces')
  }
  const fractional = composeText({ ...input, runningAgentCount: 1.9, activeWorkspaceCount: 1.9 })
  assert.equal(fractional.details, 'Codex · 1 agent · Working')
  assert.equal(fractional.state, '📁 sample · 1 workspace')
})

it('retains aggregates in privacy mode and does not invent a folder', () => {
  assert.equal(composeText({ ...input, incognito: true }).state,
    '📁 Private Project · 2 workspaces')
  for (const projectName of [null, '', 'x']) {
    assert.equal(composeText({ ...input, projectName }).state, '2 workspaces')
  }
  assert.deepEqual(composeText({ ...input, agentName: null }), {
    details: '', state: '', iconText: ''
  })
})

it('preserves complete suffixes and graphemes inside both field limits', () => {
  const text = composeText({
    ...input, agentName: '😀'.repeat(100),
    projectName: 'a'.repeat(91) + '👨‍👩‍👧',
    runningAgentCount: 12, activeWorkspaceCount: 12
  })
  assert.equal(text.state, '📁 ' + 'a'.repeat(91) + ' · 12 workspaces')
  assert.ok(text.details.endsWith(' · 12 agents · Working'))
  assert.equal(text.iconText, 'selected-model')
  for (const value of [text.details, text.state]) {
    assert.ok(value.length <= 128)
    assert.doesNotMatch(value, /[\uD800-\uDFFF]/u)
  }
})

it('shows the token count before the workspaces and the effort after the model', () => {
  for (const [tokens, shown] of [
    [950, '950 tokens · '], [1000, '1k tokens · '], [42_400, '42k tokens · '], [999_499, '999k tokens · '],
    [999_500, '1M tokens · '], [3_240_000, '3.2M tokens · '], [0, ''], [null, ''], [NaN, '']
  ] as const) {
    assert.equal(composeText({ ...input, tokens }).state, `📁 sample · ${shown}2 workspaces`)
  }
  assert.equal(composeText({ ...input, projectName: null, tokens: 42_000 }).state, '42k tokens · 2 workspaces')
  assert.equal(composeText({ ...input, effort: 'high' }).iconText, 'selected-model · high')
  assert.equal(composeText({ ...input, model: null, effort: 'high' }).iconText, 'Codex')
  const long = composeText({ ...input, projectName: 'p'.repeat(300), model: 'm'.repeat(300), effort: 'high', tokens: 42_000 })
  assert.ok(long.state.length <= 128 && long.state.endsWith(' · 42k tokens · 2 workspaces'))
  assert.ok(long.iconText.length <= 128 && long.iconText.endsWith(' · high'))
})
