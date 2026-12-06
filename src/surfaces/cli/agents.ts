// Agent I/O commands: peek, kill, send, key, interrupt, delete, agents.

import type { Command } from 'commander'
import {
  peekAgent, killAgent, sendText, sendKey, interrupt, waitForAgentIdle, WAIT_DEFAULT_TIMEOUT_SECONDS,
  type AllowedKey, ALLOWED_KEYS, type WaitState, type WaitResult,
} from '../../core/runtime.js'
import { listAgents, deleteAgent } from '../../core/runs.js'
import { providerDisplayName } from '../../utils/display.js'
import { resolveAgent, resolveRun, requireDestructiveConfirmation } from './helpers.js'
import { compactText } from '../../core/compact-text.js'

// Option values that name a count or a duration must be complete base-10 integers:
// `Number.parseInt` reads the leading digits of `5m` and silently drops the rest, so a
// script that writes `--timeout 5m` would otherwise get a wrong answer with a clean exit
// code. Anything that is not a whole number is a usage error and exits 1 before any work.
function parseIntegerOption(raw: string | undefined, optionName: string, minimum: number): number {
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

export function registerPeek(program: Command): void {
  program
    .command('peek <agent-id>')
    .description('show recent output from one agent')
    .option('-n, --lines <n>', 'number of lines', '20')
    .option('--json', 'output JSON with lines array')
    .option('--compact', 'drop border-only lines and collapse blank runs')
    .action((id, opts) => {
      const lines = parseIntegerOption(opts.lines, '--lines', 1)
      const agent = resolveAgent(id)
      let output = peekAgent(agent.id, lines)
      if (opts.compact) output = compactText(output)
      if (opts.json) {
        console.log(JSON.stringify({ agent_id: agent.id, lines: output ? output.split('\n') : [] }, null, 2))
        return
      }
      if (!output) {
        console.error(`no output for agent ${agent.id}`)
        process.exit(1)
      }
      console.log(output)
    })
}
