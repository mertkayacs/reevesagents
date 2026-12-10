import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentRecord, RunRecord } from '../src/core/types.js'

let tmpDir: string
let originalConfig: string | undefined

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-approvals-test-'))
  originalConfig = process.env.REEVES_CONFIG
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  if (originalConfig === undefined) delete process.env.REEVES_CONFIG
  else process.env.REEVES_CONFIG = originalConfig
  rmSync(tmpDir, { recursive: true, force: true })
})

function makeRun(id: string): RunRecord {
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
  }
}

function makeAgent(id: string, runId: string): AgentRecord {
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
  }
}

// Write a pending approval record with a caller-chosen id so prefix matching
// can be exercised with controlled id sets (createRunApproval uses randomUUID).
function writeApprovalRecord(runId: string, id: string): void {
  const dir = join(tmpDir, 'runs', runId, 'approvals')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    id,
    run_id: runId,
    agent_id: `${runId}-agent`,
    action: 'rm -rf build',
    summary: 'clean the build directory before the release build',
    details: {},
    risk: 'medium',
    status: 'pending',
    decision_note: '',
    requested_at: '2026-01-01T00:00:00.000Z',
    resolved_at: null,
  }))
}

describe('approvals', () => {
  it('creates, lists, and resolves approvals inside the run folder', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const {
      createRunApproval,
      listRunApprovals,
      resolveRunApproval,
      readRunApproval,
    } = await import('../src/core/approvals.js')
    writeRun(makeRun('r9'))
    writeAgent(makeAgent('a4', 'r9'))

    const approval = createRunApproval({
      agent_id: 'a4',
      action: 'deploy',
      summary: 'deploy review app',
      risk: 'high',
    })

    expect(approval.run_id).toBe('r9')
    expect(existsSync(join(tmpDir, 'runs', 'r9', 'approvals', `${approval.id}.json`))).toBe(true)
    expect(listRunApprovals('r9', 'pending')).toHaveLength(1)

    const resolved = resolveRunApproval(approval.id, 'approved', 'ok')
    expect(resolved.status).toBe('approved')
    expect(resolved.decision_note).toBe('ok')
    expect(readRunApproval('r9', approval.id).status).toBe('approved')
  })

  it('redacts approval text and details before writing', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const { createRunApproval, readRunApproval } = await import('../src/core/approvals.js')
    writeRun(makeRun('r10'))
    writeAgent(makeAgent('a5', 'r10'))
    const approval = createRunApproval({
      agent_id: 'a5',
      action: 'use token',
      summary: 'send sk-ant-api03-abcdefghij1234567890abcdef',
      details: { token: 'sk-ant-api03-abcdefghij1234567890abcdef' },
    })

    const loaded = readRunApproval('r10', approval.id)
    expect(loaded.summary).toContain('[REDACTED]')
    expect(String(loaded.details.token)).toContain('[REDACTED]')
  })

  it('returns the created approval already redacted, not just on reload', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const { createRunApproval } = await import('../src/core/approvals.js')
    writeRun(makeRun('r11'))
    writeAgent(makeAgent('a6', 'r11'))
    const approval = createRunApproval({
      agent_id: 'a6',
      action: 'use token',
      summary: 'token sk-ant-api03-abcdefghij1234567890abcdef',
      details: { token: 'sk-ant-api03-abcdefghij1234567890abcdef' },
    })
    expect(approval.summary).toContain('[REDACTED]')
    expect(String(approval.details.token)).toContain('[REDACTED]')
  })

  it('reads a missing approval as not found without leaking the path', async () => {
    const { readRunApproval } = await import('../src/core/approvals.js')
    expect(() => readRunApproval('r12', 'no-such-id')).toThrow('Approval not found: no-such-id')
  })

  it('resolves an approval by the short id `approvals` prints', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const { resolveRunApproval } = await import('../src/core/approvals.js')
    writeRun(makeRun('r20'))
    writeAgent(makeAgent('a7', 'r20'))
    writeApprovalRecord('r20', 'aaaa1111-2222-3333-4444-555566667777')
    writeApprovalRecord('r20', 'bbbb1111-2222-3333-4444-555566667777')

    const resolved = resolveRunApproval('aaaa1111', 'approved', 'ok')
    expect(resolved.id).toBe('aaaa1111-2222-3333-4444-555566667777')
    expect(resolved.status).toBe('approved')
    expect(resolved.decision_note).toBe('ok')
  })

  it('reports several prefix matches as ambiguous instead of picking one', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const { resolveRunApproval } = await import('../src/core/approvals.js')
    writeRun(makeRun('r21'))
    writeAgent(makeAgent('a8', 'r21'))
    writeApprovalRecord('r21', 'aaaa1111-2222-3333-4444-555566667777')
    writeApprovalRecord('r21', 'aaaa2222-2222-3333-4444-555566667777')

    expect(() => resolveRunApproval('aaaa', 'approved', '')).toThrow('ambiguous approval id')
  })

  it('keeps the not-found error for a short id that matches nothing', async () => {
    const { writeRun, writeAgent } = await import('../src/core/runs.js')
    const { resolveRunApproval } = await import('../src/core/approvals.js')
    writeRun(makeRun('r22'))
    writeAgent(makeAgent('a9', 'r22'))
    writeApprovalRecord('r22', 'aaaa1111-2222-3333-4444-555566667777')

    expect(() => resolveRunApproval('deadbeef', 'denied', '')).toThrow('Approval not found: deadbeef')
  })
})
