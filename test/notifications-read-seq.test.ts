// notifications read --seq must reject values that are not a complete
// non-negative base-10 integer. A typo used to mark everything read.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  appendNotification,
  notificationSummary,
  resetNotificationCache,
} from '../src/core/notifications.js'

const execFileSync = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', () => ({
  execFileSync,
  spawnSync: vi.fn(() => ({ status: 1, stdout: '' })),
}))

describe('notifications read --seq', () => {
  let root = ''
  let savedRegistry: string | undefined
  let savedConfig: string | undefined

  const valid = (overrides: Record<string, unknown> = {}) => ({
    kind: 'run.created',
    title: 'run x started',
    run_id: 'run-1',
    run_name: 'demo',
    project: 'proj',
    ...overrides,
  })

  function seedEvents(count: number): number[] {
    const seqs: number[] = []
    for (let index = 0; index < count; index += 1) {
      seqs.push(
        appendNotification(valid({ title: 'event ' + (index + 1) })).event.seq,
      )
    }
    return seqs
  }

  async function loadCli() {
    vi.resetModules()
    const { program } = await import('../src/surfaces/cli/index.js')
    program.exitOverride()
    return program
  }

  async function runCli(args: string[]) {
    const program = await loadCli()
    const out: string[] = []
    const err: string[] = []
    let code: number | undefined
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...parts) => {
      out.push(parts.join(' '))
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...parts) => {
      err.push(parts.join(' '))
    })
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((next) => {
      code = typeof next === 'number' ? next : undefined
      throw new Error('process.exit')
    })
    try {
      await program.parseAsync(args, { from: 'user' })
    } catch (thrown) {
      if (!(thrown instanceof Error) || thrown.message !== 'process.exit') {
        throw thrown
      }
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
      exitSpy.mockRestore()
    }
    return { out: out[0] ?? '', err: err[0] ?? '', code }
  }

  function readSeq(): number {
    resetNotificationCache()
    return notificationSummary(root).read_seq
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'reeves-notifications-read-'))
    savedRegistry = process.env.REEVES_REGISTRY
    savedConfig = process.env.REEVES_CONFIG
    process.env.REEVES_REGISTRY = root
    process.env.REEVES_CONFIG = join(root, 'config.json')
    resetNotificationCache()
  })

  afterEach(() => {
    if (savedRegistry === undefined) {
      delete process.env.REEVES_REGISTRY
    } else {
      process.env.REEVES_REGISTRY = savedRegistry
    }
    if (savedConfig === undefined) {
      delete process.env.REEVES_CONFIG
    } else {
      process.env.REEVES_CONFIG = savedConfig
    }
    resetNotificationCache()
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('reads up to a valid seq and leaves later events unread', async () => {
    const seqs = seedEvents(3)
    const result = await runCli(['notifications', 'read', '--seq', String(seqs[1])])
    expect(result.code).toBeUndefined()
    expect(result.out).toContain('read up to ' + seqs[1])
    expect(readSeq()).toBe(seqs[1])
  })

  it('marks everything read when --seq is omitted', async () => {
    const seqs = seedEvents(3)
    const result = await runCli(['notifications', 'read'])
    expect(result.code).toBeUndefined()
    expect(result.out).toContain('read up to ' + seqs[2])
    expect(readSeq()).toBe(seqs[2])
  })

  it('accepts 0 without moving the watermark', async () => {
    seedEvents(3)
    const result = await runCli(['notifications', 'read', '--seq', '0'])
    expect(result.code).toBeUndefined()
    expect(result.out).toContain('already read up to 0')
    expect(readSeq()).toBe(0)
  })

  it.each(['nope', '12junk', '1.5', '-1'])(
    'rejects %s with a nonzero exit and an unchanged watermark',
    async (value) => {
      seedEvents(3)
      const result = await runCli(['notifications', 'read', '--seq', value])
      expect(result.code).toBe(1)
      expect(result.err).toContain('Invalid --seq value "' + value + '"')
      expect(readSeq()).toBe(0)
    },
  )
})
