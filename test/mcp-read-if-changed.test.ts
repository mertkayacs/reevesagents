import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import type { AgentRecord, RunRecord } from '../src/core/types.js'

const runtime = vi.hoisted(() => ({ peekAgent: vi.fn((_id: string, _lines?: number) => '') }))
vi.mock('../src/core/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/runtime.js')>()),
  ...runtime,
}))

const sha = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)

describe('MCP read with if_changed', () => {
  let dir: string
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'reeves-ifchanged-'))
    process.env.REEVES_REGISTRY = dir
    process.env.REEVES_CONFIG = join(dir, 'config.json')
    runtime.peekAgent.mockReset()
    runtime.peekAgent.mockImplementation(() => 'frame one')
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
  })
  afterEach(() => {
    delete process.env.REEVES_REGISTRY
    delete process.env.REEVES_CONFIG
    rmSync(dir, { recursive: true, force: true })
  })

  async function read(args: Record<string, unknown>): Promise<any> {
    const { handleAgentMcpTool } = await import('../src/surfaces/mcp/server.js')
    const result = handleAgentMcpTool('read', { agent_id: 'a1', ...args }) as { content: Array<{ text: string }> }
    return JSON.parse(result.content[0]!.text)
  }

  it('without if_changed the answer is the plain text, as before', async () => {
    expect(await read({})).toBe('frame one')
  })

  it('an empty if_changed returns the output and its hash', async () => {
    expect(await read({ if_changed: '' })).toEqual({ output: 'frame one', hash: sha('frame one') })
  })

  it('the same frame twice answers unchanged, and a changed frame returns the new output and hash', async () => {
    const first = await read({ if_changed: '' })
    expect(await read({ if_changed: first.hash })).toEqual({ unchanged: true, hash: first.hash })
    runtime.peekAgent.mockImplementation(() => 'frame two')
    const second = await read({ if_changed: first.hash })
    expect(second).toEqual({ output: 'frame two', hash: sha('frame two') })
    expect(second.hash).not.toBe(first.hash)
  })

  it('a stale or unknown hash returns the output', async () => {
    expect(await read({ if_changed: 'deadbeef0000' })).toEqual({ output: 'frame one', hash: sha('frame one') })
  })
})
