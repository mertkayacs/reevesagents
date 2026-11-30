import { describe, it, expect, afterEach } from 'vitest'
import { registryTag, stateRoot } from '../src/core/state-path.js'
import {
  RUN_SESSION_PATTERN,
  VIEWER_SESSION_PATTERN,
  sessionRegistryTag,
  viewerSessionName,
} from '../src/core/tmux.js'
import { tmuxRunSessionName } from '../src/core/runtime.js'

const savedRegistry = process.env.REEVES_REGISTRY

afterEach(() => {
  if (savedRegistry === undefined) delete process.env.REEVES_REGISTRY
  else process.env.REEVES_REGISTRY = savedRegistry
})

describe('registryTag', () => {
  it('is identical across calls for the same root', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-a'
    expect(registryTag()).toBe(registryTag())
  })

  it('is 8 lowercase hex characters', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-a'
    expect(registryTag()).toMatch(/^[0-9a-f]{8}$/)
  })

  it('changes when REEVES_REGISTRY changes mid-process', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-a'
    const first = registryTag()
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-b'
    expect(registryTag()).not.toBe(first)
  })

  it('defaults to the current state root when no root is given', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-default'
    expect(stateRoot()).toBe('/tmp/reeves-tag-default')
    expect(registryTag()).toBe(registryTag('/tmp/reeves-tag-default'))
  })
})

describe('session names carry the registry tag', () => {
  it('tmuxRunSessionName embeds -r<tag>- and stays within 64 chars for a 40-char name', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-run'
    const name = tmuxRunSessionName('abcdef0123456789abcdef0123456789', 'x'.repeat(40))
    expect(name).toContain(`-r${registryTag()}-`)
    expect(name.length).toBeLessThanOrEqual(64)
    expect(name).toMatch(/-[0-9a-f]{8}$/)
    expect(RUN_SESSION_PATTERN.test(name)).toBe(true)
  })

  it('viewerSessionName embeds the tag and matches VIEWER_SESSION_PATTERN', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-viewer'
    const name = viewerSessionName()
    expect(name).toMatch(new RegExp(`^reevesweb_${registryTag()}_[0-9a-f]{8}$`))
    expect(VIEWER_SESSION_PATTERN.test(name)).toBe(true)
  })

  it('both patterns accept old untagged and new tagged names', () => {
    expect(RUN_SESSION_PATTERN.test('reeves-build-12345678')).toBe(true)
    expect(RUN_SESSION_PATTERN.test('reeves-build-r0a1b2c3d-12345678')).toBe(true)
    expect(VIEWER_SESSION_PATTERN.test('reevesweb_12345678')).toBe(true)
    expect(VIEWER_SESSION_PATTERN.test('reevesweb_0a1b2c3d_12345678')).toBe(true)
    expect(VIEWER_SESSION_PATTERN.test('reevesweb_0a1b2c3_12345678')).toBe(false)
  })
})

describe('registry tag round-trip through session names', () => {
  it.each(['-', 'x', 'x'.repeat(40), 'a-r0a1b2c3d', 'My Run!'])(
    'run session for name %j carries the registry tag and matches RUN_SESSION_PATTERN',
    name => {
      process.env.REEVES_REGISTRY = '/tmp/reeves-tag-roundtrip'
      const session = tmuxRunSessionName('abcdef0123456789', name)
      expect(RUN_SESSION_PATTERN.test(session)).toBe(true)
      expect(sessionRegistryTag(session)).toBe(registryTag())
    },
  )

  it('viewer session carries the registry tag and matches VIEWER_SESSION_PATTERN', () => {
    process.env.REEVES_REGISTRY = '/tmp/reeves-tag-roundtrip'
    const session = viewerSessionName()
    expect(VIEWER_SESSION_PATTERN.test(session)).toBe(true)
    expect(sessionRegistryTag(session)).toBe(registryTag())
  })
})

describe('sessionRegistryTag', () => {
  it('returns the tag for new run session names', () => {
    expect(sessionRegistryTag('reeves-build-r0a1b2c3d-12345678')).toBe('0a1b2c3d')
  })

  it('returns the tag for new viewer session names', () => {
    expect(sessionRegistryTag('reevesweb_0a1b2c3d_12345678')).toBe('0a1b2c3d')
  })

  it('returns null for old untagged viewer names', () => {
    expect(sessionRegistryTag('reevesweb_12345678')).toBeNull()
  })

  it('returns null for old untagged run names', () => {
    expect(sessionRegistryTag('reeves-build-12345678')).toBeNull()
  })

  it('returns null for a run named like a sha', () => {
    expect(sessionRegistryTag('reeves-deadbeef-12345678')).toBeNull()
  })
})
