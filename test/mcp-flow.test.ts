import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFlowState } from '../src/core/flow.js'
import type { FlowDecision, FlowObservations } from '../src/core/flow.js'
import { flowExists, readFlow, saveFlow } from '../src/core/flow-store.js'
import { listFlowIncidents, reconcileFlowIncidents } from '../src/core/flow-incidents.js'
import { writeAgent, writeRun } from '../src/core/runs.js'
import { shortHomePath } from '../src/utils/paths.js'

// The two flow tools through the real MCP dispatch. `flow_status` must be read-only and
// `flow_add_spec` must validate before it touches the flow file.

const execFileSync = vi.hoisted(() => vi.fn((file: string) => {
  if (file === 'which') throw new Error('not found')
  return ''
}))
vi.mock('node:child_process', () => ({ execFileSync, spawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: '' })) }))

let registry: string
let repo: string

beforeEach(() => {
  registry = mkdtempSync(join(tmpdir(), 'reeves-mcp-flow-'))
  repo = join(registry, 'project')
  mkdirSync(repo, { recursive: true })
  process.env.REEVES_REGISTRY = registry
  process.env.REEVES_CONFIG = join(registry, 'config.json')
})

afterEach(() => {
  delete process.env.REEVES_REGISTRY
  delete process.env.REEVES_CONFIG
  rmSync(registry, { recursive: true, force: true })
})

type ToolResult = { content: Array<{ text: string }>, isError?: boolean }

function payload(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text)
}

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const { handleAgentMcpTool } = await import('../src/surfaces/mcp/server.js')
  return handleAgentMcpTool(name, args) as ToolResult
}

function seedFlow(runId = 'run-flow-1') {
  const state = createFlowState({
    run_id: runId,
    repo,
    roles: { dev: 'dev-1', review: 'rev-1' },
    head: 'abc1234',
    at: '2026-01-01T00:00:00.000Z',
  })
  saveFlow(state, { root: registry })
  return state
}

function writeSpec(name: string, body: string): string {
  const path = join(repo, name)
  writeFileSync(path, body, 'utf-8')
  return path
}

const SPEC_JSON = JSON.stringify({
  id: 'block_05',
  title: 'Web panel',
  goal: 'Show the flow',
  requirements: ['card field'],
  checks: ['pnpm test'],
  report: ['files'],
})

describe('flow_status', () => {
  it('returns the published payload and changes nothing', async () => {
    const seeded = seedFlow()
    const before = JSON.stringify(readFlow('run-flow-1', { root: registry }))

    const result = await call('flow_status', { run_id: 'run-flow-1' })
    const body = payload(result)

    expect(result.isError).toBeUndefined()
    expect(body).toMatchObject({ run_id: 'run-flow-1', state: 'idle', rounds: 0, max_rounds: 6, head: 'abc1234' })
    expect(body.path).toContain('flows/run-flow-1.json')
    // Read-only: no tick, no write, no send.
    expect(JSON.stringify(readFlow('run-flow-1', { root: registry }))).toBe(before)
    expect(seeded.state).toBe('idle')
  })

  it('accepts a unique prefix and reports an unknown run with a readable error', async () => {
    seedFlow('run-flow-1')
    expect(payload(await call('flow_status', { run_id: 'run-fl' })).run_id).toBe('run-flow-1')

    const missing = await call('flow_status', { run_id: 'ghost' })
    expect(missing.isError).toBe(true)
    expect(payload(missing).error).toContain('no flow for run ghost')
  })

  it('rejects empty arguments through the handler, not through the unknown-tool path', async () => {
    const result = await call('flow_status', {})
    expect(result.isError).toBe(true)
    expect(payload(result).error).not.toContain('Unknown tool')
    expect(payload(result).error).toContain('run id is required')
  })
})

describe('flow_incidents', () => {
  it('lists, claims, acknowledges, and resolves an incident through MCP', async () => {
    const flow = seedFlow()
    const now = Date.parse('2026-11-04T12:00:00.000Z')
    const observations: FlowObservations = {
      now, head: flow.claim.head, tree_clean: true, dev_pane: 'idle', review_pane: 'idle', verdict: null, verdict_count: 0,
    }
    const decision = { kind: 'none', reason: 'future_hold', next_state: 'idle', next_rounds: 0,
      next_claim: flow.claim, next_review_started_at: null } as unknown as FlowDecision
    reconcileFlowIncidents(flow, observations, decision, { root: registry, now })
    const incident = listFlowIncidents('run-flow-1', { root: registry })[0]!

    const listed = payload(await call('flow_incidents', { run_id: 'run-flow-1', action: 'list' }))
    expect(listed.incidents[0]).toMatchObject({ id: incident.id, owner: 'orchestrator', age_ms: expect.any(Number) })
    expect(payload(await call('flow_incidents', { run_id: 'run-flow-1', action: 'claim', incident_id: incident.id })).owner).toBe('orchestrator')
    expect(payload(await call('flow_incidents', { run_id: 'run-flow-1', action: 'ack', incident_id: incident.id })).status).toBe('acked')
    expect(payload(await call('flow_incidents', { run_id: 'run-flow-1', action: 'resolve', incident_id: incident.id, note: 'condition cleared' })).status).toBe('resolved')
  })

  it('requires a note when resolving', async () => {
    const flow = seedFlow()
    const decision = { kind: 'none', reason: 'future_hold', next_state: 'idle', next_rounds: 0,
      next_claim: flow.claim, next_review_started_at: null } as unknown as FlowDecision
    reconcileFlowIncidents(flow, { now: Date.now(), head: flow.claim.head, tree_clean: true, dev_pane: 'idle', review_pane: 'idle', verdict: null, verdict_count: 0 }, decision, { root: registry })
    const incident = listFlowIncidents('run-flow-1', { root: registry })[0]!
    const result = await call('flow_incidents', { run_id: 'run-flow-1', action: 'resolve', incident_id: incident.id })
    expect(result.isError).toBe(true)
    expect(payload(result).error).toContain('requires a note')
  })
})

describe('flow_add_spec', () => {
  it('queues a spec file and persists it on the flow', async () => {
    seedFlow()
    const path = writeSpec('block_05.json', SPEC_JSON)

    const result = await call('flow_add_spec', { run_id: 'run-flow-1', path })
    const body = payload(result)

    expect(result.isError).toBeUndefined()
    expect(body.block).toMatchObject({ id: 'block_05', title: 'Web panel', unstructured: false })
    // A payload path is home-shortened, like every other surface's.
    expect(body.block.source_path).toBe(shortHomePath(path))
    expect(body.queue.map((entry: { id: string }) => entry.id)).toEqual(['block_05'])

    const stored = readFlow('run-flow-1', { root: registry })
    expect(stored.specs.map(spec => spec.id)).toEqual(['block_05'])
    // Queueing is not dispatching: the flow is still idle and nothing was claimed.
    expect(stored.dispatched_specs).toEqual([])
    expect(stored.state).toBe('idle')
  })

  it('accepts a relative path inside the project directory', async () => {
    seedFlow()
    writeSpec('block_05.json', SPEC_JSON)
    const result = await call('flow_add_spec', { run_id: 'run-flow-1', path: 'block_05.json' })
    expect(result.isError).toBeUndefined()
    expect(readFlow('run-flow-1', { root: registry }).specs[0]!.source_path).toBe(join(repo, 'block_05.json'))
  })

  it('redacts a token that a spec title carries, in the answer and in the queue', async () => {
    seedFlow()
    const secret = ['sk', 'ant', 'abcdefghijklmnopqrstuvwxyz012345'].join('-')
    const path = writeSpec('block_07.json', JSON.stringify({
      id: 'block_07',
      title: `Leaked ${secret}`,
      goal: '',
      requirements: ['r'],
      checks: ['c'],
    }))

    const body = payload(await call('flow_add_spec', { run_id: 'run-flow-1', path }))

    expect(body.block.title).toContain('[REDACTED]')
    expect(body.block.title).not.toContain(secret)
    expect(JSON.stringify(body.queue)).not.toContain(secret)
    // The queued record keeps the author's text: only the transcript is redacted.
    expect(readFlow('run-flow-1', { root: registry }).specs[0]!.title).toContain(secret)
  })

  it('refuses a missing file, a duplicate block and a closed flow without writing anything', async () => {
    seedFlow()
    const missing = await call('flow_add_spec', { run_id: 'run-flow-1', path: join(repo, 'ghost.json') })
    expect(missing.isError).toBe(true)
    expect(payload(missing).error).toContain('spec file not found')

    const path = writeSpec('block_05.json', SPEC_JSON)
    await call('flow_add_spec', { run_id: 'run-flow-1', path })
    const duplicate = await call('flow_add_spec', { run_id: 'run-flow-1', path })
    expect(duplicate.isError).toBe(true)
    expect(payload(duplicate).error).toContain('already queued or dispatched')
    expect(readFlow('run-flow-1', { root: registry }).specs).toHaveLength(1)
  })

  it('reports an unknown run and empty arguments without falling through', async () => {
    const unknown = await call('flow_add_spec', { run_id: 'ghost', path: '/tmp/x.json' })
    expect(unknown.isError).toBe(true)
    expect(payload(unknown).error).toContain('no flow for run ghost')

    const empty = await call('flow_add_spec', {})
    expect(empty.isError).toBe(true)
    expect(payload(empty).error).not.toContain('Unknown tool')
  })
})

describe('flow_start', () => {
  // `flow_start` is the only way a host can create a flow: `flow_status` and `flow_add_spec` both
  // need a flow file to exist first.
  const RUN = 'run-start-1'

  function seedRun(id = RUN) {
    writeRun({
      id,
      name: `run-${id}`,
      status: 'running',
      tmux_session: `reeves-${id}`,
      reeves_window_id: '@0',
      reeves_pane_id: '%0',
      root_agent_id: `${id}-dev`,
      working_dir: repo,
      preset_name: null,
      started_at: '2026-01-01T00:00:00.000Z',
      ended_at: null,
    })
    writeAgent({
      id: `${id}-dev`,
      run_id: id,
      nickname: 'dev',
      provider: 'cc',
      model: '',
      role: 'worker',
      working_dir: repo,
      task: 'build',
      task_status: 'working',
      task_note: '',
      tmux_session: `reeves-${id}`,
      tmux_window_id: '@1',
      tmux_pane_id: '%1',
      rc_enabled: false,
      permissions: 'ask',
      inbox: [],
      last_seen: Date.now(),
      started_at: '2026-01-01T00:00:01.000Z',
      ended_at: null,
    })
    writeAgent({
      id: `${id}-rev`,
      run_id: id,
      nickname: 'review',
      provider: 'codex',
      model: '',
      role: 'worker',
      working_dir: repo,
      task: 'review',
      task_status: 'queued',
      task_note: '',
      tmux_session: `reeves-${id}`,
      tmux_window_id: '@2',
      tmux_pane_id: '%2',
      rc_enabled: false,
      permissions: 'ask',
      inbox: [],
      last_seen: Date.now(),
      started_at: '2026-01-01T00:00:02.000Z',
      ended_at: null,
    })
  }

  beforeEach(() => {
    execFileSync.mockImplementation((file: string, args?: string[]) => {
      if (file === 'which') throw new Error('not found')
      if (file === 'git' && args?.includes('rev-parse')) return 'abc1234\n'
      return ''
    })
  })

  afterEach(() => {
    // Restore the file-level fake: every other tool in this suite expects git to fail.
    execFileSync.mockImplementation((file: string) => {
      if (file === 'which') throw new Error('not found')
      return ''
    })
  })

  it('creates the flow a host can then read and tick', async () => {
    seedRun()

    const result = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review' })
    const body = payload(result)

    expect(result.isError).toBeUndefined()
    expect(body).toMatchObject({ run_id: RUN, state: 'idle', rounds: 0, max_rounds: 6, head: 'abc1234', pending: null })
    expect(body.path).toBe(shortHomePath(join(registry, 'flows', `${RUN}.json`)))
    expect(body.log.at(-1).event).toBe('flow_started')

    const stored = readFlow(RUN, { root: registry })
    expect(stored.roles).toEqual({ dev: `${RUN}-dev`, review: `${RUN}-rev` })
    // Creating a flow sends nothing: it is `flow tick` that pastes.
    expect(execFileSync.mock.calls.some(entry => entry[0] === 'tmux')).toBe(false)
  })

  it('rejects an invalid numeric field with an error naming it, before any flow file is written', async () => {
    seedRun()

    const invalid: Array<[string, unknown]> = [
      ['max_rounds', 0],
      ['max_rounds', -1],
      ['max_rounds', 1.5],
      ['max_rounds', 'abc'],
      ['review_timeout_sec', 0],
      ['review_timeout_sec', -1],
      ['review_timeout_sec', 1.5],
      ['dev_timeout_sec', 0],
      ['dev_stall_max_attempts', 1.5],
      ['dev_stall_max_attempts', 'x'],
    ]
    for (const [field, value] of invalid) {
      const result = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review', [field]: value })
      expect(result.isError, `${field}=${String(value)} should error`).toBe(true)
      expect(payload(result).error).toContain(`${field} must be a positive integer`)
      // The rejected call must not leave a flow behind.
      expect(() => readFlow(RUN, { root: registry })).toThrow()
    }
  })

  it('still accepts valid integers and keeps engine defaults when a field is omitted', async () => {
    seedRun()

    const started = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review', max_rounds: 4, review_timeout_sec: 120 })
    expect(started.isError).toBeUndefined()
    expect(readFlow(RUN, { root: registry }).max_rounds).toBe(4)
    expect(readFlow(RUN, { root: registry }).review_timeout_sec).toBe(120)

    seedRun('run-start-2')
    const defaulted = await call('flow_start', { run_id: 'run-start-2', dev: 'dev', review: 'review' })
    expect(defaulted.isError).toBeUndefined()
    expect(readFlow('run-start-2', { root: registry }).max_rounds).toBe(6)
    expect(readFlow('run-start-2', { root: registry }).review_timeout_sec).toBe(900)
  })

  it('refuses a second flow on the same run and an agent of another run', async () => {
    seedRun()
    await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review' })

    const second = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review' })
    expect(second.isError).toBe(true)
    expect(payload(second).error).toContain('already has a flow in state idle')

    seedRun('run-start-2')
    const foreign = await call('flow_start', { run_id: 'run-start-2', dev: 'dev', review: `${RUN}-rev` })
    expect(foreign.isError).toBe(true)
    expect(payload(foreign).error).toContain(`no review agent ${RUN}-rev in run run-start-2`)
  })

  it('takes the same review prompt template contract as the CLI and answers only its summary', async () => {
    seedRun()
    const template = 'Private: check {{HEAD}} for the billing rules; read {{COMMITS}}.'

    const started = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review', review_prompt_template: template })
    expect(started.isError).toBeUndefined()
    expect(payload(started).review_prompt_template).toEqual({ length: 64, has_head: true, has_commits: true })
    expect(JSON.stringify(started)).not.toContain('billing rules')
    expect(readFlow(RUN, { root: registry }).review_prompt_template).toBe(template)

    const status = await call('flow_status', { run_id: RUN })
    expect(payload(status).review_prompt_template).toEqual({ length: 64, has_head: true, has_commits: true })
    expect(JSON.stringify(status)).not.toContain('billing rules')
  })

  it('refuses a template without both tokens before any flow file is written', async () => {
    seedRun()
    const missing = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review', review_prompt_template: 'check {{HEAD}}' })
    expect(missing.isError).toBe(true)
    expect(payload(missing).error).toContain('the review prompt template must contain {{COMMITS}}')
    const empty = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review', review_prompt_template: '' })
    expect(payload(empty).error).toContain('the review prompt template is empty')
    expect(flowExists(RUN, { root: registry })).toBe(false)

    const plain = await call('flow_start', { run_id: RUN, dev: 'dev', review: 'review' })
    expect(payload(plain).review_prompt_template).toBeNull()
  })

  it('rejects empty arguments through the handler, not through the unknown-tool path', async () => {
    const empty = await call('flow_start', {})
    expect(empty.isError).toBe(true)
    expect(payload(empty).error).not.toContain('Unknown tool')
    expect(payload(empty).error).toContain('run id is required')
  })
})
