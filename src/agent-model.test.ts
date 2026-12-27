import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { findAgentDetails, findAgentModel, prettyModelName } from './agent-model.ts'
import { createAgentRegistry } from './agent-registry.ts'
import { claudeProjectSlug } from './model-resolvers/claude.ts'
import { lastModelIn } from './model-resolvers/session-files.ts'
import { buildPluginActivity } from './plugin-presence.ts'

describe('prettyModelName', () => {
  it('names the model the way people write it', () => {
    const cases: Array<[string, string]> = [
      ['claude-opus-5-5', 'Claude Opus 5.5'],
      ['claude-sonnet-4-5-20250929', 'Claude Sonnet 4.5'],
      ['claude-3-5-sonnet-20241022', 'Claude 3.5 Sonnet'],
      ['claude-opus-4-6[1m]', 'Claude Opus 4.6'],
      ['anthropic/claude-haiku-4-5', 'Claude Haiku 4.5'],
      ['gpt-5.1-codex-max', 'GPT-5.1 Codex Max'],
      ['gpt-4o', 'GPT-4o'],
      ['cmdcode', 'Cmdcode']
    ]
    for (const [raw, expected] of cases) {
      assert.equal(prettyModelName(raw), expected, raw)
    }
  })
})

describe('claudeProjectSlug', () => {
  it('turns every non-alphanumeric character into a dash', () => {
    assert.equal(claudeProjectSlug('D:/coding/orca-discord-rpc'), 'D--coding-orca-discord-rpc')
    assert.equal(claudeProjectSlug('/home/me/.config/proj'), '-home-me--config-proj')
  })
})

describe('lastModelIn', () => {
  it('takes the last real model and skips synthetic and quoted ones', () => {
    const log = [
      '{"message":{"model":"claude-sonnet-4-5"}}',
      '{"message":{"model":"claude-opus-5-5"}}',
      '{"message":{"model":"<synthetic>"}}',
      // Why: a model name quoted inside a message is escaped and must not count.
      '{"content":"use \\"model\\":\\"gpt-4o\\""}'
    ].join('\n')
    assert.equal(lastModelIn(log), 'claude-opus-5-5')
    assert.equal(lastModelIn('{}'), null)
  })
})

describe('findAgentModel', () => {
  let home = ''
  const freshHome = (): string => (home = mkdtempSync(join(tmpdir(), 'orca-model-')))
  const noEnv = (): string | undefined => undefined
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('reads Claude from the newest session of the worktree', () => {
    freshHome()
    const dir = join(home, '.claude', 'projects', '-home-me-app')
    mkdirSync(dir, { recursive: true })
    const older = join(dir, 'old.jsonl')
    writeFileSync(older, '{"type":"assistant","message":{"model":"claude-sonnet-4-5"}}\n')
    const hourAgo = new Date(Date.now() - 3_600_000)
    utimesSync(older, hourAgo, hourAgo)
    writeFileSync(join(dir, 'new.jsonl'), '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n')

    assert.equal(findAgentModel('claude', '/home/me/app', { env: noEnv, home }), 'Claude Opus 5.5')
  })

  it('reads Codex from the session whose folder matches', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '10', '08')
    mkdirSync(day, { recursive: true })
    writeFileSync(
      join(day, 'rollout-a.jsonl'),
      '{"type":"session_meta","payload":{"cwd":"/home/me/app"}}\n{"type":"turn_context","payload":{"model":"gpt-5.1-codex"}}\n'
    )
    writeFileSync(
      join(day, 'rollout-b.jsonl'),
      '{"type":"session_meta","payload":{"cwd":"/home/me/other"}}\n{"type":"turn_context","payload":{"model":"gpt-4o"}}\n'
    )

    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), 'GPT-5.1 Codex')
  })

  it('finds the latest model before a long turn instead of losing it outside the tail', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '11', '06')
    mkdirSync(day, { recursive: true })
    const file = join(day, 'rollout-long.jsonl')
    const meta = '{"type":"session_meta","payload":{"cwd":"/home/me/app"}}\n'
    const padding = JSON.stringify({ type: 'event_msg', payload: { message: 'x'.repeat(200_000) } }) + '\n'
    writeFileSync(file, meta + '{"type":"turn_context","payload":{"model":"gpt-6.1-sol"}}\n' + padding)
    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), 'GPT-6.1 Sol')
    writeFileSync(file, meta + '{"type":"turn_context","payload":{"model":"gpt-6.1-sol"}}\n' + padding +
      '{"type":"turn_context","payload":{"model":"gpt-6-astra"}}\n' + padding)
    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), 'GPT-6 Astra')
  })

  it('keeps a model identifier intact when it crosses a backward-read boundary', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '11', '06')
    mkdirSync(day, { recursive: true })
    const record = '{"type":"turn_context","payload":{"model":"gpt-6-astra"}}\n'
    const padding = 65536 - (record.length - record.indexOf('"model"') - 4)
    writeFileSync(join(day, 'rollout-boundary.jsonl'),
      '{"type":"session_meta","payload":{"cwd":"/home/me/app"}}\n' + record + '\n'.repeat(padding))
    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), 'GPT-6 Astra')
  })

  it('follows Ultracode through a growing Claude log and ignores quoted markers', () => {
    freshHome()
    const dir = join(home, '.claude', 'projects', '-home-me-app')
    mkdirSync(dir, { recursive: true })
    const log = join(dir, 's.jsonl')
    const sources = { env: noEnv, home }
    const mode = (): string | null => findAgentDetails('claude', '/home/me/app', sources).mode
    const marker = (kind: string): string => `{"type":"attachment","attachment":{"type":"ultra_effort_${kind}"}}\n`
    writeFileSync(log, '{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n')
    assert.equal(mode(), null)
    appendFileSync(log, JSON.stringify({ content: marker('enter') }) + '\n')
    assert.equal(mode(), null)
    appendFileSync(log, marker('enter'))
    assert.equal(mode(), 'ultracode')
    appendFileSync(log, 'x'.repeat(200_000) + '\n')
    assert.equal(mode(), 'ultracode')
    appendFileSync(log, marker('exit') + 'x'.repeat(200_000) + '\n')
    assert.equal(mode(), null)
    // A replaced, shorter log is read from the start again.
    writeFileSync(log, marker('enter'))
    assert.equal(mode(), 'ultracode')
  })

  it('reads the Codex mode from the effort of the last turn', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '12', '27')
    mkdirSync(day, { recursive: true })
    const log = join(day, 'rollout-a.jsonl')
    writeFileSync(log, '{"type":"session_meta","payload":{"cwd":"/home/me/app"}}\n')
    const sources = { env: noEnv, home }
    assert.equal(findAgentDetails('codex', '/home/me/app', sources).mode, null)
    for (const [effort, expected] of [['ultra', 'ultra'], ['persistent', 'persistent'], ['high', null]] as const) {
      appendFileSync(log, `{"type":"turn_context","payload":{"model":"gpt-6.2-sol","effort":"${effort}"}}\n`)
      assert.equal(findAgentDetails('codex', '/home/me/app', sources).mode, expected)
    }
    assert.equal(findAgentDetails('omp', '/home/me/app', sources).mode, null)
  })

  it('sums each Claude reply once, as the log grows, and reads its effort', () => {
    freshHome()
    const dir = join(home, '.claude', 'projects', '-home-me-app')
    mkdirSync(dir, { recursive: true })
    const log = join(dir, 's.jsonl')
    const details = () => findAgentDetails('claude', '/home/me/app', { env: noEnv, home })
    const reply = (id: string, output: number, effort = 'high'): string => JSON.stringify({ type: 'assistant', effort, message: { id,
      usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9_000_000, output_tokens: output } } }) + '\n'
    const user = (content: unknown, extra: object = {}): string => JSON.stringify({ type: 'user', ...extra, message: { role: 'user', content } }) + '\n'
    writeFileSync(log, '{"type":"user"}\n')
    assert.deepEqual(details(), { mode: null, effort: null, tokens: null, prompts: null })
    // Only what the user typed counts, not what Claude Code logs under the same role.
    appendFileSync(log, user('fix it') + user([{ type: 'text', text: 'and this' }, { type: 'image' }]) +
      user([{ type: 'tool_result', content: 'ok' }]) + user('<command-name>/clear</command-name>') +
      user([{ type: 'text', text: '[Request interrupted by user]' }]) + user('note', { isMeta: true }) +
      user('summary', { isCompactSummary: true }) + user('subtask', { isSidechain: true }))
    assert.equal(details().prompts, 2)
    // One reply spans two lines that repeat its usage; the higher figure counts.
    appendFileSync(log, reply('a', 5) + reply('a', 40))
    assert.equal(details().tokens, 150)
    // A half-written line waits, and a quoted usage record never counts.
    const next = reply('b', 90, 'xhigh')
    appendFileSync(log, JSON.stringify({ type: 'user', content: reply('q', 7) }) + '\n' + next.slice(0, 60))
    assert.deepEqual(details(), { mode: null, effort: 'high', tokens: 150, prompts: 2 })
    appendFileSync(log, next.slice(60))
    assert.deepEqual(details(), { mode: null, effort: 'xhigh', tokens: 350, prompts: 2 })
    // A line longer than one read chunk does not stop the count.
    appendFileSync(log, JSON.stringify({ type: 'user', content: 'x'.repeat(2_500_000) }) + '\n' + reply('c', 0))
    assert.equal(details().tokens, 460)
    // A new, shorter log starts from zero.
    writeFileSync(log, reply('d', 1))
    assert.equal(details().tokens, 111)
    appendFileSync(log, user('again'))
    assert.deepEqual(findAgentDetails('claude', '/home/me/app', { env: noEnv, home }, undefined, false),
      { mode: null, effort: 'high', tokens: null, prompts: 1 })
  })

  it('takes the running total of Codex without its cache reads, from the session of the user', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '12', '27')
    mkdirSync(day, { recursive: true })
    const total = (input: number, cached: number, output: number): string => JSON.stringify({ type: 'event_msg', payload: {
      type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } } }) + '\n'
    const message = (text: string): string => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n'
    writeFileSync(join(day, 'rollout-a.jsonl'), '{"type":"session_meta","payload":{"cwd":"/home/me/app","source":"cli"}}\n' +
      '{"type":"turn_context","payload":{"model":"gpt-6.2-sol","effort":"xhigh"}}\n' + message('# AGENTS.md instructions for /home/me/app') +
      message('go') + total(100, 0, 5) + message('go on') + total(5000, 4000, 200))
    // Codex logs a subagent later, in a file of its own with the same folder.
    const subagent = join(day, 'rollout-b.jsonl')
    writeFileSync(subagent, '{"type":"session_meta","payload":{"cwd":"/home/me/app","source":{"subagent":{"other":"guardian"}}}}\n' +
      '{"type":"turn_context","payload":{"model":"codex-auto-review","effort":"low"}}\n' + total(9, 0, 9))
    const later = new Date(Date.now() + 60_000)
    utimesSync(subagent, later, later)
    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), 'GPT-6.2 Sol')
    assert.deepEqual(findAgentDetails('codex', '/home/me/app', { env: noEnv, home }), { mode: null, effort: 'xhigh', tokens: 1200, prompts: 2 })
  })

  it('reads model, effort and tokens of Pi and OMP from their own folders', () => {
    freshHome()
    for (const [agent, folder, change, level, effort] of [
      ['pi', '.pi', { provider: 'openai', modelId: 'gpt-6-luna' }, 'medium', 'medium'],
      ['omp', '.omp', { model: 'openai/gpt-6.2-sol' }, 'off', null]
    ] as const) {
      const dir = join(home, folder, 'agent', 'sessions', '--home-me-app--')
      mkdirSync(dir, { recursive: true })
      const usage = { input: 20, output: 5, cacheRead: 9000, cacheWrite: 100, totalTokens: 9125 }
      writeFileSync(join(dir, 's.jsonl'), [
        { type: 'session', cwd: '/home/me/app' }, { type: 'model_change', ...change }, { type: 'thinking_level_change', thinkingLevel: level },
        { type: 'message', id: '0', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
        { type: 'message', id: '1', message: { role: 'assistant', usage } }, { type: 'message', id: '2', message: { role: 'assistant', usage } },
        { type: 'model_usage', id: '3', usage }
      ].map(entry => JSON.stringify(entry) + '\n').join(''))
      const sources = { env: noEnv, home }
      assert.deepEqual(findAgentDetails(agent, '/home/me/app', sources), { mode: null, effort, tokens: 250, prompts: 1 })
      assert.equal(findAgentModel(agent, '/home/me/app', sources), agent === 'pi' ? 'GPT-6 Luna' : 'GPT-6.2 Sol')
    }
  })

  it('honours the config folder override', () => {
    freshHome()
    const custom = join(home, 'custom-claude')
    const dir = join(custom, 'projects', '-home-me-app')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 's.jsonl'), '{"message":{"model":"claude-haiku-4-5"}}\n')

    const env = (name: string): string | undefined => (name === 'CLAUDE_CONFIG_DIR' ? custom : undefined)
    assert.equal(findAgentModel('claude', '/home/me/app', { env, home }), 'Claude Haiku 4.5')
  })

  it('reads OMP model changes for the workspace and uses the model tooltip in both modes', () => {
    freshHome()
    const bucket = join(home, '.omp', 'agent', 'sessions', 'opaque-workspace-bucket')
    mkdirSync(bucket, { recursive: true })
    const file = join(bucket, 'main.jsonl')
    const records = [
      { type: 'session', version: 3, id: 'main', timestamp: '2026-11-06T00:00:00Z', cwd: '/home/me/app' },
      { type: 'model_change', id: 'model-a', parentId: null, model: 'anthropic/claude-opus-5-5' },
      { type: 'message', id: 'answer', parentId: 'model-a', message: { role: 'assistant', model: 'claude-opus-5-5', content: [] } },
      { type: 'model_change', id: 'model-b', parentId: 'answer', role: 'default', model: 'anthropic/claude-sonnet-5-5' }
    ]
    writeFileSync(file, records.map(record => JSON.stringify(record)).join('\n') + '\n')
    const sources = { env: noEnv, home }
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Claude Sonnet 5.5')
    for (const incognito of [false, true]) {
      const activity = buildPluginActivity({ projectName: 'app', agentType: 'omp', runningAgentCount: 1, activeWorkspaceCount: 1,
        startedAt: new Date('2026-11-06T00:00:00Z'), useUploadedArt: true,
        model: findAgentModel('omp', '/home/me/app', sources), incognito })
      assert.equal(activity.smallImageKey, 'omp')
      assert.equal(activity.smallImageText, 'Claude Sonnet 5.5')
    }
    appendFileSync(file, JSON.stringify({ type: 'model_change', id: 'model-c', parentId: 'model-b',
      role: 'default', model: 'google-antigravity/gemini-3.8-flash' }) + '\n' +
      JSON.stringify({ type: 'message', message: { role: 'user', content: 'x'.repeat(200_000) } }) + '\n')
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Gemini 3.8 Flash')
  })

  it('does not take an OMP model from another workspace or a newer child-session artifact', () => {
    freshHome()
    const root = join(home, '.omp', 'agent', 'sessions')
    const write = (bucket: string, cwd: string, model: string) => {
      const directory = join(root, bucket)
      mkdirSync(directory, { recursive: true })
      const file = join(directory, 'session.jsonl')
      writeFileSync(file, JSON.stringify({ type: 'session', version: 3, cwd }) + '\n' +
        JSON.stringify({ type: 'model_change', model }) + '\n')
      return file
    }
    const main = write('workspace', '/home/me/app', 'anthropic/claude-sonnet-5-5')
    const old = new Date(Date.now() - 3_600_000)
    utimesSync(main, old, old)
    write('other', '/home/me/other', 'openai/gpt-4o')
    write('workspace/session/children', '/home/me/app', 'openai/gpt-4o')
    assert.equal(findAgentModel('omp', '/home/me/app', { env: noEnv, home }), 'Claude Sonnet 5.5')
    assert.equal(findAgentModel('omp', '/home/me/missing', { env: noEnv, home }), null)
  })

  it('honours an explicit OMP agent directory without guessing a model from config', () => {
    freshHome()
    const agentDir = join(home, 'custom-omp')
    const bucket = join(agentDir, 'sessions', 'workspace')
    mkdirSync(bucket, { recursive: true })
    writeFileSync(join(agentDir, 'config.yml'), 'model: openai/gpt-4o\n')
    const sources = { home, env: (name: string) => name === 'PI_CODING_AGENT_DIR' ? agentDir : undefined }
    assert.equal(findAgentModel('omp', '/home/me/app', sources), null)
    writeFileSync(join(bucket, 'session.jsonl'),
      '{"type":"session","version":3,"cwd":"/home/me/app"}\n' +
      '{"type":"model_change","model":"anthropic/claude-opus-5-5"}\n')
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Claude Opus 5.5')
  })

  it('ignores auxiliary OMP model usage and unrelated tool metadata', () => {
    freshHome()
    const bucket = join(home, '.omp', 'agent', 'sessions', 'workspace')
    mkdirSync(bucket, { recursive: true })
    const file = join(bucket, 'session.jsonl')
    const records = [
      { type: 'session', version: 3, cwd: '/home/me/app' },
      { type: 'model_change', model: 'anthropic/claude-sonnet-5-5' },
      { type: 'message', message: { role: 'assistant', model: 'claude-sonnet-5-5' } },
      { type: 'model_usage', purpose: 'title-drift', role: 'judge', model: 'openai/gpt-4o' }
    ]
    writeFileSync(file, records.map(record => JSON.stringify(record)).join('\n') + '\n')
    const sources = { env: noEnv, home }
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Claude Sonnet 5.5')
    appendFileSync(file, JSON.stringify({ type: 'message', message: { role: 'toolResult', model: 'openai/gpt-4o' } }) + '\n')
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Claude Sonnet 5.5')
    appendFileSync(file, JSON.stringify({ type: 'model_change', role: 'default', model: 'anthropic/claude-opus-5-5' }) + '\n')
    appendFileSync(file, JSON.stringify({ type: 'model_usage', purpose: 'auto-graph', model: 'openai/gpt-4o' }) + '\n')
    assert.equal(findAgentModel('omp', '/home/me/app', sources), 'Claude Opus 5.5')
  })

  it('reads Antigravity model changes from conversation transcript and uses model tooltip in both modes', () => {
    freshHome()
    const agyHome = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(agyHome, { recursive: true })
    const convId = 'conv-test-123'
    writeFileSync(join(agyHome, 'history.jsonl'), JSON.stringify({
      workspace: '/home/me/app',
      conversationId: convId,
      timestamp: Date.now()
    }) + '\n')
    const transcriptDir = join(agyHome, 'brain', convId, '.system_generated', 'logs')
    mkdirSync(transcriptDir, { recursive: true })
    const transcriptFile = join(transcriptDir, 'transcript.jsonl')
    writeFileSync(transcriptFile, JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash (High).\n</USER_SETTINGS_CHANGE>'
    }) + '\n')
    const sources = { env: noEnv, home }
    assert.equal(findAgentModel('antigravity', '/home/me/app', sources), 'Gemini 3.8 Flash (High)')
    assert.equal(findAgentModel('agy', '/home/me/app', sources), 'Gemini 3.8 Flash (High)')

    for (const incognito of [false, true]) {
      const activity = buildPluginActivity({
        projectName: 'app',
        agentType: 'antigravity',
        runningAgentCount: 1, activeWorkspaceCount: 1,
        startedAt: new Date('2026-11-06T00:00:00Z'),
        useUploadedArt: true,
        model: findAgentModel('antigravity', '/home/me/app', sources),
        incognito
      })
      assert.equal(activity.smallImageKey, 'agy')
      assert.equal(activity.smallImageText, 'Gemini 3.8 Flash (High)')
    }

    appendFileSync(transcriptFile, JSON.stringify({
      step_index: 1,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from Gemini 3.8 Flash (High) to gemini-2.5-pro.\n</USER_SETTINGS_CHANGE>'
    }) + '\n')
    assert.equal(findAgentModel('antigravity', '/home/me/app', sources), 'Gemini 2.5 Pro')

    appendFileSync(transcriptFile, JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT',
      content: '<USER_REQUEST>\ngo\n</USER_REQUEST>' }) + '\n')
    for (const step_index of [2, 4]) {
      appendFileSync(transcriptFile, JSON.stringify({ step_index, source: 'MODEL', type: 'PLANNER_RESPONSE',
        input_tokens: 300, cache_read_tokens: 9000, output_tokens: 20 }) + '\n')
    }
    assert.deepEqual(findAgentDetails('antigravity', '/home/me/app', sources), { mode: null, effort: null, tokens: 640, prompts: 1 })
  })

  it('ignores the settings-change phrase when it is only quoted in tool calls, tool output or thinking', () => {
    freshHome()
    const agyHome = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(agyHome, { recursive: true })
    writeFileSync(join(agyHome, 'history.jsonl'), JSON.stringify({ workspace: '/home/me/app', conversationId: 'c1' }) + '\n')
    const transcriptDir = join(agyHome, 'brain', 'c1', '.system_generated', 'logs')
    mkdirSync(transcriptDir, { recursive: true })
    const phrase = '<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from Gemini 3.8 Flash (High) to gemini-2.5-pro.\n</USER_SETTINGS_CHANGE>'
    const entries = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT',
        content: '<USER_REQUEST>\nhi\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 3.8 Flash (High). No need to comment on this change if the user doesn\'t ask about it.\n</USER_SETTINGS_CHANGE>\n</ADDITIONAL_METADATA>' },
      { step_index: 1, source: 'MODEL', type: 'GENERIC', content: phrase },
      { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: phrase,
        tool_calls: [{ name: 'edit_file', args: { Replacement: JSON.stringify(JSON.stringify(phrase)) } }] },
      { step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT',
        content: 'Why does `Model Selection` to Gemini 2.5 Pro. show up?' }
    ]
    writeFileSync(join(transcriptDir, 'transcript.jsonl'), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
    assert.equal(findAgentModel('antigravity', '/home/me/app', { env: noEnv, home }), 'Gemini 3.8 Flash (High)')
  })

  it('falls back to Antigravity settings.json when no conversation transcript is recorded', () => {
    freshHome()
    const agyHome = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(agyHome, { recursive: true })
    writeFileSync(join(agyHome, 'settings.json'), JSON.stringify({ model: 'Gemini 3.8 Flash (High)' }))
    assert.equal(findAgentModel('antigravity', '/home/me/app', { env: noEnv, home }), 'Gemini 3.8 Flash (High)')
  })

  it('honours an explicit ANTIGRAVITY_HOME directory override', () => {
    freshHome()
    const custom = join(home, 'custom-agy')
    mkdirSync(custom, { recursive: true })
    writeFileSync(join(custom, 'settings.json'), JSON.stringify({ model: 'gemini-2.0-flash' }))
    const sources = { home, env: (name: string) => name === 'ANTIGRAVITY_HOME' ? custom : undefined }
    assert.equal(findAgentModel('antigravity', '/home/me/app', sources), 'Gemini 2.0 Flash')
  })

  it('knows nothing for an unsupported agent or a missing log', () => {
    freshHome()
    assert.equal(findAgentModel('opencode', '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel('claude', '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel('codex', '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel('omp', '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel('antigravity', '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel(null, '/home/me/app', { env: noEnv, home }), null)
    assert.equal(findAgentModel('claude', null, { env: noEnv, home }), null)
  })

  it('lets the registry hand a custom agent id an existing resolver', () => {
    freshHome()
    const day = join(home, '.codex', 'sessions', '2026', '10', '08')
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'rollout-a.jsonl'),
      '{"type":"session_meta","payload":{"cwd":"/home/me/app"}}\n{"type":"turn_context","payload":{"model":"gpt-5.1-codex"}}\n')
    const registry = createAgentRegistry({ overrides: { 'my-codex': { modelResolver: 'codex' } } })
    assert.equal(findAgentModel('my-codex', '/home/me/app', { env: noEnv, home }, registry), 'GPT-5.1 Codex')
    assert.equal(findAgentModel('other-agent', '/home/me/app', { env: noEnv, home }, registry), null)
  })

  it('has no resolver for an unknown agent and logs the unknown id once', () => {
    freshHome()
    const logs: string[] = []
    const registry = createAgentRegistry({ log: message => logs.push(message) })
    for (let poll = 0; poll < 3; poll++) assert.equal(findAgentModel('new-agent', '/home/me/app', { env: noEnv, home }, registry), null)
    assert.equal(logs.length, 1)
  })

  it('names an unknown resolver id once and falls back to no model', () => {
    freshHome()
    const logs: string[] = []
    const registry = createAgentRegistry({ log: message => logs.push(message),
      overrides: { 'my-agent': { modelResolver: 'constructor' } } })
    for (let poll = 0; poll < 3; poll++) assert.equal(findAgentModel('my-agent', '/home/me/app', { env: noEnv, home }, registry), null)
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /resolver/)
  })

  it('swallows a failing resolver, logs it once and falls back to no model', () => {
    freshHome()
    // A file where the sessions folder belongs makes the directory scan throw.
    writeFileSync(join(home, 'sessions'), 'not a directory')
    const sources = { home, env: (name: string) => name === 'CODEX_HOME' ? home : undefined }
    const logs: string[] = []
    const registry = createAgentRegistry({ log: message => logs.push(message) })
    for (let poll = 0; poll < 3; poll++) assert.equal(findAgentModel('codex', '/home/me/app', sources, registry), null)
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /Model lookup/)
  })
})
