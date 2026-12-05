/**
 * Compact a block of terminal text for a model: drop lines made only of box-drawing characters
 * (U+2500 to U+257F) and whitespace, and collapse runs of blank lines into one. Every other line is kept
 * as it is, in order. Used by the MCP `read` tool when `compact` is set.
 */
const BORDER_ONLY = /^[\s\u2500-\u257f]*$/

export function compactText(text: string): string {
  const out: string[] = []
  let blank = false
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      if (!blank) out.push('')
      blank = true
      continue
    }
    if (BORDER_ONLY.test(line)) continue
    blank = false
    out.push(line)
  }
  return out.join('\n')
}
