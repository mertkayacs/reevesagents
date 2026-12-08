// Runs through real cmd.exe on Windows; other platforms cover command construction
// in grok-windows-command.test.ts without claiming to validate cmd's parser.
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.runIf(process.platform === 'win32')('passes launcher paths with spaces through a real Windows shim', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'reeves Grok (test) & spaces '))
  const shim = join(dir, 'grok.cmd')
  const host = join(dir, 'fake host.cjs')
  const launcher = join(dir, 'reeves entry.js')
  const log = join(dir, 'arguments.jsonl')
  const previous = process.argv[1]
  try {
    writeFileSync(launcher, '')
    writeFileSync(host, `const fs = require('node:fs'); const args = process.argv.slice(2); fs.appendFileSync(process.env.REEVES_GROK_TEST_LOG, JSON.stringify(args) + '\\n'); if (args[1] === 'list') console.log('[]');`)
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${host}" %*\r\n`)
    vi.stubEnv('REEVES_GROK_TEST_LOG', log)
    process.argv[1] = launcher
    execFileSync.mockImplementation((file: string, args: string[], options: Parameters<typeof actual.execFileSync>[2]) => {
      if (file === 'where') {
        if (args[0] === 'grok') return `${shim}\r\n`
        throw new Error('not installed')
      }
      return actual.execFileSync(file, args, options)
    })
    const { attach, detach } = await import('../src/mcp/installer.js')
    expect(attach('grok')).toMatchObject({ ok: true })
    expect(detach('grok')).toMatchObject({ ok: true })
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(calls).toEqual([
      ['mcp', 'list', '--json'],
      ['mcp', 'add', 'reevesagents-win', '--scope', 'user', '--transport', 'stdio', '--', process.execPath, launcher, 'mcp'],
      ['mcp', 'remove', 'reevesagents-win', '--scope', 'user'],
    ])
  } finally {
    process.argv[1] = previous!
    rmSync(dir, { recursive: true, force: true })
  }
})
