import { afterEach, describe, expect, it, vi } from 'vitest'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))
vi.mock('node:fs', () => ({ realpathSync: () => 'C:\\Projects With Spaces\\reeves\\cli.js' }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

function setup(executable: string): string {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.resetModules()
  const grok = `C:\\Program Files\\Grok\\${executable}`
  execFileSync.mockReset().mockImplementation((bin: string, args: string[]) => {
    if (bin === 'where') {
      if (args[0] === 'grok') return `${grok}\r\n`
      throw new Error('not installed')
    }
    if (args.includes('list') || args.at(-1)?.includes('"list"')) return '[]'
    return ''
  })
  return grok
}

describe('Grok Windows command runner', () => {
  it('runs a native executable directly, preserving argument boundaries', async () => {
    const grok = setup('grok.exe')
    const { attach, detach } = await import('../src/mcp/installer.js')
    expect(attach('grok').ok).toBe(true)
    expect(detach('grok').ok).toBe(true)
    const calls = execFileSync.mock.calls.filter(c => c[0] !== 'where')
    expect(calls.map(c => c[0])).toEqual([grok, grok, grok])
    expect(calls[0]![1]).toEqual(['mcp', 'list', '--json'])
    expect(calls[1]![1]).toEqual(['mcp', 'add', 'reevesagents-win', '--scope', 'user', '--transport', 'stdio', '--', process.execPath, 'C:\\Projects With Spaces\\reeves\\cli.js', 'mcp'])
    expect(calls[2]![1]).toEqual(['mcp', 'remove', 'reevesagents-win', '--scope', 'user'])
  })
  it('skips an extensionless npm script before its executable shim', async () => {
    const grok = setup('grok.cmd')
    const original = execFileSync.getMockImplementation()!
    execFileSync.mockImplementation((bin: string, args: string[], options: unknown) => {
      if (bin === 'where' && args[0] === 'grok') return `${grok.slice(0, -4)}\r\n${grok}\r\n`
      return original(bin, args, options)
    })
    const { attach } = await import('../src/mcp/installer.js')
    expect(attach('grok').ok).toBe(true)
    const calls = execFileSync.mock.calls.filter(c => c[0] !== 'where')
    expect(calls[0]![1][4]).toBe(`""${grok}" "mcp" "list" "--json""`)
  })
  it.each(['grok.cmd', 'grok.bat'])('wraps %s in one explicitly quoted command string', async executable => {
    const grok = setup(executable)
    const { attach, detach } = await import('../src/mcp/installer.js')
    expect(attach('grok').ok).toBe(true)
    expect(detach('grok').ok).toBe(true)
    const calls = execFileSync.mock.calls.filter(c => c[0] !== 'where')
    expect(calls.map(c => c[1].slice(0, 4))).toEqual(Array(3).fill(['/d', '/v:off', '/s', '/c']))
    expect(calls[0]![1][4]).toBe(`""${grok}" "mcp" "list" "--json""`)
    expect(calls[1]![1][4]).toBe(`""${grok}" "mcp" "add" "reevesagents-win" "--scope" "user" "--transport" "stdio" "--" "${process.execPath}" "C:\\Projects With Spaces\\reeves\\cli.js" "mcp""`)
    expect(calls[2]![1][4]).toBe(`""${grok}" "mcp" "remove" "reevesagents-win" "--scope" "user""`)
    for (const call of calls) expect(call[2]).toMatchObject({ windowsVerbatimArguments: true })
  })
  it.each(['grok%PATH%.cmd', 'grok!name!.cmd'])('refuses expansion-prone shim paths: %s', async executable => {
    setup(executable)
    const { attach } = await import('../src/mcp/installer.js')
    expect(attach('grok').ok).toBe(false)
    expect(execFileSync.mock.calls.filter(c => c[0] !== 'where')).toEqual([])
  })
})
