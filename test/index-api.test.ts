import { describe, it, expect } from 'vitest'
import * as api from '../src/index.js'
import type { AllowedKey } from '../src/index.js'

describe('package root API', () => {
  it('exports the worker and keyboard functions', () => {
    for (const name of ['spawnWorker', 'sendText', 'sendKey', 'interrupt'] as const) {
      expect(typeof api[name]).toBe('function')
    }
  })

  it('exports the allowed key list and its type', () => {
    expect(api.ALLOWED_KEYS).toContain('enter')
    const key: AllowedKey = 'enter'
    expect(api.ALLOWED_KEYS).toContain(key)
  })
})
