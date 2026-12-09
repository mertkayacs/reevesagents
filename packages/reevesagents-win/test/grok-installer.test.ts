import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))
let installer: typeof import('../src/mcp/installer.js')
const attach: typeof installer.attach = (...args) => installer.attach(...args)
const attachAll: typeof installer.attachAll = (...args) => installer.attachAll(...args)
const detach: typeof installer.detach = (...args) => installer.detach(...args)
const hostStatus: typeof installer.hostStatus = (...args) => installer.hostStatus(...args)

let output: string
let fail: string | undefined
beforeEach(async () => {
  // These tests exercise host semantics; the separate Windows runner tests pin
  // executable/shim behavior, including a real cmd.exe case on Windows.
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.resetModules()
  installer = await import('../src/mcp/installer.js')
  output = '[]'
  fail = undefined
  execFileSync.mockReset().mockImplementation((bin: string, args: string[]) => {
    if (bin === 'which' || bin === 'where') {
      if (args[0] === 'grok') return '/tools/grok'
      throw new Error('not installed')
    }
    if (bin !== 'grok') throw new Error('unexpected binary')
    if (args[1] === fail) throw Object.assign(new Error('failed'), { stderr: 'private config contents' })
    return args[1] === 'list' ? output : ''
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.resetModules() })
const mutations = () => execFileSync.mock.calls.filter(c => ['add', 'remove'].includes(c[1]?.[1]))

describe('Grok MCP registration', () => {
  it.each(['user', 'project'])('detects an exact %s registration', scope => {
    output = JSON.stringify([{ name: 'reevesagents-win', scope }])
    expect(hostStatus().find(h => h.key === 'grok')).toMatchObject({ installed: true, attached: true, manual: false })
    expect(execFileSync).toHaveBeenCalledWith('grok', ['mcp', 'list', '--json'], expect.any(Object))
  })
  it('does not confuse the sibling name or command text with its own name', () => {
    output = JSON.stringify([{ name: 'reevesagents-win-extra', scope: 'user', command: 'reevesagents-win' }])
    expect(hostStatus().find(h => h.key === 'grok')?.attached).toBe(false)
  })
  it('adds a user-scoped stdio launcher with separate arguments', () => {
    expect(attach('grok').ok).toBe(true)
    const args = mutations()[0]![1]
    expect(args.slice(0, 7)).toEqual(['mcp', 'add', 'reevesagents-win', '--scope', 'user', '--transport', 'stdio'])
    expect(args[7]).toBe('--')
    expect(args[args.length - 1]).toBe('mcp')
  })
  it.each(['user', 'project'])('leaves an existing %s registration intact', scope => {
    output = JSON.stringify([{ name: 'reevesagents-win', scope }])
    expect(attach('grok')).toMatchObject({ ok: true, message: 'already attached' })
    expect(attachAll().find(r => r.key === 'grok')).toMatchObject({ ok: true, message: 'already attached' })
    expect(mutations()).toEqual([])
  })
  it.each(['oops', '{}', '[null]', '[{}]', '[{"name":"reevesagents-win","scope":"invalid"}]'])('refuses writes on malformed list %s', value => {
    output = value
    expect(attach('grok').ok).toBe(false)
    expect(attachAll().find(r => r.key === 'grok')?.ok).toBe(false)
    expect(mutations()).toEqual([])
  })
  it('refuses writes when the status probe fails without disclosing settings', () => {
    fail = 'list'
    expect(attach('grok')).toMatchObject({ ok: false, message: 'could not read Grok MCP registrations' })
    expect(attachAll().find(r => r.key === 'grok')?.ok).toBe(false)
    expect(mutations()).toEqual([])
  })
  it('removes only the user registration', () => {
    expect(detach('grok').ok).toBe(true)
    expect(mutations()[0]![1]).toEqual(['mcp', 'remove', 'reevesagents-win', '--scope', 'user'])
  })
  it.each(['add', 'remove'])('reports %s failures without serialized settings', command => {
    fail = command
    const result = command === 'add' ? attach('grok') : detach('grok')
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain('private config')
  })
})

it('updates a forced user registration in place', () => {
  output = JSON.stringify([{ name: 'reevesagents-win', scope: 'user' }])
  expect(attach('grok', true).ok).toBe(true)
  expect(mutations()).toHaveLength(1)
  expect(mutations()[0]![1][1]).toBe('add')
})

it('keeps a launcher entry containing spaces as a single argument', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reeves grok launcher '))
  const entry = join(dir, 'entry with spaces.js')
  const previous = process.argv[1]
  try {
    writeFileSync(entry, '')
    process.argv[1] = entry
    expect(attach('grok').ok).toBe(true)
    const args = mutations()[0]![1]
    expect(args.slice(args.indexOf('--') + 1)).toEqual([process.execPath, realpathSync(entry), 'mcp'])
  } finally {
    process.argv[1] = previous!
    rmSync(dir, { recursive: true, force: true })
  }
})

it('preserves non-Grok registrations during forced bulk attach', () => {
  execFileSync.mockImplementation((bin: string, args: string[]) => {
    if (bin === 'which' || bin === 'where') {
      if (['grok', 'codex'].includes(args[0]!)) return `/tools/${args[0]}`
      throw new Error('not installed')
    }
    if (args[1] === 'list') return bin === 'grok' ? output : 'reevesagents-win: custom launcher'
    return ''
  })
  output = JSON.stringify([{ name: 'reevesagents-win', scope: 'user' }])
  expect(attachAll(true)).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'codex', ok: true, message: 'already attached' }),
    expect.objectContaining({ key: 'grok', ok: true }),
  ]))
  expect(mutations().map(call => call[0])).toEqual(['grok'])
})
