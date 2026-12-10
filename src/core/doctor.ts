// Setup and environment health checks for ReevesAgents v1.
// Doctor does not clean runtime state or kill agents.

import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { CheckResult, Provider } from './types.js'
import { detectAvailable, inspectProviderCompatibility } from './providers.js'
import { detectToolStatuses } from './tool-registry.js'
import { listRuns, runsDir, stateRoot } from './runs.js'
import { tmuxVersion, tmuxAvailable } from './tmux.js'
import { WEB_EXTRA_MODULES } from '../surfaces/webui/extras.js'
import { providerDisplayName } from '../utils/display.js'
import { resolveLaunchCmd } from '../surfaces/mcp/installer.js'

export interface DoctorResult {
  checks: CheckResult[]
}

const MIN_NODE_VERSION = [22, 12, 0] as const

function parseNodeVersion(version: string): [number, number, number] {
  const clean = version.startsWith('v') ? version.slice(1) : version
  const [major = '0', minor = '0', patch = '0'] = clean.split('.')
  return [parseInt(major, 10) || 0, parseInt(minor, 10) || 0, parseInt(patch, 10) || 0]
}

function nodeMeetsMinimum(version: [number, number, number]): boolean {
  for (let i = 0; i < MIN_NODE_VERSION.length; i++) {
    if (version[i]! > MIN_NODE_VERSION[i]!) return true
    if (version[i]! < MIN_NODE_VERSION[i]!) return false
  }
  return true
}

export function nodeVersionCheck(rawVersion = process.version): CheckResult {
  const version = rawVersion.startsWith('v') ? rawVersion.slice(1) : rawVersion
  const parsed = parseNodeVersion(version)
  const ok = nodeMeetsMinimum(parsed)
  return {
    name: 'node',
    status: ok ? 'ok' : 'fail',
    detail: ok ? version : `${version} (need >=22.12.0)`,
  }
}

function readProcVersion(): string {
  try {
    return readFileSync('/proc/version', 'utf-8')
  } catch {
    return ''
  }
}

type EnvMap = Record<string, string | undefined>

function isWsl(env: EnvMap, procVersion: string): boolean {
  return Boolean(
    env.WSL_DISTRO_NAME ||
    env.WSL_INTEROP ||
    /microsoft|wsl/i.test(procVersion),
  )
}

export function platformSupportCheck(
  platform = process.platform,
  env: EnvMap = process.env,
  procVersion = platform === 'linux' ? readProcVersion() : '',
): CheckResult {
  if (platform === 'darwin') return { name: 'platform', status: 'ok', detail: 'macOS supported' }
  if (platform === 'linux') {
    return {
      name: 'platform',
      status: 'ok',
      detail: isWsl(env, procVersion) ? 'WSL supported' : 'Linux supported',
    }
  }
  if (platform === 'win32') {
    return {
      name: 'platform',
      status: 'ok',
      detail: 'Windows supported via the built-in winmux (ConPTY) multiplexer',
    }
  }
  return {
    name: 'platform',
    status: 'warn',
    detail: `${platform} is untested; supported targets are macOS, Linux, and WSL`,
  }
}

export function checkTmux(platform = process.platform): CheckResult {
  if (platform === 'win32') {
    const versionStr = tmuxVersion()
    if (!versionStr || !tmuxAvailable(platform)) {
      return {
        name: 'tmux',
        status: 'fail',
        detail: 'winmux not found; reinstall reevesagents so the optional @lydell/node-pty and @xterm/headless packages install',
      }
    }
    const match = versionStr.match(/tmux (\d+)\.(\d+)/)
    return {
      name: 'tmux',
      status: 'ok',
      detail: `winmux (tmux ${match ? `${match[1]}.${match[2]}` : '3.x'} compatible, ConPTY)`,
    }
  }
  const versionStr = tmuxVersion()
  if (!versionStr) return { name: 'tmux', status: 'fail', detail: 'not on PATH' }
  const match = versionStr.match(/tmux (\d+)\.(\d+)/)
  if (!match) return { name: 'tmux', status: 'warn', detail: `unexpected version format: ${versionStr}` }
  const major = parseInt(match[1] ?? '0', 10)
  const minor = parseInt(match[2] ?? '0', 10)
  if (major < 3) return { name: 'tmux', status: 'warn', detail: `tmux ${major}.${minor}; upgrade to 3.0+ recommended` }
  return { name: 'tmux', status: 'ok', detail: `tmux ${major}.${minor}` }
}

function checkProviders(): CheckResult {
  const available = detectAvailable()
  const statuses = Object.entries(available)
    .map(([name, isAvail]) => `${providerDisplayName(name as Provider)}: ${isAvail ? 'ok' : 'missing'}`)
    .join('; ')
  const noneAvail = Object.values(available).every(value => !value)
  return {
    name: 'providers',
    status: noneAvail ? 'fail' : 'ok',
    detail: statuses,
  }
}

function checkProviderCompatibility(): CheckResult {
  if (process.env.REEVES_DOCTOR_SKIP_PROVIDER_COMPAT === '1') {
    return { name: 'provider compat', status: 'warn', detail: 'skipped by REEVES_DOCTOR_SKIP_PROVIDER_COMPAT' }
  }

  const compatibility = inspectProviderCompatibility()
  const installed = Object.values(compatibility).filter(provider => provider.available)
  if (installed.length === 0) return { name: 'provider compat', status: 'warn', detail: 'no installed providers to inspect' }

  const problems = installed
    .filter(provider => !provider.ok)
    .map(provider => `${providerDisplayName(provider.provider)}: ${provider.detail}`)
  if (problems.length === 0) {
    return { name: 'provider compat', status: 'ok', detail: `${installed.map(provider => providerDisplayName(provider.provider)).join(', ')} compatible` }
  }
  return {
    name: 'provider compat',
    status: 'warn',
    detail: problems.slice(0, 3).join('; ') + (problems.length > 3 ? `; +${problems.length - 3} more` : ''),
  }
}

// Helper tool CLIs (search, runtimes, model hub, local models) an agent may run
// from its own shell. Informational only: a missing tool never fails the run,
// it just narrows what agents can reach.
function checkTools(): CheckResult {
  const statuses = detectToolStatuses()
  const detail = statuses
    .map(tool => tool.installed
      ? `${tool.display_name}: installed, ${tool.state_means}: ${tool.state}`
      : `${tool.display_name}: missing`)
    .join('; ')
  return { name: 'tools', status: 'ok', detail }
}

export function checkPathAccess(name: string, path: string, accessFn = accessSync): CheckResult {
  if (!existsSync(path)) return { name, status: 'warn', detail: `${path} (will be created on first use)` }
  try {
    accessFn(path, constants.R_OK | constants.W_OK | constants.X_OK)
    return { name, status: 'ok', detail: path }
  } catch {
    const missing = (
      [
        [constants.R_OK, 'readable'],
        [constants.W_OK, 'writable'],
        [constants.X_OK, 'searchable'],
      ] as const
    )
      .filter(([flag]) => {
        try {
          accessFn(path, flag)
          return false
        } catch {
          return true
        }
      })
      .map(([, label]) => label)
    const reason = missing.length > 0 ? missing.join('/') : 'readable/writable/searchable'
    return { name, status: 'fail', detail: `${path} (not ${reason})` }
  }
}

// The web UI is optional. Resolvability here is the quick glance; `reevesagents web`
// runs the truer load-check at launch. Missing extras is a warn,
// never a fail, so a TUI-only install keeps a clean bill of health.
function checkWebExtras(): CheckResult {
  const requireFrom = createRequire(import.meta.url)
  const missing = WEB_EXTRA_MODULES.filter(name => {
    try { requireFrom.resolve(name); return false } catch { return true }
  })
  if (missing.length === 0) {
    return { name: 'web extras', status: 'ok', detail: `${WEB_EXTRA_MODULES.join(' + ')} present (web UI available)` }
  }
  return { name: 'web extras', status: 'warn', detail: `${missing.join(', ')} not installed; TUI unaffected, web UI disabled` }
}

function checkRunsState(): CheckResult {
  try {
    const runs = listRuns()
    return { name: 'runs state', status: 'ok', detail: `${runs.length} run${runs.length === 1 ? '' : 's'}` }
  } catch (err) {
    return {
      name: 'runs state',
      status: 'fail',
      detail: `error reading runs: ${err instanceof Error ? err.message : 'unknown'}`,
    }
  }
}

// The command a host CLI runs to launch the agent-control MCP. Warn if it did
// not resolve to an absolute, executable launcher, since that is the usual
// cause of an "attached but never starts" MCP server on another machine.
function checkMcpServerCommand(): CheckResult {
  const cmd = resolveLaunchCmd()
  if (cmd.command === 'reevesagents') {
    return {
      name: 'mcp server',
      status: 'warn',
      detail: 'no absolute launcher resolved; attached host CLIs will fall back to their own PATH',
    }
  }
  try {
    accessSync(cmd.command, constants.X_OK)
    return { name: 'mcp server', status: 'ok', detail: `${cmd.command} ${cmd.args.join(' ')}` }
  } catch {
    return {
      name: 'mcp server',
      status: 'warn',
      detail: `${cmd.command} is not executable; re-run reevesagents attach after reinstalling`,
    }
  }
}

export function runDoctor(): DoctorResult {
  return {
    checks: [
      platformSupportCheck(),
      nodeVersionCheck(),
      checkTmux(),
      checkProviders(),
      checkProviderCompatibility(),
      checkTools(),
      checkPathAccess('state dir', stateRoot()),
      checkPathAccess('runs dir', runsDir()),
      checkPathAccess('presets dir', join(stateRoot(), 'presets')),
      checkRunsState(),
      checkWebExtras(),
      checkMcpServerCommand(),
    ],
  }
}
