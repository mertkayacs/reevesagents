// Display-width helpers: count terminal cells, not code units, so emoji flags and
// CJK text size and pad correctly. Naive String.length miscounts wide (CJK, emoji)
// and zero-width characters, which throws off column padding and box-border math.
import { describe, expect, it } from 'vitest'
import { displayWidth, padEndDisplay } from '../src/surfaces/tui/utils/width.js'

describe('displayWidth', () => {
  it('returns 1 for ASCII characters', () => {
    expect(displayWidth('a')).toBe(1)
    expect(displayWidth('abc')).toBe(3)
    expect(displayWidth('Hello World')).toBe(11)
  })

  it('returns 2 for full-width CJK characters', () => {
    expect(displayWidth('あ')).toBe(2)
    expect(displayWidth('こんにちは')).toBe(10)
    expect(displayWidth('한글')).toBe(4)
  })

  it('returns 2 for emoji', () => {
    expect(displayWidth('😀')).toBe(2)
    expect(displayWidth('🎉')).toBe(2)
    expect(displayWidth('a😀b')).toBe(4)
  })

  it('returns 0 for zero-width characters', () => {
    expect(displayWidth('a\u200bb')).toBe(2)
    expect(displayWidth('\u200b')).toBe(0)
  })

  it('returns correct width for mixed strings', () => {
    expect(displayWidth('aあ😀')).toBe(5)
    expect(displayWidth('Hello 世界')).toBe(10)
  })

  it('returns 0 for empty string', () => {
    expect(displayWidth('')).toBe(0)
  })
})

describe('padEndDisplay', () => {
  it('pads ASCII text to target width', () => {
    expect(padEndDisplay('hi', 5)).toBe('hi   ')
    expect(padEndDisplay('hello', 10)).toBe('hello     ')
  })

  it('pads CJK text correctly (each char = 2 width)', () => {
    expect(padEndDisplay('あ', 4)).toBe('あ  ')
    expect(padEndDisplay('你好', 8)).toBe('你好    ')
  })

  it('pads emoji correctly', () => {
    expect(padEndDisplay('😀', 4)).toBe('😀  ')
    expect(padEndDisplay('a😀b', 7)).toBe('a😀b   ')
  })

  it('does not truncate when text exceeds target width', () => {
    expect(padEndDisplay('hello', 3)).toBe('hello')
    expect(padEndDisplay('あいう', 4)).toBe('あいう')
  })

  it('returns original string when target width equals current width', () => {
    expect(padEndDisplay('hi', 2)).toBe('hi')
    expect(padEndDisplay('あ', 2)).toBe('あ')
  })

  it('handles empty string', () => {
    expect(padEndDisplay('', 3)).toBe('   ')
  })
})
