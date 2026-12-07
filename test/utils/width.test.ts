// Display-width helper tests: `displayWidth` must count terminal cells, not
// JavaScript code units, and `padEndDisplay` must pad to the cell count. CJK
// characters occupy 2 cells, an emoji flag is one grapheme over multiple code
// units, and a combining character adds zero width — the naive
// String.length of each would disagree with these expectations.
import { describe, expect, it } from 'vitest'
import { displayWidth, padEndDisplay } from '../../src/surfaces/tui/utils/width.js'

describe('displayWidth', () => {
  it('counts ASCII text by characters', () => {
    expect(displayWidth('')).toBe(0)
    expect(displayWidth('abc')).toBe(3)
    expect(displayWidth('run-c1')).toBe(6)
  })

  it('counts CJK characters as two cells each', () => {
    // 3 CJK characters = 6 terminal cells; String.length would also say 3.
    expect(displayWidth('日本語')).toBe(6)
    // Mixed: 4 ASCII + 2 CJK = 8 cells.
    expect(displayWidth('task: 経過')).toBe(10)
  })

  it('counts an emoji flag as two cells over its four code units', () => {
    // 🇯🇵 is two regional-indicator code points; String.length says 4.
    expect(displayWidth('🇯🇵')).toBe(2)
    expect(displayWidth('JP 🇯🇵')).toBe(5)
  })

  it('counts a combining character as zero width', () => {
    // e + combining acute = one cell, two code points.
    expect(displayWidth('é')).toBe(1)
    expect(displayWidth('café')).toBe(4)
  })
})

describe('padEndDisplay', () => {
  it('pads ASCII text with spaces to the target width', () => {
    expect(padEndDisplay('abc', 5)).toBe('abc  ')
    expect(padEndDisplay('abc', 3)).toBe('abc')
  })

  it('pads CJK text by cells, not code units', () => {
    // 日本語 is 6 cells: padding to 8 adds 2 spaces, not 5.
    expect(padEndDisplay('日本語', 8)).toBe('日本語  ')
    // Already at 6 cells: padding to 6 leaves it unchanged.
    expect(padEndDisplay('日本語', 6)).toBe('日本語')
  })

  it('pads emoji flags by cells, not code units', () => {
    // 🇯🇵 is 2 cells (4 code units): padding to 3 adds 1 space.
    expect(padEndDisplay('🇯🇵', 3)).toBe('🇯🇵 ')
  })

  it('leaves text unchanged when its width already meets or exceeds the target', () => {
    expect(padEndDisplay('abcdef', 3)).toBe('abcdef')
    expect(padEndDisplay('日本語', 3)).toBe('日本語')
    expect(padEndDisplay('', 0)).toBe('')
  })
})
