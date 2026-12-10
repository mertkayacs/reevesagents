// Shared CLI helpers: id resolution with prefix/name matching, and the
// destructive-action confirmation gate. Used across the command files.

import { listAgents, listRuns } from '../../core/runs.js'
import type { AgentRecord, RunRecord } from '../../core/types.js'

export class AmbiguousRunIdError extends Error {}

export function resolveRun(id: string): RunRecord {
  const runs = listRuns()
  const exact = runs.find(run => run.id === id || run.name === id)
  if (exact) return exact
  const matches = runs.filter(run => run.id.startsWith(id) || run.name.startsWith(id))
  if (matches.length === 1) return matches[0]!
  if (matches.length > 1) throw new AmbiguousRunIdError(`ambiguous run id: ${matches.map(run => run.id).join(', ')}`)
  throw new Error(`run not found: ${id}`)
}

export function resolveAgent(id: string): AgentRecord {
  const agents = listAgents()
  const exact = agents.find(agent => agent.id === id || agent.nickname === id)
  if (exact) return exact
  const matches = agents.filter(agent => agent.id.startsWith(id) || agent.nickname.startsWith(id))
  if (matches.length === 1) return matches[0]!
  if (matches.length > 1) throw new Error(`ambiguous agent id: ${matches.map(agent => agent.id).join(', ')}`)
  throw new Error(`agent not found: ${id}`)
}

function destructiveAllowed(opts: { yes?: boolean }): boolean {
  return opts.yes === true || process.env.ALLOW_DESTRUCTIVE === '1'
}

export function requireDestructiveConfirmation(opts: { yes?: boolean }, command: string): void {
  if (destructiveAllowed(opts)) return
  throw new Error(`refusing to ${command} without --yes or ALLOW_DESTRUCTIVE=1`)
}

// Option values that name a count or a duration must be complete base-10 integers:
// `Number.parseInt` reads leading digits (`5m`, `5x`) and silently drops the rest.
// Anything that is not a whole number >= minimum is a usage error and exits 1 before any work.
export function parseIntegerOption(raw: string | undefined, optionName: string, minimum: number): number {
  const value = raw ?? ''
  if (!/^[0-9]+$/.test(value)) {
    console.error(`${optionName} must be a whole number, got "${value}"`)
    process.exit(1)
  }
  const parsed = Number(value)
  if (parsed < minimum) {
    console.error(`${optionName} must be at least ${minimum}, got "${value}"`)
    process.exit(1)
  }
  return parsed
}
