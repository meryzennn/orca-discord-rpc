import { it, mock } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { pluginCliEnv, readPresenceState, runOrcaWorktreePs } from './orca-reader.ts'

it('keeps absent selection empty without losing valid background totals', async () => {
  for (const [worktrees, runningAgentCount, activeWorkspaceCount] of [
    [[], 0, 0],
    [[{ isActive: false, path: '/private/project', branch: 'private-branch',
      agents: [{ agentType: 'claude', state: 'working' }] }], 1, 1]
  ] as const) {
    const snapshot = async () => JSON.stringify({ ok: true, result: { worktrees } })
    const state = await readPresenceState(
      snapshot,
      async () => { throw new Error('An inactive repository must not be read') },
      () => { throw new Error('An absent agent must not trigger model lookup') }
    )
    assert.deepEqual(state, {
      projectName: null, agentType: null, model: null,
      runningAgentCount, activeWorkspaceCount, status: 'idle', effort: null, tokens: null, prompts: null, branchName: null, repoUrl: null
    })
  }
})

it('combines background totals with only the selected workspace identity and lookups', async () => {
  const modelCalls: unknown[][] = []
  const repoCalls: string[] = []
  const state = await readPresenceState(
    async () => JSON.stringify({ ok: true, result: { worktrees: [
      { isActive: false, path: '/background', agents: [
        { agentType: 'omp', state: 'working' },
        { agentType: 'unregistered-agent', state: 'working' }
      ] },
      { isActive: true, path: '/selected', branch: 'refs/heads/selected', agents: [
        { agentType: 'codex', state: 'done' }
      ] }
    ] } }),
    async path => { repoCalls.push(path); return 'https://github.com/example/selected' },
    (type, path) => { modelCalls.push([type, path]); return 'selected-model' }
  )
  assert.ok(state)
  assert.equal(state.runningAgentCount, 3)
  assert.equal(state.activeWorkspaceCount, 2)
  assert.equal(state.status, 'idle')
  assert.equal(state.agentType, 'codex')
  assert.equal(state.projectName, 'selected')
  assert.equal(state.branchName, 'selected')
  assert.equal(state.model, 'selected-model')
  assert.equal(state.repoUrl, 'https://github.com/example/selected')
  assert.deepEqual(modelCalls, [['codex', '/selected']])
  assert.deepEqual(repoCalls, ['/selected'])
})

it('hides a sleeping selected workspace and ignores sleeping background workspaces', async () => {
  const snapshot = async () => JSON.stringify({ ok: true, result: { worktrees: [
    { isActive: true, path: '/sleeping-selected', branch: 'refs/heads/main',
      status: 'inactive', liveTerminalCount: 0, hasAttachedPty: false, terminalVerdict: 'none',
      agents: [{ agentType: 'omp', state: 'done' }] },
    { isActive: false, path: '/sleeping-bg',
      status: 'inactive', liveTerminalCount: 0, hasAttachedPty: false, terminalVerdict: 'none',
      agents: [{ agentType: 'claude', state: 'done' }] },
    { isActive: false, path: '/awake-bg',
      status: 'working', liveTerminalCount: 1, hasAttachedPty: true, terminalVerdict: 'live',
      agents: [{ agentType: 'antigravity', state: 'working', hasLivePty: true }] }
  ] } })
  const state = await readPresenceState(
    snapshot,
    async () => { throw new Error('A sleeping workspace must not read git repo') },
    () => { throw new Error('A sleeping workspace must not trigger model lookup') }
  )
  assert.deepEqual(state, {
    projectName: null, agentType: null, model: null,
    runningAgentCount: 1, activeWorkspaceCount: 1, status: 'idle', effort: null, tokens: null, prompts: null, branchName: null, repoUrl: null
  })
})

it('keeps malformed snapshots distinct from empty snapshots and propagates command errors', async () => {
  for (const stdout of ['not json', '{"ok":false}', '{"ok":true,"result":{}}']) {
    assert.equal(await readPresenceState(async () => stdout), null)
  }
  const failure = new Error('CLI unavailable')
  await assert.rejects(
    readPresenceState(async () => { throw failure }),
    error => error === failure
  )
})

it('resolves the active workspace origin on each plugin reading, without resolving absent paths', async () => {
  let origin = 'https://github.com/owner/first'
  const snapshot = (path?: string) => async () => JSON.stringify({ ok: true, result: { worktrees: [
    { isActive: false, path: '/inactive' }, { isActive: true, path, agents: [] }
  ] } })
  const paths: string[] = []
  const resolveRepo = async (path: string) => { paths.push(path); return origin }
  assert.equal((await readPresenceState(snapshot('/active'), resolveRepo))?.repoUrl, origin)
  origin = 'https://github.com/owner/second'
  assert.equal((await readPresenceState(snapshot('/active'), resolveRepo))?.repoUrl, origin)
  assert.equal((await readPresenceState(snapshot(), resolveRepo))?.repoUrl, null)
  assert.deepEqual(paths, ['/active', '/active'])
})

it('fills only the missing Windows plugin APPDATA known folder without mutating input', () => {
  const env = Object.freeze({ PATH: 'worker-path', ELECTRON_RUN_AS_NODE: '0' })
  assert.deepEqual(pluginCliEnv(env, 'win32', 'C:\\Users\\worker'), {
    PATH: 'worker-path', ELECTRON_RUN_AS_NODE: '1', APPDATA: 'C:\\Users\\worker\\AppData\\Roaming'
  })
  assert.deepEqual(env, { PATH: 'worker-path', ELECTRON_RUN_AS_NODE: '0' })
})

it('preserves supplied APPDATA and POSIX plugin environments', () => {
  const supplied = Object.freeze({ APPDATA: 'D:/custom/roaming', OTHER: 'preserved' })
  assert.deepEqual(pluginCliEnv(supplied, 'win32', 'C:\\Users\\worker'), {
    APPDATA: 'D:/custom/roaming', OTHER: 'preserved', ELECTRON_RUN_AS_NODE: '1'
  })
  for (const platform of ['linux', 'darwin'] as const) {
    assert.deepEqual(pluginCliEnv({ HOME: '/users/worker' }, platform, '/users/worker'), {
      HOME: '/users/worker', ELECTRON_RUN_AS_NODE: '1'
    })
    assert.deepEqual(pluginCliEnv(supplied, platform, '/users/worker'), {
      APPDATA: 'D:/custom/roaming', OTHER: 'preserved', ELECTRON_RUN_AS_NODE: '1'
    })
  }
})

it('uses the injected snapshot through the existing workspace rules', async () => {
  // Prevent the pre-fix reader from invoking a live Orca installation.
  const stub = mock.method(childProcess, 'execFile', (...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
    callback(null, JSON.stringify({ ok: true, result: { worktrees: [] } }), '')
  })
  syncBuiltinESMExports()
  try {
    let calls = 0
    const state = await readPresenceState(async () => {
      calls += 1
      return JSON.stringify({
        ok: true,
        result: { worktrees: [{
          isActive: true,
          displayName: 'main',
          path: 'C:/example/sample',
          branch: 'refs/heads/main',
          agents: [{ agentType: 'omp', state: 'working', stateStartedAt: 1760000000000 }]
        }] }
      })
    })
    assert.equal(calls, 1)
    assert.equal(state?.projectName, 'sample')
    assert.equal(state?.agentType, 'omp')
    assert.equal(state?.branchName, 'main')
    assert.equal(stub.mock.callCount(), 0)
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

it('keeps standalone executable argv and forwards child failures', async () => {
  const calls: unknown[][] = []
  const failure = new Error('child failed')
  const stub = mock.method(childProcess, 'execFile', (...args: unknown[]) => {
    calls.push(args)
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
    callback(calls.length === 3 ? failure : null, 'snapshot', '')
  })
  syncBuiltinESMExports()
  try {
    assert.equal(await runOrcaWorktreePs(), 'snapshot')
    assert.equal(await runOrcaWorktreePs('custom cli'), 'snapshot')
    await assert.rejects(runOrcaWorktreePs('broken cli'), error => error === failure)
    assert.equal(calls[0]?.[0], process.platform === 'win32' ? 'orca.exe' : 'orca')
    assert.equal(calls[1]?.[0], 'custom cli')
    assert.deepEqual(calls[1]?.[1], ['worktree', 'ps', '--json'])
    assert.deepEqual(calls[1]?.[2], {
      timeout: 10_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      signal: undefined, env: process.env
    })
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

it('adds structured CLI failure and stderr diagnostics without replacing the child error', async () => {
  const failure = Object.assign(new Error('Command failed'), { code: 1, signal: 'SIGTERM' })
  const stub = mock.method(childProcess, 'execFile', (...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error, stdout: string, stderr: string) => void
    callback(failure, JSON.stringify({
      ok: false,
      error: { code: 'runtime_unavailable', message: 'APPDATA is not set, so the Orca runtime metadata path cannot be resolved.' }
    }), 'runtime discovery failed\n')
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(runOrcaWorktreePs('missing runtime'), error => {
      assert.equal(error, failure)
      assert.equal(failure.code, 1)
      assert.equal(failure.signal, 'SIGTERM')
      assert.equal(failure.message, 'Command failed\nAPPDATA is not set, so the Orca runtime metadata path cannot be resolved.\nruntime discovery failed')
      return true
    })
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

it('does not include worktree payloads or malformed stdout in child failure diagnostics', async () => {
  const outputs = [
    JSON.stringify({ ok: true, result: { worktrees: [{ path: 'secret-project' }] } }),
    'not JSON: secret-project',
    JSON.stringify({ ok: false, error: { message: { path: 'secret-project' } } })
  ]
  const failures: Error[] = []
  const stub = mock.method(childProcess, 'execFile', (...args: unknown[]) => {
    const failure = new Error('Command failed\nexisting stderr')
    failures.push(failure)
    const callback = args.at(-1) as (error: Error, stdout: string, stderr: string) => void
    callback(failure, outputs.shift()!, 'existing stderr\n')
  })
  syncBuiltinESMExports()
  try {
    for (let index = 0; index < 3; index += 1) {
      await assert.rejects(runOrcaWorktreePs('failing CLI'), error => {
        assert.equal(error, failures[index])
        assert.equal(failures[index]?.message, 'Command failed\nexisting stderr')
        return true
      })
    }
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

it('runs a Node entry with literal argv and Electron Node mode', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-reader-'))
  try {
    const entry = join(directory, 'cli & literal entry.cjs')
    await writeFile(entry, 'console.log(JSON.stringify({ argv: process.argv.slice(2), nodeMode: process.env.ELECTRON_RUN_AS_NODE }))')
    assert.deepEqual(JSON.parse(await runOrcaWorktreePs(process.execPath, [entry])), {
      argv: ['worktree', 'ps', '--json'], nodeMode: '1'
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('aborts an outstanding CLI child and rejects with AbortError', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-reader-'))
  const controller = new AbortController()
  try {
    const entry = join(directory, 'waiting.cjs')
    const ready = join(directory, 'pid')
    await writeFile(entry, `require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000)`)
    const running = runOrcaWorktreePs(process.execPath, [entry], controller.signal)
    const rejected = assert.rejects(running, { name: 'AbortError', code: 'ABORT_ERR' })
    let pid = 0
    for (let attempt = 0; attempt < 500 && !pid; attempt += 1) {
      pid = Number(await readFile(ready, 'utf8').catch(() => ''))
      if (!pid) await setTimeout(10)
    }
    assert.ok(pid > 0, 'child must start before cancellation')
    controller.abort()
    await rejected
    let alive = true
    for (let attempt = 0; attempt < 500 && alive; attempt += 1) {
      try { process.kill(pid, 0) } catch { alive = false }
      if (alive) await setTimeout(10)
    }
    assert.equal(alive, false, 'aborted CLI child must exit')
  } finally {
    controller.abort()
    await rm(directory, { recursive: true, force: true })
  }
})
