import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'

// Parity coverage for the MCP control surface: the spawn launch knobs
// (permissions / auth_mode / effort) reaching the runtime, the three delete
// tools and their ended-state guards, the run-history listing, and that the new
// tools are advertised in the tool list. child_process is mocked so the real
// tmux driver inside spawnWorker is fully controlled and never touches tmux.

// Each `new-window` returns a fresh @<id> %<id> pair so parseTmuxIds succeeds;
// everything else returns a benign value. spawnSync stays a no-op stub: runs.ts
// uses it only for best-effort tmux probes that are allowed to fail.
const execFileSync = vi.hoisted(() => vi.fn())
const spawnSync = vi.hoisted(() => vi.fn(() => ({ status: 1, stdout: '', stderr: '' })))

vi.mock('node:child_process', () => ({ execFileSync, spawnSync }))

let windowSeq = 0

beforeEach(() => {
  windowSeq = 0
  spawnSync.mockClear()
  execFileSync.mockReset()
  // The real tmux driver does execFileSync(...).trim(), so every return is a
  // string. `which` output is unused (the call only needs to not throw).
  // Membership probes list these; tests seed records with ids up to @7.
  const windows = new Set(['@0', '@1', '@7'])
  const panes = new Set(['%0', '%1', '%7'])
  execFileSync.mockImplementation((file: string, args: string[]) => {
    if ((file === 'which' || file === 'where')) return `/usr/bin/${args[0]}\n`
    if (file === process.execPath && String(args?.[0] ?? '').includes('winmux')) { file = 'tmux'; args = args!.slice(1) }
    if (file !== 'tmux') return ''
    if (args[0] === 'new-window') {
      windowSeq += 1
      windows.add(`@${windowSeq}`)
      panes.add(`%${windowSeq}`)
      return `@${windowSeq} %${windowSeq}\n`
    }
    if (args[0] === 'display-message') return '@0 %0\n'
    if (args[0] === 'list-windows') return `${[...windows].join('\n')}\n`
    if (args[0] === 'list-panes') return `${[...panes].join('\n')}\n`
    if (args[0] === 'capture-pane') return 'ready\n'
    return ''
  })
})

let tmpDir: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-mcp-parity-'))
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  delete process.env.REEVES_CONFIG
  rmSync(tmpDir, { recursive: true, force: true })
})

type ToolResult = { content: Array<{ text: string }>; isError?: boolean }

function payload(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text)
}

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const { handleAgentMcpTool } = await import('../src/surfaces/mcp/server.js')
  return handleAgentMcpTool(name, args) as ToolResult
}

function makeRun(id: string, overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    name: `run-${id}`,
    status: 'running',
    tmux_session: `reeves_${id}`,
    reeves_window_id: '@0',
    reeves_pane_id: '%0',
    root_agent_id: `${id}-root`,
    working_dir: '/tmp',
    preset_name: null,
    started_at: '2026-01-01T00:00:00.000Z',
    ended_at: null,
    ...overrides,
  }
}

function makeAgent(id: string, runId: string, overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    run_id: runId,
    nickname: `agent-${id}`,
    provider: 'cc',
    model: '',
    role: 'worker',
    working_dir: '/tmp',
    task: 'test task',
    task_status: 'queued',
    task_note: '',
    tmux_session: `reeves_${runId}`,
    tmux_window_id: '@1',
    tmux_pane_id: '%1',
    rc_enabled: false,
    permissions: 'ask',
    inbox: [],
    last_seen: Date.now(),
    started_at: '2026-01-01T00:00:01.000Z',
    ended_at: null,
    ...overrides,
  }
}

// Command name from a mocked exec call: 'tmux X' on POSIX, 'node <winmux> X' on win32.
function tmuxCmdName(call: unknown[]): string | undefined {
  const [file, args] = call as [string, string[]]
  if (file === 'tmux') return args?.[0]
  if (file === process.execPath && args?.[0]?.includes('winmux')) return args?.[1]
  return undefined
}

// Command args from a mocked exec call with the winmux prefix stripped.
function tmuxCallArgs(call: unknown[]): string[] {
  const [file, args] = call as [string, string[]]
  if (file === process.execPath && args?.[0]?.includes('winmux')) return args.slice(1)
  return args ?? []
}

describe('mcp parity tools', () => {
  describe('spawn launch knobs', () => {
    it('honors permissions:skip on the spawned worker', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('skip-run'))

      const result = await call('spawn', { run_id: 'skip-run', provider: 'cc', permissions: 'skip' })
      expect(result.isError).toBeUndefined()
      const agent = payload(result)
      expect(agent.permissions).toBe('skip')

      // The persisted record carries the same mode, so a later reader sees it too.
      const { readAgent } = await import('../src/core/runs.js')
      expect(readAgent('skip-run', agent.id).permissions).toBe('skip')
    })

    it('leaves the task text and inbox out of the spawn result', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('slim-spawn-run'))

      const result = await call('spawn', { run_id: 'slim-spawn-run', provider: 'cc', task: 'write the whole brief here' })
      expect(result.isError).toBeUndefined()
      const agent = payload(result)
      expect(agent).not.toHaveProperty('task')
      expect(agent).not.toHaveProperty('inbox')
      expect(agent.id).toBeTruthy()

      // The record on disk still has the task.
      const { readAgent } = await import('../src/core/runs.js')
      expect(readAgent('slim-spawn-run', agent.id).task).toBe('write the whole brief here')
    })

    it('falls back to the global default for an unknown permissions value', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('bad-perm-run'))

      // The global default is 'ask'; an unknown value must normalize away, not pass through.
      const result = await call('spawn', { run_id: 'bad-perm-run', provider: 'cc', permissions: 'nonsense' })
      expect(result.isError).toBeUndefined()
      expect(payload(result).permissions).toBe('ask')
    })

    it('passes auth_mode and effort through to the launched command', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('knobs-run'))

      // cc renders both knobs as launch flags (--bare for api-key, --effort high),
      // so its shell command is where the pass-through is observable.
      const result = await call('spawn', {
        run_id: 'knobs-run',
        provider: 'cc',
        auth_mode: 'api-key',
        effort: 'high',
      })
      expect(result.isError).toBeUndefined()

      // The runtime builds the CLI command from these knobs and shells it via the
      // tmux new-window call, so the rendered shell command must carry both flags.
      const newWindow = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'new-window')!
      const shellCommand = String(newWindow[1]![newWindow[1]!.length - 1])
      expect(shellCommand).toContain('--effort')
      expect(shellCommand).toContain('high')
      expect(shellCommand).toContain('--bare')
    })
  })

  describe('delete', () => {
    it('deletes an ended agent and refuses a live one', async () => {
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('del-run'))
      writeAgent(makeAgent('live-agent', 'del-run', { ended_at: null }))
      writeAgent(makeAgent('ended-agent', 'del-run', { ended_at: '2026-01-01T00:02:00.000Z' }))

      const live = await call('delete', { agent_id: 'live-agent' })
      expect(live.isError).toBe(true)
      expect(payload(live).error).toMatch(/stop agent before deleting/i)

      const ended = await call('delete', { agent_id: 'ended-agent' })
      expect(ended.isError).toBeUndefined()
      expect(payload(ended).id).toBe('ended-agent')

      expect(listAgents('del-run').map(a => a.id)).toEqual(['live-agent'])
    })

    it('reports a missing agent on delete', async () => {
      const result = await call('delete', { agent_id: 'ghost' })
      expect(result.isError).toBe(true)
      expect(payload(result).error).toContain('Agent not found')
    })
  })

  describe('delete_run', () => {
    it('deletes an ended run, archiving it to history', async () => {
      const { writeRun, listRuns, listRunHistory } = await import('../src/core/runs.js')
      writeRun(makeRun('ended-run', { status: 'ended', ended_at: '2026-01-01T00:03:00.000Z' }))

      const result = await call('delete_run', { run_id: 'ended-run' })
      expect(result.isError).toBeUndefined()
      expect(payload(result).id).toBe('ended-run')

      expect(listRuns().map(r => r.id)).not.toContain('ended-run')
      expect(listRunHistory().map(r => r.id)).toContain('ended-run')
    })

    it('refuses to delete a still-running run', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('running-run'))

      const result = await call('delete_run', { run_id: 'running-run' })
      expect(result.isError).toBe(true)
      expect(payload(result).error).toMatch(/stop run before deleting/i)
    })

    it('reports a missing run on delete_run', async () => {
      const result = await call('delete_run', { run_id: 'no-such-run' })
      expect(result.isError).toBe(true)
      expect(payload(result).error).toContain('Run not found')
    })
  })

  describe('delete_history and list_history', () => {
    it('lists then deletes an existing history record', async () => {
      const { writeRun, archiveAndRemoveRun } = await import('../src/core/runs.js')
      // Seed a real history record by archiving an ended run.
      writeRun(makeRun('hist-run', { status: 'ended', ended_at: '2026-01-01T00:04:00.000Z' }))
      archiveAndRemoveRun('hist-run', 'ended')

      const listed = await call('list_history', {})
      expect(listed.isError).toBeUndefined()
      expect(payload(listed).map((r: any) => r.id)).toContain('hist-run')

      const deleted = await call('delete_history', { id: 'hist-run' })
      expect(deleted.isError).toBeUndefined()
      expect(payload(deleted)).toEqual({ deleted: true, id: 'hist-run' })

      const after = await call('list_history', {})
      expect(payload(after).map((r: any) => r.id)).not.toContain('hist-run')
    })

    it('refuses to delete a history record that does not exist', async () => {
      const result = await call('delete_history', { id: 'ghost-history' })
      expect(result.isError).toBe(true)
      expect(payload(result).error).toContain('history record not found')
    })
  })

  describe('open', () => {
    it('switches the tmux client to a run reeves tab', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('open-run'))

      const result = await call('open', { id: 'open-run' })
      expect(result.isError).toBeUndefined()
      expect(payload(result)).toEqual({ session: 'reeves_open-run', window: 'reeves', label: 'run-open-run' })

      const switched = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'switch-client')!
      expect(tmuxCallArgs(switched)).toEqual(['switch-client', '-t', 'reeves_open-run:reeves'])
    })

    it('opens a specific agent window when given an agent id', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('open-run2'))
      writeAgent(makeAgent('open-agent', 'open-run2', { tmux_window_id: '@7' }))

      const result = await call('open', { id: 'open-agent' })
      expect(result.isError).toBeUndefined()
      expect(payload(result)).toEqual({ session: 'reeves_open-run2', window: '@7', label: 'agent-open-agent' })
    })

    it('reports when no run or agent matches the id', async () => {
      const result = await call('open', { id: 'nothing' })
      expect(result.isError).toBe(true)
      expect(payload(result).error).toContain('no run or agent found')
    })
  })

  describe('tool registry', () => {
    it('advertises the new parity tools in tools/list', async () => {
      const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
      const names = MCP_TOOLS.map(tool => tool.name)
      for (const name of ['delete', 'delete_run', 'delete_history', 'list_history', 'open']) {
        expect(names).toContain(name)
      }
    })

    it('advertises the spawn launch knobs in the spawn input schema', async () => {
      const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
      const spawn = MCP_TOOLS.find(tool => tool.name === 'spawn')!
      const props = spawn.inputSchema.properties as Record<string, any>
      expect(props.permissions.enum).toEqual(['ask', 'skip'])
      expect(props.auth_mode.enum).toEqual(['default', 'api-key'])
      expect(props.effort.enum).toContain('high')
    })

    it('advertises the config, preset, host, doctor, reap, and skills tools', async () => {
      const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
      const names = MCP_TOOLS.map(tool => tool.name)
      for (const name of ['doctor', 'get_config', 'set_config', 'list_presets', 'save_preset', 'start_preset', 'delete_preset', 'list_hosts', 'attach_host', 'detach_host', 'reap', 'install_skills']) {
        expect(names).toContain(name)
      }
    })

    it('does not disclaim auth_mode and effort in the save_preset description', async () => {
      const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
      const savePreset = MCP_TOOLS.find(tool => tool.name === 'save_preset')!
      expect(savePreset.description).not.toMatch(/not stored/)
    })

    it('advertises the read-only list_tools catalogue tool', async () => {
      const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
      const names = MCP_TOOLS.map(tool => tool.name)
      expect(names).toContain('list_tools')
      const listTools = MCP_TOOLS.find(tool => tool.name === 'list_tools')!
      expect(listTools.inputSchema.properties).toEqual({})
    })

    it('reap returns a reaped array (empty when tmux is unavailable)', async () => {
      const result = payload(await call('reap', {}))
      expect(Array.isArray(result.reaped)).toBe(true)
      expect(result.reaped).toHaveLength(0)
    })

    it('install_skills writes the skill under the home dir and reports status', async () => {
      process.env.REEVES_HOME = tmpDir
      try {
        const installed = payload(await call('install_skills', {}))
        expect(Array.isArray(installed)).toBe(true)
        expect(installed.every((r: any) => r.ok)).toBe(true)
        const status = payload(await call('install_skills', { status: true }))
        expect(status.every((r: any) => r.present && r.current)).toBe(true)
      } finally {
        delete process.env.REEVES_HOME
      }
    })
  })

  describe('resources and instructions', () => {
    it('advertises the providers and guide resources', async () => {
      const { listMcpResources } = await import('../src/surfaces/mcp/server.js')
      const uris = listMcpResources().map(r => r.uri)
      expect(uris).toContain('reevesagents://providers')
      expect(uris).toContain('reevesagents://guide')
    })

    it('reads the guide resource as markdown that names the drive loop', async () => {
      const { readMcpResource } = await import('../src/surfaces/mcp/server.js')
      const guide = readMcpResource('reevesagents://guide')
      expect(guide.mimeType).toBe('text/markdown')
      expect(guide.text).toMatch(/list_providers/)
      expect(guide.text).toMatch(/send_key/)
    })

    it('rejects an unknown resource uri', async () => {
      const { readMcpResource } = await import('../src/surfaces/mcp/server.js')
      expect(() => readMcpResource('reevesagents://nope')).toThrow(/Unknown resource/)
    })

    it('the connect-time instructions name the drive-loop tools', async () => {
      const { MCP_INSTRUCTIONS } = await import('../src/surfaces/mcp/server.js')
      for (const cmd of ['list_providers', 'spawn', 'send_text', 'send_key', 'read']) {
        expect(MCP_INSTRUCTIONS).toContain(cmd)
      }
    })
  })

  describe('doctor', () => {
    it('returns the environment checks', async () => {
      const checks = payload(await call('doctor', {}))
      expect(Array.isArray(checks)).toBe(true)
      expect(checks.length).toBeGreaterThan(0)
      expect(checks[0]).toHaveProperty('status')
    })
  })

  describe('config', () => {
    it('get_config and set_config round-trip with validation', async () => {
      expect(payload(await call('get_config', {})).max_agents).toBe(100)

      const after = payload(await call('set_config', { max_agents: 20, language: 'tr' }))
      expect(after.max_agents).toBe(20)
      expect(after.language).toBe('tr')

      const bad = await call('set_config', { max_agents: 0 })
      expect(bad.isError).toBe(true)
      expect(payload(bad).error).toMatch(/positive integer/)

      const empty = await call('set_config', {})
      expect(empty.isError).toBe(true)
      expect(payload(empty).error).toMatch(/no config fields/)
    })

    it('sets the flow and pulse fields, including 0 where it is allowed', async () => {
      const defaults = payload(await call('get_config', {}))
      expect(defaults).toMatchObject({ review_min_seconds: 30, review_evidence_retries: 1, dispatch_confirm_seconds: 90, agent_pulse_ms: 5000 })

      const saved = payload(await call('set_config', { review_min_seconds: 0, review_evidence_retries: 2, dispatch_confirm_seconds: 120, agent_pulse_ms: 0 }))
      expect(saved).toMatchObject({ review_min_seconds: 0, review_evidence_retries: 2, dispatch_confirm_seconds: 120, agent_pulse_ms: 0 })
      expect(payload(await call('get_config', {}))).toMatchObject({ review_min_seconds: 0, review_evidence_retries: 2, dispatch_confirm_seconds: 120, agent_pulse_ms: 0 })

      // posint fields refuse 0; nonneg-int fields refuse negatives and fractions; nothing is coerced from a string.
      for (const [patch, message] of [
        [{ review_evidence_retries: 0 }, /review evidence retries must be a positive integer/],
        [{ dispatch_confirm_seconds: 0 }, /dispatch confirm \(s\) must be a positive integer/],
        [{ review_min_seconds: -1 }, /review min seconds must be zero or a positive integer/],
        [{ agent_pulse_ms: 1.5 }, /agent pulse \(ms\) must be zero or a positive integer/],
        [{ agent_pulse_ms: '5000' }, /agent pulse \(ms\) must be zero or a positive integer/],
      ] as const) {
        const bad = await call('set_config', patch)
        expect(bad.isError, JSON.stringify(patch)).toBe(true)
        expect(payload(bad).error).toMatch(message)
      }
      // A rejected patch leaves the saved values alone.
      expect(payload(await call('get_config', {}))).toMatchObject({ review_evidence_retries: 2, agent_pulse_ms: 0 })
    })
  })

  describe('presets', () => {
    it('keeps auth_mode and effort when a run with them is saved as a preset', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('pk'))
      writeAgent(makeAgent('pk-root', 'pk', { role: 'root', nickname: 'lead', provider: 'cc', task: '', auth_mode: 'api-key', effort: 'high' }))
      const saved = payload(await call('save_preset', { run_id: 'pk', name: 'knob-team' }))
      expect(saved.root.auth_mode).toBe('api-key')
      expect(saved.root.effort).toBe('high')
    })

    it('saves a run as a preset, lists, starts, and deletes it', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('pr'))
      writeAgent(makeAgent('pr-root', 'pr', { role: 'root', nickname: 'lead', provider: 'cc', task: '' }))
      writeAgent(makeAgent('pr-w', 'pr', { role: 'worker', nickname: 'hand', provider: 'codex', task: '' }))

      const saved = payload(await call('save_preset', { run_id: 'pr', name: 'my-team' }))
      expect(saved.name).toBe('my-team')
      expect(saved.workers).toHaveLength(1)
      expect(saved.root.auth_mode).toBe('default')
      expect(saved.root.effort).toBe('default')

      expect(payload(await call('list_presets', {})).map((p: any) => p.name)).toContain('my-team')

      const started = payload(await call('start_preset', { name: 'my-team', working_dir: '/tmp' }))
      expect(started.run.preset_name).toBe('my-team')
      expect(started.agents).toHaveLength(2)

      expect(payload(await call('delete_preset', { name: 'my-team' }))).toEqual({ deleted: true, name: 'my-team' })

      const missing = await call('start_preset', { name: 'my-team' })
      expect(missing.isError).toBe(true)
    })

    it('start_preset leaves task text and inbox out of the result but keeps them on disk', async () => {
      const { writeRun, writeAgent, readAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('ps'))
      writeAgent(makeAgent('ps-root', 'ps', { role: 'root', nickname: 'lead', provider: 'cc', task: 'ROOT PROMPT long text' }))
      writeAgent(makeAgent('ps-w', 'ps', { role: 'worker', nickname: 'hand', provider: 'codex', task: 'WORKER PROMPT long text' }))
      payload(await call('save_preset', { run_id: 'ps', name: 'slim-team' }))

      try {
        const started = payload(await call('start_preset', { name: 'slim-team', working_dir: '/tmp' }))
        expect(Object.keys(started).sort()).toEqual(['agents', 'run'])
        expect(started.run.id).toEqual(expect.any(String))
        expect(started.agents).toHaveLength(2)
        expect(JSON.stringify(started)).not.toContain('PROMPT long text')
        for (const agent of started.agents) {
          expect(agent.id).toEqual(expect.any(String))
          expect(agent.run_id).toBe(started.run.id)
          expect(agent).not.toHaveProperty('task')
          expect(agent).not.toHaveProperty('inbox')
        }

        // Core storage keeps the prompt and the inbox; only the MCP result trims them.
        const stored = started.agents.map((agent: any) => readAgent(started.run.id, agent.id))
        expect(stored.map((agent: any) => agent.task).sort()).toEqual(['ROOT PROMPT long text', 'WORKER PROMPT long text'])
        for (const agent of stored) expect(agent).toHaveProperty('inbox')
      } finally {
        await call('delete_preset', { name: 'slim-team' })
      }
    })

    it('list_presets omits slot initial_prompt by default and returns full records with verbose', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      const { listPresets } = await import('../src/core/store.js')
      writeRun(makeRun('pp'))
      writeAgent(makeAgent('pp-root', 'pp', { role: 'root', nickname: 'lead', provider: 'cc', task: 'ROOT PROMPT long text' }))
      writeAgent(makeAgent('pp-w', 'pp', { role: 'worker', nickname: 'hand', provider: 'codex', task: 'WORKER PROMPT long text' }))
      payload(await call('save_preset', { run_id: 'pp', name: 'prompt-team' }))

      try {
        const find = (list: any[]) => list.find((p: any) => p.name === 'prompt-team')

        const slim = find(payload(await call('list_presets', {})))
        expect(slim).toBeDefined()
        expect(slim.root).not.toHaveProperty('initial_prompt')
        expect(slim.workers).toHaveLength(1)
        expect(slim.workers[0]).not.toHaveProperty('initial_prompt')
        expect(JSON.stringify(slim)).not.toContain('PROMPT long text')
        expect(slim.root.nickname_template).toBe('lead')
        expect(slim.workers[0].provider).toBe('codex')

        const full = find(payload(await call('list_presets', { verbose: true })))
        expect(full.root.initial_prompt).toBe('ROOT PROMPT long text')
        expect(full.workers[0].initial_prompt).toBe('WORKER PROMPT long text')
        const stripped = JSON.parse(JSON.stringify(full))
        delete stripped.root.initial_prompt
        delete stripped.workers[0].initial_prompt
        expect(slim).toEqual(stripped)

        // Core storage keeps the prompt; only the MCP listing trims it.
        const core = JSON.parse(JSON.stringify(listPresets())).find((p: any) => p.name === 'prompt-team')
        expect(core.root.initial_prompt).toBe('ROOT PROMPT long text')
        expect(core).toEqual(full)
      } finally {
        await call('delete_preset', { name: 'prompt-team' })
      }
    })
  })

  describe('mcp hosts', () => {
    it('lists, attaches, and detaches hosts', async () => {
      const hosts = payload(await call('list_hosts', {}))
      expect(Array.isArray(hosts)).toBe(true)
      expect(hosts.some((h: any) => h.key === 'cc')).toBe(true)

      const attached = payload(await call('attach_host', { key: 'cc' }))
      expect(Array.isArray(attached)).toBe(true)
      expect(attached[0].key).toBe('cc')

      expect(payload(await call('detach_host', { key: 'cc' })).key).toBe('cc')
    })

    it('forwards the attach_host tool set to the registered command', async () => {
      const added = () => execFileSync.mock.calls.filter(c => c[0] === 'claude' && c[1]?.[1] === 'add').at(-1)![1] as string[]

      await call('attach_host', { key: 'cc', tools: 'core' })
      expect(added().slice(-3)).toEqual(['mcp', '--tools', 'core'])

      await call('attach_host', { key: 'cc', tools: 'full' })
      expect(added()).not.toContain('--tools')

      await call('attach_host', { tools: 'core' })
      expect(added().slice(-3)).toEqual(['mcp', '--tools', 'core'])
    })
  })

  describe('list_notifications', () => {
    it('returns recent events with summary, supports filters, rejects invalid args, and stays out of core', async () => {
      const { appendNotification, markNotificationsRead } = await import('../src/core/notifications.js')
      const { advertisedTools } = await import('../src/surfaces/mcp/server.js')

      expect(advertisedTools('core').map(t => t.name)).not.toContain('list_notifications')
      expect(advertisedTools('full').map(t => t.name)).toContain('list_notifications')

      appendNotification({ kind: 'run.created', severity: 'info', run_id: 'r1', agent_id: 'a1', title: 'Run 1 started' })
      appendNotification({ kind: 'agent.needs_human', severity: 'warn', run_id: 'r2', agent_id: 'a2', title: 'Approval needed' })
      markNotificationsRead(1)
      appendNotification({ kind: 'run.stopped', severity: 'info', run_id: 'r1', agent_id: 'a1', title: 'Run 1 ended' })

      const all = payload(await call('list_notifications', {}))
      expect(all.total).toBe(3)
      expect(all.unread).toBe(2)
      expect(all.events.map((e: any) => e.seq)).toEqual([3, 2, 1])
      expect(all.summary.unread).toBe(2)
      expect(all.summary.latest_seq).toBe(3)

      const byRun = payload(await call('list_notifications', { run: 'r1' }))
      expect(byRun.total).toBe(2)
      expect(byRun.events.map((e: any) => e.seq)).toEqual([3, 1])

      const since = payload(await call('list_notifications', { since: 1 }))
      expect(since.total).toBe(2)
      expect(since.events.map((e: any) => e.seq)).toEqual([3, 2])

      const unreadOnly = payload(await call('list_notifications', { unread: true }))
      expect(unreadOnly.total).toBe(2)
      expect(unreadOnly.events.map((e: any) => e.seq)).toEqual([3, 2])

      const limited = payload(await call('list_notifications', { limit: 1 }))
      expect(limited.total).toBe(3)
      expect(limited.events.map((e: any) => e.seq)).toEqual([3])

      for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: '2' }, { since: -1 }, { unread: 'true' }, { run: 42 }]) {
        const res = await call('list_notifications', bad)
        expect(res.isError).toBe(true)
      }
    })

    it('pages older events with an exclusive before cursor', async () => {
      const core = await import('../src/core/notifications.js')
      const { appendNotification } = core
      const real = core.readNotifications
      for (const [run, title] of [['r1', 'one'], ['r2', 'two'], ['r1', 'three'], ['r2', 'four']] as const) {
        appendNotification({ kind: 'run.created', severity: 'info', run_id: run, agent_id: `${run}-a`, title })
      }
      const seqs = (res: ToolResult): number[] => payload(res).events.map((e: any) => e.seq)

      // Two pages, each equal to the core result with the MCP default limit semantics.
      const first = payload(await call('list_notifications', { limit: 3 }))
      expect(first.events.map((e: any) => e.seq)).toEqual([4, 3, 2])
      const second = payload(await call('list_notifications', { limit: 3, before: 2 }))
      expect(second.events.map((e: any) => e.seq)).toEqual([1])
      const expected = real({ limit: 3, before: 2 })
      expect(second.events).toEqual(expected.events)
      expect(second.total).toBe(expected.total)
      expect(second.unread).toBe(expected.unread)
      expect(second.read_seq).toBe(expected.read_seq)
      expect(second.latest_seq).toBe(expected.latest_seq)
      expect(second.total).toBe(4)
      expect(second.summary).toEqual(JSON.parse(JSON.stringify(core.notificationSummary())))

      const defaulted = payload(await call('list_notifications', { before: 3 }))
      expect(defaulted.events).toEqual(real({ limit: 20, before: 3 }).events)

      // Exclusive boundary.
      expect(seqs(await call('list_notifications', { before: 4 }))).toEqual([3, 2, 1])
      expect(seqs(await call('list_notifications', { before: 1 }))).toEqual([])

      // Combined with run and limit.
      expect(seqs(await call('list_notifications', { run: 'r1', before: 4, limit: 1 }))).toEqual([3])
      expect(seqs(await call('list_notifications', { run: 'r2', before: 4 }))).toEqual([2])

      // since and before together: filter first, then page.
      const window = payload(await call('list_notifications', { since: 2, before: 3 }))
      expect(window.events).toEqual([])
      expect(window.total).toBe(2)

      // Unchanged without before.
      expect(seqs(await call('list_notifications', {}))).toEqual([4, 3, 2, 1])

      // Invalid values are rejected before the journal is read.
      const spy = vi.spyOn(core, 'readNotifications').mockImplementation((...args) => real(...args))
      for (const bad of [0, -1, 2.5, '3', null, NaN]) {
        const res = await call('list_notifications', { before: bad })
        expect(res.isError).toBe(true)
        expect(payload(res).error).toBe('before must be a positive integer')
      }
      expect(spy).toHaveBeenCalledTimes(0)
      // The spy does intercept the handler's call (guards against a vacuous zero).
      await call('list_notifications', { before: 2 })
      expect(spy).toHaveBeenCalledTimes(1)
      spy.mockRestore()
    })
  })
})
