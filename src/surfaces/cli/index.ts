// CLI entry point. No args launches TUI; subcommands provide operator control.
// Inputs: process.argv. Outputs: TUI render or stdout text/JSON.
// Invariant: this package exposes the stable agent-run surface only.
// Commands live in per-domain files; registration order here is the --help order.

import { Command } from 'commander'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepareTuiColorEnv } from './color-env.js'
import { writeTuiOpenToken } from '../tui/open-token.js'
import { REEVESAGENTS_VERSION } from '../../version.js'
import { openTuiSession } from './tui-launcher.js'
import { shellQuote } from '../../core/provider-launch.js'
import { registerSpawn, registerAdd, registerRuns, registerReap, registerOpen, registerStop } from './run.js'
import { registerPeek, registerWait, registerKill, registerSend, registerKey, registerInterrupt, registerDelete, registerAgents } from './agents.js'
import { registerDeleteRun, registerHistory, registerDeleteHistory } from './history.js'
import { registerProviders } from './providers.js'
import { registerTools } from './tools.js'
import { registerApprovals, registerApprove, registerDeny } from './approvals.js'
import { registerSetup, registerSkills, registerDoctor } from './setup.js'
import { registerHosts, registerAttach, registerDetach, registerMcp } from './hosts.js'
import { registerConfig } from './config.js'
import { registerPresets, registerSavePreset, registerDeletePreset, registerStartPreset } from './presets.js'
import { registerFlow } from './flow.js'
import { registerWeb } from './web.js'
import { registerNotifications } from './notifications.js'

const program = new Command()

program
  .name('reevesagents')
  .description('local tmux-first workspace manager for AI CLI agents')
  .version(REEVESAGENTS_VERSION)
  .addHelpText('after', `
First steps:
  reevesagents doctor        check tmux, Node, and which provider CLIs are installed
  reevesagents providers     list provider ids and aliases you can spawn
  reevesagents spawn --help   agent spec syntax and a multi-agent example

Let one agent drive others: "reevesagents attach <cli>" gives that CLI the
agent-control tools (spawn, send, read, stop) over MCP. Full agent guide: AGENTS.md.`)

// Original registration order, preserved verbatim: it is the --help order.
registerSpawn(program)
registerAdd(program)
registerRuns(program)
registerReap(program)
registerOpen(program)
registerPeek(program)
registerWait(program)
registerStop(program)
registerKill(program)
registerSend(program)
registerKey(program)
registerInterrupt(program)
registerDelete(program)
registerDeleteRun(program)
registerHistory(program)
registerDeleteHistory(program)
registerProviders(program)
registerTools(program)
registerApprovals(program)
registerApprove(program)
registerDeny(program)
registerSetup(program)
registerHosts(program)
registerAttach(program)
registerDetach(program)
registerSkills(program)
registerDoctor(program)
registerAgents(program)
registerConfig(program)
registerPresets(program)
registerSavePreset(program)
registerDeletePreset(program)
registerStartPreset(program)
registerFlow(program)
registerNotifications(program)
registerWeb(program)
registerMcp(program)

async function renderTui(): Promise<void> {
  prepareTuiColorEnv()
  const [{ default: React }, { render }, { Router }] = await Promise.all([
    import('react'),
    import('ink'),
    import('../tui/router.js'),
  ])
  try {
    await render(React.createElement(Router), { alternateScreen: false }).waitUntilExit()
  } finally {
    const { closeTuiWebServer } = await import('../webui/tui-launch.js')
    await closeTuiWebServer()
  }
  process.exit(0)
}

// The first argument decides between "launch the TUI" and "parse a
// subcommand". Commander 15 creates its built-in `help` command lazily at
// parse time (`_getHelpCommand`), so it is missing from program.commands here;
// accept it explicitly, otherwise `reevesagents help` falls into the TUI
// branch and never prints the usage text.
export function isSubcommandInvocation(program: Command, firstArg: string | undefined): boolean {
  if (!firstArg) return false
  const knownSubcommands = new Set(program.commands.map(command => command.name()))
  knownSubcommands.add('help')
  return knownSubcommands.has(firstArg) || firstArg.startsWith('--')
}

function runCli(): void {
  process.on('uncaughtException', (err) => {
    process.stderr.write(`[FATAL] ${err.message}\n`)
    process.exit(1)
  })

  const firstArg = process.argv[2]

  if (!isSubcommandInvocation(program, firstArg)) {
    // tmux is required: window-based terminal navigation only works inside a tmux session.
    // If launched outside tmux on an interactive terminal, auto-wrap into a session
    // named "reeves" and re-exec ourselves there. Subsequent launches attach to the
    // same app-owned session and clear unrelated windows there. Set
    // REEVES_NO_TMUX_WRAPPER=1 to skip.
    if (!process.env.TMUX && process.stdout.isTTY && !process.env.REEVES_NO_TMUX_WRAPPER) {
      const wrapperCmd = [process.argv[0], process.argv[1]]
        .filter((arg): arg is string => typeof arg === 'string')
        .map(shellQuote)
        .join(' ')
      try {
        writeTuiOpenToken()
        openTuiSession(wrapperCmd)
        process.exit(0)
      } catch (err) {
        if (process.platform === 'win32') {
          process.stderr.write('reevesagents could not start winmux (the built-in Windows multiplexer). Reinstall reevesagents so the optional @lydell/node-pty and @xterm/headless packages install.\n')
        } else {
          process.stderr.write('reevesagents requires tmux. Install tmux (brew install tmux / apt install tmux) or set REEVES_NO_TMUX_WRAPPER=1 to run without it.\n')
        }
        process.stderr.write(`tmux launch error: ${err instanceof Error ? err.message : String(err)}\n`)
        process.exit(1)
      }
    }
    if (!process.stdout.isTTY) {
      process.stderr.write('reevesagents requires an interactive terminal. Run it in a terminal, or use a subcommand like "reevesagents doctor".\n')
      process.exit(1)
    }
    process.on('SIGTERM', () => process.exit(0))
    if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H')
    renderTui().catch(err => {
      process.stderr.write(`[FATAL] ${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    })
  } else {
    program.parse()
  }
}

// Only auto-run when invoked as the binary, not when imported (e.g. by tests).
function isEntrypoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    // argv[1] may be a bin symlink (npm/global/brew installs) while import.meta.url
    // is already the realpath, so resolve both sides before comparing.
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry)
  } catch {
    return false
  }
}

export { program }

if (isEntrypoint()) runCli()
