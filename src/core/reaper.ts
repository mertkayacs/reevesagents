// Zombie-agent reaper. Two things turn a live agent record into a zombie: its tmux
// window died while the record still says running (a dead-window zombie), or it has
// outlived the configured max_lifetime_ms (a runaway that never exits). This sweep
// finds both and reaps them with killAgent, so their run tears down the same way a
// manual kill would.
//
// It complements autoCleanupRuns, which archives whole runs that have gone stale or
// ended. The reaper works one level down: it reaps individual dead agents inside a
// run that is otherwise still alive, and it enforces the lifetime cap that
// autoCleanupRuns knows nothing about.

import { loadConfig } from './config.js'
import { logDiagnostic } from './diagnostics.js'
import { listAgents, listRuns, nowMs } from './runs.js'
import type { RunRecord } from './types.js'
import {
  tryAllWindowIds as tmuxTryAllWindowIds,
  tryListSessions as tmuxTryListSessions,
  killSession as tmuxKillSession,
  sessionAttached as tmuxSessionAttached,
  RUN_SESSION_PATTERN,
  sessionInGroup,
  sessionRegistryTag,
  tryTargetExists as tmuxTryTargetExists,
  tmuxAvailable,
  VIEWER_SESSION_PATTERN,
  type RuntimeDriver,
  type TmuxSessionInfo,
} from './tmux.js'
import { killAgent } from './runtime.js'
import { registryTag } from './state-path.js'

export type ReapReason = 'window-gone' | 'lifetime-exceeded'

export interface ReapedAgent {
  agent_id: string
  run_id: string
  nickname: string
  reason: ReapReason
  age_ms: number
}

export interface SweepOptions {
  driver?: RuntimeDriver
  targetExists?: (_windowId: string, _session: string) => boolean | null
  // Test seam: the server-wide window enumeration. `null` means "tmux could not answer";
  // the sweep then stands down instead of reading it as "every window is gone".
  windowIds?: () => Set<string> | null
  tmuxAvailable?: () => boolean
  now?: () => number
  maxLifetimeMs?: number
}

// Reap every zombie agent once. Returns the list it reaped (empty when there is
// nothing to do). Dead-window reaping runs whether or not a lifetime is set;
// lifetime reaping only runs when max_lifetime_ms > 0.
export function sweepAgents(options: SweepOptions = {}): { reaped: ReapedAgent[] } {
  // An injected targetExists (tests) implies tmux is present; otherwise probe once.
  // Without tmux we cannot tell a dead window from a live one, so reap nothing
  // rather than nuke every record, mirroring autoCleanupRuns' missing-tmux guard.
  const haveTmux = options.targetExists ? true : (options.tmuxAvailable ?? tmuxAvailable)()
  if (!haveTmux) return { reaped: [] }

  const targetExists = options.targetExists ?? tmuxTryTargetExists
  const now = options.now ?? nowMs
  const maxLifetimeMs = options.maxLifetimeMs ?? loadConfig().global.max_lifetime_ms

  const candidates = listAgents().filter(agent => !agent.ended_at && !agent.headless)

  // Batch path (no injected probe): one server-wide window enumeration instead
  // of a tmux spawn per agent per sweep. A miss is confirmed with a fresh probe
  // so a window born after the enumeration is never misjudged as gone.
  //
  // The enumeration is failure-aware on purpose: `null` means tmux could not answer, and
  // acting on "no windows at all" would kill every live agent on one bad command. That is
  // exactly how a whole fleet was archived while its sessions were still running. Stand
  // down, leave a line in the diagnostics journal, and let the next tick retry.
  // Providing both seams exercises the batch miss and its fresh confirmation in tests.
  const needsBatch = candidates.some(agent => agent.tmux_window_id)
    && (options.targetExists === undefined || options.windowIds !== undefined)
  const batchWindows = needsBatch ? (options.windowIds ?? tmuxTryAllWindowIds)() : null
  if (needsBatch && batchWindows === null) {
    logDiagnostic('sweep-agents-skipped', {
      reason: 'tmux-enumeration-failed',
      candidates: candidates.length,
    })
    return { reaped: [] }
  }
  const probe = batchWindows
    ? (id: string, session: string): boolean | null => batchWindows.has(`${session}\0${id}`) || targetExists(id, session)
    : targetExists

  const reaped: ReapedAgent[] = []
  for (const agent of candidates) {
    const ageMs = now() - new Date(agent.started_at).getTime()
    let reason: ReapReason | null = null
    if (agent.tmux_window_id) {
      const exists = probe(agent.tmux_window_id, agent.tmux_session)
      if (exists === null) {
        logDiagnostic('sweep-agent-skipped', {
          reason: 'tmux-target-probe-failed',
          run_id: agent.run_id,
          agent_id: agent.id,
          session: agent.tmux_session,
          target: agent.tmux_window_id,
        })
        continue
      }
      if (!exists) reason = 'window-gone'
    }
    if (!reason && maxLifetimeMs > 0 && ageMs > maxLifetimeMs) {
      reason = 'lifetime-exceeded'
    }
    if (!reason) continue
    try {
      killAgent(agent.id, options.driver ? { driver: options.driver } : {})
      reaped.push({
        agent_id: agent.id,
        run_id: agent.run_id,
        nickname: agent.nickname,
        reason,
        age_ms: Math.max(0, Math.round(ageMs)),
      })
    } catch {
      // The agent or its run was archived out from under us mid-sweep; nothing to reap.
    }
  }
  if (reaped.length > 0) {
    logDiagnostic('agents-reaped', {
      count: reaped.length,
      agents: reaped.map(item => `${item.nickname}:${item.reason}`),
    })
  }
  return { reaped }
}

// Orphan sessions are tmux sessions that no live record owns: run sessions left
// behind by a crash between new-session and the record write (or by an archive
// that predates kill-before-archive), and web viewer sessions whose run session
// is gone. Record-driven cleanup can never see these, so enumerate instead.
// Ownership is by session name tag: every run and viewer session name embeds the
// registryTag() of the state root that created it (see sessionRegistryTag). The
// sweep only ever considers sessions carrying THIS registry's tag. Safety rules:
// - Untagged names (created by an older build) and sessions tagged by another
//   registry are skipped before any other check. They are never killed here.
// - Attached sessions are spared, re-probed right before the kill (a human may
//   have attached since the enumeration).
// - Sessions younger than ORPHAN_MIN_AGE_SEC are spared: a startRun in another
//   process creates the session before its record exists, and the sweep must not
//   kill a run that is still starting.
// - Guard: listRuns() returning nothing while sessions carrying this registry's own
//   tag are alive (runs/ wiped, unmounted or unreadable) means the registry's view of
//   its fleet is wrong. The sweep then refuses to run at all rather than judging its
//   own fleet orphaned. With no own-tagged sessions there is nothing to protect and
//   no skip is reported. The cost: an orphan left by a crash while the registry owns
//   no runs is not reaped until a run exists (unchanged from before the tag).
export interface OrphanSweepOptions {
  // `null` means "tmux could not answer": the sweep then stands down rather than
  // treating an unknown server as an empty one.
  listSessions?: () => TmuxSessionInfo[] | null
  killSession?: (_session: string) => void
  sessionAttached?: (_session: string) => boolean
  tmuxAvailable?: () => boolean
  now?: () => number
  // Which runs this registry owns. Defaults to the on-disk registry; injected by
  // tests and by callers that already hold the list.
  runs?: () => RunRecord[]
  // Manual sweeps (CLI/MCP reap) set this: the grace exists to protect runs
  // mid-start from *background* sweeps; an explicit user sweep may ignore it.
  ignoreGrace?: boolean
}

export type OrphanSweepSkip = 'foreign-registry'

// Sessions younger than this are still being set up by their owning process.
const ORPHAN_MIN_AGE_SEC = 60

export function sweepOrphanSessions(
  options: OrphanSweepOptions = {},
): { killed: string[], skipped?: OrphanSweepSkip } {
  const haveTmux = options.listSessions ? true : (options.tmuxAvailable ?? tmuxAvailable)()
  if (!haveTmux) return { killed: [] }
  const sessions = (options.listSessions ?? tmuxTryListSessions)()
  // Same rule as sweepAgents: no answer is not "no sessions".
  if (sessions === null) {
    logDiagnostic('orphan-sweep-skipped', { reason: 'tmux-enumeration-failed' })
    return { killed: [] }
  }
  const killSession = options.killSession ?? tmuxKillSession
  const sessionAttached = options.sessionAttached ?? tmuxSessionAttached
  const nowSec = ((options.now ?? nowMs)()) / 1000
  const runs = (options.runs ?? listRuns)()
  const liveRunSessions = new Set(runs.map(run => run.tmux_session))
  const tag = registryTag()
  const ownTagged = (name: string): boolean => sessionRegistryTag(name) === tag
  // Fail closed before any kill decision is made: an empty registry facing its own
  // tagged sessions means the view of the fleet is wrong, so do nothing.
  if (runs.length === 0 && sessions.some(session => ownTagged(session.name))) {
    return { killed: [], skipped: 'foreign-registry' }
  }
  const killed: string[] = []
  for (const info of sessions) {
    if (!ownTagged(info.name)) continue
    if (info.attached) continue
    if (!options.ignoreGrace && info.createdSec > 0 && nowSec - info.createdSec < ORPHAN_MIN_AGE_SEC) continue
    let orphan = false
    if (RUN_SESSION_PATTERN.test(info.name)) {
      orphan = !liveRunSessions.has(info.name)
    } else if (VIEWER_SESSION_PATTERN.test(info.name)) {
      // A viewer is only legitimate while its group still holds a recorded run session.
      orphan = ![...liveRunSessions].some(s => sessionInGroup(info, s))
    }
    if (!orphan) continue
    if (sessionAttached(info.name)) continue
    try {
      killSession(info.name)
      killed.push(info.name)
    } catch {
      // session disappeared mid-sweep
    }
  }
  if (killed.length > 0) {
    logDiagnostic('orphan-sessions-killed', { sessions: killed })
  }
  return { killed }
}

// Orphan enumeration is one list-sessions call, so it can share the sweep cadence.
let lastOrphanSweepAt = 0

export function sweepOrphanSessionsThrottled(
  minIntervalMs = 15_000,
  options: OrphanSweepOptions = {},
): { killed: string[]; swept: boolean } {
  const now = nowMs()
  if (lastOrphanSweepAt !== 0 && now - lastOrphanSweepAt < minIntervalMs) return { killed: [], swept: false }
  lastOrphanSweepAt = now
  return { ...sweepOrphanSessions(options), swept: true }
}

// Throttle state for the periodic surfaces (TUI refresh, web SSE tick, MCP list).
// They tick every couple of seconds; without this each tick would spawn a tmux
// probe per windowed agent. Module-level is correct: these hosts are long-lived
// single processes.
let lastSweepAt = 0

// Sweep at most once per minIntervalMs. Returns swept:false (and no reaping) when a
// call lands inside the cooldown, so callers can wire it straight into a fast tick.
export function sweepAgentsThrottled(
  minIntervalMs = 15_000,
  options: SweepOptions = {},
): { reaped: ReapedAgent[]; swept: boolean } {
  const now = (options.now ?? nowMs)()
  if (lastSweepAt !== 0 && now - lastSweepAt < minIntervalMs) return { reaped: [], swept: false }
  lastSweepAt = now
  return { ...sweepAgents(options), swept: true }
}

// Test seam: forget the last sweep time so the next throttled call runs immediately.
export function resetSweepThrottle(): void {
  lastSweepAt = 0
  lastOrphanSweepAt = 0
}
