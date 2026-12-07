// Tmux agent-run runtime: one run owns one tmux session with independent CLI agents.
// Inputs: run/agent configs. Outputs: run and agent JSON records plus tmux side effects.
// Invariant: stored tmux targets use window/pane ids, never mutable indexes, and an id
// is only trusted as the pair (session name, id); see core/tmux.ts for the identity
// doctrine and the membership probes every consumer must use.

import { randomUUID } from 'node:crypto'
import stripAnsi from 'strip-ansi'
import type {
  AgentRecord,
  AgentRole,
  AuthMode,
  Effort,
  Permissions,
  Provider,
  RunRecord,
  PresetSlot,
} from './types.js'
import {
  archiveAndRemoveRun,
  endRunIfNoLiveAgents,
  findAgent,
  listAgents,
  nowIso,
  nowMs,
  readAgent,
  readRun,
  removeRun,
  updateAgent,
  updateRun,
  writeAgent,
  writeRun,
} from './runs.js'
import { emitNotification } from './notifications.js'
import { logDiagnostic } from './diagnostics.js'
import { loadConfig } from './config.js'
import { loadPreset } from './store.js'
import { buildCommand, detectAvailable, isProvider, normalizeAuthMode, normalizeEffort } from './providers.js'
import { PROVIDER_REGISTRY, type ProviderDef } from './provider-registry.js'
import { resolveWorkingDir, shellQuote } from './provider-launch.js'
import { paneInSession, realDriver, sessionInGroup, STALE_WINDOW_ERROR, VIEWER_SESSION_PATTERN, windowInSession, type RuntimeDriver } from './tmux.js'
import { reapPaneProcess } from './process.js'
import {
  BUSY_SCAN_LINES, CONFIRM_MIN_GAP_MS, composerText, countWorkLines, detectPaneReady, inspectPane, paneInCopyMode,
  providerHasBusyDetector, type PaneBusyState, type PaneInspection,
} from './activity.js'
import { redactSecrets } from './redact.js'
import { registryTag } from './state-path.js'
import { providerDisplayName } from '../utils/display.js'

export type { RuntimeDriver } from './tmux.js'
export type { PaneBusyState } from './activity.js'

export interface AgentLaunchConfig {
  nickname?: string
  provider: Provider
  model: string
  auth_mode?: AuthMode
  effort?: Effort
  task: string
  working_dir?: string
  permissions?: Permissions
  rc_enabled?: boolean
  // Extra launch flags appended after the args we build. Launch-only: not stored
  // on the agent record and not captured into presets. auth_mode and effort, by
  // contrast, are stored on the record and carried into presets.
  extra_args?: string[]
}

export interface StartRunRequest {
  name: string
  working_dir: string
  root: AgentLaunchConfig
  workers?: AgentLaunchConfig[]
  preset_name?: string | null
  ready_delay_ms?: number
}

export interface SpawnWorkerRequest extends AgentLaunchConfig {
  run_id: string
  ready_delay_ms?: number
}

export interface RuntimeOptions {
  driver?: RuntimeDriver
  available?: Record<Provider, boolean>
}

export interface TmuxIds {
  windowId: string
  paneId: string
  panePid?: number
}

export const ALLOWED_KEYS = [
  'enter',
  'escape',
  'backspace',
  'tab',
  'space',
  'up',
  'down',
  'left',
  'right',
  'ctrl-c',
] as const

export type AllowedKey = typeof ALLOWED_KEYS[number]

const POST_PASTE_ENTER_DELAY_MS = 1000
const STARTUP_READY_POLL_MS = 1000
const STARTUP_READY_TIMEOUT_MS = 20_000
// Gated startup (ProviderDef.startup). Detection looks only at the last STARTUP_DETECT_LINES non-empty
// lines, so dialog text left in scrollback cannot block readiness.
const STARTUP_DETECT_LINES = 20
// A dialog must be visible on this many consecutive polls before a key is sent (it may be a flash).
const STARTUP_PROMPT_STABLE_POLLS = 2
// A sent key that does not clear the dialog is retried after this long, at most this many times.
const STARTUP_KEY_RETRY_MS = 3000
const STARTUP_KEY_MAX_ATTEMPTS = 3
// A startup gate holds the task while a dialog is up. The user may answer it in the pane, so this is far longer.
const STARTUP_GATE_TIMEOUT_MS = 5 * 60_000
// After STARTUP_GATE_TIMEOUT_MS the gate keeps polling, but less often.
const STARTUP_GATE_SLOW_POLL_MS = 10_000
// Past this the gate stops and logs it. The task stays queued and is not pasted.
const STARTUP_GATE_HARD_CAP_MS = 60 * 60_000
const lastPasteAtByPane = new Map<string, number>()

function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4)
  const view = new Int32Array(buffer)
  Atomics.wait(view, 0, 0, ms)
}

// Web viewer sessions (reevesweb_*) are grouped with the run session, so killing
// the run session alone leaves them holding the run's windows and processes.
function killViewerSessions(driver: RuntimeDriver, runSession: string): void {
  let rows: string
  try {
    rows = driver.tmux(['list-sessions', '-F', '#{session_name}\t#{session_group}\t#{session_group_list}'])
  } catch {
    return
  }
  for (const row of rows.split('\n')) {
    const [name = '', group = '', groupList = ''] = row.trim().split('\t')
    if (!VIEWER_SESSION_PATTERN.test(name)) continue
    if (!sessionInGroup({ group, groupList: groupList.split(',').filter(Boolean) }, runSession)) continue
    try { driver.tmux(['kill-session', '-t', `=${name}`]) } catch { /* already gone */ }
  }
}

function waitAfterPaste(driver: RuntimeDriver): void {
  if (driver === realDriver) sleepSync(POST_PASTE_ENTER_DELAY_MS)
  else driver.delay(() => {}, POST_PASTE_ENTER_DELAY_MS)
}

function normalizePaneOutput(output: string): string {
  return stripAnsi(output).replace(/\s+/g, ' ').trim().toLowerCase()
}

type StartupGate = NonNullable<ProviderDef['startup']>

// Gate patterns match visible text as-is (ANSI stripped, whitespace collapsed), so their case is significant.
function visiblePaneText(output: string): string {
  return stripAnsi(output).replace(/\s+/g, ' ').trim()
}

// The gate looks only at the bottom of the pane: the last STARTUP_DETECT_LINES non-empty lines.
// Older lines are scrollback and may show a dialog that is already gone.
function recentPaneOutput(output: string): string {
  return output
    .split('\n')
    .filter(line => stripAnsi(line).trim() !== '')
    .slice(-STARTUP_DETECT_LINES)
    .join('\n')
}

// A visible prompt blocks readiness even when the provider's ready marker is also on screen.
function startupPaneState(output: string, previousOutput: string, gate: StartupGate) {
  const text = visiblePaneText(output)
  const prompts = gate.prompts ?? []
  const index = prompts.findIndex(prompt => prompt.pattern.test(text))
  if (index >= 0) {
    const prompt = prompts[index]!
    return { prompt: { index, key: prompt.key, autoWhen: prompt.autoWhen }, ready: false }
  }
  const ready = gate.readyPattern ? gate.readyPattern.test(text) : paneLooksReady(output, previousOutput)
  return { prompt: undefined, ready }
}

function paneLooksReady(output: string, previousOutput: string): boolean {
  const current = normalizePaneOutput(output)
  if (!current) return false
  if (/\bready\b/.test(current)) return true
  if (current.includes('type a message') || current.includes('enter your prompt')) return true
  if (current.includes('what would you like') || current.includes('what do you want')) return true
  return !!previousOutput && current === normalizePaneOutput(previousOutput)
}

// The prompt leaves as one line. A multi-line bracketed paste arrives as a single block and the provider's first Enter *closes*
// the paste instead of submitting it: on 2026-11-03 a fix dispatch left its prompt in the hermes composer, the engine's one Enter
// was swallowed, and the run recorded `dispatch_refused pane_changed` (block 75). Briefs, review notes and criteria live in files
// — the prompt is a short pointer — so flattening costs nothing and removes the whole class.
export function flattenPrompt(text: string): string {
  return text.replace(/\r\n|\r|\n/g, ' ')
}

function pasteTextToPane(driver: RuntimeDriver, paneId: string, text: string): void {
  const bufferName = `reeves_${randomUUID().slice(0, 8)}`
  driver.tmux(['load-buffer', '-b', bufferName, '-'], flattenPrompt(text))
  try {
    // `-p` is bracketed paste: tmux wraps the text in the escape sequences a modern composer understands as one paste.
    // Without it every character arrives as a keystroke, the provider renders the whole prompt into its input box, and a
    // single Enter does not submit it — the prompt sat in the codex composer until a human pressed Enter (block 69).
    // tmux only emits the brackets for an application that enabled the mode, so a plain shell is unaffected.
    driver.tmux(['paste-buffer', '-p', '-b', bufferName, '-t', paneId])
  } finally {
    try { driver.tmux(['delete-buffer', '-b', bufferName]) } catch { /* buffer already gone */ }
  }
}

function sanitizeName(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 40)
  return cleaned || 'run'
}

function tmuxWindowName(provider: Provider, nickname: string): string {
  return sanitizeName(nickname || provider).slice(0, 64)
}

export function tmuxRunSessionName(runId: string, rawName: string): string {
  return `reeves-${sanitizeName(rawName).slice(0, 24)}-r${registryTag()}-${runId.slice(0, 8)}`.slice(0, 64)
}

function childProcessOutput(err: unknown): string {
  if (typeof err !== 'object' || err === null) return ''
  const maybe = err as { stderr?: unknown; stdout?: unknown }
  const stderr = Buffer.isBuffer(maybe.stderr) ? maybe.stderr.toString('utf8').trim() : ''
  if (stderr) return stderr
  const stdout = Buffer.isBuffer(maybe.stdout) ? maybe.stdout.toString('utf8').trim() : ''
  return stdout
}

export function parseTmuxIds(output: string): TmuxIds {
  const [windowId, paneId, panePidRaw] = output.trim().split(/\s+/)
  if (!windowId?.startsWith('@') || !paneId?.startsWith('%')) {
    throw new Error(`Could not parse tmux ids from: ${output}`)
  }
  const panePid = panePidRaw === undefined ? undefined : Number.parseInt(panePidRaw, 10)
  return { windowId, paneId, panePid: Number.isFinite(panePid) && panePid! > 0 ? panePid : undefined }
}

function readDisplayIds(driver: RuntimeDriver, target?: string): TmuxIds | null {
  try {
    const args = ['display-message', '-p']
    if (target) args.push('-t', target)
    args.push('#{window_id} #{pane_id}')
    return parseTmuxIds(driver.tmux(args))
  } catch {
    return null
  }
}

function requireProvider(provider: Provider, available: Record<Provider, boolean>): void {
  if (!isProvider(provider)) throw new Error(`Unsupported provider: ${String(provider)}`)
  if (!available[provider]) throw new Error(`${providerDisplayName(provider)} not found on PATH`)
}

function pickReevesAnchor(driver: RuntimeDriver): { sessionName: string; windowId: string; paneId: string } {
  if (process.env.TMUX) {
    try {
      const sessionName = driver.tmux(['display-message', '-p', '#S']).trim()
      const ids = readDisplayIds(driver)
      if (sessionName && ids) {
        return { sessionName, windowId: ids.windowId, paneId: ids.paneId }
      }
    } catch { /* fall through to fallback */ }
  }
  const fallbackName = 'reeves'
  try {
    driver.tmux(['new-session', '-d', '-s', fallbackName, '-n', 'reeves'])
  } catch { /* session may already exist */ }
  let ids = readDisplayIds(driver, `=${fallbackName}:reeves`)
  if (!ids) {
    try { driver.tmux(['new-window', '-d', '-t', `${fallbackName}:`, '-n', 'reeves']) } catch { /* anchor may already exist */ }
    ids = readDisplayIds(driver, `=${fallbackName}:reeves`)
  }
  return { sessionName: fallbackName, windowId: ids?.windowId ?? '', paneId: ids?.paneId ?? '' }
}

function createRunSessionWithReevesTab(
  driver: RuntimeDriver,
  tmuxSession: string,
  reevesAnchor: { sessionName: string; windowId: string },
  workingDir: string,
): void {
  driver.tmux(['new-session', '-d', '-s', tmuxSession, '-n', 'reeves', '-c', workingDir])
  const source = reevesAnchor.windowId || `${reevesAnchor.sessionName}:reeves`
  try {
    driver.tmux(['link-window', '-k', '-s', source, '-t', `${tmuxSession}:0`])
  } catch {
    // Keep the placeholder window if the TUI window cannot be linked.
  }
}

function terminalShellCommand(config: AgentLaunchConfig, permissions: Permissions): string {
  const cmd = buildCommand({
    provider: config.provider,
    permissions,
    model: config.model,
    auth_mode: normalizeAuthMode(config.auth_mode),
    effort: normalizeEffort(config.effort),
    rc_enabled: false,
    extra_args: config.extra_args,
  })
  const joined = cmd.map(shellQuote).join(' ')
  // cmd knows no `exec`; the shell prefix only makes sense on POSIX.
  return process.platform === 'win32' ? joined : `exec ${joined}`
}

function sendDelayedStartupInput(
  driver: RuntimeDriver,
  agent: AgentRecord,
  config: AgentLaunchConfig,
  readyDelayMs: number,
): void {
  const task = config.task.trim()

  function sendStartupTask(): void {
    pasteTextToPane(driver, agent.tmux_pane_id, task)
    lastPasteAtByPane.set(agent.tmux_pane_id, Date.now())
    waitAfterPaste(driver)
    driver.tmux(['send-keys', '-t', agent.tmux_pane_id, 'Enter'])
    const current = readAgent(agent.run_id, agent.id)
    if (!current.ended_at && current.task_status === 'queued') {
      updateAgent(agent.run_id, agent.id, { task_status: 'working' })
    }
  }

  const gate = PROVIDER_REGISTRY[config.provider].startup
  // Gated startup state. Keys are counted per prompt index; the dialog must be seen on consecutive polls.
  const keyAttempts = new Map<number, { count: number, lastKeyAtMs: number }>()
  let consecutivePromptPolls = 0
  let promptSeenAtMs: number | undefined
  let waitingLogged = false

  // Gated providers never send the task while a dialog is visible. A dialog is answered only when it has
  // been stable for STARTUP_PROMPT_STABLE_POLLS polls, the run auto-accepts, and fewer than
  // STARTUP_KEY_MAX_ATTEMPTS keys went out (retried every STARTUP_KEY_RETRY_MS). With no dialog visible,
  // the task goes out on the footer, or STARTUP_READY_TIMEOUT_MS after the dialog was last seen.
  // Returns true when the startup is finished (sent).
  function advanceGatedStartup(gate: StartupGate, recent: string, previousRecent: string, waitedMs: number): boolean {
    const state = startupPaneState(recent, previousRecent, gate)
    if (state.prompt) {
      const { index, key, autoWhen } = state.prompt
      consecutivePromptPolls++
      promptSeenAtMs = waitedMs
      const attempts = keyAttempts.get(index) ?? { count: 0, lastKeyAtMs: 0 }
      const retryDue = attempts.count === 0 || waitedMs - attempts.lastKeyAtMs >= STARTUP_KEY_RETRY_MS
      if (
        autoWhen === 'skip'
        && agent.permissions === 'skip'
        && consecutivePromptPolls >= STARTUP_PROMPT_STABLE_POLLS
        && attempts.count < STARTUP_KEY_MAX_ATTEMPTS
        && retryDue
      ) {
        driver.tmux(['send-keys', '-t', agent.tmux_pane_id, key])
        keyAttempts.set(index, { count: attempts.count + 1, lastKeyAtMs: waitedMs })
      }
      return false
    }
    consecutivePromptPolls = 0
    if (state.ready || waitedMs - (promptSeenAtMs ?? 0) >= STARTUP_READY_TIMEOUT_MS) {
      sendStartupTask()
      return true
    }
    return false
  }

  function waitForReadyThenSend(previousOutput = '', waitedMs = 0): void {
    try {
      if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) return
      const output = driver.tmux(['capture-pane', '-p', '-e', '-S', '-80', '-t', agent.tmux_pane_id])
      if (gate) {
        const recent = recentPaneOutput(output)
        if (advanceGatedStartup(gate, recent, previousOutput, waitedMs)) return
        if (waitedMs >= STARTUP_GATE_HARD_CAP_MS) {
          // Still queued, never pasted into a dialog. Logged so the stall is visible.
          logDiagnostic('startup-gate-gave-up', { agent_id: agent.id, provider: agent.provider })
          return
        }
        const slow = waitedMs >= STARTUP_GATE_TIMEOUT_MS
        if (slow && !waitingLogged) {
          waitingLogged = true
          logDiagnostic('startup-gate-waiting', { agent_id: agent.id, provider: agent.provider })
        }
        const intervalMs = slow ? STARTUP_GATE_SLOW_POLL_MS : STARTUP_READY_POLL_MS
        driver.delay(() => waitForReadyThenSend(recent, waitedMs + intervalMs), intervalMs)
        return
      }
      if (paneLooksReady(output, previousOutput) || waitedMs >= STARTUP_READY_TIMEOUT_MS) {
        sendStartupTask()
        return
      }
      driver.delay(() => waitForReadyThenSend(output, waitedMs + STARTUP_READY_POLL_MS), STARTUP_READY_POLL_MS)
    } catch {
      // window may have ended before startup completed
    }
  }

  if (!task) return
  driver.delay(() => waitForReadyThenSend(), readyDelayMs)
}

function newAgentRecord(
  id: string,
  runId: string,
  tmuxSession: string,
  role: AgentRole,
  config: AgentLaunchConfig,
  workingDir: string,
  ids: TmuxIds,
  permissions: Permissions,
): AgentRecord {
  return {
    id,
    run_id: runId,
    nickname: config.nickname || (role === 'root' ? providerDisplayName(config.provider) : `${providerDisplayName(config.provider)} agent`),
    provider: config.provider,
    model: config.model,
    role,
    working_dir: workingDir,
    task: config.task.trim(),
    task_status: 'queued',
    task_note: '',
    tmux_session: tmuxSession,
    tmux_window_id: ids.windowId,
    tmux_pane_id: ids.paneId,
    pane_pid: ids.panePid ?? null,
    rc_enabled: false,
    permissions,
    auth_mode: normalizeAuthMode(config.auth_mode),
    effort: normalizeEffort(config.effort),
    inbox: [],
    last_seen: nowMs(),
    started_at: nowIso(),
    ended_at: null,
  }
}

function createAgentWindow(
  runId: string,
  tmuxSession: string,
  role: AgentRole,
  config: AgentLaunchConfig,
  inheritedWorkingDir: string,
  readyDelayMs: number,
  driver: RuntimeDriver,
): AgentRecord {
  const cfg = loadConfig()
  const id = randomUUID()
  const workingDir = resolveWorkingDir(config.working_dir, inheritedWorkingDir)
  const permissions = config.permissions ?? cfg.global.default_permissions
  const shellCommand = terminalShellCommand(config, permissions)
  const nickname = config.nickname || providerDisplayName(config.provider)
  const output = driver.tmux([
    'new-window',
    '-d',
    '-P',
    '-F',
    '#{window_id} #{pane_id} #{pane_pid}',
    '-t',
    `${tmuxSession}:`,
    '-n',
    tmuxWindowName(config.provider, nickname),
    '-c',
    workingDir,
    shellCommand,
  ])
  const agent = newAgentRecord(id, runId, tmuxSession, role, config, workingDir, parseTmuxIds(output), permissions)
  writeAgent(agent)
  sendDelayedStartupInput(driver, agent, config, readyDelayMs)
  return agent
}

function validateAgents(configs: AgentLaunchConfig[], available: Record<Provider, boolean>): void {
  for (const config of configs) requireProvider(config.provider, available)
}

// The three fields every run-scoped event needs, derived in one place: the project is a directory name, never a
// path (§2.1 of the notification design).
function basenameOf(dir: string): string {
  const parts = dir.split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]!.slice(0, 64) : ''
}

function emitRunCreated(run: RunRecord): void {
  emitNotification({
    kind: 'run.created',
    title: `run ${run.name || run.id} started`,
    run_id: run.id,
    run_name: run.name,
    project: basenameOf(run.working_dir),
    source: 'product',
  })
}

export function startRun(request: StartRunRequest, options: RuntimeOptions = {}): { run: RunRecord, agents: AgentRecord[] } {
  const cfg = loadConfig()
  const driver = options.driver ?? realDriver
  const available = options.available ?? detectAvailable()
  const workers = request.workers ?? []
  validateAgents([request.root, ...workers], available)

  const runId = randomUUID()
  const readyDelayMs = request.ready_delay_ms ?? cfg.global.ready_delay_ms
  const workingDir = resolveWorkingDir(request.working_dir, process.cwd())

  const reevesAnchor = pickReevesAnchor(driver)
  const tmuxSession = tmuxRunSessionName(runId, request.name)
  let createdRunSession = false

  try {
    createRunSessionWithReevesTab(driver, tmuxSession, reevesAnchor, workingDir)
    createdRunSession = true

    const root = createAgentWindow(runId, tmuxSession, 'root', request.root, workingDir, readyDelayMs, driver)
    const run: RunRecord = {
      id: runId,
      name: request.name,
      status: 'running',
      tmux_session: tmuxSession,
      reeves_session: reevesAnchor.sessionName,
      reeves_window_id: reevesAnchor.windowId,
      reeves_pane_id: reevesAnchor.paneId,
      root_agent_id: root.id,
      working_dir: workingDir,
      preset_name: request.preset_name ?? null,
      started_at: nowIso(),
      ended_at: null,
    }
    writeRun(run)
    const workerAgents = workers.map(worker => {
      return createAgentWindow(runId, tmuxSession, 'worker', worker, workingDir, readyDelayMs, driver)
    })
    emitRunCreated(run)
    return { run, agents: [root, ...workerAgents] }
  } catch (err) {
    if (createdRunSession) {
      try { driver.tmux(['kill-session', '-t', tmuxSession]) } catch { /* session may not exist */ }
    }
    removeRun(runId)
    const detail = childProcessOutput(err) || (err instanceof Error ? err.message : 'tmux returned a non-zero exit code')
    throw new Error(`Failed to start run ${request.name}: ${detail}`, { cause: err })
  }
}

function slotToLaunchConfig(slot: PresetSlot): AgentLaunchConfig {
  return {
    nickname: slot.nickname_template,
    provider: slot.provider,
    model: slot.model,
    auth_mode: slot.auth_mode,
    effort: slot.effort,
    task: slot.initial_prompt,
    working_dir: slot.working_dir,
    permissions: slot.permissions,
    rc_enabled: slot.rc_enabled,
  }
}

// Start a run from a saved preset. The preset must already exist. opts.name
// overrides the run name (defaults to the preset name); opts.working_dir sets the
// run base dir, while each slot's own working_dir still wins when it is set.
export function startRunFromPreset(
  presetName: string,
  opts: { name?: string; working_dir?: string } = {},
  options: RuntimeOptions = {},
): { run: RunRecord; agents: AgentRecord[] } {
  const tree = loadPreset(presetName)
  if (!tree) throw new Error(`preset not found: ${presetName}`)
  return startRun({
    name: opts.name?.trim() || tree.name,
    working_dir: opts.working_dir || process.cwd(),
    root: slotToLaunchConfig(tree.root),
    workers: tree.workers.map(slotToLaunchConfig),
    preset_name: tree.name,
  }, options)
}

function createHeadlessHeadAgent(
  runId: string,
  tmuxSession: string,
  provider: Provider,
  workingDir: string,
): AgentRecord {
  const cfg = loadConfig()
  const agent: AgentRecord = {
    id: randomUUID(),
    run_id: runId,
    nickname: providerDisplayName(provider),
    provider,
    model: '',
    role: 'root',
    working_dir: workingDir,
    task: '',
    task_status: 'working',
    task_note: '',
    tmux_session: tmuxSession,
    tmux_window_id: '',
    tmux_pane_id: '',
    rc_enabled: false,
    permissions: cfg.global.default_permissions,
    auth_mode: 'default',
    effort: 'default',
    headless: true,
    inbox: [],
    last_seen: nowMs(),
    started_at: nowIso(),
    ended_at: null,
  }
  writeAgent(agent)
  return agent
}

// Start a run whose head is the host CLI itself (headless, no tmux window) and
// whose first worker gets a real window. Used when the MCP server was launched
// by a recognized host CLI so that host sits at the top of one shared run.
export function startRunWithHead(
  headProvider: Provider,
  firstWorker: AgentLaunchConfig,
  options: RuntimeOptions = {},
): { run: RunRecord, agents: AgentRecord[] } {
  const cfg = loadConfig()
  const driver = options.driver ?? realDriver
  const available = options.available ?? detectAvailable()
  validateAgents([firstWorker], available)

  const runId = randomUUID()
  const readyDelayMs = cfg.global.ready_delay_ms
  const workingDir = resolveWorkingDir(firstWorker.working_dir, process.cwd())

  const reevesAnchor = pickReevesAnchor(driver)
  const tmuxSession = tmuxRunSessionName(runId, providerDisplayName(headProvider))
  let createdRunSession = false

  try {
    createRunSessionWithReevesTab(driver, tmuxSession, reevesAnchor, workingDir)
    createdRunSession = true

    const head = createHeadlessHeadAgent(runId, tmuxSession, headProvider, workingDir)
    const run: RunRecord = {
      id: runId,
      name: providerDisplayName(headProvider),
      status: 'running',
      tmux_session: tmuxSession,
      reeves_session: reevesAnchor.sessionName,
      reeves_window_id: reevesAnchor.windowId,
      reeves_pane_id: reevesAnchor.paneId,
      root_agent_id: head.id,
      working_dir: workingDir,
      preset_name: null,
      started_at: nowIso(),
      ended_at: null,
    }
    writeRun(run)
    const worker = createAgentWindow(runId, tmuxSession, 'worker', firstWorker, workingDir, readyDelayMs, driver)
    emitRunCreated(run)
    return { run, agents: [head, worker] }
  } catch (err) {
    if (createdRunSession) {
      try { driver.tmux(['kill-session', '-t', tmuxSession]) } catch { /* session may not exist */ }
    }
    removeRun(runId)
    const detail = childProcessOutput(err) || (err instanceof Error ? err.message : 'tmux returned a non-zero exit code')
    throw new Error(`Failed to start run ${providerDisplayName(headProvider)}: ${detail}`, { cause: err })
  }
}

export function spawnWorker(request: SpawnWorkerRequest, options: RuntimeOptions = {}): AgentRecord {
  const cfg = loadConfig()
  const driver = options.driver ?? realDriver
  const available = options.available ?? detectAvailable()
  requireProvider(request.provider, available)
  const run = readRun(request.run_id)
  if (run.status === 'ended' || run.ended_at) throw new Error(`Run is ended: ${run.id}`)
  return createAgentWindow(
    run.id,
    run.tmux_session,
    'worker',
    request,
    run.working_dir,
    request.ready_delay_ms ?? cfg.global.ready_delay_ms,
    driver,
  )
}

export function openReeves(runId: string, options: RuntimeOptions = {}): void {
  const driver = options.driver ?? realDriver
  const run = readRun(runId)
  const reevesSession = run.reeves_session ?? run.tmux_session
  if (!run.reeves_window_id || !windowInSession(driver, reevesSession, run.reeves_window_id)) {
    throw new Error('Reeves TUI window is unavailable for this run')
  }
  const target = `${reevesSession}:${run.reeves_window_id}`
  try { driver.tmux(['switch-client', '-t', target]) } catch { /* no attached client */ }
  driver.tmux(['select-window', '-t', target])
}

export function openRunTabs(runId: string, options: RuntimeOptions = {}): void {
  const driver = options.driver ?? realDriver
  const run = readRun(runId)
  const target = `${run.tmux_session}:reeves`
  try { driver.tmux(['switch-client', '-t', target]) } catch { /* no attached client */ }
  driver.tmux(['select-window', '-t', target])
}

export function openAgent(agentId: string, options: RuntimeOptions = {}): void {
  const driver = options.driver ?? realDriver
  const agent = findAgent(agentId)
  if (agent.headless || !agent.tmux_window_id) throw new Error('This agent is headless - no tmux window exists')
  if (!windowInSession(driver, agent.tmux_session, agent.tmux_window_id)) throw new Error(STALE_WINDOW_ERROR)
  const target = `${agent.tmux_session}:${agent.tmux_window_id}`
  try { driver.tmux(['switch-client', '-t', target]) } catch { /* no attached client */ }
  driver.tmux(['select-window', '-t', target])
}

// Raw capture of an agent's pane. The parsers (busy detection, verdict scanning) need the
// text before redaction; anything that leaves the runtime for a human still goes through it.
function capturePaneRaw(driver: RuntimeDriver, agent: AgentRecord, lines: number): string {
  const target = agent.tmux_pane_id
  let output = driver.tmux(['capture-pane', '-p', '-e', '-S', String(-lines), '-t', target])
  if (!output.trim()) {
    // A provider that renders on the alternate screen prints nothing on the primary one.
    try { output = driver.tmux(['capture-pane', '-p', '-e', '-a', '-S', String(-lines), '-t', target]) } catch { /* no alternate screen */ }
  }
  return output
}

export function peekAgent(agentId: string, lines = 10, options: RuntimeOptions = {}): string {
  const driver = options.driver ?? realDriver
  // Coerce to a positive integer: a zero/negative/NaN count would otherwise read
  // from the wrong end of history (lines=-5 -> capture-pane -S 5).
  const n = Number.isFinite(lines) && lines > 0 ? Math.max(1, Math.floor(lines)) : 10
  try {
    const agent = findAgent(agentId)
    if (agent.headless || !agent.tmux_pane_id) return '(headless agent - no output)'
    if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) return ''
    // tmux -S -N includes the visible pane as well as N history lines.
    // Trim padded rows before taking the tail, without limiting parser captures.
    const output = redactSecrets(stripAnsi(capturePaneRaw(driver, agent, n)).trim())
    return output.split('\n').slice(-n).join('\n')
  } catch {
    return ''
  }
}

// The same capture without redaction, for parsers only (the verdict scan). Redaction replaces
// secret-shaped strings in place, so a parser fed `peekAgent` can silently misread a line; the
// flow engine therefore reads here and redacts whatever it stores. Never print this, never put it
// in a payload: everything that leaves the process goes through `peekAgent`/`redactSecrets`.
export function peekAgentRaw(agentId: string, lines = 10, options: RuntimeOptions = {}): string {
  const driver = options.driver ?? realDriver
  const n = Number.isFinite(lines) && lines > 0 ? Math.floor(lines) : 10
  try {
    const agent = findAgent(agentId)
    if (agent.headless || !agent.tmux_pane_id) return ''
    if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) return ''
    return stripAnsi(capturePaneRaw(driver, agent, n))
  } catch {
    return ''
  }
}

// Why a pane was last read the way it was, per pane. The flow journals it when a pane has been `unknown` for long enough
// to matter, so the operator reads `pane_state_unknown: footer_absent` instead of a bare `review_pane_unknown` (block 73).
const paneReasonByPane = new Map<string, string>()
// When each pane was last seen `busy`. A send refuses a pane that was busy inside the confirm window even if this frame
// looks free: a transition is not an idle pane (block 73).
const lastBusyAtByPane = new Map<string, number>()

// Tests seed a fresh pane per case; an observation left over from a previous case would refuse the next send as
// `recent_busy` for no reason. Nothing in the product calls this.
export function resetPaneObservations(): void {
  paneReasonByPane.clear()
  lastBusyAtByPane.clear()
}

export function paneDiagnosis(agentId: string): string | null {
  try {
    const agent = findAgent(agentId)
    return agent.tmux_pane_id ? paneReasonByPane.get(agent.tmux_pane_id) ?? null : null
  } catch {
    return null
  }
}

// One look at a pane, with the fallback confirmed: a frame that is only idle in the placeholder sense (no glyph, the
// placeholder where the composer belongs, the footer under it) is captured a second time, a second later, and only the
// agreement of the two frames is an answer. Everything else — busy, unknown, the glyph — is decided by that one frame.
interface PaneReading {
  inspection: PaneInspection
  // The frame the verdict was taken from: the fallback re-captures, and a caller that then reads the composer must read
  // the same frame the verdict describes.
  text: string
}

// Copy mode: the pane scrolls instead of typing and tmux eats the Enter, so the prompt sits in the box and never submits — which is
// how a live dispatch sat in a dev's composer from 18:27 to 19:38 while the observation reported `unknown` (block 76). It is a
// recoverable state, not an unreadable one: one `cancel` returns the pane to normal, and the same Enter then submits.
export const COPY_MODE_CANCEL_MS = 300

// Is the pane in tmux's own mode (copy mode today)? The badge the capture carries is a rendering, and `capture-pane` does not
// include tmux's overlays, so on a live pane the question is put to tmux itself — the same `pane_in_mode` an operator checks.
function paneInTmuxMode(agent: AgentRecord, driver: RuntimeDriver): boolean {
  try {
    const answer = String(driver.tmux(['display-message', '-p', '-t', agent.tmux_pane_id, '#{pane_in_mode}']))
    return answer.trim() === '1'
  } catch {
    return false
  }
}

function cancelCopyMode(agent: AgentRecord, driver: RuntimeDriver): boolean {
  try {
    driver.tmux(['send-keys', '-t', agent.tmux_pane_id, '-X', 'cancel'])
  } catch {
    return false
  }
  waitBlocking(driver, COPY_MODE_CANCEL_MS)
  return true
}

function inspectAgentPane(agent: AgentRecord, paneText: string, driver: RuntimeDriver): PaneReading {
  const settle = (inspection: PaneInspection, settledText: string): PaneReading => {
    if (agent.tmux_pane_id) {
      paneReasonByPane.set(agent.tmux_pane_id, inspection.reason)
      if (inspection.reason === 'agent_question') {
        paneReasonByPane.set(agent.tmux_pane_id, `agent_question: ${inspection.question ?? 'agent requested a choice'}`)
      }
      if (inspection.state === 'busy') lastBusyAtByPane.set(agent.tmux_pane_id, Date.now())
    }
    return { inspection, text: settledText }
  }
  const first = inspectPane(paneText, agent.provider, { now: Date.now() })
  // A pane in copy mode is left in it before anything is concluded about it — the badge is tmux's state, not the provider's, so it
  // is read before the busy hint: `unknown` stays only if the cancel did not take.
  if ((paneInCopyMode(paneText) || paneInTmuxMode(agent, driver)) && cancelCopyMode(agent, driver)) {
    const reread = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
    const after = inspectPane(reread, agent.provider, { now: Date.now() })
    return settle(after, reread)
  }
  if (first.reason !== 'placeholder_pending') return settle(first, paneText)
  // The confirmation: the same frame, a second later. A redraw between the two is exactly the transition that must not be
  // read as free.
  const waited = CONFIRM_MIN_GAP_MS + 100
  waitBlocking(driver, waited)
  const settledText = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
  // The wait above *is* the interval the confirmation is about. A test driver sleeps without moving the wall clock, so the
  // logical now is the first sample plus the wait; on a real driver the clock has moved at least that far.
  return settle(inspectPane(settledText, agent.provider, {
    previous: first.sample,
    now: Math.max(Date.now(), first.sample.at + waited),
  }), settledText)
}

// Is this agent still working? Fail-closed: a pane we cannot observe, an agent with no pane,
// and a provider without a verified busy marker all answer 'unknown', which every automated
// write must treat as busy (see core/activity.ts).
export function paneBusy(agentId: string, options: RuntimeOptions = {}): PaneBusyState {
  const driver = options.driver ?? realDriver
  try {
    const agent = findAgent(agentId)
    if (agent.headless || !agent.tmux_pane_id) return 'unknown'
    if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) {
      paneReasonByPane.set(agent.tmux_pane_id, 'stale_pane')
      return 'unknown'
    }
    return inspectAgentPane(agent, capturePaneRaw(driver, agent, BUSY_SCAN_LINES), driver).inspection.state
  } catch {
    return 'unknown'
  }
}

// How often `wait` looks at a pane. Half a second is fine enough that a short turn costs at most one extra look,
// and coarse enough that a ten-minute wait is 1,200 tmux calls rather than 6,000.
export const WAIT_POLL_MS = 500
// No --timeout means ten minutes: long enough for a real task, short enough that a host that forgot the flag is not
// stuck forever.
export const WAIT_DEFAULT_TIMEOUT_SECONDS = 600

export type WaitState = 'idle' | 'timeout' | 'no_detector' | 'gone'

export interface WaitResult {
  state: WaitState
  // Why the wait could not run, for the two states that never observed a pane going idle.
  reason?: string
  // The last n lines, read once: on idle that is the answer the caller waited for, on timeout the current tail.
  output: string
}

// Block until an agent's pane reads idle, then read it once. Polling `read` from a host costs a model turn per look
// and returns the same tail every time; this pays that cost once, in the CLI.
//
// The pane states that are not idle are kept apart on purpose: a busy pane is worth waiting for, a pane whose
// provider has no verified signal never will be, and a pane that left its session is not slow at all.
export function waitForAgentIdle(
  agentId: string,
  options: { timeoutSeconds?: number, lines?: number, intervalMs?: number, driver?: RuntimeDriver } = {},
): WaitResult {
  const driver = options.driver ?? realDriver
  const timeoutSeconds = Number.isFinite(options.timeoutSeconds) && (options.timeoutSeconds as number) >= 0
    ? Math.floor(options.timeoutSeconds as number)
    : WAIT_DEFAULT_TIMEOUT_SECONDS
  const lines = Number.isFinite(options.lines) && (options.lines as number) > 0 ? Math.floor(options.lines as number) : 20
  const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
    ? Math.floor(options.intervalMs as number)
    : WAIT_POLL_MS

  let agent
  try {
    agent = findAgent(agentId)
  } catch {
    return { state: 'gone', reason: `agent not found: ${agentId}`, output: '' }
  }
  if (agent.headless || !agent.tmux_pane_id) {
    return { state: 'no_detector', reason: 'agent is headless - it has no pane to watch', output: '' }
  }
  if (!providerHasBusyDetector(agent.provider)) {
    return {
      state: 'no_detector',
      reason: `${providerDisplayName(agent.provider)} has no verified busy signal, so idle cannot be observed`,
      output: '',
    }
  }

  const deadline = Date.now() + timeoutSeconds * 1000
  for (;;) {
    const state = paneBusy(agent.id, { driver })
    if (state === 'idle') return { state: 'idle', output: peekAgent(agent.id, lines, { driver }) }
    // paneBusy records the pane as stale when it is no longer in the session: that pane will never go idle.
    if (paneDiagnosis(agent.id) === 'stale_pane') {
      return { state: 'gone', reason: 'agent pane no longer exists (the run may have been stopped)', output: '' }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { state: 'timeout', output: peekAgent(agent.id, lines, { driver }) }
    const pause = Math.min(intervalMs, remaining)
    if (driver === realDriver) sleepSync(pause)
    else driver.delay(() => {}, pause)
  }
}

export interface RunWaitEntry {
  agent_id: string
  state: WaitState
  reason?: string
  // The last n lines, read once when the agent resolved: on idle the tail the caller waited for,
  // on timeout the tail it saw at the deadline.
  output: string
}

export interface RunWaitResult {
  entries: RunWaitEntry[]
  // The worst state across agents, in exit-code order: gone beats no_detector, which beats
  // timeout, which beats idle. A script that reads the exit code gets the most serious reason.
  state: WaitState
}

const WAIT_STATE_ORDER: Record<WaitState, number> = { idle: 0, timeout: 1, no_detector: 2, gone: 3 }

// Block until every live agent in a run is idle, under one shared deadline, then read each tail
// once. A script that starts a team with `spawn` calls this once instead of `wait` per agent and
// gets a single answer for the whole run; each agent still resolves the moment it goes idle.
export function waitForRunIdle(
  runId: string,
  options: { timeoutSeconds?: number, lines?: number, intervalMs?: number, driver?: RuntimeDriver } = {},
): RunWaitResult {
  const driver = options.driver ?? realDriver
  const timeoutSeconds = Number.isFinite(options.timeoutSeconds) && (options.timeoutSeconds as number) >= 0
    ? Math.floor(options.timeoutSeconds as number)
    : WAIT_DEFAULT_TIMEOUT_SECONDS
  const lines = Number.isFinite(options.lines) && (options.lines as number) > 0 ? Math.floor(options.lines as number) : 20
  const intervalMs = Number.isFinite(options.intervalMs) && (options.intervalMs as number) > 0
    ? Math.floor(options.intervalMs as number)
    : WAIT_POLL_MS

  const entries: RunWaitEntry[] = []
  const pending: AgentRecord[] = []
  for (const agent of listAgents(runId)) {
    if (agent.ended_at) {
      // A finished agent's pane is gone by design, not a failure: waiting
      // only covers agents that are still alive.
      continue
    }
    if (agent.headless || !agent.tmux_pane_id) {
      entries.push({ agent_id: agent.id, state: 'no_detector', reason: 'agent is headless - it has no pane to watch', output: '' })
      continue
    }
    if (!providerHasBusyDetector(agent.provider)) {
      entries.push({
        agent_id: agent.id,
        state: 'no_detector',
        reason: `${providerDisplayName(agent.provider)} has no verified busy signal, so idle cannot be observed`,
        output: '',
      })
      continue
    }
    pending.push(agent)
  }

  const deadline = Date.now() + timeoutSeconds * 1000
  while (pending.length > 0) {
    for (let i = pending.length - 1; i >= 0; i--) {
      const agent = pending[i]!
      const state = paneBusy(agent.id, { driver })
      if (state === 'idle') {
        entries.push({ agent_id: agent.id, state: 'idle', output: peekAgent(agent.id, lines, { driver }) })
        pending.splice(i, 1)
        continue
      }
      if (paneDiagnosis(agent.id) === 'stale_pane') {
        entries.push({ agent_id: agent.id, state: 'gone', reason: 'agent pane no longer exists (the run may have been stopped)', output: '' })
        pending.splice(i, 1)
        continue
      }
    }
    if (pending.length === 0) break
    const now = Date.now()
    if (now >= deadline) {
      for (const agent of pending) {
        entries.push({ agent_id: agent.id, state: 'timeout', output: peekAgent(agent.id, lines, { driver }) })
      }
      pending.length = 0
      break
    }
    const pause = Math.min(intervalMs, deadline - now)
    if (driver === realDriver) sleepSync(pause)
    else driver.delay(() => {}, pause)
  }

  const state = entries.reduce<WaitState>(
    (worst, entry) => (WAIT_STATE_ORDER[entry.state] > WAIT_STATE_ORDER[worst] ? entry.state : worst),
    'idle',
  )
  return { entries, state }
}

// A stall retry needs stronger evidence than a normal dispatch: inspecting must not cancel copy mode,
// and only an idle pane with either an empty composer or this flow's recorded prompt is safe to nudge.
export function paneReadyForNudge(
  agentId: string,
  expectedText?: string,
  pasted?: { at: number } | null,
  options: RuntimeOptions = {},
): boolean | 'recorded_paste' {
  const driver = options.driver ?? realDriver
  try {
    const agent = findAgent(agentId)
    if (agent.headless || !agent.tmux_pane_id || !paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) return false
    let text = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
    if (paneInCopyMode(text) || paneInTmuxMode(agent, driver)) return false
    const first = inspectPane(text, agent.provider, { now: Date.now() })
    let inspection = first
    if (first.reason === 'placeholder_pending') {
      const waited = CONFIRM_MIN_GAP_MS + 100
      waitBlocking(driver, waited)
      text = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
      if (paneInCopyMode(text) || paneInTmuxMode(agent, driver)) return false
      inspection = inspectPane(text, agent.provider, {
        previous: first.sample,
        now: Math.max(Date.now(), first.sample.at + waited),
      })
    }
    if (inspection.state !== 'idle') return false
    const composer = composerText(text, agent.provider)
    if (composer === '') return true
    if (!expectedText || !pasted) return false
    return composerHoldsOurs(composer ?? '', expectedText, {
      pastedAt: pasted.at,
      now: Date.now(),
      windowMs: DEFAULT_IDLE_SEND_TIMINGS.confirmMs,
    }) ? 'recorded_paste' : false
  } catch {
    return false
  }
}

export interface IdleSendTimings {
  // A provider prompt appears seconds after the paste, so the confirm window is generous.
  pasteSettleMs: number
  submitWaitMs: number
  // How long the pane may take to turn busy after the Enter, polled in `confirmPollMs` steps. The
  // default comes from `dispatch_confirm_seconds` (90 s): a cold provider can take most of a minute to
  // start its first turn, and the fixed six-second window used to call that a failed dispatch.
  confirmMs?: number
  confirmPollMs?: number
}

// How many Enters one send may press. A provider can swallow the first one after a paste (block 75), and a second is cheap while
// the pane stays idle and the box stays ours; a third is the cap, after which the caller escalates instead of pressing blind.
export const MAX_SUBMIT_ENTERS = 3

export const DEFAULT_IDLE_SEND_TIMINGS: IdleSendTimings = {
  pasteSettleMs: 9000,
  submitWaitMs: 6000,
  confirmMs: 90_000,
  confirmPollMs: 1_000,
}

export type SendRefusal =
  | 'busy' | 'unknown' | 'stale_pane' | 'headless' | 'pane_changed' | 'unconfirmed'
  // The paste is still sitting in the composer and the Enter never started a turn: nothing was submitted, and the next
  // attempt needs one keystroke, not a second paste (block 69).
  | 'unconfirmed_paste'
  // The composer is not initialised yet (no provider hint): nothing was pasted, retry later.
  | 'target_not_ready'
  // The composer already holds text that is not ours: pasting would stack onto it.
  | 'composer_dirty'
  // The pane looked free, but it was busy inside the confirm window: a frame mid-transition is not an idle pane (block 73).
  | 'recent_busy'
export type SendOutcome =
  // `enter_retries` is how many repeat Enters a confirmed submit took (0 for the usual case): the caller journals one
  // `submit_retry enter <n>` line per repeat so a swallowed Enter is visible in `flow logs` (block 75).
  | { sent: true; enter_retries?: number }
  // `pastedAt` rides along with `unconfirmed_paste`: it is the moment the pane was last read as holding our prompt, and
  // the caller persists it so the *next* process can recognise its own collapsed marker (block 69, review round 2).
  | { sent: false; reason: SendRefusal; pastedAt?: number; enter_retries?: number }

export interface IdleSendOptions extends RuntimeOptions {
  timings?: Partial<IdleSendTimings>
  maxEnters?: number
  refuseCopyMode?: boolean
  // What the caller knows about a paste it already made into this pane, from a record that outlives this process (the
  // flow's `dispatch_paste`). It makes a collapsed marker attributable on a retry tick, where the in-process map is empty
  // by construction (block 69, review round 2).
  pasted?: { at: number } | null
}

// Blocking wait that obeys the injected driver: the real driver sleeps for real, a test driver
// resolves immediately (same convention as waitAfterPaste).
function waitBlocking(driver: RuntimeDriver, ms: number): void {
  if (ms <= 0) return
  if (driver === realDriver) sleepSync(ms)
  else driver.delay(() => {}, ms)
}

// The only write path an automated caller (the flow engine) may use: paste, one Enter, then
// confirm that the pane went busy. It never writes into a pane it observed as busy or as
// unknown, and it never sends a second Enter — a queued Enter answers whatever prompt appears
// next, including an approval an operator was about to read. A dispatch it cannot confirm is
// reported as 'unconfirmed' so the caller can record it and wait for a human.
export function sendWhenIdle(agentId: string, text: string, options: IdleSendOptions = {}): SendOutcome {
  const driver = options.driver ?? realDriver
  const timings: IdleSendTimings = { ...DEFAULT_IDLE_SEND_TIMINGS, ...options.timings }
  let agent: AgentRecord
  try {
    agent = findAgent(agentId)
  } catch {
    return { sent: false, reason: 'stale_pane' }
  }
  if (agent.headless || !agent.tmux_pane_id) return { sent: false, reason: 'headless' }
  // A window that no longer belongs to the run is its own refusal: paneBusy would call it
  // 'unknown', and "the window is gone" is the more useful thing to report.
  if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) return { sent: false, reason: 'stale_pane' }

  // Copy mode eats Enter as a scroll, and the paste lands nowhere usable: cancel it first, then probe
  // again. A pane that is still in copy mode after the cancel is not ready, so nothing is typed.
  let paneText = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
  if (options.refuseCopyMode === true && (paneInCopyMode(paneText) || paneInTmuxMode(agent, driver))) {
    return { sent: false, reason: 'unknown' }
  }

  // A configurable window, not a fixed nap: a cold provider can spend most of a minute before its first
  // turn shows a busy marker, and the flow calls that a failed dispatch. It is also the window in which a collapsed
  // paste counts as ours, and the window in which a pane that was busy is still not free to type into.
  const confirmMs = Math.max(timings.confirmMs ?? timings.submitWaitMs, 0)
  const pollMs = Math.max(timings.confirmPollMs ?? 1000, 1)

  // The gate, with the placeholder fallback confirmed by a second capture when that is what the frame needs (block 73).
  const reading = inspectAgentPane(agent, paneText, driver)
  paneText = reading.text
  const gate = reading.inspection.state
  if (gate === 'busy') return { sent: false, reason: 'busy' }
  if (gate === 'unknown') return { sent: false, reason: 'unknown' }
  // It looked free a second ago and was busy before that: the frame is a transition, not an idle pane.
  const lastBusy = agent.tmux_pane_id ? lastBusyAtByPane.get(agent.tmux_pane_id) ?? 0 : 0
  if (confirmMs > 0 && lastBusy > 0 && Date.now() - lastBusy <= confirmMs) return { sent: false, reason: 'recent_busy' }

  // The input box exists — but is it *initialised*? A provider draws its composer hints only once it is
  // ready; a fresh pane with none of them is `target_not_ready`, and pasting into it loses the prompt
  // (incident of 2026-11-01). A provider with no verified hints keeps the older behaviour.
  // What is already sitting in the composer? Empty means "paste". Our own text means a previous paste landed and only the
  // submit is missing — one Enter, never a second paste. Anything else is somebody else's text: pasting again stacks onto
  // it (nine copies of one prompt in one pane), so refuse. This is read *before* the readiness hint, because a composer
  // holding our own text has no placeholder to hint with — the pane is ready, it is just waiting for the Enter.
  const composer = composerText(paneText, agent.provider)
  if (composer === null) return { sent: false, reason: 'unknown' }
  const inProcess = lastPasteAtByPane.get(agent.tmux_pane_id) ?? null
  const recorded = options.pasted?.at ?? null
  const ownership: ComposerOwnership = {
    // The newest stamp wins: this process's own paste, or the record the caller kept for it. The window below applies to
    // both — a record that is older than `confirmMs` is not evidence any more (block 69, review round 3).
    pastedAt: inProcess !== null && recorded !== null ? Math.max(inProcess, recorded) : (inProcess ?? recorded),
    windowMs: confirmMs,
  }
  const alreadyOurs = composer !== '' && composerHoldsOurs(composer, text, ownership)
  if (!alreadyOurs && detectPaneReady(paneText, agent.provider, { state: gate }) === 'not_ready') {
    return { sent: false, reason: 'target_not_ready' }
  }
  if (composer !== '' && !alreadyOurs) return { sent: false, reason: 'composer_dirty' }

  if (!alreadyOurs) {
    try {
      pasteTextToPane(driver, agent.tmux_pane_id, text)
    } catch {
      return { sent: false, reason: 'stale_pane' }
    }
  }
  // The pane holds our paste as of now — either we have just put it there, or the composer still reads as ours. Recording
  // it keeps the collapsed-paste marker attributable across a retry tick (block 69).
  lastPasteAtByPane.set(agent.tmux_pane_id, Date.now())
  // The window starts at the paste that just happened, not at the one before it: the marker the provider draws is the
  // paste this call made.
  ownership.pastedAt = lastPasteAtByPane.get(agent.tmux_pane_id) ?? null
  ownership.now = Date.now()
  // Best effort: the text is already pasted, so a bookkeeping failure must never abort the
  // submit and leave the prompt sitting in the input box with nothing recorded.
  if (!agent.ended_at && agent.task_status === 'queued') {
    try {
      updateAgent(agent.run_id, agent.id, { task_status: 'working' })
    } catch {
      // the record is repaired by the next send or status read
    }
  }

  waitBlocking(driver, timings.pasteSettleMs)
  // Re-check right before the Enter: during the settle window the agent can start working, or
  // the screen can change to a modal, and submitting then would answer whatever prompt just
  // appeared.
  //
  // But "the pane changed" is two different facts wearing one face, and only one of them may be submitted. A Codex
  // pane that redraws while our paste settles reads as busy — the redraw *is* our paste — and the composer still holds
  // exactly our text; one Enter is all that is missing, and refusing here is what left prompts sitting in the box
  // (D2). A pane that really moved on (the agent started working, a modal appeared) no longer holds our text, or is
  // no longer ready, and that is a refusal. So the decision is made on the composer, not on the busy probe.
  const beforeEnter = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
  if (inspectPane(beforeEnter, agent.provider).state !== 'idle') {
    // Only the composer decides: the busy probe is what the redraw trips, and it says nothing about whose text is in
    // the box. Our exact text in it means the paste landed and the Enter is the only step missing.
    const holdsOurs = composerHoldsOurs(composerText(beforeEnter, agent.provider) ?? '', text, ownership)
    if (!holdsOurs) return { sent: false, reason: 'pane_changed' }
  }
  // The Enter, and up to two more while the pane keeps proving that it is idle and still holds exactly our prompt (block 75: a
  // provider may swallow the first Enter after a paste — the prompt then sits in the box and nothing was submitted). Each repeat
  // is decided on a **fresh** look, never on the one that came before it: a pane that reads `busy` is a turn already running and
  // our keystroke would interrupt it, a pane that reads `unknown` is one we cannot see, and neither may receive a key.
  let retries = 0
  let after = ''
  // The count rides along only when there was a repeat, so an ordinary send is still exactly `{ sent: true }` for every caller.
  const sentOutcome = (): SendOutcome => (retries > 0 ? { sent: true, enter_retries: retries } : { sent: true })
  const retried = (reason: SendRefusal): SendOutcome => ({
    sent: false,
    reason,
    ...(retries > 0 ? { enter_retries: retries } : {}),
  })
  const pastedOutcome = (at: number): SendOutcome => ({ ...retried('unconfirmed_paste'), pastedAt: at } as SendOutcome)
  const maxEnters = Math.max(1, Math.min(MAX_SUBMIT_ENTERS, Math.floor(options.maxEnters ?? MAX_SUBMIT_ENTERS)))
  for (let enter = 1; enter <= maxEnters; enter += 1) {
    if (enter > 1) {
      // The repeat is decided where the ownership of the text is known: a fresh frame with no busy marker, and a box that still
      // holds our prompt. `idle` is deliberately *not* required — a pane whose composer holds our text and shows no turn is the
      // case this loop exists for, and demanding `idle` made it a dead end (block 76, replacing block 75's rule). Copy mode is
      // left first, because tmux eats Enter there.
      const reading = inspectAgentPane(agent, capturePaneRaw(driver, agent, BUSY_SCAN_LINES), driver)
      after = reading.text
      if (reading.inspection.state === 'busy') return retried('unconfirmed')
      // A pane that is still in copy mode after the cancel cannot be submitted at all: tmux eats the key, so pressing it would only
      // burn the retry budget.
      if (paneInCopyMode(after) || paneInTmuxMode(agent, driver)) return retried('unconfirmed')
      if (!composerHoldsOurs(composerText(after, agent.provider) ?? '', text, ownership)) {
        return retried('unconfirmed')
      }
    }
    try {
      driver.tmux(['send-keys', '-t', agent.tmux_pane_id, 'Enter'])
    } catch {
      return retried('stale_pane')
    }
    if (waitForBusy(agent, options, driver, enter === 1 ? confirmMs : Math.min(confirmMs, 5000), pollMs)) {
      return sentOutcome()
    }
    after = capturePaneRaw(driver, agent, BUSY_SCAN_LINES)
    const stillOurs = composerHoldsOurs(composerText(after, agent.provider) ?? '', text, ownership)
    // A confirmed submit does not have to announce itself as "busy". Two independent witnesses are enough: our text is out
    // of the composer, and the pane's ledger grew (a tool line, a shell line, a file edit). Providers that never print a
    // busy marker — or print it later than the window — used to look like a failed dispatch while the agent was already
    // working on it (block 23, D9).
    if (!stillOurs && countWorkLines(after) > countWorkLines(beforeEnter)) {
      return sentOutcome()
    }
    // A running turn cannot take a keystroke, and a box that no longer holds our text is not ours to submit. Anything else — a
    // pane the detector cannot classify, a draft, a modal — is judged by the composer, which is the fact that matters here.
    if (inspectPane(after, agent.provider).state === 'busy' || !stillOurs) {
      return retried('unconfirmed')
    }
    // Still idle, still ours: the Enter was swallowed. Count the repeat and try once more, up to the cap.
    if (enter < maxEnters) retries += 1
  }
  // Three Enters and no turn. When the box still holds our paste the honest answer is `unconfirmed_paste`: no round exists, and
  // the next attempt needs one Enter rather than a second paste (block 69). The paste stamp is refreshed because the composer was
  // just read as ours, so the next tick's marker is not mistaken for a stranger's text.
  if (composerHoldsOurs(composerText(after, agent.provider) ?? '', text, ownership)) {
    const confirmedAt = Date.now()
    lastPasteAtByPane.set(agent.tmux_pane_id, confirmedAt)
    return pastedOutcome(confirmedAt)
  }
  return retried('unconfirmed')
}

// The window is measured in *simulated* time — the sum of the waits this function asked for — not on the
// wall clock: an injected driver delays instantly, and a wall-clock deadline would spin for ninety real
// seconds in every test (and in any caller that injects a driver for a dry run).
function waitForBusy(
  agent: AgentRecord,
  options: RuntimeOptions,
  driver: RuntimeDriver,
  totalMs: number,
  pollMs: number,
): boolean {
  let waited = 0
  while (true) {
    if (paneBusy(agent.id, options) === 'busy') return true
    if (waited + pollMs > totalMs) return false
    waitBlocking(driver, pollMs)
    waited += pollMs
  }
}

// Composer comparison ignores whitespace altogether: the same prompt re-drawn by the provider — and re-wrapped by the pane's
// width, which inserts a space wherever it broke a word — must still read as ours, while a different text must not. A prompt is
// long enough to wrap, and a wrap is not a difference in what was typed (block 75: the pre-Enter check called a pasted prompt
// `pane_changed` for exactly this).
function normalizeComposer(value: string): string {
  return value.replace(/\s+/g, '')
}

// `[Pasted Content 1022 chars]` — codex folds a long paste into this marker instead of drawing the text.
const PASTED_MARKER = /^\[Pasted (?:Content|text) \d+ (?:chars|lines)\]/i

export interface ComposerOwnership {
  // When this process last pasted into the pane — or, for a new process, the stamp the caller persisted (the flow's own
  // `dispatch_paste`) — and how long such a paste counts as ours. A marker older than the window could be somebody
  // else's, so the window is what makes the marker evidence rather than a guess: it bounds the in-process stamp and the
  // recorded one alike (block 69, review round 3). The record only supplies a timestamp the dying process could not
  // carry; it does not widen the window.
  pastedAt?: number | null
  now?: number
  windowMs?: number
}

function withinPasteWindow(options: ComposerOwnership): boolean {
  if (typeof options.pastedAt !== 'number') return false
  if (!Number.isFinite(options.pastedAt)) return false
  const windowMs = options.windowMs ?? 0
  if (windowMs <= 0) return false
  const age = (options.now ?? Date.now()) - options.pastedAt
  return age >= 0 && age <= windowMs
}

// Does the composer hold the text we pasted? Exact equality is not enough, and the live codex pane showed why: a long
// paste is rendered on one line and cut with an ellipsis (`› Review commit d60048c…`), and a very long one is folded
// into `[Pasted Content 1020 chars]`. Both are our paste and nobody else's, so a visible prefix of what we typed (with
// a floor, so a bare `› ` cannot match) and the paste placeholder both count.
//
// The placeholder is a *collapsed* paste, so it no longer carries the text and cannot be compared: it counts only while
// a paste of ours into that pane is inside the freshness window (`windowMs`), whoever supplied the stamp — this process's
// map, or the record a caller persisted. A marker nobody can account for, or one older than the window, stays somebody
// else's text (block 69).
export function composerHoldsOurs(composer: string, text: string, ownership: ComposerOwnership = {}): boolean {
  // Two views of what the box shows: words with single spaces (what the marker regex speaks) and the same words with no spaces
  // at all (what a re-wrapped prompt still matches).
  const spaced = composer.replace(/\s+/g, ' ').trim()
  const seen = normalizeComposer(composer)
  const want = normalizeComposer(text)
  if (seen === '' || want === '') return false
  if (seen === want) return true
  if (PASTED_MARKER.test(spaced) && withinPasteWindow(ownership)) return true
  const visible = normalizeComposer(spaced.replace(/[\u2026.]+$/, ''))
  return visible.length >= 32 && want.startsWith(visible)
}

export function sendText(agentId: string, text: string, options: RuntimeOptions = {}): void {
  const driver = options.driver ?? realDriver
  const agent = findAgent(agentId)
  if (agent.headless || !agent.tmux_pane_id) throw new Error('This agent is headless - no tmux pane exists')
  if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) throw new Error(STALE_WINDOW_ERROR)
  pasteTextToPane(driver, agent.tmux_pane_id, text)
  lastPasteAtByPane.set(agent.tmux_pane_id, Date.now())
  if (!agent.ended_at && agent.task_status === 'queued') updateAgent(agent.run_id, agent.id, { task_status: 'working' })
}

function tmuxKey(key: AllowedKey): string {
  if (key === 'enter') return 'Enter'
  if (key === 'escape') return 'Escape'
  if (key === 'backspace') return 'BSpace'
  if (key === 'tab') return 'Tab'
  if (key === 'space') return 'Space'
  if (key === 'up') return 'Up'
  if (key === 'down') return 'Down'
  if (key === 'left') return 'Left'
  if (key === 'right') return 'Right'
  return 'C-c'
}

export function sendKey(agentId: string, key: AllowedKey, options: RuntimeOptions = {}): void {
  const driver = options.driver ?? realDriver
  const agent = findAgent(agentId)
  if (agent.headless || !agent.tmux_pane_id) throw new Error('This agent is headless - no tmux pane exists')
  if (!ALLOWED_KEYS.includes(key)) throw new Error(`Unsupported key: ${String(key)}`)
  if (!paneInSession(driver, agent.tmux_session, agent.tmux_pane_id)) throw new Error(STALE_WINDOW_ERROR)
  if (key === 'enter') {
    const lastPasteAt = lastPasteAtByPane.get(agent.tmux_pane_id) ?? 0
    const remaining = POST_PASTE_ENTER_DELAY_MS - (Date.now() - lastPasteAt)
    if (remaining > 0) {
      if (driver === realDriver) sleepSync(remaining)
      else driver.delay(() => {}, remaining)
    }
  }
  driver.tmux(['send-keys', '-t', agent.tmux_pane_id, tmuxKey(key)])
  if (!agent.ended_at && agent.task_status === 'queued') updateAgent(agent.run_id, agent.id, { task_status: 'working' })
}

export function interrupt(agentId: string, options: RuntimeOptions = {}): void {
  sendKey(agentId, 'ctrl-c', options)
}

export function killAgent(agentId: string, options: RuntimeOptions = {}): AgentRecord {
  const driver = options.driver ?? realDriver
  const agent = findAgent(agentId)
  const run = readRun(agent.run_id)
  // Only kill the window when the stored id still belongs to this run's session; a
  // stale id (server restart) would name an unrelated window. A failed check means
  // the window is already gone, so the record teardown below proceeds either way.
  // Process escalation is gated on the same check: without a fresh confirmation
  // the pane was really ours, a stale pane_pid could name a reused stranger pid.
  const hadWindow = windowInSession(driver, agent.tmux_session, agent.tmux_window_id)
  if (hadWindow) {
    try {
      driver.tmux(['kill-window', '-t', agent.tmux_window_id])
    } catch {
      // already gone
    }
    reapPaneProcess(agent.pane_pid)
  }
  lastPasteAtByPane.delete(agent.tmux_pane_id)
  const endedAt = nowIso()
  updateAgent(agent.run_id, agent.id, { ended_at: endedAt, task_status: 'done' })
  const updatedAgent = readAgent(agent.run_id, agent.id)
  const endedRun = endRunIfNoLiveAgents(agent.run_id, endedAt)
  if (endedRun.status === 'ended' || endedRun.ended_at !== null) {
    // Same guard as stopRun: never kill a session the run shares with the reeves TUI.
    const runOwnsSession = !!run.reeves_session && run.reeves_session !== run.tmux_session
    if (runOwnsSession) {
      killViewerSessions(driver, run.tmux_session)
      try {
        driver.tmux(['kill-session', '-t', `=${run.tmux_session}`])
      } catch {
        // session may already be gone
      }
    }
    archiveAndRemoveRun(run.id, 'ended')
  }
  return updatedAgent
}

export function stopRun(runId: string, options: RuntimeOptions = {}): RunRecord {
  const driver = options.driver ?? realDriver
  const run = readRun(runId)
  const endedAt = nowIso()
  // Only kill the run's tmux session when it differs from the reeves TUI session; a shared one would close the TUI.
  const runOwnsSession = !!run.reeves_session && run.reeves_session !== run.tmux_session
  // Escalation below is gated on a fresh kill succeeding; if the session/window
  // was already gone the recorded pane_pid may name a reused stranger process.
  let sessionKilled = false
  if (runOwnsSession) {
    killViewerSessions(driver, run.tmux_session)
    try {
      driver.tmux(['kill-session', '-t', `=${run.tmux_session}`])
      sessionKilled = true
    } catch {
      // session may already be gone
    }
  }
  for (const agent of listAgents(run.id)) {
    if (agent.ended_at) continue
    if (!runOwnsSession && windowInSession(driver, agent.tmux_session, agent.tmux_window_id)) {
      try {
        driver.tmux(['kill-window', '-t', agent.tmux_window_id])
      } catch {
        // window may already be gone
      }
      reapPaneProcess(agent.pane_pid)
    } else if (sessionKilled) {
      reapPaneProcess(agent.pane_pid)
    }
    lastPasteAtByPane.delete(agent.tmux_pane_id)
    updateAgent(run.id, agent.id, { ended_at: endedAt })
  }
  const endedRun: RunRecord = { ...run, status: 'ended', ended_at: endedAt }
  updateRun(run.id, { status: endedRun.status, ended_at: endedRun.ended_at })
  emitNotification({
    kind: 'run.stopped',
    title: `run ${run.name || run.id} stopped`,
    run_id: run.id,
    run_name: run.name,
    project: basenameOf(run.working_dir),
    source: 'product',
  })
  archiveAndRemoveRun(run.id, 'ended')
  return endedRun
}

// Switch the attached tmux client to a run (its reeves tab) or to a specific
// agent window, so an agent can surface any run for the user: its own run or
// another. Both tmux calls are best effort. With no attached client there is
// nothing to switch, which is not an error; select-window still sets the
// active window so it is ready when someone attaches.
export function openTmuxTarget(id: string, options: RuntimeOptions = {}): { session: string; window: string; label: string } {
  const driver = options.driver ?? realDriver
  let session: string
  let window: string
  let label: string
  try {
    const run = readRun(id)
    session = run.tmux_session
    window = 'reeves'
    label = run.name
  } catch {
    try {
      const agent = findAgent(id)
      session = agent.tmux_session
      window = agent.tmux_window_id
      label = agent.nickname
    } catch {
      throw new Error(`no run or agent found: ${id}`)
    }
    if (!windowInSession(driver, session, window)) throw new Error(STALE_WINDOW_ERROR)
  }
  const target = `${session}:${window}`
  try { driver.tmux(['switch-client', '-t', target]) } catch { /* no attached client to switch */ }
  try { driver.tmux(['select-window', '-t', target]) } catch { /* best effort */ }
  return { session, window, label }
}
