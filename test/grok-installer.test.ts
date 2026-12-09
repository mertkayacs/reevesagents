import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))
import { attach, attachAll, detach, hostStatus } from '../src/surfaces/mcp/installer.js'

let output: string
let fail: string | undefined
beforeEach(() => {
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
const mutations = () => execFileSync.mock.calls.filter(c => ['add', 'remove'].includes(c[1]?.[1]))

describe('Grok MCP registration', () => {
  it.each(['user', 'project'])('detects an exact %s registration', scope => {
    output = JSON.stringify([{ name: 'reevesagents', scope }])
    expect(hostStatus().find(h => h.key === 'grok')).toMatchObject({ installed: true, attached: true, manual: false })
    expect(execFileSync).toHaveBeenCalledWith('grok', ['mcp', 'list', '--json'], expect.any(Object))
  })
  it('does not confuse the sibling name or command text with its own name', () => {
    output = JSON.stringify([{ name: 'reevesagents-extra', scope: 'user', command: 'reevesagents' }])
    expect(hostStatus().find(h => h.key === 'grok')?.attached).toBe(false)
  })
  it('adds a user-scoped stdio launcher with separate arguments', () => {
    expect(attach('grok').ok).toBe(true)
    const args = mutations()[0]![1]
    expect(args.slice(0, 7)).toEqual(['mcp', 'add', 'reevesagents', '--scope', 'user', '--transport', 'stdio'])
    expect(args[7]).toBe('--')
    expect(args[args.length - 1]).toBe('mcp')
  })
  it.each(['user', 'project'])('leaves an existing %s registration intact', scope => {
    output = JSON.stringify([{ name: 'reevesagents', scope }])
    expect(attach('grok')).toMatchObject({ ok: true, message: 'already attached' })
    expect(attachAll().find(r => r.key === 'grok')).toMatchObject({ ok: true, message: 'already attached' })
    expect(mutations()).toEqual([])
  })
  it.each(['oops', '{}', '[null]', '[{}]', '[{"name":"reevesagents","scope":"invalid"}]'])('refuses writes on malformed list %s', value => {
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
    expect(mutations()[0]![1]).toEqual(['mcp', 'remove', 'reevesagents', '--scope', 'user'])
  })
  it.each(['add', 'remove'])('reports %s failures without serialized settings', command => {
    fail = command
    const result = command === 'add' ? attach('grok') : detach('grok')
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain('private config')
  })
})

it('updates a forced registration without removing it first and preserves the core tool choice', () => {
  output = JSON.stringify([{ name: 'reevesagents', scope: 'user' }])
  expect(attach('grok', true, 'core').ok).toBe(true)
  expect(mutations()).toHaveLength(1)
  expect(mutations()[0]![1]).toContain('add')
  expect(mutations()[0]![1].slice(-3)).toEqual(['mcp', '--tools', 'core'])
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
