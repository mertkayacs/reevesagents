import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { URL } from 'node:url'
import { startRun, spawnWorker, sendText, sendKey, type RuntimeDriver } from '../src/core/runtime.js'
import { readAgent, updateAgent } from '../src/core/runs.js'
import { PROVIDERS } from '../src/core/providers.js'
import type { Provider } from '../src/core/types.js'

const frames = JSON.parse(readFileSync(new URL('./fixtures/omh-startup-frames.json', import.meta.url), 'utf8')) as Record<string, unknown>
const screens = Object.entries(frames).flatMap(([name, screen]) => typeof screen === 'string' ? [{ name, screen }] : [])
const cases = screens.flatMap(frame => (['ask', 'skip'] as const).map(permissions => ({ ...frame, permissions })))
const available = Object.fromEntries(PROVIDERS.map(provider => [provider, true])) as Record<Provider, boolean>
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'reeves-manual-startup-'))
  vi.stubEnv('REEVES_HOME', join(home, 'home'))
  vi.stubEnv('REEVES_REGISTRY', join(home, 'registry'))
  vi.stubEnv('REEVES_CONFIG', join(home, 'config.json'))
  vi.stubEnv('TMUX', '')
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

class ManualDriver implements RuntimeDriver {
  calls: Array<{ args: string[], input?: string }> = []
  events: string[] = []
  delays: number[] = []
  captures = 0
  nextWindow = 1
  windows = new Set(['@0'])
  panes = new Set(['%0'])
  screen: string
  constructor(screen: string) { this.screen = screen }
  tmux(args: string[], input?: string): string {
    this.calls.push({ args, input })
    if (args[0] === 'display-message') return '@0 %0'
    if (args[0] === 'new-window') {
      const id = this.nextWindow++
      this.windows.add(`@${id}`); this.panes.add(`%${id}`)
      return `@${id} %${id}`
    }
    if (args[0] === 'list-windows') return [...this.windows].join('\n')
    if (args[0] === 'list-panes') return [...this.panes].join('\n')
    if (args[0] === 'list-sessions') return ''
    if (args[0] === 'capture-pane') { this.captures++; return this.screen }
    if (args[0] === 'load-buffer') this.events.push(`paste:${input}`)
    if (args[0] === 'send-keys') this.events.push(`key:${args.at(-1)}`)
    return ''
  }
  delay(fn: () => void, ms: number): void { this.delays.push(ms); fn() }
}

describe('OMH manual initial task delivery', () => {
  it('also leaves newly spawned OMH workers queued without startup callbacks', () => {
    const driver = new ManualDriver('ready')
    const result = startRun({ name: 'worker host', working_dir: home, root: { provider: 'cc', model: '', task: '' } }, { driver, available })
    const worker = spawnWorker({ run_id: result.run.id, provider: 'omh', model: '', task: 'worker task', extra_args: ['-p', 'work', '--resume', 'native-session'] }, { driver, available })
    expect(worker.role).toBe('worker')
    expect(worker.task_status).toBe('queued')
    expect(worker.task_note).toMatch(/manual/i)
    expect(readAgent(result.run.id, worker.id).task).toBe('worker task')
    expect(driver.events).toEqual([])
    expect(driver.delays).toEqual([])
    expect(driver.captures).toBe(0)
  })

  it('does not add a manual task notice when no initial task was supplied', () => {
    const driver = new ManualDriver('ready')
    const result = startRun({ name: 'empty OMH', working_dir: home, root: { provider: 'omh', model: '', task: '   ' } }, { driver, available })
    expect(result.agents[0]!.task_note).toBe('')
    expect(driver.events).toEqual([])
    expect(driver.delays).toEqual([])
  })

  it.each(['omh', 'cc'] as const)('preserves operator notes during explicit input for %s', provider => {
    const driver = new ManualDriver('ready')
    const result = startRun({ name: 'operator note', working_dir: home, root: { provider, model: '', task: '' } }, { driver, available })
    const agent = result.agents[0]!
    updateAgent(result.run.id, agent.id, { task_note: 'operator context' })
    sendText(agent.id, 'operator task', { driver })
    expect(readAgent(result.run.id, agent.id).task_note).toBe('operator context')
    expect(driver.events).toEqual(['paste:operator task'])
  })

  it.each(['text', 'enter'] as const)('keeps explicit %s input available and clears its manual-wait note', action => {
    const driver = new ManualDriver('ready')
    const result = startRun({
      name: 'explicit OMH input', working_dir: home,
      root: { provider: 'omh', model: '', task: 'review the change' },
    }, { driver, available })
    const agent = result.agents[0]!
    expect(driver.events).toEqual([])
    expect(agent.task_note).toMatch(/manual/i)
    if (action === 'text') sendText(agent.id, 'operator task', { driver })
    else sendKey(agent.id, 'enter', { driver })
    expect(driver.events).toEqual(action === 'text' ? ['paste:operator task'] : ['key:Enter'])
    const current = readAgent(result.run.id, agent.id)
    expect(current.task_status).toBe('working')
    expect(current.task_note).toBe('')
    if (action === 'text') {
      sendKey(agent.id, 'enter', { driver })
      expect(driver.events).toEqual(['paste:operator task', 'key:Enter'])
    }
  })

  it.each(cases)('preserves the task without input or timers on $name ($permissions)', ({ screen, permissions }) => {
    const driver = new ManualDriver(screen)
    const result = startRun({
      name: 'manual OMH task', working_dir: home,
      root: { provider: 'omh', model: '', task: 'review the change', permissions, extra_args: ['-p', 'work', '--resume'] },
    }, { driver, available })
    expect(driver.events).toEqual([])
    expect(driver.captures).toBe(0)
    expect(driver.delays).toEqual([])
    const agent = readAgent(result.run.id, result.agents[0]!.id)
    expect(agent.task).toBe('review the change')
    expect(agent.task_status).toBe('queued')
    expect(agent.task_note).toMatch(/manual/i)
    expect(result.agents[0]!.task_note).toBe(agent.task_note)
  })
})
