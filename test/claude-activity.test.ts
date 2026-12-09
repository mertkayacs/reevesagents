import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { composerText, detectPaneReady, inspectPane, providerHasBusyDetector } from '../src/core/activity.js'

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
  it.each(['interrupt', 'to interrupt', 'esc to interrupt'])('refuses a partially drawn busy footer missing %s', suffix => {
    const incomplete = frames.busy.replace(suffix + '\n', '\n')
    expect(inspectPane(incomplete, 'cc').state).toBe('busy')
    expect(detectPaneReady(incomplete, 'cc')).toBe('unknown')
  })
  it('recognizes only the captured empty placeholder as empty', () => {
    expect(composerText(frames.idle, 'cc')).toBe('')
    expect(composerText(frames.typed, 'cc')).toBe('This is an unfinished prompt')
    expect(composerText(frames.typed.replace('This is an unfinished prompt', 'Try "edit my.ts to…"'), 'cc')).toBe('Try "edit my.ts to…"')
  })
  it('accepts wrapped drafts without losing their content', () => {
    const wrapped = frames.typed.replace('This is an unfinished prompt', 'This is an unfinished\n  prompt')
    expect(inspectPane(wrapped, 'cc')).toMatchObject({ state: 'idle', reason: 'composer_glyph' })
    expect(detectPaneReady(wrapped, 'cc')).toBe('ready')
    expect(composerText(wrapped, 'cc')).toBe('This is an unfinished prompt')
  })
  it.each(['\n  • Keep this draft', 'please keep this\n  ❯', 'first\n  - second', 'first\n  > quoted', 'Please diagnose this pane:\n  ────────\n  ❯', 'Please diagnose this status line:\n  ✳ Flowing…'])('preserves every ruled draft row: %j', draft => {
    const pane = frames.typed.replace('This is an unfinished prompt', draft)
    expect(inspectPane(pane, 'cc').state).toBe('idle')
    expect(composerText(pane, 'cc')).toBe(draft.trim().replace(/\s+/g, ' '))
  })
  it('retains the captured working indicator when the entire interrupt suffix is missing', () => {
    const incomplete = frames.busy.replace(' · esc to interrupt', '')
    expect(inspectPane(incomplete, 'cc').state).toBe('busy')
    expect(detectPaneReady(incomplete, 'cc')).toBe('unknown')
  })
  it('keeps a working frame with a missing footer busy', () => {
    const incomplete = frames.busy.split('\n').filter(line => !line.includes('auto mode on')).join('\n')
    expect(inspectPane(incomplete, 'cc').state).toBe('busy')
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
