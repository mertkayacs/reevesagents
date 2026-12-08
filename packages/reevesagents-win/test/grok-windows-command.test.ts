import { afterEach, describe, expect, it, vi } from 'vitest'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('Grok Windows command runner', () => {
  it.each(['grok.exe', 'grok.cmd'])('uses the existing Windows runner for %s', async executable => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.resetModules()
    const grok = `C:\\Program Files\\Grok\\${executable}`
    execFileSync.mockReset().mockImplementation((bin: string, args: string[]) => {
      if (bin === 'where') {
        if (args[0] === 'grok') return `${grok}\r\n`
        throw new Error('not installed')
      }
      if (args.includes('list')) return '[]'
      return ''
    })
    const { attach, detach } = await import('../src/mcp/installer.js')
    expect(attach('grok').ok).toBe(true)
    expect(detach('grok').ok).toBe(true)
    const calls = execFileSync.mock.calls.filter(c => c[0] !== 'where')
    expect(calls.map(c => c[1].slice(0, 3))).toEqual(Array(3).fill(['/d', '/c', grok]))
    expect(calls[0]![1].slice(3)).toEqual(['mcp', 'list', '--json'])
    expect(calls[1]![1].slice(3, 11)).toEqual(['mcp', 'add', 'reevesagents-win', '--scope', 'user', '--transport', 'stdio', '--'])
    expect(calls[2]![1].slice(3)).toEqual(['mcp', 'remove', 'reevesagents-win', '--scope', 'user'])
  })
})
