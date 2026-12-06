// Agent I/O commands: peek, kill, send, key, interrupt, delete, agents.

import type { Command } from 'commander'
import { compactText } from '../../core/compact-text.js'
import {
  peekAgent, killAgent, sendText, sendKey, interrupt, waitForAgentIdle, WAIT_DEFAULT_TIMEOUT_SECONDS,
  type AllowedKey, ALLOWED_KEYS, type WaitState, type WaitResult,
} from '../../core/runtime.js'
import { listAgents, deleteAgent } from '../../core/runs.js'
import { providerDisplayName } from '../../utils/display.js'
import { resolveAgent, resolveRun, requireDestructiveConfirmation } from './helpers.js'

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
    .option('--compact', 'drop border-only lines and collapse repeated blank lines')
    .action((id, opts) => {
      const lines = parseIntegerOption(opts.lines, '--lines', 1)
      const agent = resolveAgent(id)
      const text = peekAgent(agent.id, lines)
      const output = opts.compact ? compactText(text) : text
      if (opts.json) {
        console.log(JSON.stringify({ agent_id: agent.id, lines: output ? output.split('\n') : [] }, null, 2))
        return
      }
      // Checked before compacting: a pane of only borders compacts to '' but was read fine.
      if (!text) {
        console.error(`no output for agent ${agent.id}`)
        process.exit(1)
      }
      console.log(output)
    })
}

// The exit codes are the command's contract: a script asks "is it done" and gets an answer without parsing text.
export const WAIT_EXIT_CODE: Record<WaitState, number> = { idle: 0, timeout: 1, no_detector: 2, gone: 3 }

export function registerWait(program: Command): void {
  program
    .command('wait <agent-id>')
    .description('block until one agent is idle, then show its recent output')
    .option('-t, --timeout <seconds>', 'give up after this many seconds', String(WAIT_DEFAULT_TIMEOUT_SECONDS))
    .option('-n, --lines <n>', 'number of lines to show', '20')
    .option('--json', 'output JSON with agent_id, state and lines array')
    .action((id: string, opts: { timeout?: string, lines?: string, json?: boolean }) => {
      const timeoutSeconds = parseIntegerOption(opts.timeout, '--timeout', 0)
      const lines = parseIntegerOption(opts.lines, '--lines', 1)

      // An id that names no agent is the "gone" case, not a crash: the caller still gets the exit code and, under
      // --json, the same object it would get for a pane that disappeared mid-wait. An ambiguous id is a usage error.
      let agentId = id
      let missing: string | null = null
      try {
        agentId = resolveAgent(id).id
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (!message.startsWith('agent not found')) {
          console.error(message)
          process.exit(1)
        }
        missing = message
      }

      const result: WaitResult = missing
        ? { state: 'gone', reason: missing, output: '' }
        : waitForAgentIdle(agentId, { timeoutSeconds, lines })
      if (opts.json) {
        console.log(JSON.stringify({
          agent_id: agentId,
          state: result.state,
          lines: result.output ? result.output.split('\n') : [],
        }, null, 2))
      } else if (result.state === 'idle' && result.output) {
        console.log(result.output)
      }
      if (result.state === 'idle') return
      console.error(result.reason ?? `timed out after ${timeoutSeconds}s waiting for ${agentId} to go idle`)
      process.exit(WAIT_EXIT_CODE[result.state])
    })
}

export function registerKill(program: Command): void {
  program
    .command('kill <agent-id>')
    .description('stop one agent')
    .option('-y, --yes', 'confirm stop')
    .action((id, opts) => {
      requireDestructiveConfirmation(opts, 'stop agent')
      const agent = resolveAgent(id)
      const killed = killAgent(agent.id)
      console.log(`stopped ${killed.id.slice(0, 8)}  ${killed.nickname}`)
    })
}

export function registerSend(program: Command): void {
  program
    .command('send <agent-id> <text...>')
    .description('paste text into an agent')
    .action((id, textParts: string[]) => {
      try {
        const agent = resolveAgent(id)
        sendText(agent.id, textParts.join(' '))
        console.log(`sent to ${agent.id.slice(0, 8)}  ${agent.nickname}`)
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err))
        process.exit(1)
      }
    })
}

export function registerKey(program: Command): void {
  program
    .command('key <agent-id> <key>')
    .description(`send a single keypress to an agent (${ALLOWED_KEYS.join(', ')})`)
    .action((id, key: string) => {
      try {
        const agent = resolveAgent(id)
        if (!ALLOWED_KEYS.includes(key as AllowedKey)) {
          throw new Error(`unsupported key: ${key} (allowed: ${ALLOWED_KEYS.join(', ')})`)
        }
        sendKey(agent.id, key as AllowedKey)
        console.log(`sent ${key} to ${agent.id.slice(0, 8)}  ${agent.nickname}`)
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err))
        process.exit(1)
      }
    })
}

export function registerInterrupt(program: Command): void {
  program
    .command('interrupt <agent-id>')
    .description('send an interrupt (ctrl-c) to an agent')
    .action((id) => {
      try {
        const agent = resolveAgent(id)
        interrupt(agent.id)
        console.log(`interrupted ${agent.id.slice(0, 8)}  ${agent.nickname}`)
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err))
        process.exit(1)
      }
    })
}

export function registerDelete(program: Command): void {
  program
    .command('delete <agent-id>')
    .description('delete an ended agent')
    .option('-y, --yes', 'confirm delete')
    .action((id, opts) => {
      requireDestructiveConfirmation(opts, 'delete agent')
      const agent = resolveAgent(id)
      const deleted = deleteAgent(agent.id)
      console.log(`deleted ${deleted.id.slice(0, 8)}  ${deleted.nickname}`)
    })
}

export function registerAgents(program: Command): void {
  program
    .command('agents [run-id]')
    .description('list agents, optionally only those in one run')
    .option('--json', 'output JSON array')
    .action((runId: string | undefined, opts) => {
      try {
        const run = runId ? resolveRun(runId) : undefined
        const agents = listAgents(run?.id)
        if (opts.json) {
          console.log(JSON.stringify(agents, null, 2))
          return
        }
        if (agents.length === 0) {
          console.log('no agents')
          return
        }
        for (const agent of agents) {
          const note = agent.task_note.trim()
          const effort = agent.effort && agent.effort !== 'default' ? `  effort ${agent.effort}` : ''
          const authMode = agent.auth_mode === 'api-key' ? '  api-key' : ''
          console.log(`${agent.id.slice(0, 8)}  ${agent.run_id.slice(0, 8)}  ${agent.role.padEnd(6)}  ${agent.task_status.padEnd(7)}  ${providerDisplayName(agent.provider).padEnd(14)}  ${(agent.model || 'default').padEnd(16)}  ${agent.nickname}${effort}${authMode}${note ? `  ${note}` : ''}`)
        }
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err))
        process.exit(1)
      }
    })
}
