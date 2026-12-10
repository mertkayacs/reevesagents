import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'

// CLI feature-parity coverage: every command added for parity with the TUI and
// web UI is driven through the real commander program with a temp registry. The
// tmux side effects are intercepted through a single execFileSync mock, so no
// real tmux session is ever touched.

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync, spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))

let tmpDir: string
let savedTmux: string | undefined

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-cli-parity-'))
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
  savedTmux = process.env.TMUX
  delete process.env.TMUX
  execFileSync.mockReset()
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  delete process.env.REEVES_CONFIG
  if (savedTmux === undefined) delete process.env.TMUX
  else process.env.TMUX = savedTmux
  rmSync(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

// Fresh commander program per call so option state from one command never leaks
// into the next. exitOverride turns commander's own exits into throws; we also
// stub process.exit so action-level error exits surface as throws too.
async function loadCli() {
  vi.resetModules()
  const { program } = await import('../src/surfaces/cli/index.js')
  program.exitOverride()
  return program
}

interface RunArgs {
  out: string
  err: string
}

async function runCli(args: string[]): Promise<RunArgs> {
  const program = await loadCli()
  const out: string[] = []
  const err: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...parts) => { out.push(parts.join(' ')) })
  const errSpy = vi.spyOn(console, 'error').mockImplementation((...parts) => { err.push(parts.join(' ')) })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code ?? 0})`)
  }) as never)
  try {
    await program.parseAsync(args, { from: 'user' })
    return { out: out.join('\n'), err: err.join('\n') }
  } catch (error) {
    // Keep what the command printed before it exited: option-parsing rejections are
    // asserted on the error text as well as the exit code.
    if (error instanceof Error) Object.assign(error, { cliOut: out.join('\n'), cliErr: err.join('\n') })
    throw error
  } finally {
    logSpy.mockRestore()
    errSpy.mockRestore()
    exitSpy.mockRestore()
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
  const [, args] = call as [string, string[]]
  if ((call as [string])[0] === process.execPath && args?.[0]?.includes('winmux')) return args.slice(1)
  return args ?? []
}

function makeRun(id: string, overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    name: `run-${id}`,
    status: 'running',
    tmux_session: `reeves-${id}`,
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
    task: 'do work',
    task_status: 'working',
    task_note: '',
    tmux_session: `reeves-${runId}`,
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

// tmux fake for the runtime real driver: every command the runtime issues goes
// through execFileSync('tmux', ...). new-window hands back stable ids; the rest
// returns empty output, which is all the spawn/send/key paths need.
function wireTmux(): void {
  let next = 1
  // Membership probes list these; seeded records use @1/%1, the anchor is @0/%0.
  const windows = new Set(['@0', '@1'])
  const panes = new Set(['%0', '%1'])
  execFileSync.mockImplementation((file: string, args: string[]) => {
      if (file === process.execPath && String(args?.[0] ?? '').includes('winmux')) { file = 'tmux'; args = args!.slice(1) }
  if (file !== 'tmux') return Buffer.from('')
    if (args[0] === 'display-message') return '@0 %0'
    if (args[0] === 'new-window') {
      const id = next++
      windows.add(`@${id}`)
      panes.add(`%${id}`)
      return `@${id} %${id}`
    }
    if (args[0] === 'list-windows') return [...windows].join('\n')
    if (args[0] === 'list-panes') return [...panes].join('\n')
    if (args[0] === 'capture-pane') return 'ready'
    return ''
  })
}

// Same as wireTmux, but makes `which <bin>` throw for the listed binaries so the
// spawn preflight sees them as not installed.
function wireTmuxWithMissing(missingBins: string[]): void {
  let next = 1
  const windows = new Set(['@0', '@1'])
  const panes = new Set(['%0', '%1'])
  execFileSync.mockImplementation((file: string, args: string[]) => {
    if ((file === 'which' || file === 'where')) {
      if (missingBins.includes(args[0] as string)) throw new Error(`which: no ${args[0]}`)
      return Buffer.from('')
    }
      if (file === process.execPath && String(args?.[0] ?? '').includes('winmux')) { file = 'tmux'; args = args!.slice(1) }
  if (file !== 'tmux') return Buffer.from('')
    if (args[0] === 'display-message') return '@0 %0'
    if (args[0] === 'new-window') {
      const id = next++
      windows.add(`@${id}`)
      panes.add(`%${id}`)
      return `@${id} %${id}`
    }
    if (args[0] === 'list-windows') return [...windows].join('\n')
    if (args[0] === 'list-panes') return [...panes].join('\n')
    if (args[0] === 'capture-pane') return 'ready'
    return ''
  })
}

describe('cli parity', () => {
  describe('spawn options', () => {
    it('describes the provider checks in spawn help', async () => {
      const program = await loadCli()
      const spawn = program.commands.find(command => command.name() === 'spawn')!
      let help = ''
      spawn.configureOutput({ writeOut: text => { help += text } })
      spawn.outputHelp()
      expect(help).toContain('installed and CLI-compatible')
      expect(help).not.toMatch(/installed and logged in/i)
    })

    it('spawns into an existing run with --run and applies --skip permissions', async () => {
      wireTmux()
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('rr'))
      writeAgent(makeAgent('rr-root', 'rr', { role: 'root', id: 'rr-root' }))

      const { out } = await runCli(['spawn', 'cc:helper', '--run', 'rr', '--skip', '--prompt', 'hi'])
      expect(out).toMatch(/added 1 agents to/)

      const agents = listAgents('rr')
      const worker = agents.find(agent => agent.role === 'worker')!
      expect(worker.permissions).toBe('skip')
      expect(agents.find(agent => agent.role === 'root')!.id).toBe('rr-root')
    })

    it('starts a new run and sets skip permissions on root and workers with --skip', async () => {
      wireTmux()
      const { listAgents, listRuns } = await import('../src/core/runs.js')

      const { out } = await runCli(['spawn', 'cc:lead', 'codex:worker', '--skip', '--name', 'team'])
      expect(out).toMatch(/started/)
      // watch/steer hints are always shown; the permission-prompt hint is suppressed when skipping.
      expect(out).toContain('watch & steer')
      expect(out).not.toContain('re-run with --skip')

      const run = listRuns()[0]!
      expect(run.name).toBe('team')
      const perms = listAgents(run.id).map(agent => agent.permissions)
      expect(perms).toEqual(['skip', 'skip'])
    })

    it('shows the permission-prompt hint when --skip is not set', async () => {
      wireTmux()
      const { out } = await runCli(['spawn', 'cc:lead', '--name', 'team'])
      expect(out).toContain('re-run with --skip')
      expect(out).toContain('watch & steer')
    })

    it('prints JSON with the run id and agent ids under --json', async () => {
      wireTmux()
      const { out } = await runCli(['spawn', 'cc:lead', 'codex:worker', '--json', '--name', 'team'])
      const parsed = JSON.parse(out)
      expect(parsed.run.id).toBeTruthy()
      expect(parsed.agents).toHaveLength(2)
      expect(parsed.agents[0].role).toBe('root')
      expect(parsed.agents.every((agent: { id: string }) => typeof agent.id === 'string' && agent.id.length > 0)).toBe(true)
    })

    it('keeps colons in the model part of an agent spec', async () => {
      wireTmux()
      const { listAgents, listRuns } = await import('../src/core/runs.js')

      await runCli(['spawn', 'hermes:review:anthropic:claude-opus-4-8', 'cc:lead:opus', 'codex:worker'])

      const agents = listAgents(listRuns()[0]!.id)
      const modelOf = (nickname: string) => agents.find(agent => agent.nickname === nickname)!.model
      expect(agents.find(agent => agent.nickname === 'review')!.provider).toBe('hermes')
      expect(modelOf('review')).toBe('anthropic:claude-opus-4-8')
      expect(modelOf('lead')).toBe('opus')
      expect(modelOf('worker')).toBe('')
    })

    it('refuses to spawn and does not start a run when a provider CLI is missing', async () => {
      wireTmuxWithMissing(['deepseek'])
      const { listRuns } = await import('../src/core/runs.js')
      await expect(runCli(['spawn', 'cc:lead', 'deepseek:x'])).rejects.toThrow()
      expect(listRuns()).toHaveLength(0)
    })
  })

  describe('add command', () => {
    it('adds an agent to the most recent active run without a run id', async () => {
      wireTmux()
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('old', { started_at: '2026-01-01T00:00:00.000Z' }))
      writeAgent(makeAgent('old-root', 'old', { role: 'root', id: 'old-root' }))
      writeRun(makeRun('new', { started_at: '2026-02-01T00:00:00.000Z' }))
      writeAgent(makeAgent('new-root', 'new', { role: 'root', id: 'new-root' }))

      const { out } = await runCli(['add', 'codex:helper'])
      expect(out).toMatch(/added 1 agents to/)
      // it joined the newer run, not the older one
      expect(listAgents('new').some(agent => agent.nickname === 'helper')).toBe(true)
      expect(listAgents('old').some(agent => agent.nickname === 'helper')).toBe(false)
    })

    it('keeps colons in the model part of an agent spec', async () => {
      wireTmux()
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('rr'))
      writeAgent(makeAgent('rr-root', 'rr', { role: 'root', id: 'rr-root' }))

      await runCli(['add', 'hermes:review:anthropic:claude-opus-4-8', 'cc:helper:opus'])

      const agents = listAgents('rr')
      expect(agents.find(agent => agent.nickname === 'review')!.model).toBe('anthropic:claude-opus-4-8')
      expect(agents.find(agent => agent.nickname === 'helper')!.model).toBe('opus')
    })

    it('targets a specific run with --run', async () => {
      wireTmux()
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('old', { started_at: '2026-01-01T00:00:00.000Z' }))
      writeAgent(makeAgent('old-root', 'old', { role: 'root', id: 'old-root' }))
      writeRun(makeRun('new', { started_at: '2026-02-01T00:00:00.000Z' }))
      writeAgent(makeAgent('new-root', 'new', { role: 'root', id: 'new-root' }))

      await runCli(['add', 'codex:helper', '--run', 'old'])
      expect(listAgents('old').some(agent => agent.nickname === 'helper')).toBe(true)
      expect(listAgents('new').some(agent => agent.nickname === 'helper')).toBe(false)
    })

    it('errors when there is no active workspace', async () => {
      wireTmux()
      await expect(runCli(['add', 'codex'])).rejects.toThrow()
    })

    it('errors when no agent spec is given', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('rr'))
      writeAgent(makeAgent('rr-root', 'rr', { role: 'root', id: 'rr-root' }))
      await expect(runCli(['add'])).rejects.toThrow()
    })
  })

  describe('remote control', () => {
    it('send pastes text into an agent pane', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('s1'))
      writeAgent(makeAgent('s1-a', 's1'))

      const { out } = await runCli(['send', 's1-a', 'hello', 'world'])
      expect(out).toMatch(/sent to/)
      // The real driver passes the pasted text as the execFileSync `input` option.
      const load = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'load-buffer')
      expect((load?.[2] as { input?: string })?.input).toBe('hello world')
    })

    it('key sends a single keypress', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('k1'))
      writeAgent(makeAgent('k1-a', 'k1'))

      const { out } = await runCli(['key', 'k1-a', 'enter'])
      expect(out).toMatch(/sent enter to/)
      const sent = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'send-keys')
      expect(sent && tmuxCallArgs(sent)).toEqual(['send-keys', '-t', '%1', 'Enter'])
    })

    it('key rejects an unsupported key', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('k2'))
      writeAgent(makeAgent('k2-a', 'k2'))

      await expect(runCli(['key', 'k2-a', 'f13'])).rejects.toThrow(/process\.exit/)
    })

    it('interrupt sends ctrl-c', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('i1'))
      writeAgent(makeAgent('i1-a', 'i1'))

      const { out } = await runCli(['interrupt', 'i1-a'])
      expect(out).toMatch(/interrupted/)
      const sent = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'send-keys')
      expect(sent && tmuxCallArgs(sent)).toEqual(['send-keys', '-t', '%1', 'C-c'])
    })
  })

  describe('delete agent', () => {
    it('deletes an ended agent with --yes', async () => {
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('d1'))
      writeAgent(makeAgent('d1-a', 'd1', { ended_at: '2026-01-01T01:00:00.000Z', task_status: 'done' }))

      const { out } = await runCli(['delete', 'd1-a', '--yes'])
      expect(out).toMatch(/deleted/)
      expect(listAgents('d1')).toHaveLength(0)
    })

    it('refuses to delete an agent without --yes', async () => {
      const { writeRun, writeAgent, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('d2'))
      writeAgent(makeAgent('d2-a', 'd2', { ended_at: '2026-01-01T01:00:00.000Z', task_status: 'done' }))

      await expect(runCli(['delete', 'd2-a'])).rejects.toThrow(/without --yes/)
      expect(listAgents('d2')).toHaveLength(1)
    })
  })

  describe('delete-run', () => {
    it('deletes an ended run with --yes', async () => {
      const { writeRun, listRuns, listRunHistory } = await import('../src/core/runs.js')
      writeRun(makeRun('dr1', { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))

      const { out } = await runCli(['delete-run', 'dr1', '--yes'])
      expect(out).toMatch(/deleted/)
      expect(listRuns()).toHaveLength(0)
      expect(listRunHistory().map(r => r.id)).toContain('dr1')
    })

    it('refuses to delete a run without --yes', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('dr2', { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))

      await expect(runCli(['delete-run', 'dr2'])).rejects.toThrow(/without --yes/)
    })

    it('refuses to delete a still-running run even with --yes', async () => {
      const { writeRun, listRuns } = await import('../src/core/runs.js')
      writeRun(makeRun('dr3'))

      await expect(runCli(['delete-run', 'dr3', '--yes'])).rejects.toThrow(/Stop run before deleting/)
      expect(listRuns()).toHaveLength(1)
    })
  })

  describe('history', () => {
    it('lists run history as JSON', async () => {
      const { writeRun, archiveAndRemoveRun } = await import('../src/core/runs.js')
      writeRun(makeRun('h1', { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))
      archiveAndRemoveRun('h1', 'ended')

      const { out } = await runCli(['history', '--json'])
      const records = JSON.parse(out) as Array<{ id: string }>
      expect(records.map(r => r.id)).toContain('h1')
    })

    it('deletes a history record with --yes and refuses without it', async () => {
      const { writeRun, archiveAndRemoveRun, listRunHistory } = await import('../src/core/runs.js')
      writeRun(makeRun('h2', { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))
      archiveAndRemoveRun('h2', 'ended')

      await expect(runCli(['delete-history', 'h2'])).rejects.toThrow(/without --yes/)
      expect(listRunHistory().map(r => r.id)).toContain('h2')

      const { out } = await runCli(['delete-history', 'h2', '--yes'])
      expect(out).toMatch(/deleted history/)
      expect(listRunHistory()).toHaveLength(0)
    })

    it('accepts a unique 8-character prefix for delete-history', async () => {
      const { writeRun, archiveAndRemoveRun, listRunHistory } = await import('../src/core/runs.js')
      writeRun(makeRun('prefix-a-1111', { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))
      archiveAndRemoveRun('prefix-a-1111', 'ended')

      const { out } = await runCli(['delete-history', 'prefix-a', '--yes'])
      expect(out).toMatch(/deleted history/)
      expect(listRunHistory()).toHaveLength(0)
    })

    it('rejects an ambiguous history prefix and deletes nothing', async () => {
      const { writeRun, archiveAndRemoveRun, listRunHistory } = await import('../src/core/runs.js')
      for (const id of ['ambig-aaaa-1111', 'ambig-bbbb-2222']) {
        writeRun(makeRun(id, { status: 'ended', ended_at: '2026-01-01T01:00:00.000Z' }))
        archiveAndRemoveRun(id, 'ended')
      }

      await expect(runCli(['delete-history', 'ambig', '--yes'])).rejects.toThrow(/ambiguous history id: ambig-(aaaa-1111|bbbb-2222), ambig-(aaaa-1111|bbbb-2222)/)
      expect(listRunHistory()).toHaveLength(2)
    })

    it('reports an unknown history id', async () => {
      await expect(runCli(['delete-history', 'no-such-record', '--yes'])).rejects.toThrow(/history record not found: no-such-record/)
    })
  })

  describe('providers', () => {
    it('lists providers with availability as JSON', async () => {
      execFileSync.mockImplementation(() => { throw new Error('which: not found') })
      const { out } = await runCli(['providers', '--json'])
      const providers = JSON.parse(out) as Array<{ id: string; name: string; available: boolean; color: string; aliases: string[] }>
      const cc = providers.find(p => p.id === 'cc')!
      expect(cc.name).toBe('Claude Code')
      expect(cc.available).toBe(false)
      expect(cc.color).toMatch(/^#/)
      for (const p of providers) {
        expect(p.aliases.length).toBeGreaterThan(0)
        expect(p.aliases).toContain(p.id)
      }
      expect(cc.aliases).toContain('claude')
    })

    it('lists aliases that differ from the id in text output', async () => {
      execFileSync.mockImplementation(() => { throw new Error('which: not found') })
      const { out } = await runCli(['providers'])
      const ccLine = out.match(/^\S+\s+cc\s.*$/m)![0]
      expect(ccLine).toMatch(/\(aliases: .*\bclaude\b/)
      expect(ccLine).not.toContain('aliases: cc')
      // hermes only has its own id as an alias, so no alias suffix is printed.
      const hermesLine = out.match(/^\S+\s+hermes\s.*$/m)![0]
      expect(hermesLine).not.toContain('aliases:')
    })
  })

  describe('tools', () => {
    const toolKeys = ['PERPLEXITY_API_KEY', 'PPLX_SDK_BASE_URL', 'PPLX_SDK_API_KEY', 'XDG_CONFIG_HOME', 'HF_TOKEN', 'OLLAMA_API_KEY'] as const
    const savedKeys = new Map<string, string | undefined>()
    let savedHome: string | undefined
    let tmpHome: string

    beforeEach(() => {
      for (const key of toolKeys) {
        savedKeys.set(key, process.env[key])
        delete process.env[key]
      }
      // Point home at an empty dir so the pplx credentials-file probe cannot
      // pick up the real machine's state.
      tmpHome = mkdtempSync(join(tmpdir(), 'reeves-cli-tools-'))
      savedHome = process.env.HOME
      process.env.HOME = tmpHome
    })

    afterEach(() => {
      for (const [key, value] of savedKeys) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      if (savedHome === undefined) delete process.env.HOME
      else process.env.HOME = savedHome
      rmSync(tmpHome, { recursive: true, force: true })
    })

    it('lists helper tools with install and state as JSON', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where') && args[0] === 'hf') return Buffer.from('/usr/local/bin/hf\n')
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['tools', '--json'])
      const tools = JSON.parse(out) as Array<{ id: string; display_name: string; installed: boolean; state: string; state_means: string; example: string }>
      expect(tools.map(tool => tool.id)).toEqual(['pplx', 'colab', 'hf', 'ollama'])

      const hf = tools.find(tool => tool.id === 'hf')!
      expect(hf.display_name).toBe('Hugging Face CLI')
      expect(hf.installed).toBe(true)
      expect(hf.state).toBe('no') // no HF_TOKEN, and the mocked probe exits 1
      expect(hf.state_means).toBe('signed in')
      expect(hf.example).toMatch(/^hf /)

      const pplx = tools.find(tool => tool.id === 'pplx')!
      expect(pplx.installed).toBe(false)
      expect(pplx.state).toBe('no') // no key in the env, no credentials file under the temp home

      const ollama = tools.find(tool => tool.id === 'ollama')!
      expect(ollama.state_means).toBe('reachable')
      expect(ollama.example).toMatch(/[-:]cloud/)
    })

    it('prints a text catalogue with purpose and example lines', async () => {
      execFileSync.mockImplementation(() => { throw new Error('which: not found') })
      const { out } = await runCli(['tools'])
      expect(out).toMatch(/--\s+pplx\s+Perplexity CLI\s+not installed/)
      expect(out).toMatch(/Web search and page snippets from Perplexity/)
      expect(out).toMatch(/ollama run gemma4:31b-cloud/)
      expect(out).toMatch(/Ollama\s+not installed/)
    })

    it('prints the sign-in state only for installed tools', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where') && args[0] === 'hf') return Buffer.from('/usr/local/bin/hf\n')
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['tools'])
      expect(out).toMatch(/ok\s+hf\s+Hugging Face CLI\s+signed in: no/)
      expect(out).toMatch(/--\s+pplx\s+Perplexity CLI\s+not installed/)
      expect(out).not.toMatch(/Perplexity CLI\s+signed in/)
    })
  })

  describe('approvals', () => {
    it('lists pending approvals as JSON', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      const { createRunApproval } = await import('../src/core/approvals.js')
      writeRun(makeRun('ap1'))
      writeAgent(makeAgent('ap1-a', 'ap1'))
      const approval = createRunApproval({ agent_id: 'ap1-a', action: 'deploy', summary: 'ship it', risk: 'high' })

      const { out } = await runCli(['approvals', '--json'])
      const items = JSON.parse(out) as Array<{ id: string; status: string }>
      expect(items.map(i => i.id)).toContain(approval.id)
    })

    it('approve resolves a pending approval', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      const { createRunApproval, readRunApproval } = await import('../src/core/approvals.js')
      writeRun(makeRun('ap2'))
      writeAgent(makeAgent('ap2-a', 'ap2'))
      const approval = createRunApproval({ agent_id: 'ap2-a', action: 'deploy', summary: 'ship it' })

      const { out } = await runCli(['approve', approval.id, 'looks good'])
      expect(out).toMatch(/approved/)
      const reloaded = readRunApproval('ap2', approval.id)
      expect(reloaded.status).toBe('approved')
      expect(reloaded.decision_note).toBe('looks good')
    })

    it('deny resolves a pending approval', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      const { createRunApproval, readRunApproval } = await import('../src/core/approvals.js')
      writeRun(makeRun('ap3'))
      writeAgent(makeAgent('ap3-a', 'ap3'))
      const approval = createRunApproval({ agent_id: 'ap3-a', action: 'deploy', summary: 'ship it' })

      const { out } = await runCli(['deny', approval.id])
      expect(out).toMatch(/denied/)
      expect(readRunApproval('ap3', approval.id).status).toBe('denied')
    })

    it('approve --json and deny --json print the resolved approval record and report errors on stderr only', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      const { createRunApproval } = await import('../src/core/approvals.js')
      writeRun(makeRun('ap4'))
      writeAgent(makeAgent('ap4-a', 'ap4'))
      const first = createRunApproval({ agent_id: 'ap4-a', action: 'deploy', summary: 'ship it', risk: 'high' })
      const second = createRunApproval({ agent_id: 'ap4-a', action: 'rollback', summary: 'revert it', risk: 'medium' })

      const approved = await runCli(['approve', first.id, 'shipped cleanly', '--json'])
      expect(JSON.parse(approved.out)).toMatchObject({
        id: first.id,
        run_id: 'ap4',
        agent_id: 'ap4-a',
        action: 'deploy',
        risk: 'high',
        status: 'approved',
        decision_note: 'shipped cleanly',
      })

      const denied = await runCli(['deny', second.id, 'hold on', '--json'])
      expect(JSON.parse(denied.out)).toMatchObject({
        id: second.id,
        run_id: 'ap4',
        agent_id: 'ap4-a',
        action: 'rollback',
        risk: 'medium',
        status: 'denied',
        decision_note: 'hold on',
      })

      const failure = await runCli(['approve', 'missing-id', '--json']).then(
        () => null,
        (error: Error & { cliOut?: string, cliErr?: string }) => error,
      )
      expect(failure?.message).toMatch(/process\.exit\(1\)/)
      expect(failure?.cliOut).toBe('')
      expect(failure?.cliErr).toBeTruthy()
    })
  })

  describe('mcp hosts', () => {
    it('hosts lists host CLIs with attach state as JSON', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where') && args[0] === 'claude') return Buffer.from('/usr/bin/claude\n')
        if (file === 'claude' && args[1] === 'list') return 'reevesagents: reevesagents mcp - connected'
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['hosts', '--json'])
      const hosts = JSON.parse(out) as Array<{ key: string; installed: boolean; attached: boolean }>
      const cc = hosts.find(h => h.key === 'cc')!
      expect(cc).toMatchObject({ installed: true, attached: true })
    })

    it('attach with a cli attaches one host', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where') && args[0] === 'claude') return Buffer.from('/usr/bin/claude\n')
        if (file === 'claude' && args[1] === 'list') return ''
        if (file === 'claude' && args[1] === 'add') return ''
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['attach', 'cc'])
      expect(out).toMatch(/ok\s+cc\s+attached/)
      const argv = execFileSync.mock.calls.find(c => c[0] === 'claude' && c[1]?.[1] === 'add')?.[1] as string[]
      expect(argv.slice(0, 3)).toEqual(['mcp', 'add', 'reevesagents'])
      expect(argv[argv.indexOf('-s') + 1]).toBe('user')
      expect(argv).toContain('--')
      expect(argv[argv.length - 1]).toBe('mcp')
    })

    it('attach without a cli attaches all installed drivable hosts', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where')) return args[0] === 'claude' ? Buffer.from('/usr/bin/claude\n') : (() => { throw new Error('absent') })()
        if (file === 'claude' && args[1] === 'list') return ''
        if (file === 'claude' && args[1] === 'add') return ''
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['attach'])
      expect(out).toMatch(/ok\s+cc/)
    })

    it.each([
      { args: ['attach', '--tools', 'core'], tail: ['mcp', '--tools', 'core'] },
      { args: ['attach', 'cc', '--tools', 'core'], tail: ['mcp', '--tools', 'core'] },
      { args: ['attach', 'cc', '--force', '--tools', 'core'], tail: ['mcp', '--tools', 'core'] },
      { args: ['attach', 'cc', '--force', '--tools', 'full'], tail: ['mcp'] },
    ])('$args registers the requested tool set', async ({ args, tail }) => {
      execFileSync.mockImplementation((file: string, argv: string[]) => {
        if ((file === 'which' || file === 'where') && argv[0] === 'claude') return Buffer.from('/usr/bin/claude\n')
        if (file === 'claude') return ''
        throw new Error(`absent: ${file}`)
      })

      await runCli(args)
      const added = execFileSync.mock.calls.find(c => c[0] === 'claude' && c[1]?.[1] === 'add')?.[1] as string[]
      expect(added.slice(-tail.length)).toEqual(tail)
    })

    it('attach rejects an unknown tool set', async () => {
      await expect(runCli(['attach', 'cc', '--tools', 'bogus'])).rejects.toThrow()
      expect(execFileSync.mock.calls.some(c => c[1]?.[1] === 'add')).toBe(false)
    })

    it('detach removes one host', async () => {
      execFileSync.mockImplementation((file: string, args: string[]) => {
        if ((file === 'which' || file === 'where') && args[0] === 'claude') return Buffer.from('/usr/bin/claude\n')
        if (file === 'claude' && args[1] === 'remove') return ''
        throw new Error(`absent: ${file}`)
      })

      const { out } = await runCli(['detach', 'cc'])
      expect(out).toMatch(/ok\s+cc\s+detached/)
      const removeCall = execFileSync.mock.calls.find(c => c[0] === 'claude' && c[1]?.[1] === 'remove')
      expect(removeCall?.[1]).toEqual(['mcp', 'remove', 'reevesagents'])
    })
  })

  describe('spawn launch knobs', () => {
    it('passes --auth-mode and --effort to the launch command', async () => {
      wireTmux()
      const { out } = await runCli(['spawn', 'cc', '--auth-mode', 'api-key', '--effort', 'high'])
      expect(out).toMatch(/started/)
      const newWindow = execFileSync.mock.calls.find(c => tmuxCmdName(c) === 'new-window')!
      const shellCommand = String(newWindow[1]![newWindow[1]!.length - 1])
      expect(shellCommand).toContain('--effort')
      expect(shellCommand).toContain('high')
      expect(shellCommand).toContain('--bare')
    })

    it('rejects an invalid --auth-mode or --effort', async () => {
      wireTmux()
      await expect(runCli(['spawn', 'cc', '--auth-mode', 'bogus'])).rejects.toThrow(/process\.exit/)
      await expect(runCli(['spawn', 'cc', '--effort', 'turbo'])).rejects.toThrow(/process\.exit/)
    })
  })

  describe('agents listing', () => {
    it('lists agents as JSON and filtered by run', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('ag'))
      writeAgent(makeAgent('ag-root', 'ag', { role: 'root', nickname: 'lead' }))
      writeAgent(makeAgent('ag-w', 'ag', { role: 'worker', nickname: 'hand', effort: 'high', auth_mode: 'api-key' }))

      const { out } = await runCli(['agents', '--json'])
      const ids = (JSON.parse(out) as Array<{ id: string }>).map(a => a.id)
      expect(ids).toEqual(expect.arrayContaining(['ag-root', 'ag-w']))

      const { out: text } = await runCli(['agents', 'ag'])
      expect(text.split('\n')).toContain('ag-root  ag  root    working  Claude Code     default           lead')
      expect(text.split('\n')).toContain('ag-w  ag  worker  working  Claude Code     default           hand  effort high  api-key')
    })
  })

  describe('providers models', () => {
    it('includes models in JSON and prints them with --models', async () => {
      execFileSync.mockImplementation(() => { throw new Error('which: not found') })
      const { out } = await runCli(['providers', '--json'])
      const cc = (JSON.parse(out) as Array<{ id: string; models: string[] }>).find(p => p.id === 'cc')!
      expect(Array.isArray(cc.models)).toBe(true)
      expect(cc.models.length).toBeGreaterThan(0)

      const { out: text } = await runCli(['providers', '--models'])
      expect(text).toContain('(aliases:')
      expect(text.split('\n').some(line => line.startsWith('      '))).toBe(true)
    })
  })

  describe('config', () => {
    it('shows, gets, and sets a config value', async () => {
      const { out: shown } = await runCli(['config'])
      expect(shown).toMatch(/max_agents\s+100/)

      const { out: set } = await runCli(['config', 'max_agents', '25'])
      expect(set).toMatch(/max_agents = 25/)

      const { out: got } = await runCli(['config', 'max_agents'])
      expect(got.trim()).toBe('25')
    })

    it('sets language and rejects invalid input', async () => {
      const { out } = await runCli(['config', 'language', 'tr'])
      expect(out).toMatch(/language = tr/)
      await expect(runCli(['config', 'max_agents', '0'])).rejects.toThrow(/process\.exit/)
      await expect(runCli(['config', 'bogus', '1'])).rejects.toThrow(/process\.exit/)
    })
  })

  describe('presets', () => {
    it('saves a run as a preset, lists, starts, and deletes it', async () => {
      wireTmux()
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      writeRun(makeRun('pr'))
      writeAgent(makeAgent('pr-root', 'pr', { role: 'root', nickname: 'lead', provider: 'cc', task: '' }))
      writeAgent(makeAgent('pr-w', 'pr', { role: 'worker', nickname: 'hand', provider: 'codex', task: '' }))

      const { out: saved } = await runCli(['save-preset', 'pr', 'my-team'])
      expect(saved).toMatch(/saved preset my-team\s+2 agents/)

      const { out: listed } = await runCli(['presets', '--json'])
      expect((JSON.parse(listed) as Array<{ name: string }>).map(p => p.name)).toContain('my-team')

      const { out: started } = await runCli(['start-preset', 'my-team', '--cwd', '/tmp'])
      expect(started).toMatch(/started/)

      await expect(runCli(['delete-preset', 'my-team'])).rejects.toThrow(/without --yes/)
      const { out: deleted } = await runCli(['delete-preset', 'my-team', '--yes'])
      expect(deleted).toMatch(/deleted preset my-team/)
      const { out: empty } = await runCli(['presets'])
      expect(empty).toMatch(/no presets/)
    })

    it('rejects starting or deleting an unknown preset', async () => {
      const failure = await runCli(['start-preset', 'ghost', '--json']).then(
        () => null,
        (error: Error & { cliOut?: string, cliErr?: string }) => error,
      )
      expect(failure?.message).toMatch(/process\.exit/)
      expect(failure?.cliOut).toBe('')
      expect(failure?.cliErr).toContain('preset not found: ghost')
      await expect(runCli(['delete-preset', 'ghost', '--yes'])).rejects.toThrow(/preset not found/)
    })

    it('prints run and agent ids as JSON under start-preset --json', async () => {
      wireTmux()
      const { writeRun, writeAgent, readRun, listAgents } = await import('../src/core/runs.js')
      writeRun(makeRun('pr2'))
      writeAgent(makeAgent('pr2-root', 'pr2', { role: 'root', nickname: 'lead', provider: 'cc', task: '' }))
      writeAgent(makeAgent('pr2-w', 'pr2', { role: 'worker', nickname: 'hand', provider: 'codex', task: '' }))

      await runCli(['save-preset', 'pr2', 'json-team'])
      const { out } = await runCli(['start-preset', 'json-team', '--name', 'from-preset', '--cwd', '/tmp', '--json'])
      const parsed = JSON.parse(out) as {
        run: { id: string, name: string }
        agents: Array<{ id: string, nickname: string, provider: string, role: string }>
      }

      expect(parsed.run.name).toBe('from-preset')
      expect(readRun(parsed.run.id).id).toBe(parsed.run.id)
      const registered = listAgents(parsed.run.id).map(agent => agent.id).sort()
      expect(parsed.agents.map(agent => agent.id).sort()).toEqual(registered)
      expect(parsed.agents.map(agent => ({ nickname: agent.nickname, provider: agent.provider, role: agent.role }))).toEqual([
        { nickname: 'lead', provider: 'cc', role: 'root' },
        { nickname: 'hand', provider: 'codex', role: 'worker' },
      ])
    })
  })

  describe('reap and skills', () => {
    it('reap reports no zombies when nothing is running', async () => {
      const { out } = await runCli(['reap'])
      expect(out).toMatch(/no zombie agents/)
    })

    it('installs, lists, and removes the skill under REEVES_HOME', async () => {
      process.env.REEVES_HOME = tmpDir
      try {
        const { out: installed } = await runCli(['skills', 'install'])
        expect(installed).toMatch(/\.claude\/skills\/reevesagents\/SKILL\.md/)
        expect(installed).toMatch(/\.agents\/skills\/reevesagents\/SKILL\.md/)

        const { out: status } = await runCli(['skills'])
        expect(status).toMatch(/installed/)

        const { out: removed } = await runCli(['skills', 'remove'])
        expect(removed).toMatch(/removed/)

        const { out: after } = await runCli(['skills', 'status'])
        expect(after).toMatch(/absent/)
      } finally {
        delete process.env.REEVES_HOME
      }
    })
  })

  describe('open', () => {
    it('reports ambiguous run id when a prefix matches multiple runs', async () => {
      const { writeRun } = await import('../src/core/runs.js')
      writeRun(makeRun('aa11', { name: 'feature x' }))
      writeRun(makeRun('aa22', { name: 'feature y' }))

      await expect(runCli(['open', 'feature'])).rejects.toThrow(/ambiguous run id: aa11, aa22/)
      await expect(runCli(['open', 'nonexistent'])).rejects.toThrow(/agent not found: nonexistent/)
    })

    it('still opens unique run, agent, and exact agent nickname over ambiguous run prefix', async () => {
      const { writeRun, writeAgent } = await import('../src/core/runs.js')
      wireTmux()
      writeRun(makeRun('aa11', { name: 'feature x' }))
      writeRun(makeRun('aa22', { name: 'feature y' }))
      writeAgent(makeAgent('ag1', 'aa11', { nickname: 'feature' }))

      await expect(runCli(['open', 'feature x'])).rejects.toThrow(/tmux session not found: reeves-aa11/)
      await expect(runCli(['open', 'ag1'])).rejects.toThrow(/tmux session not found: reeves-aa11/)
      await expect(runCli(['open', 'feature'])).rejects.toThrow(/tmux session not found: reeves-aa11/)
    })
  })
})

// `wait --timeout` / `wait --lines` / `peek -n` must accept only complete base-10 integers.
// `Number.parseInt` used to read the leading digits of `5m` and silently drop the rest, so a
// script that wrote `--timeout 5m` waited five seconds and exited with a clean-looking code.
describe('wait and peek option parsing', () => {
  interface RejectedWithCli { cliErr: string }
  const captures = (): number => execFileSync.mock.calls.filter(call =>
    (call as [string, string[]])[0] === 'tmux' && (call as [string, string[]])[1]?.[0] === 'capture-pane').length

  async function expectParseError(args: string[], message: string): Promise<void> {
    const before = captures()
    let caught: Error | null = null
    try {
      await runCli(args)
    } catch (error) {
      caught = error as Error
    }
    expect(caught, `expected ${args.join(' ')} to reject`).not.toBeNull()
    expect(caught!.message).toContain('process.exit(1)')
    expect((caught as unknown as RejectedWithCli).cliErr).toContain(message)
    expect(captures()).toBe(before)   // rejected before any pane work started
  }

  it('accepts whole numbers and keeps the defaults when the options are omitted', async () => {
    wireTmux()
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    writeRun(makeRun('rr'))
    writeAgent(makeAgent('rr-root', 'rr', { role: 'root', id: 'rr-root' }))

    const { out: peeked } = await runCli(['peek', 'rr-root', '-n', '5'])
    expect(peeked).toContain('ready')

    // A valid timeout parses through: the unknown agent exits with the documented `gone`
    // code, not with the option-parsing code.
    await expect(runCli(['wait', 'ghost', '--timeout', '30'])).rejects.toThrow(/process\.exit\(3\)/)
  })

  it('uses the configured peek line count unless -n overrides it', async () => {
    wireTmux()
    const tmux = execFileSync.getMockImplementation()!
    const pane = Array.from({ length: 40 }, (_, index) => `line-${index + 1}`).join('\n')
    execFileSync.mockImplementation((file: string, args: string[]) =>
      args.includes('capture-pane') ? pane : tmux(file, args))
    const { setConfigValues } = await import('../src/core/config.js')
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    setConfigValues({ peek_lines: 5 })
    writeRun(makeRun('rr'))
    writeAgent(makeAgent('rr-root', 'rr', { role: 'root' }))

    const configured = await runCli(['peek', 'rr-root'])
    expect(configured.out.trim().split('\n')).toEqual(['line-36', 'line-37', 'line-38', 'line-39', 'line-40'])
    const explicit = await runCli(['peek', 'rr-root', '-n', '2'])
    expect(explicit.out.trim().split('\n')).toEqual(['line-39', 'line-40'])
  })

  it('rejects partial numbers, fractions, negatives and junk for wait --timeout', async () => {
    await expectParseError(['wait', 'ghost', '--timeout', '5m'], '--timeout must be a whole number, got "5m"')
    await expectParseError(['wait', 'ghost', '--timeout', '300s'], '--timeout must be a whole number, got "300s"')
    await expectParseError(['wait', 'ghost', '--timeout', '1.5'], '--timeout must be a whole number, got "1.5"')
    await expectParseError(['wait', 'ghost', '--timeout', '-1'], '--timeout must be a whole number, got "-1"')
    await expectParseError(['wait', 'ghost', '--timeout', 'nope'], '--timeout must be a whole number, got "nope"')
  })

  it('rejects partial numbers, zero and junk for --lines and peek -n', async () => {
    await expectParseError(['wait', 'ghost', '--lines', '5m'], '--lines must be a whole number, got "5m"')
    await expectParseError(['wait', 'ghost', '--lines', '0'], '--lines must be at least 1, got "0"')
    await expectParseError(['peek', 'ghost', '-n', '1.5'], '--lines must be a whole number, got "1.5"')
    await expectParseError(['peek', 'ghost', '-n', '-1'], '--lines must be a whole number, got "-1"')
    await expectParseError(['peek', 'ghost', '-n', 'nope'], '--lines must be a whole number, got "nope"')
  })
})

// `peek --compact` shapes the pane with the same compactText the MCP `read` tool uses.
describe('peek --compact', () => {
  const pane = ['╭──────╮', 'first', '', '', '', '│      │', 'second', '╰──────╯'].join('\n')

  beforeEach(async () => {
    wireTmux()
    const tmux = execFileSync.getMockImplementation()!
    execFileSync.mockImplementation((file: string, args: string[]) =>
      args.includes('capture-pane') ? pane : tmux(file, args))
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    writeRun(makeRun('rr'))
    writeAgent(makeAgent('rr-root', 'rr', { role: 'root' }))
  })

  it('drops border-only lines and repeated blanks only with the flag', async () => {
    const { out: plain } = await runCli(['peek', 'rr-root'])
    expect(plain).toBe(pane)

    const { out: compact } = await runCli(['peek', 'rr-root', '--compact'])
    expect(compact).toBe('first\n\nsecond')
  })

  it('applies the same shaping to --json lines', async () => {
    const { out: plain } = await runCli(['peek', 'rr-root', '--json'])
    expect(JSON.parse(plain).lines).toEqual(pane.split('\n'))

    const { out: compact } = await runCli(['peek', 'rr-root', '--compact', '--json'])
    expect(JSON.parse(compact)).toEqual({ agent_id: 'rr-root', lines: ['first', '', 'second'] })
  })
})

// `reevesagents help` must print the usage text, not launch the TUI. The TUI
// branch is taken for any first arg that is not a known subcommand; commander
// 15 creates its built-in `help` command lazily at parse time, so the routing
// helper has to accept it explicitly.
describe('entry routing accepts `help`', () => {
  it('routes `help` to the parser instead of the TUI branch', async () => {
    await loadCli()
    const { program, isSubcommandInvocation } = await import('../src/surfaces/cli/index.js')
    expect(isSubcommandInvocation(program, 'help')).toBe(true)
    expect(isSubcommandInvocation(program, 'doctor')).toBe(true)
    expect(isSubcommandInvocation(program, '--version')).toBe(true)
    expect(isSubcommandInvocation(program, '-h')).toBe(true)
    expect(isSubcommandInvocation(program, '-V')).toBe(true)
    expect(isSubcommandInvocation(program, 'definitely-not-a-command')).toBe(false)
    expect(isSubcommandInvocation(program, undefined)).toBe(false)
  })

  it('prints the usage text for `help` via the commander help command', async () => {
    const program = await loadCli()
    const lines: string[] = []
    program.configureOutput({ writeOut: (text: string) => lines.push(text), writeErr: () => {} })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? 0})`)
    }) as never)
    let error: { code?: string } | null = null
    try {
      await program.parseAsync(['help'], { from: 'user' })
    } catch (caught) {
      error = caught as { code?: string }
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
      exitSpy.mockRestore()
    }
    expect(error?.code).toBe('commander.help')
    const out = lines.join('')
    expect(out).toContain('Usage: reevesagents')
    expect(out).toContain('help [command]')
    expect(out).toContain('doctor')
  })
})
