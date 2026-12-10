import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A dead tmux server is a normal operating condition: every probe in `runs`
// and `reap` wraps execTmux in try/catch and turns the failure into "tmux
// could not answer". The raw `error connecting to ...` text must land in the
// thrown Error, never on the operator's terminal.

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync, spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))

import { execTmux } from '../src/core/tmux.js'

beforeEach(() => {
  execFileSync.mockReset()
  execFileSync.mockImplementation(() => {
    throw new Error('probe failed')
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('execTmux stdio defaults', () => {
  it('captures stderr by default so probe failures never reach the terminal', () => {
    expect(() => execTmux(['list-sessions'])).toThrow('probe failed')
    const options = execFileSync.mock.calls[0]?.[2] as { stdio: unknown }
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe'])
  })

  it('lets callers silence or override stdio explicitly', () => {
    expect(() => execTmux(['select-window', '-t', 'reeves:@1'], { stdio: 'ignore' })).toThrow('probe failed')
    const options = execFileSync.mock.calls[0]?.[2] as { stdio: unknown }
    expect(options.stdio).toBe('ignore')
  })
})
