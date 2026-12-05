// `reevesagents wait`: block until an agent's pane is idle, then read it once.
//
// The point of the command is that a host stops polling `read` and paying a model turn per look, so the tests are
// about the two things a caller depends on: it returns only on a real idle signal, and the exit codes tell the
// difference between slow, unobservable and gone. The fake driver makes the pane scriptable and every pause instant.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Command } from 'commander'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'
import type { RuntimeDriver } from '../src/core/runtime.js'
import { resetPaneObservations, waitForAgentIdle } from '../src/core/runtime.js'
import { registerWait, WAIT_EXIT_CODE } from '../src/surfaces/cli/agents.js'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync, spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))

let tmpDir: string

beforeEach(() => {
  resetPaneObservations()
  execFileSync.mockReset()
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-wait-'))
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  delete process.env.REEVES_CONFIG
  rmSync(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

class PaneDriver implements RuntimeDriver {
  captures: string[] = []
  captureCount = 0
  windows = new Set(['@0', '@1'])
  panes = new Set(['%0', '%1'])

  tmux(args: string[]): string {
    if (args[0] === 'list-windows') return [...this.windows].join('\n')
    if (args[0] === 'list-panes') return [...this.panes].join('\n')
    if (args[0] === 'capture-pane') {
      this.captureCount += 1
      return this.captures.length > 1 ? this.captures.shift()! : (this.captures[0] ?? '')
    }
    return ''
  }

  // Instant in tests: the poll loop runs to its verdict without waiting in real time.
  delay(fn: () => void, _ms: number): void {
    fn()
  }
}

function makeRun(): RunRecord {
  return {
    id: 'run-1',
    name: 'wait run',
    status: 'running',
    tmux_session: 'reeves_test-22222222',
    reeves_window_id: '@0',
    reeves_pane_id: '%0',
    root_agent_id: 'agent-1',
    working_dir: '/tmp',
    preset_name: null,
    started_at: '2026-01-01T00:00:00.000Z',
    ended_at: null,
  }
}

function makeAgent(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: 'agent-1',
    run_id: 'run-1',
    nickname: 'dev',
    provider: 'codex',
    model: '',
    role: 'worker',
    working_dir: '/tmp',
    task: '',
    task_status: 'working',
    task_note: '',
    tmux_session: 'reeves_test-22222222',
    tmux_window_id: '@1',
    tmux_pane_id: '%1',
    rc_enabled: false,
    permissions: 'skip',
    inbox: [],
    last_seen: 0,
    started_at: '2026-01-01T00:00:01.000Z',
    ended_at: null,
    ...overrides,
  }
}

async function seed(agentOverrides: Partial<AgentRecord> = {}) {
  const { writeRun, writeAgent } = await import('../src/core/runs.js')
  writeRun(makeRun())
  writeAgent(makeAgent(agentOverrides))
}

// Real pane shapes, same fixtures as test/activity.test.ts.
const CODEX_BUSY = [
  '  ◦ Working (8s • esc to interrupt)',
  '',
  '› Ask Codex to do anything',
  '  GPT-6-Luna high · ~/projects/reevesagents-flow',
].join('\n')

const CODEX_IDLE = [
  '› Ask Codex to do anything',
  '',
  '  GPT-6-Luna high · ~/projects/reevesagents-flow',
  '  ← for agents · ? for shortcuts',
].join('\n')

describe('waitForAgentIdle', () => {
  it('waits through busy frames and returns the tail once the pane is idle', async () => {
    await seed()
    const driver = new PaneDriver()
    driver.captures = [CODEX_BUSY, CODEX_BUSY, CODEX_IDLE]

    const result = waitForAgentIdle('agent-1', { driver, timeoutSeconds: 60, lines: 5 })

    expect(result.state).toBe('idle')
    expect(result.output).toContain('› Ask Codex to do anything')
    expect(result.output).toContain('for shortcuts')
    // Busy twice means two looks before the idle one: the wait is a poll, not a single read.
    expect(driver.captureCount).toBeGreaterThanOrEqual(3)
  })

  it('times out on a pane that stays busy, and hands back the tail it saw', async () => {
    await seed()
    const driver = new PaneDriver()
    driver.captures = [CODEX_BUSY]

    const result = waitForAgentIdle('agent-1', { driver, timeoutSeconds: 0, lines: 5 })

    expect(result.state).toBe('timeout')
    expect(result.output).toContain('esc to interrupt')
  })

  it('refuses to wait on a provider with no verified busy signal', async () => {
    await seed({ provider: 'cc' })
    const driver = new PaneDriver()
    driver.captures = [CODEX_IDLE]

    const result = waitForAgentIdle('agent-1', { driver, timeoutSeconds: 60 })

    expect(result.state).toBe('no_detector')
    expect(result.reason).toContain('no verified busy signal')
    // It says so straight away instead of polling a pane it can never read.
    expect(driver.captureCount).toBe(0)
  })

  it('refuses to wait on a headless agent', async () => {
    await seed({ headless: true, tmux_pane_id: '' })
    const driver = new PaneDriver()

    const result = waitForAgentIdle('agent-1', { driver, timeoutSeconds: 60 })

    expect(result.state).toBe('no_detector')
    expect(result.reason).toContain('headless')
  })

  it('reports an unknown agent as gone', () => {
    const result = waitForAgentIdle('agent-nope', { driver: new PaneDriver(), timeoutSeconds: 60 })
    expect(result.state).toBe('gone')
  })

  it('reports a pane that left its session as gone rather than waiting on it', async () => {
    await seed()
    const driver = new PaneDriver()
    driver.captures = [CODEX_BUSY]
    // The pane is no longer in the session: nothing on that pane will ever read idle.
    driver.panes = new Set(['%0'])

    const result = waitForAgentIdle('agent-1', { driver, timeoutSeconds: 60 })

    expect(result.state).toBe('gone')
    expect(result.reason).toContain('no longer exists')
  })

  it('maps every state to the documented exit code', () => {
    expect(WAIT_EXIT_CODE).toEqual({ idle: 0, timeout: 1, no_detector: 2, gone: 3 })
  })
})

function wireIdleTmux(): void {
  execFileSync.mockImplementation((file: string, args: string[]) => {
    if (file === process.execPath && String(args?.[0] ?? '').includes('winmux')) {
      file = 'tmux'
      args = args.slice(1)
    }
    if (file !== 'tmux') return Buffer.from('')
    if (args[0] === 'list-windows') return '@0\n@1'
    if (args[0] === 'list-panes') return '%0\n%1'
    if (args[0] === 'capture-pane') return CODEX_IDLE
    return ''
  })
}

async function runWaitCli(args: string[]): Promise<{ exitCode: number | null, out: string, err: string }> {
  const program = new Command()
  program.exitOverride()
  registerWait(program)
  const out: string[] = []
  const err: string[] = []
  let exitCode: number | null = null
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...parts) => { out.push(parts.join(' ')) })
  const errSpy = vi.spyOn(console, 'error').mockImplementation((...parts) => { err.push(parts.join(' ')) })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code ?? 0
    throw new Error(`process.exit(${exitCode})`)
  }) as never)
  try {
    await program.parseAsync(['wait', ...args], { from: 'user' })
  } catch (error) {
    if (exitCode === null) throw error
  } finally {
    logSpy.mockRestore()
    errSpy.mockRestore()
    exitSpy.mockRestore()
  }
  return { exitCode, out: out.join('\n'), err: err.join('\n') }
}

describe('wait CLI option parsing', () => {
  it('accepts valid --timeout and --lines values and defaults when omitted', async () => {
    await seed()
    wireIdleTmux()

    for (const args of [['agent-1'], ['agent-1', '--timeout', '0', '--lines', '5'], ['agent-1', '--timeout', '10', '--lines', '1']]) {
      execFileSync.mockClear()
      const res = await runWaitCli(args)
      expect(res.exitCode).toBeNull()
      expect(res.err).toBe('')
      expect(execFileSync).toHaveBeenCalled()
    }
  })

  it.each(['5m', '300s', '1.5', '-1', 'nope'])('rejects invalid --timeout %s before capturing', async (bad) => {
    await seed()
    wireIdleTmux()

    const res = await runWaitCli(['agent-1', '--timeout', bad])
    expect(res.exitCode).toBe(1)
    expect(res.err).toContain('--timeout')
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it.each(['5m', '1.5', '-1', '0', 'nope'])('rejects invalid --lines %s before capturing', async (bad) => {
    await seed()
    wireIdleTmux()

    const res = await runWaitCli(['agent-1', '--lines', bad])
    expect(res.exitCode).toBe(1)
    expect(res.err).toContain('--lines')
    expect(execFileSync).not.toHaveBeenCalled()
  })
})
