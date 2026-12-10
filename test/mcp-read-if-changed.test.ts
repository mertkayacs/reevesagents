import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { compactText } from '../src/core/compact-text.js'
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

  it('uses the configured line count unless lines is provided', async () => {
    const { setConfigValues } = await import('../src/core/config.js')
    setConfigValues({ peek_lines: 5 })
    const pane = Array.from({ length: 40 }, (_, index) => `line-${index + 1}`)
    runtime.peekAgent.mockImplementation((_id, lines = pane.length) => pane.slice(-lines).join('\n'))

    expect((await read({})).split('\n')).toEqual(pane.slice(-5))
    expect((await read({ lines: 2 })).split('\n')).toEqual(pane.slice(-2))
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

  // The two options have to work together, not only one at a time: the hash has to
  // describe the text the answer carries, which is the compacted text when compact
  // is set, or the next call would never match.
  it('compact and if_changed together hash the compacted text', async () => {
    const frame = ['─────', '│ a │', '', '', 'done'].join('\n')
    runtime.peekAgent.mockImplementation(() => frame)
    const compacted = compactText(frame)
    expect(compacted).not.toBe(frame)

    const first = await read({ compact: true, if_changed: '' })
    expect(first).toEqual({ output: compacted, hash: sha(compacted) })
    expect(await read({ compact: true, if_changed: first.hash })).toEqual({ unchanged: true, hash: first.hash })

    // The same frame without compact is a different answer, so its hash differs.
    expect(await read({ if_changed: first.hash })).toEqual({ output: frame, hash: sha(frame) })
  })

  it('the read schema keeps both options', async () => {
    const { MCP_TOOLS } = await import('../src/surfaces/mcp/server.js')
    const readTool = MCP_TOOLS.find((t) => t.name === 'read')!
    expect(Object.keys(readTool.inputSchema.properties as Record<string, unknown>).sort())
      .toEqual(['agent_id', 'compact', 'if_changed', 'lines'])
  })
})
