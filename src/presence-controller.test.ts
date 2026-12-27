import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createPresenceController, type PresenceState } from './presence-controller.ts'
import { buildPluginActivity } from './plugin-presence.ts'
import { buildActivity, type PresenceActivity } from './presence.ts'
import { readPresenceState } from './orca-reader.ts'
import { builtinRegistry } from './agent-registry.ts'
import type { OrcaWorktree } from './orca-state.ts'

const T0 = new Date('2026-10-05T00:00:00.000Z')
const T1 = new Date('2026-10-05T00:01:00.000Z')

function harness(initialState: PresenceState | null) {
  const applied: PresenceActivity[] = []
  let cleared = 0
  let state = initialState
  let now = T0
  let epoch = 0
  const controller = createPresenceController({
    readState: async () => state,
    apply: async (activity) => {
      applied.push(activity)
      return true
    },
    clear: async () => {
      cleared += 1
      return true
    },
    connectionEpoch: () => epoch,
    now: () => now
  })
  return {
    controller,
    applied,
    cleared: () => cleared,
    setState: (next: PresenceState | null) => {
      state = next
    },
    setNow: (next: Date) => {
      now = next
    },
    bumpEpoch: () => {
      epoch += 1
    }
  }
}

const RUNNING: PresenceState = {
  projectName: 'orca',
  agentType: 'claude',
  runningAgentCount: 1,
  activeWorkspaceCount: 1,
  branchName: 'main',
}

it('republishes either global counter change with the original timer', async () => {
  const h = harness({ ...RUNNING, runningAgentCount: 3, activeWorkspaceCount: 1 })
  await h.controller.poll()
  h.setNow(T1)
  h.setState({ ...RUNNING, runningAgentCount: 3, activeWorkspaceCount: 2 })
  await h.controller.poll()
  h.setState({ ...RUNNING, runningAgentCount: 4, activeWorkspaceCount: 2 })
  await h.controller.poll()
  await h.controller.poll()
  assert.equal(h.applied.length, 3)
  assert.deepEqual(h.applied.map(activity => activity.details), [
    'Claude · 3 agents · Working', 'Claude · 3 agents · Working', 'Claude · 4 agents · Working'
  ])
  assert.deepEqual(h.applied.map(activity => activity.state), [
    '📁 orca · 1 workspace', '📁 orca · 2 workspaces', '📁 orca · 2 workspaces'
  ])
  assert.deepEqual(h.applied.map(activity => activity.startTimestamp), [T0, T0, T0])
  assert.equal(h.cleared(), 0)
})

it('uses the injected tray builder and republishes origin edits without resetting the timer', async () => {
  const applied: PresenceActivity[] = []
  let state = { ...RUNNING, repoUrl: 'https://github.com/owner/first' }
  let now = T0
  const controller = createPresenceController({
    readState: async () => state, buildActivity: buildPluginActivity,
    apply: async activity => { applied.push(activity); return true },
    clear: async () => true, now: () => now
  })
  await controller.poll()
  await controller.poll()
  now = T1
  state = { ...state, repoUrl: 'https://github.com/owner/second' }
  await controller.poll()
  assert.equal(applied.length, 2)
  assert.equal(applied[0]?.details, 'Claude · 1 agent · Working')
  assert.equal(applied[1]?.state, '📁 orca · 1 workspace')
  assert.deepEqual(applied[1]?.buttons, [{ label: 'View Repository', url: 'https://github.com/owner/second' }])
  assert.equal(applied[1]?.startTimestamp, T0)
})

describe('createPresenceController', () => {
  it('can republish an unchanged activity with its original clock while ordinary reset starts a new session', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setNow(T1)
    h.controller.reset(true)
    await h.controller.poll()
    assert.equal(h.applied.length, 2)
    assert.equal(h.applied[1]?.startTimestamp, T0)
    h.controller.reset()
    await h.controller.poll()
    assert.equal(h.applied[2]?.startTimestamp, T1)
  })
  it('applies the first reading', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    assert.equal(h.applied.length, 1)
    assert.equal(h.applied[0]?.details, 'Claude · 1 agent · Working')
  })

  it('does not re-apply an unchanged reading', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    await h.controller.poll()
    await h.controller.poll()
    assert.equal(h.applied.length, 1)
  })

  it('applies when a second agent starts', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setState({ ...RUNNING, runningAgentCount: 2 })
    await h.controller.poll()
    assert.equal(h.applied.length, 2)
    assert.equal(h.applied[1]?.details, 'Claude · 2 agents · Working')
  })

  it('applies when a different agent takes over', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setState({ ...RUNNING, agentType: 'codex' })
    await h.controller.poll()
    assert.equal(h.applied[1]?.details, 'Codex · 1 agent · Working')
  })

  it('applies when the model changes', async () => {
    // Why: switching models with /model changes what the profile names.
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setState({ ...RUNNING, model: 'Claude Opus 5.5' })
    await h.controller.poll()
    assert.equal(h.applied.length, 2)
  })

  it('keeps the timer when the project changes', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setNow(T1)
    h.setState({ ...RUNNING, projectName: 'other-repo' })
    await h.controller.poll()
    assert.equal(h.applied[0]?.startTimestamp, T0)
    assert.equal(h.applied[1]?.startTimestamp, T0)
  })

  it('resets the timer after session clears and resumes', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    assert.equal(h.applied[0]?.startTimestamp, T0)

    h.setState(null)
    await h.controller.poll()
    assert.equal(h.cleared(), 1)

    h.setNow(T1)
    h.setState(RUNNING)
    await h.controller.poll()
    assert.equal(h.applied.length, 2)
    assert.equal(h.applied[1]?.startTimestamp, T1)
  })

  it('keeps the timer when only the agent changes', async () => {
    const h = harness(RUNNING)
    await h.controller.poll()
    h.setNow(T1)
    h.setState({ ...RUNNING, agentType: 'codex' })
    await h.controller.poll()
    assert.equal(h.applied[1]?.startTimestamp, T0)
  })

  it('clears when the reader reports no publishable state', async () => {
    const h = harness(null)
    await h.controller.poll()
    assert.equal(h.cleared(), 1)
    assert.equal(h.applied.length, 0)
  })

  it('does not clear repeatedly for a null reading', async () => {
    const h = harness(null)
    await h.controller.poll()
    await h.controller.poll()
    assert.equal(h.cleared(), 1)
  })

  it('survives a reader that throws', async () => {
    let throws = true
    const applied: unknown[] = []
    const controller = createPresenceController({
      readState: async () => {
        if (throws) {
          throw new Error('orca CLI missing')
        }
        return RUNNING
      },
      apply: async (activity) => {
        applied.push(activity)
        return true
      },
      clear: async () => true,
      now: () => T0
    })
    await controller.poll()
    throws = false
    await controller.poll()
    assert.equal(applied.length, 1)
  })

  it('retries while apply keeps failing, so a late Discord still gets it', async () => {
    const applied: unknown[] = []
    let fails = 2
    const controller = createPresenceController({
      readState: async () => RUNNING,
      apply: async (activity) => {
        if (fails > 0) {
          fails -= 1
          return false
        }
        applied.push(activity)
        return true
      },
      clear: async () => true,
      now: () => T0
    })
    await controller.poll()
    await controller.poll()
    await controller.poll()
    assert.equal(applied.length, 1)
  })

  it('re-pushes an unchanged state after the Discord connection is re-established', async () => {
    let calls = 0
    let epoch = 0
    const controller = createPresenceController({
      readState: async () => RUNNING,
      apply: async () => {
        calls += 1
        return true
      },
      clear: async () => true,
      connectionEpoch: () => epoch,
      now: () => T0
    })
    await controller.poll()
    await controller.poll()
    assert.equal(calls, 1)

    // Discord restarted: the same state must be sent again, or the profile stays blank.
    epoch = 1
    await controller.poll()
    await controller.poll()
    assert.equal(calls, 2)
  })

  it('switches identity, model and repository together while totals and timer remain global', async () => {
    for (const build of [buildActivity, buildPluginActivity]) {
      let selected = 0
      let now = T0
      const workspaces: OrcaWorktree[] = [
        { path: '/first', branch: 'first-branch', agents: [
          { agentType: 'codex', state: 'working' }
        ] },
        { path: '/second', branch: 'second-branch', agents: [
          { agentType: 'omp', state: 'working', stateStartedAt: 1760000000001 },
          { agentType: 'omp', state: 'working', stateStartedAt: 1760000000000 }
        ] }
      ]
      const models: unknown[][] = []
      const repos: string[] = []
      const sent: PresenceActivity[] = []
      const controller = createPresenceController({
        readState: () => readPresenceState(
          async () => JSON.stringify({ ok: true, result: { worktrees:
            workspaces.map((workspace, index) => ({ ...workspace, isActive: index === selected }))
          } }),
          async path => { repos.push(path); return `https://github.com/example${path}` },
          (type, path) => { models.push([type, path]); return `${type}-${path}-model` }
        ),
        buildActivity: input => build({ ...input, useUploadedArt: true }),
        apply: async activity => { sent.push(activity); return true },
        clear: async () => { throw new Error('Workspace switch must not clear') },
        now: () => now
      })
      await controller.poll()
      now = T1
      selected = 1
      await controller.poll()
      assert.deepEqual(sent.map(activity => activity.details), [
        'Codex · 3 agents · Thinking', 'Oh My Pi · 3 agents · Thinking'
      ])
      assert.deepEqual(sent.map(activity => activity.state), [
        '📁 first · 2 workspaces', '📁 second · 2 workspaces'
      ])
      assert.deepEqual(sent.map(activity => activity.startTimestamp), [T0, T0])
      assert.deepEqual(models, [['codex', '/first'], ['omp', '/second']])
      assert.deepEqual(repos, ['/first', '/second'])
      const last = sent[1]!
      if (build === buildPluginActivity) {
        assert.equal(last.smallImageKey, builtinRegistry.resolve('omp').asset)
        assert.equal(last.smallImageText, 'omp-/second-model')
        assert.deepEqual(last.buttons, [{ label: 'View Repository', url: 'https://github.com/example/second' }])
      } else {
        assert.equal(last.largeImageKey, builtinRegistry.resolve('omp').asset)
        assert.equal(last.largeImageText, 'omp-/second-model')
        assert.equal(last.smallImageText, 'second-branch')
        assert.equal(last.buttons, undefined)
      }

      workspaces[1]!.agents = []
      await controller.poll()
      assert.deepEqual(sent.at(-1), { details: '', state: '', startTimestamp: T0 })
      selected = -1
      await controller.poll()
      assert.deepEqual(sent.at(-1), { details: '', state: '', startTimestamp: T0 })
      assert.equal(models.length, 2, 'Background model lookup is forbidden')
    }
  })
})

it('sends new session totals at most every 10 seconds, and an effort change at once', async () => {
  const h = harness({ ...RUNNING, model: 'Claude Opus 5.6', effort: 'high', tokens: 42_000 })
  const poll = async (seconds: number, change: Partial<PresenceState>): Promise<number> => {
    h.setNow(new Date(T0.getTime() + seconds * 1000))
    h.setState({ ...RUNNING, model: 'Claude Opus 5.6', effort: 'high', ...change })
    await h.controller.poll()
    return h.applied.length
  }
  await h.controller.poll()
  assert.equal(await poll(15, { tokens: 42_300 }), 1, 'the shown count is the same')
  assert.equal(await poll(16, { tokens: 43_000 }), 2)
  assert.equal(await poll(20, { tokens: 44_000 }), 2, 'too soon')
  assert.equal(await poll(26, { tokens: 45_000 }), 3)
  assert.equal(await poll(27, { tokens: 45_000, effort: 'xhigh' }), 4)
  assert.equal(h.applied[3]?.state, '📁 orca · 1 workspace')
  assert.equal(h.applied[3]?.largeImageText, 'Claude Opus 5.6 · xhigh · This session: 45k tokens')
})
