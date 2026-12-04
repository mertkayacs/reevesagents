// V1 run registry: one run folder, one run.json, and per-run agent JSON.
// Storage: REEVES_REGISTRY/runs for isolated tests, otherwise ~/.reeves/runs.
// Invariant: all user/model text fields are redacted before writing.

import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { emitNotification } from './notifications.js'
import { dirname, join } from 'node:path'
import type {
  AgentRecord,
  AttentionState,
  Message,
  Permissions,
  RunHistoryRecord,
  RunHistoryStatus,
  RunRecord,
  RunViewStatus,
  TaskStatus,
} from './types.js'
import { redactSecrets } from './redact.js'
import { isProvider, normalizeAuthMode, normalizeEffort } from './providers.js'
import { reapPaneProcess } from './process.js'
import { logDiagnostic } from './diagnostics.js'
import * as tmux from './tmux.js'
import { stateRoot } from './state-path.js'
import { deleteFlowFileForRun } from './flow-store.js'

// Re-exported because every caller and every test names `stateRoot` from the registry module; the
// implementation moved to `state-path.ts` to keep this module and the flow store acyclic.
export { stateRoot }

export function runsDir(): string {
  return join(stateRoot(), 'runs')
}

function historyDir(): string {
  return join(stateRoot(), 'history', 'runs')
}

export function runDir(runId: string): string {
  return join(runsDir(), runId)
}

function agentsDir(runId: string): string {
  return join(runDir(runId), 'agents')
}

export function runPath(runId: string): string {
  return join(runDir(runId), 'run.json')
}

export function agentPath(runId: string, agentId: string): string {
  return join(agentsDir(runId), `${agentId}.json`)
}

export function runHistoryPath(runId: string): string {
  return join(historyDir(), `${runId}.json`)
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function nowMs(): number {
  return Date.now()
}

// block synchronously via Atomics.wait; the lock retry loop below is not async
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// The lock's own timeout is the one failure a caller can treat as "someone else is working": it is
// matched by a predicate instead of by the message, because the message carries the absolute lock
// path and every surface here prints its errors home-shortened.
export const RUNS_LOCK_TIMEOUT = 'Timed out waiting for runs lock:'

export function isRunsLockTimeout(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith(RUNS_LOCK_TIMEOUT)
}

export function withRunsLock<T>(fn: () => T): T {
  mkdirSync(stateRoot(), { recursive: true })
  const lockPath = join(stateRoot(), '.runs.lock')
  const staleMs = 5000
  const deadline = Date.now() + staleMs

  while (true) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600)
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, created_at: nowIso() }))
      } finally {
        closeSync(fd)
      }
      break
    } catch {
      try {
        const age = Date.now() - statSync(lockPath).mtimeMs
        if (age > staleMs) unlinkSync(lockPath)
      } catch {
        // lock disappeared between attempts
      }

      if (Date.now() > deadline) throw new Error(`${RUNS_LOCK_TIMEOUT} ${lockPath}`)
      sleepSync(25)
    }
  }

  try {
    return fn()
  } finally {
    try { unlinkSync(lockPath) } catch { /* lock already gone */ }
  }
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmpPath = `${path}.tmp`
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8')
  chmodSync(tmpPath, 0o600)
  renameSync(tmpPath, path)
}

function normalizeTaskStatus(value: unknown): TaskStatus {
  if (value === 'queued' || value === 'working' || value === 'done' || value === 'failed' || value === 'blocked') return value
  return 'queued'
}

function normalizePermissions(value: unknown): Permissions {
  return value === 'skip' ? 'skip' : 'ask'
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function fallbackRunName(id: string): string {
  return id ? `Run ${id.slice(0, 8)}` : 'Untitled run'
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function normalizeInbox(value: unknown): Message[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map(item => ({
      id: asString(item.id, randomUUID()),
      from_id: asString(item.from_id),
      text: asString(item.text),
      sent_at: asString(item.sent_at, nowIso()),
      read: typeof item.read === 'boolean' ? item.read : false,
    }))
}

function normalizeRun(raw: Record<string, unknown>): RunRecord {
  const id = asString(raw.id)
  const run: RunRecord = {
    id,
    name: asString(raw.name).trim() || fallbackRunName(id),
    status: raw.status === 'ended' ? 'ended' : 'running',
    tmux_session: asString(raw.tmux_session),
    reeves_window_id: asString(raw.reeves_window_id),
    reeves_pane_id: asString(raw.reeves_pane_id),
    root_agent_id: asString(raw.root_agent_id),
    working_dir: asString(raw.working_dir),
    preset_name: asNullableString(raw.preset_name),
    started_at: asString(raw.started_at, nowIso()),
    ended_at: asNullableString(raw.ended_at),
  }
  const reevesSession = asString(raw.reeves_session)
  if (reevesSession) run.reeves_session = reevesSession
  return run
}

function normalizeRunHistory(raw: Record<string, unknown>): RunHistoryRecord {
  return {
    id: asString(raw.id),
    name: asString(raw.name).trim() || fallbackRunName(asString(raw.id)),
    status: raw.status === 'stale' ? 'stale' : 'ended',
    working_dir: asString(raw.working_dir),
    started_at: asString(raw.started_at, nowIso()),
    ended_at: asNullableString(raw.ended_at),
    archived_at: asString(raw.archived_at, nowIso()),
    agent_count: typeof raw.agent_count === 'number' && Number.isFinite(raw.agent_count)
      ? Math.max(0, Math.floor(raw.agent_count))
      : 0,
    root_provider: isProvider(raw.root_provider) ? raw.root_provider : null,
  }
}

function normalizeAttention(value: unknown): AttentionState | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const reason = raw.reason
  if (reason !== 'approval' && reason !== 'input' && reason !== 'question') return null
  return {
    reason,
    detail: asString(raw.detail),
    since: asString(raw.since, nowIso()),
  }
}

function normalizeAgent(raw: Record<string, unknown>): AgentRecord {
  const id = asString(raw.id)
  return {
    id,
    run_id: asString(raw.run_id),
    nickname: asString(raw.nickname, id),
    provider: isProvider(raw.provider) ? raw.provider : 'cc',
    model: asString(raw.model),
    role: raw.role === 'worker' ? 'worker' : 'root',
    working_dir: asString(raw.working_dir),
    task: asString(raw.task),
    task_status: normalizeTaskStatus(raw.task_status),
    task_note: asString(raw.task_note),
    tmux_session: asString(raw.tmux_session),
    tmux_window_id: asString(raw.tmux_window_id),
    tmux_pane_id: asString(raw.tmux_pane_id),
    pane_pid: typeof raw.pane_pid === 'number' && raw.pane_pid > 0 ? raw.pane_pid : null,
    rc_enabled: typeof raw.rc_enabled === 'boolean' ? raw.rc_enabled : false,
    permissions: normalizePermissions(raw.permissions),
    auth_mode: normalizeAuthMode(raw.auth_mode),
    effort: normalizeEffort(raw.effort),
    headless: raw.headless === true,
    inbox: normalizeInbox(raw.inbox),
    attention: normalizeAttention(raw.attention),
    last_seen: typeof raw.last_seen === 'number' ? raw.last_seen : 0,
    started_at: asString(raw.started_at, nowIso()),
    ended_at: asNullableString(raw.ended_at),
  }
}

function redactAgent(agent: AgentRecord): AgentRecord {
  return {
    ...agent,
    task: redactSecrets(agent.task),
    task_note: redactSecrets(agent.task_note),
    inbox: agent.inbox.map(message => ({ ...message, text: redactSecrets(message.text) })),
    // The attention detail is captured pane text: an approval prompt carries the command
    // line, so it can hold a key pasted into the agent's own prompt.
    attention: agent.attention
      ? { ...agent.attention, detail: redactSecrets(agent.attention.detail) }
      : agent.attention,
  }
}

function writeRunUnlocked(run: RunRecord): string {
  const path = runPath(run.id)
  atomicWriteJson(path, run)
  return path
}

function readRunUnlocked(runId: string): RunRecord {
  try {
    const raw = readFileSync(runPath(runId), 'utf-8')
    // A missing or corrupt run reads as "not found", not a raw fs/parse error that leaks the path.
    return normalizeRun(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    throw new Error(`Run not found: ${runId}`)
  }
}

function writeAgentUnlocked(agent: AgentRecord): string {
  const path = agentPath(agent.run_id, agent.id)
  atomicWriteJson(path, redactAgent(agent))
  return path
}

function writeRunHistoryUnlocked(record: RunHistoryRecord): string {
  const path = runHistoryPath(record.id)
  atomicWriteJson(path, record)
  return path
}

function readAgentUnlocked(runId: string, agentId: string): AgentRecord {
  try {
    return normalizeAgent(JSON.parse(readFileSync(agentPath(runId, agentId), 'utf-8')) as Record<string, unknown>)
  } catch {
    throw new Error(`Agent not found: ${agentId}`)
  }
}

export function writeRun(run: RunRecord): string {
  return withRunsLock(() => writeRunUnlocked(run))
}

export function readRun(runId: string): RunRecord {
  return readRunUnlocked(runId)
}

export function updateRun(runId: string, patch: Partial<RunRecord>): void {
  withRunsLock(() => {
    writeRunUnlocked({ ...readRunUnlocked(runId), ...patch })
  })
}

function isRunEnded(run: RunRecord): boolean {
  return run.status === 'ended' || run.ended_at !== null
}

function listRunsUnlocked(includeEnded = false): RunRecord[] {
  let entries: string[]
  try {
    entries = readdirSync(runsDir())
  } catch {
    return []
  }

  const runs: RunRecord[] = []
  for (const entry of entries) {
    if (!existsSync(runPath(entry))) continue
    try {
      const run = readRunUnlocked(entry)
      if (!includeEnded && isRunEnded(run)) continue
      runs.push(run)
    } catch {
      // skip malformed run folders
    }
  }
  return runs.sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime())
}

function listRunHistoryUnlocked(): RunHistoryRecord[] {
  let entries: string[]
  try {
    entries = readdirSync(historyDir())
  } catch {
    return []
  }

  const history: RunHistoryRecord[] = []
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    try {
      history.push(normalizeRunHistory(JSON.parse(readFileSync(join(historyDir(), entry), 'utf-8')) as Record<string, unknown>))
    } catch {
      // skip malformed history records
    }
  }
  return history.sort((a, b) => new Date(b.archived_at).getTime() - new Date(a.archived_at).getTime())
}

export function listRuns(): RunRecord[] {
  return listRunsUnlocked()
}

// The current workspace: the most recently started run that is still active.
// The `add` command uses it so agents can join without naming a run. Returns
// null when nothing is running, since listRuns already drops ended runs.
export function latestActiveRun(): RunRecord | null {
  const active = listRuns()
  if (active.length === 0) return null
  return active.reduce((latest, run) => (run.started_at > latest.started_at ? run : latest))
}

export function listRunHistory(): RunHistoryRecord[] {
  return listRunHistoryUnlocked()
}

export function removeRun(runId: string): void {
  withRunsLock(() => {
    rmSync(runDir(runId), { recursive: true, force: true })
  })
}

export function deleteAgent(agentId: string): AgentRecord {
  return withRunsLock(() => {
    const runs = listRunsUnlocked()
    for (const run of runs) {
      try {
        const agent = readAgentUnlocked(run.id, agentId)
        if (!agent.ended_at) throw new Error('Stop agent before deleting it')
        rmSync(agentPath(run.id, agent.id), { force: true })
        return agent
      } catch (err) {
        if (err instanceof Error && err.message === 'Stop agent before deleting it') throw err
      }
    }
    throw new Error(`Agent not found: ${agentId}`)
  })
}

export function deleteRunHistory(runId: string): void {
  withRunsLock(() => {
    rmSync(runHistoryPath(runId), { force: true })
    // The flow is the one artefact that outlives a run's directory (§3.3): while the history record
    // existed, `flow status` still described the run; once the record is gone there is no reader
    // left, so the pipeline file goes with it. No other path deletes a flow automatically.
    deleteFlowFileForRun(runId)
  })
}

export function computeRunStatus(run: RunRecord, tmuxSessionExists = true): RunViewStatus {
  if (run.status === 'ended' || run.ended_at !== null) return 'ended'
  return tmuxSessionExists ? 'running' : 'stale'
}

export function writeAgent(agent: AgentRecord): string {
  return withRunsLock(() => writeAgentUnlocked(agent))
}

export function readAgent(runId: string, agentId: string): AgentRecord {
  return readAgentUnlocked(runId, agentId)
}

export function updateAgent(runId: string, agentId: string, patch: Partial<AgentRecord>): void {
  withRunsLock(() => {
    writeAgentUnlocked({ ...readAgentUnlocked(runId, agentId), ...patch })
  })
}

function listAgentsForRunIds(runIds: string[]): AgentRecord[] {
  const agents: AgentRecord[] = []

  for (const id of runIds) {
    let files: string[]
    try {
      files = readdirSync(agentsDir(id))
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        agents.push(readAgentUnlocked(id, file.slice(0, -5)))
      } catch {
        // skip malformed agent records
      }
    }
  }

  return agents.sort(compareAgents)
}

// Failure-aware sibling of `listAgents`: `null` means "this process could not read the registry",
// `[]` means "there are no agents". A decision that parks a flow must never read the first as the
// second, so decisions use this and display code keeps the lenient one — the same pair the tmux
// probes use (`tryAllWindowIds` next to `allWindowIds`).
export function tryListAgents(runId: string): AgentRecord[] | null {
  let files: string[]
  try {
    files = readdirSync(agentsDir(runId))
  } catch (err) {
    // A run without an agents directory really has no agents; anything else (EACCES on the run
    // directory, a path that is not a directory) is a probe failure, not an empty answer.
    return (err as { code?: string }).code === 'ENOENT' ? [] : null
  }
  const agents: AgentRecord[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const id = file.slice(0, -5)
    try {
      agents.push(readAgentUnlocked(runId, id))
    } catch {
      // A record that is there but does not parse is a probe failure; a file that vanished between
      // `readdirSync` and the read really is gone.
      if (existsSync(agentPath(runId, id))) return null
    }
  }
  return agents.sort(compareAgents)
}

function compareAgents(a: AgentRecord, b: AgentRecord): number {
  if (a.run_id !== b.run_id) return a.run_id.localeCompare(b.run_id)
  if (a.role !== b.role) return a.role === 'root' ? -1 : 1
  return new Date(a.started_at).getTime() - new Date(b.started_at).getTime()
}

function buildRunHistoryRecord(run: RunRecord, status: RunHistoryStatus): RunHistoryRecord {
  const agents = listAgentsForRunIds([run.id])
  const root = agents.find(agent => agent.role === 'root' && (!run.root_agent_id || agent.id === run.root_agent_id))
    ?? agents.find(agent => agent.role === 'root')
    ?? null
  return {
    id: run.id,
    name: run.name,
    status,
    working_dir: run.working_dir,
    started_at: run.started_at,
    ended_at: run.ended_at,
    archived_at: nowIso(),
    agent_count: agents.length,
    root_provider: root?.provider ?? null,
  }
}

// The archive is a run-level fact and the last one a run produces, so it is journalled here rather than in each
// of its three callers (kill, stop, cleanup).
function emitRunArchived(run: RunRecord, reason: string): void {
  const parts = run.working_dir.split(/[\\/]+/).filter(Boolean)
  emitNotification({
    kind: 'run.archived',
    title: `run ${run.name || run.id} archived`,
    detail: `reason: ${reason}`,
    run_id: run.id,
    run_name: run.name,
    project: parts.length > 0 ? parts[parts.length - 1]!.slice(0, 64) : '',
    source: 'product',
  })
}

export function archiveAndRemoveRun(runId: string, status: RunHistoryStatus): RunHistoryRecord {
  return withRunsLock(() => {
    const run = readRunUnlocked(runId)
    const record = buildRunHistoryRecord(run, status)
    writeRunHistoryUnlocked(record)
    rmSync(runDir(runId), { recursive: true, force: true })
    // Emitted while the run is still readable, and inside the lock, so the event carries the run's own name and
    // project instead of a guess made after the directory is gone. `emitNotification` takes a different lock, and
    // never throws.
    emitRunArchived(run, status)
    return record
  })
}

export function endRunIfNoLiveAgents(runId: string, endedAt = nowIso()): RunRecord {
  return withRunsLock(() => {
    const run = readRunUnlocked(runId)
    if (run.status === 'ended' || run.ended_at !== null) return run
    // Headless agents (a host CLI head with no tmux window) do not keep a run
    // alive on their own; once the last windowed worker ends, the head-run must
    // tear down so its tmux session and run record are not leaked.
    const liveAgents = listAgentsForRunIds([runId]).filter(agent => !agent.ended_at && !agent.headless)
    if (liveAgents.length > 0) return run
    const endedRun: RunRecord = { ...run, status: 'ended', ended_at: endedAt }
    writeRunUnlocked(endedRun)
    return endedRun
  })
}

export function listAgents(runId?: string): AgentRecord[] {
  return listAgentsForRunIds(runId ? [runId] : listRuns().map(run => run.id))
}

export function findAgent(agentId: string): AgentRecord {
  for (const run of listRuns()) {
    try {
      return readAgentUnlocked(run.id, agentId)
    } catch {
      // agent belongs to another run
    }
  }
  throw new Error(`Agent not found: ${agentId}`)
}

export function appendAgentInbox(runId: string, agentId: string, message: Message): void {
  withRunsLock(() => {
    const agent = readAgentUnlocked(runId, agentId)
    agent.inbox.push(message)
    writeAgentUnlocked(agent)
  })
}

export function readAgentInbox(runId: string, agentId: string): Message[] {
  return withRunsLock(() => {
    const agent = readAgentUnlocked(runId, agentId)
    const messages = agent.inbox
    agent.inbox = []
    writeAgentUnlocked(agent)
    return messages
  })
}

export interface AutoCleanupOptions {
  // A probe may answer `null` = "unknown" (tmux could not answer). Cleanup treats unknown
  // as alive: archiving a run on an unanswered probe is how a live fleet disappears.
  sessionExists?: (_session: string) => boolean | null
  targetExists?: (_target: string, _session: string) => boolean | null
  killSession?: (_session: string) => void
  killViewers?: (_runSession: string) => void
  // Test seams for the batch enumeration: `null` = tmux could not answer.
  windowIds?: () => Set<string> | null
  sessions?: () => { name: string }[] | null
  tmuxAvailable?: () => boolean
  cleanStale?: boolean
}

export function runHasLiveTmuxTarget(run: RunRecord, options: AutoCleanupOptions = {}): boolean {
  const targetExists = options.targetExists ?? tmux.tryTargetExists
  const sessionExists = options.sessionExists ?? tmux.trySessionExists
  const agents = listAgents(run.id).filter(agent => !agent.ended_at)
  const windowedAgents = agents.filter(agent => !agent.headless && agent.tmux_window_id)
  // `!== false` on purpose: only a confident "it is not there" counts as dead.
  if (windowedAgents.length > 0) return windowedAgents.some(agent => targetExists(agent.tmux_window_id, agent.tmux_session) !== false)
  return sessionExists(run.tmux_session) !== false
}

// Removes state directories for runs whose status is 'ended' or whose tmux
// run-owned tmux windows no longer exist. Called from the TUI on startup and on every
// Runs refresh tick. If tmux is not installed at all, only ended runs are
// cleaned (the stale check is skipped) so a missing-tmux environment never
// nukes the user's run records. Per-run failures are swallowed.
// A stale run's tmux session (pinned open by the linked reeves anchor window)
// and its grouped web viewers are killed before archiving, so record removal
// never leaves tmux state behind.
export function autoCleanupRuns(options: AutoCleanupOptions = {}): { removed: string[]; archived: string[] } {
  const sessionExists = options.sessionExists ?? tmux.trySessionExists
  const targetExists = options.targetExists ?? tmux.tryTargetExists
  const killSession = options.killSession ?? tmux.killSession
  const killViewers = options.killViewers ?? tmux.killGroupedViewers
  // If the caller injected tmux checks (test drivers), treat tmux as available and skip the real probe.
  const tmuxAvailable = options.sessionExists || options.targetExists
    ? () => true
    : options.tmuxAvailable ?? tmux.tmuxAvailable
  const haveTmux = options.cleanStale === false ? false : tmuxAvailable()
  const removed: string[] = []
  const archived: string[] = []
  const runs = listRunsUnlocked(true)

  // Batch path (no injected checks): one server-wide enumeration instead of a
  // tmux spawn per run per tick. A stale verdict is always confirmed with fresh
  // per-run probes, so a window born after the enumeration is never misjudged.
  const useBatch = haveTmux && !options.sessionExists && !options.targetExists && runs.length > 0
  const batchWindows = useBatch ? (options.windowIds ?? tmux.tryAllWindowIds)() : null
  const batchSessionList = useBatch ? (options.sessions ?? tmux.tryListSessions)() : null
  // A failed enumeration is not "nothing is running": stand down and leave a trace, or
  // the next tick, with a working tmux, would archive a fleet that was alive all along.
  if (useBatch && (batchWindows === null || batchSessionList === null)) {
    logDiagnostic('run-cleanup-skipped', {
      reason: 'tmux-enumeration-failed',
      runs: runs.length,
      windows: batchWindows === null ? 'unknown' : batchWindows.size,
      sessions: batchSessionList === null ? 'unknown' : batchSessionList.length,
    })
    return { removed: [], archived: [] }
  }
  const batchSessions = batchSessionList ? new Set(batchSessionList.map(info => info.name)) : null
  const batchTargetExists = batchWindows
    ? (target: string, session: string): boolean | null => batchWindows.has(`${session}\0${target}`) || tmux.tryTargetExists(target, session)
    : undefined
  const batchSessionExists = batchSessions
    ? (session: string): boolean => batchSessions.has(session)
    : undefined

  for (const run of runs) {
    const isEnded = isRunEnded(run)
    let isStale = false
    if (!isEnded && haveTmux) {
      const looksDead = batchTargetExists && batchSessionExists
        ? !runHasLiveTmuxTarget(run, { sessionExists: batchSessionExists, targetExists: batchTargetExists })
        : !runHasLiveTmuxTarget(run, { sessionExists, targetExists })
      // Confirm with fresh probes before killing and archiving a live-looking miss.
      isStale = looksDead && !runHasLiveTmuxTarget(run, batchTargetExists ? {} : { sessionExists, targetExists })
    }
    if (!isEnded && !isStale) continue
    try {
      if (isStale) {
        // Viewers stay identifiable by group name even after the run session is
        // gone, so kill them unconditionally; the session kill needs it to exist.
        killViewers(run.tmux_session)
        // Only a confident "yes, it is there" authorises a kill: an unanswered probe means
        // the record gets archived without touching tmux, never a live session torn down.
        if (sessionExists(run.tmux_session) === true) {
          killSession(run.tmux_session)
          // The session was confirmed present seconds ago, so its recorded pane
          // pids are safe to escalate on: SIGHUP-resistant CLIs must not outlive
          // the archive that is about to delete their records.
          for (const agent of listAgents(run.id)) {
            if (!agent.ended_at && agent.pane_pid) reapPaneProcess(agent.pane_pid)
          }
        }
      }
      const record = archiveAndRemoveRun(run.id, isStale ? 'stale' : 'ended')
      removed.push(run.id)
      archived.push(record.id)
      logDiagnostic('run-archived', {
        run: record.name,
        id: record.id,
        reason: isStale ? 'stale' : 'ended',
        agents: record.agent_count,
      })
    } catch {
      // try again next refresh
    }
  }
  return { removed, archived }
}
