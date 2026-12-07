// `reevesagents wait`: block until an agent's pane is idle, then read it once.
//
// The point of the command is that a host stops polling `read` and paying a model turn per look, so the tests are
// about the two things a caller depends on: it returns only on a real idle signal, and the exit codes tell the
// difference between slow, unobservable and gone. The fake driver makes the pane scriptable and every pause instant.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'
import type { RuntimeDriver } from '../src/core/runtime.js'
import { resetPaneObservations, waitForAgentIdle, waitForRunIdle } from '../src/core/runtime.js'
import { WAIT_EXIT_CODE } from '../src/surfaces/cli/agents.js'

let tmpDir: string

beforeEach(() => {
  resetPaneObservations()
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-wait-'))
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  delete process.env.REEVES_CONFIG
  rmSync(tmpDir, { recursive: true, force: true })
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

// A driver that scripts each pane independently: the capture queue is keyed by the `-t` target so
// one agent can stay busy while another goes idle, exactly what the single shared queue above
// cannot express. The alt-screen re-capture must not consume a frame, or a busy->idle script with
// an empty primary frame would skip its idle frame on the fallback read.
class ScriptedRunDriver implements RuntimeDriver {
  capturesByPane = new Map<string, string[]>()
  panes = new Set(['%1', '%2', '%3'])

  tmux(args: string[]): string {
    if (args[0] === 'list-windows') return '@0\n@1\n@2'
    if (args[0] === 'list-panes') return [...this.panes].join('\n')
    if (args[0] === 'capture-pane') {
      const target = args[args.indexOf('-t') + 1] ?? ''
      const queue = this.capturesByPane.get(target) ?? []
      if (queue.length === 0) return ''
      const frame = queue.length > 1 && !args.includes('-a') ? queue.shift()! : queue[0]!
      return frame
    }
    if (args[0] === 'display-message') return ''
    return ''
  }

  // Instant in tests: the poll loop runs to its verdict without waiting in real time.
  delay(fn: () => void, _ms: number): void {
    fn()
  }
}

async function seedRun(agents: Partial<AgentRecord>[]) {
  const { writeRun, writeAgent } = await import('../src/core/runs.js')
  writeRun(makeRun())
  for (const overrides of agents) writeAgent(makeAgent(overrides))
}

describe('waitForRunIdle', () => {
  it('returns once every agent is idle and reads each tail', async () => {
    await seedRun([
      { id: 'agent-1', tmux_pane_id: '%1' },
      { id: 'agent-2', tmux_pane_id: '%2' },
      { id: 'agent-3', tmux_pane_id: '%3' },
    ])
    const driver = new ScriptedRunDriver()
    driver.capturesByPane.set('%1', [CODEX_BUSY, CODEX_IDLE])
    driver.capturesByPane.set('%2', [CODEX_IDLE])
    driver.capturesByPane.set('%3', [CODEX_BUSY, CODEX_IDLE])

    const result = waitForRunIdle('run-1', { driver, timeoutSeconds: 60, lines: 5 })

    expect(result.state).toBe('idle')
    expect(result.entries).toHaveLength(3)
    for (const entry of result.entries) {
      expect(entry.state).toBe('idle')
      expect(entry.output).toContain('› Ask Codex to do anything')
    }
  })

  it('shares one deadline across agents and picks the worst state', async () => {
    await seedRun([
      { id: 'agent-1', tmux_pane_id: '%1' },
      { id: 'agent-2', tmux_pane_id: '%2', provider: 'cc' },
      { id: 'agent-3', tmux_pane_id: '%3' },
    ])
    const driver = new ScriptedRunDriver()
    driver.capturesByPane.set('%1', [CODEX_IDLE])
    driver.capturesByPane.set('%3', [CODEX_BUSY])

    const result = waitForRunIdle('run-1', { driver, timeoutSeconds: 0, lines: 5 })

    // The provider without a verified busy signal (exit 2) is worse than the deadline (exit 1).
    expect(result.state).toBe('no_detector')
    const byId = new Map(result.entries.map(entry => [entry.agent_id, entry]))
    expect(byId.get('agent-1')!.state).toBe('idle')
    expect(byId.get('agent-2')!.state).toBe('no_detector')
    expect(byId.get('agent-3')!.state).toBe('timeout')
    expect(byId.get('agent-3')!.output).toContain('esc to interrupt')
  })

  it('reports a pane that left its session as gone, and gone beats every other state', async () => {
    await seedRun([
      { id: 'agent-1', tmux_pane_id: '%1' },
      { id: 'agent-2', tmux_pane_id: '%2' },
    ])
    const driver = new ScriptedRunDriver()
    driver.capturesByPane.set('%1', [CODEX_IDLE])
    driver.capturesByPane.set('%2', [CODEX_BUSY])
    // The pane is no longer in the session: nothing on that pane will ever read idle.
    driver.panes = new Set(['%1'])

    const result = waitForRunIdle('run-1', { driver, timeoutSeconds: 60, lines: 5 })

    expect(result.state).toBe('gone')
    const byId = new Map(result.entries.map(entry => [entry.agent_id, entry]))
    expect(byId.get('agent-2')!.state).toBe('gone')
    expect(byId.get('agent-2')!.reason).toContain('no longer exists')
  })

  it('skips agents that have already ended and waits only for live agents', async () => {
    await seedRun([
      { id: 'agent-1', tmux_pane_id: '%1', ended_at: '2026-12-01T10:00:00Z' },
      { id: 'agent-2', tmux_pane_id: '%2' },
    ])
    const driver = new ScriptedRunDriver()
    // agent-1's pane is long gone; its capture queue is never consumed.
    driver.capturesByPane.set('%2', [CODEX_IDLE])
    driver.panes = new Set(['%2'])

    const result = waitForRunIdle('run-1', { driver, timeoutSeconds: 60, lines: 5 })

    expect(result.state).toBe('idle')
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]!.agent_id).toBe('agent-2')
    expect(result.entries[0]!.state).toBe('idle')
  })

  it('reports a run with no agents as idle', async () => {
    await seedRun([])

    const result = waitForRunIdle('run-1', { driver: new ScriptedRunDriver(), timeoutSeconds: 60 })

    expect(result.entries).toHaveLength(0)
    expect(result.state).toBe('idle')
  })
})
