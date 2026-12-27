import { it } from 'node:test'
import assert from 'node:assert/strict'
import { agentStatus, YOUR_TURN_MS } from './agent-status.ts'
import { readPresenceState } from './orca-reader.ts'

const NOW = 1_798_000_000_000

it('maps the state Orca reports to one status', () => {
  for (const [agent, expected] of [
    [{ state: 'working', toolName: 'Bash' }, 'working'],
    [{ state: 'working', toolName: null }, 'thinking'],
    [{ state: 'working' }, 'thinking'],
    [{ state: 'blocked', toolName: 'Bash' }, 'waiting'],
    [{ state: 'waiting' }, 'waiting'],
    [{ state: 'done', stateStartedAt: NOW - YOUR_TURN_MS + 1 }, 'waiting'],
    [{ state: 'done', stateStartedAt: NOW - YOUR_TURN_MS }, 'idle'],
    [{ state: 'done' }, 'idle'],
    [{ state: 'something-new' }, 'idle'],
    [null, 'idle']
  ] as const) assert.equal(agentStatus(agent, null, NOW), expected, JSON.stringify(agent))
})

it('shows a mode only while the agent works', () => {
  assert.equal(agentStatus({ state: 'working' }, 'ultracode', NOW), 'ultracode')
  assert.equal(agentStatus({ state: 'working', toolName: 'Bash' }, 'persistent', NOW), 'persistent')
  assert.equal(agentStatus({ state: 'blocked' }, 'ultracode', NOW), 'waiting')
  assert.equal(agentStatus({ state: 'done' }, 'ultracode', NOW), 'idle')
})

it('reads the details once for the featured agent and passes them on', async () => {
  const calls: unknown[][] = []
  const read = (state: string) => readPresenceState(
    async () => JSON.stringify({ ok: true, result: { worktrees: [
      { isActive: true, path: '/selected', agents: [{ agentType: 'claude', state }] }] } }),
    undefined, () => null,
    (type, path) => { calls.push([type, path]); return { mode: 'ultracode', effort: 'xhigh', tokens: 1200, prompts: 3 } }
  )
  assert.equal((await read('waiting'))?.status, 'waiting')
  const working = await read('working')
  assert.deepEqual([working?.status, working?.effort, working?.tokens, working?.prompts], ['ultracode', 'xhigh', 1200, 3])
  assert.deepEqual(calls, [['claude', '/selected'], ['claude', '/selected']])
})
