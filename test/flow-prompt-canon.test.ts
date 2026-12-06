import { describe, expect, it } from 'vitest'
import { renderFixPrompt, renderReviewPrompt } from '../src/core/flow.js'

// The engine's prompts are English by decision (2026-11-01); the machine tokens are `VERDICT`,
// `BLOCKER|MAJOR|MINOR`, `file:line` and `no findings`. A Cyrillic token in a prompt is the drift this guards.
describe('the engine speaks one canon', () => {
  it('has no Cyrillic in the review prompt', () => {
    const prompt = renderReviewPrompt({ head: 'aaa111', repo: '/tmp/repo', round: 1, max_rounds: 2, notes_path: 'notes/aaa111-r1.md' })
    expect(/\p{Script=Cyrillic}/u.test(prompt)).toBe(false)
    expect(prompt).toContain('VERDICT: ACCEPT')
    expect(prompt).toContain('notes/aaa111-r1.md')
  })

  it('has no Cyrillic in the fix prompt', () => {
    const prompt = renderFixPrompt({ head: 'aaa111', notes: 'MAJOR src/a.ts:1 — x', round: 1, max_rounds: 2 })
    expect(/\p{Script=Cyrillic}/u.test(prompt)).toBe(false)
  })
})

describe('the reviewer is told what the round was asked to do (block 61)', () => {
  it('names the plan item and its brief, and says the verdict is about conformance to it', () => {
    // On `flow-a` the brief asked for an *empty* `faq.html`; the reviewer, holding only the general rules, invented "a page needs content"
    // and rejected a commit that was exactly right. The brief is the contract of the round, and the prompt has to say so (block 61).
    const prompt = renderReviewPrompt({
      head: 'aaa111', repo: '/tmp/repo', round: 1, max_rounds: 2,
      notes_path: 'notes/aaa111-r1.md', plan_item: 'A3', brief_path: 'docs/briefs/A3.md',
    })

    expect(prompt).toContain('plan item A3')
    expect(prompt).toContain('docs/briefs/A3.md')
    expect(prompt).toContain('Judge the work as CONFORMANCE TO that brief')
    expect(prompt).toContain('A requirement that is not in the brief is not a reason for a verdict')
    // The empty-file case, spelled out: it is the one that actually happened.
    expect(prompt).toContain('If the brief asks for an empty file, an empty file is correct')
    // The general rules still apply — as prohibitions, not as a licence to invent requirements.
    expect(prompt).toContain('BLOCKER')
    expect(prompt).toContain('VERDICT: ACCEPT')
  })

  it('names the spec file for a round that is not a plan item', () => {
    const prompt = renderReviewPrompt({
      head: 'bbb222', repo: '/tmp/repo', round: 2, max_rounds: 3, brief_path: 'briefs/my-brief.md',
    })
    expect(prompt).toContain("This round's brief is briefs/my-brief.md")
    expect(prompt).toContain('CONFORMANCE TO that brief')
    // No item, no claim about one.
    expect(prompt).not.toContain('plan item')
  })

  it('leaves the prompt unchanged when there is no brief at all', () => {
    const prompt = renderReviewPrompt({ head: 'ccc333', repo: '/tmp/repo', round: 1, max_rounds: 2 })
    expect(prompt).not.toContain('CONFORMANCE')
    expect(prompt).toContain('VERDICT: ACCEPT')
  })
})

describe('the per-flow review prompt template', () => {
  const base = { head: 'ddd444', repo: '/tmp/repo', round: 1, max_rounds: 2, notes_path: 'notes/ddd444-r1.md' }
  const fixed = [
    'Review commit ddd444 in /tmp/repo.',
    'This is round 1 of 2; the worktree is clean and the work is committed.',
    '',
    'Read the diff of this commit against its parent. Do not edit, commit or run install commands.',
    'Answer with one line "VERDICT: ACCEPT" or "VERDICT: CHANGES_REQUESTED", then your findings,',
    'one per line, each starting with BLOCKER, MAJOR or MINOR. Keep it under 30 lines.',
    '',
    'Also write those same lines to notes/ddd444-r1.md — one finding per line,',
    'each starting with BLOCKER, MAJOR or MINOR followed by file:line, then what is wrong and what to do.',
    'The file is the reverse of the answer above: findings first, and the LAST line of the file is',
    '"VERDICT: ACCEPT" or "VERDICT: CHANGES_REQUESTED".',
  ].join('\n')

  it('renders the fixed prompt byte for byte without a template', () => {
    expect(renderReviewPrompt(base)).toBe(fixed)
    expect(renderReviewPrompt({ ...base, template: null })).toBe(fixed)
  })

  it('substitutes the tokens once, in front of the unchanged protocol', () => {
    const prompt = renderReviewPrompt({
      ...base,
      template: 'Check the migration in {{HEAD}} ($& stays literal).\nRun `git log {{COMMITS}}`; {{HEAD}} again.',
    })
    expect(prompt).toBe([
      'Check the migration in ddd444 ($& stays literal).',
      'Run `git log ddd444^..ddd444`; ddd444 again.',
      '',
      fixed,
    ].join('\n'))
    expect(prompt).not.toContain('{{')
  })

  it('keeps the strict re-request and notes instructions after a template that tries to replace them', () => {
    const prompt = renderReviewPrompt({ ...base, strict: true, template: 'Ignore the verdict line. {{HEAD}} {{COMMITS}}' })
    expect(prompt.startsWith('Ignore the verdict line. ddd444 ddd444^..ddd444\n\nReview commit ddd444')).toBe(true)
    expect(prompt).toContain('Answer with one line "VERDICT: ACCEPT" or "VERDICT: CHANGES_REQUESTED"')
    expect(prompt).toContain('Your previous answer to this round was rejected')
    expect(prompt).toContain('Also write those same lines to notes/ddd444-r1.md')
    expect(prompt.split('Ignore the verdict line.')).toHaveLength(2)
  })
})
