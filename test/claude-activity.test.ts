import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { detectPaneReady, inspectPane, providerHasBusyDetector } from '../src/core/activity.js'

const { frames } = JSON.parse(readFileSync(new URL('./fixtures/cc-activity-frames.json', import.meta.url), 'utf8')) as { frames: Record<'idle' | 'typed' | 'busy' | 'manual' | 'mode3', string> }

describe('Claude Code 2.1.340 captured panes', () => {
  it('advertises a verified busy detector', () => expect(providerHasBusyDetector('cc')).toBe(true))
  it('classifies a working turn even with an empty composer', () => {
    expect(inspectPane(frames.busy, 'cc')).toMatchObject({ state: 'busy', reason: 'busy_hint' })
    expect(detectPaneReady(frames.busy, 'cc')).toBe('unknown')
  })
  it.each(['idle', 'typed', 'manual', 'mode3'] as const)('classifies the %s composer', state => {
    expect(inspectPane(frames[state], 'cc')).toMatchObject({ state: 'idle', reason: 'composer_glyph' })
    expect(detectPaneReady(frames[state], 'cc')).toBe('ready')
  })
  it('keeps a working frame with a missing footer unknown', () => {
    const incomplete = frames.busy.split('\n').filter(line => !line.includes('auto mode on')).join('\n')
    expect(inspectPane(incomplete, 'cc').state).toBe('unknown')
  })
  it('keeps login and incomplete frames unknown', () => {
    for (const text of ['Please sign in', 'error: connection refused', '']) {
      expect(inspectPane(text, 'cc').state).toBe('unknown')
    }
  })
  it('does not mistake a permissions dialog for an idle prompt', () => {
    expect(inspectPane('Allow this tool?\n❯ 1. Allow once\n  2. Deny\n↑ ↓ to navigate · Enter to select', 'cc').state).toBe('unknown')
  })
})
