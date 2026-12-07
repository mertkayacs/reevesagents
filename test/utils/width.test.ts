import { describe, expect, it } from 'vitest'
import { displayWidth, padEndDisplay } from '../../src/surfaces/tui/utils/width.js'

describe('displayWidth', () => {
  it('counts ASCII text as one cell per character', () => {
    expect(displayWidth('hello')).toBe(5)
    expect(displayWidth('')).toBe(0)
  })

  it('counts CJK text as two cells per character', () => {
    expect(displayWidth('你好')).toBe(4)
    expect(displayWidth('控制台')).toBe(6)
  })

  it('counts an emoji flag as two cells', () => {
    expect(displayWidth('🇺🇸')).toBe(2)
  })

  it('counts a combining character as one cell', () => {
    expect(displayWidth('é')).toBe(1) // e + U+0301 combining acute
    expect(displayWidth('café')).toBe(4)
  })
})

describe('padEndDisplay', () => {
  it('pads short text with spaces to the target width', () => {
    expect(padEndDisplay('hi', 5)).toBe('hi   ')
    expect(padEndDisplay('', 3)).toBe('   ')
  })

  it('pads by cells, not code units, so CJK columns line up', () => {
    // Two cells wide, two missing: exactly two spaces.
    expect(padEndDisplay('你', 4)).toBe('你  ')
  })

  it('leaves text unchanged when its display width already meets or exceeds the target', () => {
    expect(padEndDisplay('hello', 5)).toBe('hello')
    expect(padEndDisplay('hello', 3)).toBe('hello')
    expect(padEndDisplay('你好', 4)).toBe('你好')
    expect(padEndDisplay('你好', 3)).toBe('你好')
  })
})
