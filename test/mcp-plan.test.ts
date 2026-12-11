// `flow_plan` and `flow_plan_import` through the real MCP dispatch: read a plan, import one, and refuse
// honestly when there is nothing to read.
//
// The tools are the same contract as the CLI (§7 of docs/plan-model-design.md): a payload never carries a
// brief body, an import never demotes a closed item, and a `dry_run` writes nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFlowState } from '../src/core/flow.js'
import { saveFlow } from '../src/core/flow-store.js'
import { attachSpec, readPlan, savePlan } from '../src/core/plan.js'
import { writeRun } from '../src/core/runs.js'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => ''), spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))
vi.mock('../src/core/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/runtime.js')>()),
  paneBusy: () => 'idle',
  peekAgentRaw: () => '',
  sendWhenIdle: () => ({ sent: true }),
}))

const { handleAgentMcpTool } = await import('../src/surfaces/mcp/server.js')

let registry: string
let savedRegistry: string | undefined
const RUN = 'run-plan'

const DOC = [
  '- [x] **P1.1.1** — create the workspace',
  '- [ ] **P1.1.2** — wire lint',
].join('\n')

beforeEach(() => {
  registry = mkdtempSync(join(tmpdir(), 'reeves-mcp-plan-'))
  savedRegistry = process.env.REEVES_REGISTRY
  process.env.REEVES_REGISTRY = registry
  process.env.REEVES_CONFIG = join(registry, 'config.json')
  mkdirSync(join(registry, 'flows'), { recursive: true })
  saveFlow(createFlowState({
    run_id: RUN,
    repo: registry,
    roles: { dev: 'dev-1', review: 'rev-1' },
    head: 'a'.repeat(40),
    max_rounds: 6,
    review_timeout_sec: 1800,
    at: '2026-11-02T09:00:00.000Z',
  }))
  writeRun({
    id: RUN,
    name: RUN,
    status: 'running',
    tmux_session: `reeves-${RUN}`,
    reeves_window_id: '@0',
    reeves_pane_id: '%0',
    root_agent_id: 'dev-1',
    working_dir: registry,
    preset_name: null,
    started_at: '2026-11-02T09:00:00.000Z',
    ended_at: null,
  })
  writeFileSync(join(registry, 'plan.md'), DOC)
})

afterEach(() => {
  if (savedRegistry === undefined) delete process.env.REEVES_REGISTRY
  else process.env.REEVES_REGISTRY = savedRegistry
  delete process.env.REEVES_CONFIG
  rmSync(registry, { recursive: true, force: true })
})

type ToolResult = { content: Array<{ text: string }>, isError?: boolean }
function payload(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text)
}
function call(name: string, args: Record<string, unknown>): ToolResult {
  return handleAgentMcpTool(name, args) as ToolResult
}

describe('flow_plan_import', () => {
  it('imports the document and reports what changed', () => {
    const body = payload(call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') }))
    expect(body.added).toEqual(['P1.1.1', 'P1.1.2'])
    expect(body.total).toBe(2)
    expect(body.dry_run).toBe(false)
    expect(readPlan(RUN).items).toHaveLength(2)
  })

  it('writes nothing on dry_run', () => {
    const body = payload(call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md'), dry_run: true }))
    expect(body.dry_run).toBe(true)
    expect(body.added).toEqual(['P1.1.1', 'P1.1.2'])
    expect(() => readPlan(RUN)).toThrow(/no plan/)
  })

  it('answers with an error when the file cannot be read', () => {
    const result = call('flow_plan_import', { run_id: RUN, file: join(registry, 'nope.md') })
    expect(result.isError).toBe(true)
    expect(payload(result).error).toContain('cannot read')
  })
})

describe('flow_plan', () => {
  it('answers with an error when no plan was imported', () => {
    const result = call('flow_plan', { run_id: RUN })
    expect(result.isError).toBe(true)
    expect(payload(result).error).toContain('no plan for run')
  })

  it('reads the whole plan with progress, waiting lists and the next item', () => {
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })
    const body = payload(call('flow_plan', { run_id: RUN }))

    // The document ticks P1.1.1, and a first import honours it (block 78): the plan opens one item done, and the picker points
    // at the open one.
    expect(body.progress).toEqual({ done: 1, total: 2 })
    expect(body.next).toMatchObject({ id: 'P1.1.2', status: 'pending' })
    expect(body.waiting.conflicts).toBe(0)
    // The items carry no brief body: a payload is a transcript, the file is the record.
    expect(JSON.stringify(body)).not.toContain('requirements')
  })

  it('keeps missing items out of waiting.needs_brief and waiting.blocked_owner', () => {
    const planDoc = [
      '- [ ] **P1.1.1** — still present brief',
      '- [ ] **P1.1.2** — removed brief',
      '- [ ] **P1.1.3** — removed blocked',
    ].join('\n')
    writeFileSync(join(registry, 'plan.md'), planDoc)
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })

    const plan = readPlan(RUN)
    plan.items[0]!.status = 'needs_brief'
    plan.items[1]!.status = 'needs_brief'
    plan.items[2]!.status = 'blocked_owner'
    savePlan(plan)

    writeFileSync(join(registry, 'plan.md'), '- [ ] **P1.1.1** — still present brief\n')
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })

    const body = payload(call('flow_plan', { run_id: RUN }))
    expect(body.waiting.missing).toEqual(['P1.1.2', 'P1.1.3'])
    expect(body.waiting.needs_brief).toEqual(['P1.1.1'])
    expect(body.waiting.blocked_owner).toEqual([])
  })

  it('reads one item, and says so when the id is unknown', () => {
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })
    const one = payload(call('flow_plan', { run_id: RUN, item_id: 'P1.1.1' }))
    expect(one.item).toMatchObject({ id: 'P1.1.1', status: 'done', closed_by: 'ticked_by_hand', head: null, rounds: 0 })

    const missing = call('flow_plan', { run_id: RUN, item_id: 'NOPE' })
    expect(missing.isError).toBe(true)
    expect(payload(missing).error).toContain('no plan item NOPE')
  })

  it('never returns the brief body, only its shape', () => {
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })
    // A real brief on a real item: without one, "no body" would be trivially true.
    const attached = attachSpec(readPlan(RUN), {
      id: 'P1.1.1',
      text: JSON.stringify({
        id: 'P1.1.1', title: 'workspace', goal: 'scaffold the repo',
        requirements: ['pnpm workspace'], checks: ['pnpm lint'], report: ['files'],
      }),
      format: 'json',
      spec_path: 'docs/briefs/P1.1.1.json',
      now: Date.now(),
    })
    savePlan(attached.plan)

    const whole = payload(call('flow_plan', { run_id: RUN }))
    const one = payload(call('flow_plan', { run_id: RUN, item_id: 'P1.1.1' }))

    for (const body of [whole, one]) {
      const text = JSON.stringify(body)
      expect(text).not.toContain('pnpm workspace')
      expect(text).not.toContain('scaffold the repo')
      expect(text).not.toContain('pnpm lint')
    }
    expect(one.item.spec).toEqual({ id: 'P1.1.1', title: 'workspace', unstructured: false })
    expect(one.item.spec_path).toBe('docs/briefs/P1.1.1.json')
  })

  it('keeps the flow state summary in step with the plan', () => {
    call('flow_plan_import', { run_id: RUN, file: join(registry, 'plan.md') })
    const state = JSON.parse(readFileSync(join(registry, 'flows', `${RUN}.json`), 'utf-8')) as { plan?: { total: number } }
    expect(state.plan?.total).toBe(2)
  })
})
