import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MCP_TOOLS } from '../src/surfaces/mcp/server.js'

describe('docs/mcp.md', () => {
  const doc = readFileSync(join(process.cwd(), 'docs', 'mcp.md'), 'utf-8')

  it('mentions every advertised MCP tool', () => {
    const missing = MCP_TOOLS.map(t => t.name).filter(name => !doc.includes(`\`${name}\``))
    expect(missing).toEqual([])
  })

  it('documents the list_notifications before cursor', () => {
    const line = doc.split('\n').find(l => l.includes('`list_notifications`'))
    expect(line).toBeDefined()
    expect(line).toContain('`before`')
  })
})
