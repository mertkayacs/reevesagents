// `notifications list` footer: the unread count describes the whole filtered result, not the printed page.
//
// The command is driven through the real commander program, as `cli-parity.test.ts` does, so the assertion is about
// the line a user reads rather than about a helper the footer happens to call.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appendNotification, resetNotificationCache } from '../src/core/notifications.js'

// `notifications` never touches tmux; the stub keeps this file from reaching a real server through the shared CLI
// bootstrap.
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => ''), spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))

let root: string
let savedRegistry: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'reeves-cli-notifications-'))
  savedRegistry = process.env.REEVES_REGISTRY
  process.env.REEVES_REGISTRY = root
  resetNotificationCache()
})

afterEach(() => {
  if (savedRegistry === undefined) delete process.env.REEVES_REGISTRY
  else process.env.REEVES_REGISTRY = savedRegistry
  resetNotificationCache()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

// Fresh commander program per call so option state from one command never leaks into the next, and a stubbed
// `process.exit` so an action-level error surfaces as a throw instead of ending the run.
async function runCli(args: string[]): Promise<string> {
  vi.resetModules()
  const { program } = await import('../src/surfaces/cli/index.js')
  program.exitOverride()
  const out: string[] = []
  const err: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...parts) => { out.push(parts.join(' ')) })
  const errSpy = vi.spyOn(console, 'error').mockImplementation((...parts) => { err.push(parts.join(' ')) })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    const error = new Error(`process.exit(${code ?? 0})`) as Error & { cliErr: string }
    error.cliErr = err.join('\n')
    throw error
  }) as never)
  try {
    await program.parseAsync(args, { from: 'user' })
    return out.join('\n')
  } finally {
    logSpy.mockRestore()
    errSpy.mockRestore()
    exitSpy.mockRestore()
  }
}

function seed(): void {
  for (const title of ['one', 'two', 'three']) {
    appendNotification({ kind: 'run.created', title, run_id: 'run-1', run_name: 'demo' })
  }
}

describe('notifications list footer', () => {
  it('reports the unread count of the full result when the page is smaller', async () => {
    seed()
    const out = await runCli(['notifications', 'list', '--limit', '1'])
    expect(out.split('\n').filter(line => line.includes('run.created'))).toHaveLength(1)
    expect(out).toMatch(/3 events · unread 3 · latest seq \d+/)
  })

  it('exposes the same count in --json', async () => {
    seed()
    const out = await runCli(['notifications', 'list', '--limit', '1', '--json'])
    const payload = JSON.parse(out) as { events: unknown[], total: number, unread: number }
    expect(payload.events).toHaveLength(1)
    expect(payload.total).toBe(3)
    expect(payload.unread).toBe(3)
  })
})

describe('notifications list --limit validation', () => {
  it('accepts a valid positive integer and defaults to 20 when omitted', async () => {
    for (let i = 1; i <= 25; i++) {
      appendNotification({ kind: 'run.created', title: `event-${i}`, run_id: 'run-1', run_name: 'demo' })
    }
    const two = await runCli(['notifications', 'list', '--limit', '2', '--json'])
    const twoPayload = JSON.parse(two) as { events: unknown[], total: number }
    expect(twoPayload.events).toHaveLength(2)
    expect(twoPayload.total).toBe(25)

    const defaulted = await runCli(['notifications', 'list', '--json'])
    const defaultPayload = JSON.parse(defaulted) as { events: unknown[], total: number }
    expect(defaultPayload.events).toHaveLength(20)
    expect(defaultPayload.total).toBe(25)
  })

  for (const bad of ['5x', '1.5', '0', '-1', 'nope']) {
    it(`rejects invalid --limit "${bad}" before reading the journal`, async () => {
      let readCalls = 0
      vi.resetModules()
      const notifications = await import('../src/core/notifications.js')
      vi.spyOn(notifications, 'readNotifications').mockImplementation((...args) => {
        readCalls++
        return notifications.readNotifications(...args)
      })
      const { program } = await import('../src/surfaces/cli/index.js')
      program.exitOverride()
      const err: string[] = []
      const errSpy = vi.spyOn(console, 'error').mockImplementation((...parts) => { err.push(parts.join(' ')) })
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code ?? 0})`)
      }) as never)
      try {
        await expect(program.parseAsync(['notifications', 'list', '--limit', bad], { from: 'user' }))
          .rejects.toThrow('process.exit(1)')
        expect(err.join('\n')).toContain('--limit')
        expect(readCalls).toBe(0)
      } finally {
        errSpy.mockRestore()
        exitSpy.mockRestore()
      }
    })
  }
})
