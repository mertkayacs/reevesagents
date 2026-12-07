import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'
import { compactText } from '../src/core/compact-text.js'

const FRAME = [
  '╭──────────────────────────────╮',
  '│                              │',
  '│ > run the tests              │',
  '╰──────────────────────────────╯',
  '',
  '',
  '',
  'All 12 tests passed',
  '────────────────────────────────',
  '  ',
  'done',
].join('\n')

describe('compactText', () => {
  it('drops border-only lines and collapses blank runs, keeping the other lines in order', () => {
    expect(compactText(FRAME)).toBe(['│ > run the tests              │', '', 'All 12 tests passed', '', 'done'].join('\n'))
  })

  it('keeps a line that has box glyphs next to text', () => {
    expect(compactText('──── title ────\n│ x │')).toBe('──── title ────\n│ x │')
  })

  it('leaves plain text untouched, and an empty string empty', () => {
    expect(compactText('a\nb\n  indented')).toBe('a\nb\n  indented')
    expect(compactText('')).toBe('')
  })
})

const runtime = vi.hoisted(() => ({ peekAgent: vi.fn((_id: string, _lines?: number) => '') }))
vi.mock('../src/core/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/runtime.js')>()),
  ...runtime,
}))

describe('MCP read with compact', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'reeves-compact-'))
    process.env.REEVES_REGISTRY = dir
    process.env.REEVES_CONFIG = join(dir, 'config.json')
    runtime.peekAgent.mockReset()
    runtime.peekAgent.mockImplementation(() => FRAME)
  })
  afterEach(() => {
    delete process.env.REEVES_REGISTRY
    delete process.env.REEVES_CONFIG
    rmSync(dir, { recursive: true, force: true })
  })

  async function readTool(args: Record<string, unknown>): Promise<any> {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const run: RunRecord = {
      id: 'r1', name: 'run', status: 'running', tmux_session: 'reeves_r1', reeves_window_id: '@0', reeves_pane_id: '%0',
      root_agent_id: 'a1', working_dir: '/tmp', preset_name: null, started_at: '2026-01-01T00:00:00.000Z', ended_at: null,
    }
    const agent: AgentRecord = {
      id: 'a1', run_id: 'r1', nickname: 'a', provider: 'cc', model: '', role: 'worker', working_dir: '/tmp', task: 't',
      task_status: 'queued', task_note: '', tmux_session: 'reeves_r1', tmux_window_id: '@1', tmux_pane_id: '%1',
      rc_enabled: false, permissions: 'ask', inbox: [], last_seen: Date.now(), started_at: '2026-01-01T00:00:01.000Z', ended_at: null,
    }
    writeRun(run)
    writeAgent(agent)
    const { handleAgentMcpTool } = await import('../src/surfaces/mcp/server.js')
    const result = handleAgentMcpTool('read', { agent_id: 'a1', ...args }) as { content: Array<{ text: string }> }
    return JSON.parse(result.content[0]!.text)
  }

  it('returns the filtered text with compact: true', async () => {
    expect(await readTool({ compact: true })).toBe(compactText(FRAME))
  })

  it('returns the output unchanged without compact, or with compact: false', async () => {
    expect(await readTool({})).toBe(FRAME)
    expect(await readTool({ compact: false })).toBe(FRAME)
  })

  it('rejects an invalid lines value naming the field, before peekAgent runs (issue #368)', async () => {
    runtime.peekAgent.mockClear()
    for (const lines of [0, -2, 1.5, 'abc', null]) {
      const result = await readTool({ lines })
      expect(result.error).toContain('lines must be a positive integer')
    }
    // The rejected calls never reached the agent.
    expect(runtime.peekAgent).not.toHaveBeenCalled()

    // A valid integer and an omitted value still read, and a string number coerces.
    runtime.peekAgent.mockClear()
    await readTool({ lines: 5 })
    expect(runtime.peekAgent).toHaveBeenCalledWith('a1', 5)
    await readTool({})
    expect(runtime.peekAgent).toHaveBeenCalledWith('a1', 20)
    await readTool({ lines: '10' })
    expect(runtime.peekAgent).toHaveBeenCalledWith('a1', 10)
  })
})
