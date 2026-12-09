import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeAgent, writeRun } from '../src/core/runs.js'
import type { AgentRecord, RunRecord } from '../src/core/types.js'
import { parseIntegerOption, requireDestructiveConfirmation, resolveAgent, resolveRun } from '../src/surfaces/cli/helpers.js'

let registry: string
beforeEach(() => {
  registry = mkdtempSync(join(tmpdir(), 'reeves-cli-helpers-'))
  vi.stubEnv('REEVES_REGISTRY', registry)
  vi.stubEnv('ALLOW_DESTRUCTIVE', '')
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(registry, { recursive: true, force: true })
})

function run(id: string, name: string): RunRecord {
  return { id, name, status: 'running', tmux_session: 'test', reeves_window_id: '@0', reeves_pane_id: '%0', root_agent_id: 'root', working_dir: '/tmp', preset_name: null, started_at: '2026-01-01T00:00:00Z', ended_at: null }
}
function agent(id: string, nickname: string): AgentRecord {
  return { id, nickname, run_id: 'run', provider: 'cc', model: '', role: 'worker', working_dir: '/tmp', task: '', task_status: 'queued', task_note: '', tmux_session: 'test', tmux_window_id: '@1', tmux_pane_id: '%1', rc_enabled: false, permissions: 'ask', inbox: [], last_seen: 0, started_at: '2026-01-01T00:00:00Z', ended_at: null }
}

describe.each(['run', 'agent'] as const)('resolve %s', kind => {
  const resolve = (id: string) => kind === 'run' ? resolveRun(id) : resolveAgent(id)
  beforeEach(() => {
    writeRun(run('run', 'container'))
    if (kind === 'run') {
      writeRun(run('alpha-1', 'lead'))
      writeRun(run('alpha-22', 'lead-extra'))
    } else {
      writeAgent(agent('alpha-1', 'lead'))
      writeAgent(agent('alpha-22', 'lead-extra'))
    }
  })
  it('resolves a full id', () => expect(resolve('alpha-1').id).toBe('alpha-1'))
  it('prefers an exact name over another name prefix', () => expect(resolve('lead').id).toBe('alpha-1'))
  it('prefers an exact name over another record ID prefix', () => {
    if (kind === 'run') writeRun(run('lead-2', 'other'))
    else writeAgent(agent('lead-2', 'other'))
    expect(resolve('lead').id).toBe('alpha-1')
  })
  it('prefers an exact id over another id prefix', () => {
    if (kind === 'run') writeRun(run('alpha', 'short'))
    else writeAgent(agent('alpha', 'short'))
    expect(resolve('alpha').id).toBe('alpha')
  })
  it('resolves a unique id prefix', () => expect(resolve('alpha-2').id).toBe('alpha-22'))
  it('resolves a unique name prefix', () => expect(resolve('lead-e').id).toBe('alpha-22'))
  it.each(['alpha-', 'lea'])('rejects ambiguous prefix %s and lists both ids', prefix => {
    expect(() => resolve(prefix)).toThrow(`ambiguous ${kind} id:`)
    expect(() => resolve(prefix)).toThrow('alpha-1')
    expect(() => resolve(prefix)).toThrow('alpha-22')
  })
  it('rejects an unknown id', () => expect(() => resolve('missing')).toThrow(`${kind} not found: missing`))
})

describe('requireDestructiveConfirmation', () => {
  it('accepts --yes', () => expect(() => requireDestructiveConfirmation({ yes: true }, 'delete')).not.toThrow())
  it('accepts ALLOW_DESTRUCTIVE=1', () => {
    vi.stubEnv('ALLOW_DESTRUCTIVE', '1')
    expect(() => requireDestructiveConfirmation({}, 'delete')).not.toThrow()
  })
  it('rejects the default invocation with no flag or environment confirmation', () => {
    vi.stubEnv('ALLOW_DESTRUCTIVE', undefined)
    expect(() => requireDestructiveConfirmation({}, 'delete')).toThrow('refusing to delete without --yes or ALLOW_DESTRUCTIVE=1')
  })
  it.each(['', '0', 'true'])('rejects an unconfirmed action with env=%j', value => {
    vi.stubEnv('ALLOW_DESTRUCTIVE', value)
    expect(() => requireDestructiveConfirmation({ yes: false }, 'delete')).toThrow('refusing to delete without --yes or ALLOW_DESTRUCTIVE=1')
  })
})

describe('parseIntegerOption', () => {
  it.each([['0', 0, 0], ['12', 1, 12], ['007', 0, 7], ['5', 5, 5]] as const)('accepts %j with minimum %i', (raw, minimum, expected) => {
    expect(parseIntegerOption(raw, '--count', minimum)).toBe(expected)
  })
  it.each(['5m', '-1', '', undefined, '1.5', ' 5', '5 '])('rejects %j before returning', raw => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    expect(() => parseIntegerOption(raw, '--count', 0)).toThrow('exit')
    expect(exit).toHaveBeenCalledWith(1)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('--count must be a whole number'))
  })
  it('rejects a value below the minimum', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit') })
    expect(() => parseIntegerOption('4', '--count', 5)).toThrow('exit')
    expect(exit).toHaveBeenCalledWith(1)
    expect(error).toHaveBeenCalledWith('--count must be at least 5, got "4"')
  })
})
