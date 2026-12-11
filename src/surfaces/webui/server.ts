// On-demand loopback HTTP server for the web UI.
// Input: optional port/open/webRoot preferences. Output: a server bound to 127.0.0.1
// that serves the client, streams state over SSE, and runs create/kill/stop actions.
// Invariant: foreground only (no daemon), loopback only, no user login. The SSE poller
// lives only while a browser is connected. Stopping the server never touches a terminal.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Server } from 'node:http'
import type { Socket } from 'node:net'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { isAllowedHostHeader, isAllowedOrigin, isStateChangingMethod } from './guards.js'
import { buildWebState, listWebProviders } from './state.js'
import { modelDiscovery } from '../../core/model-discovery.js'
import { planExists, planItemView, planProgress, readPlan } from '../../core/plan.js'
import { readWorkView } from '../../core/work-items.js'
import { flowStatusPayload, resolveFlowRunId } from '../../core/flow-view.js'
import { pauseFlow, resumeFlow } from '../../core/flow-control.js'
import { flowPath, readFlow } from '../../core/flow-store.js'
import { readTickStatus, systemdTimerState } from '../../core/tick-status.js'
import {
  NotificationError, appendNotification, markNotificationsRead, notificationSummary, readNotifications,
} from '../../core/notifications.js'
import { placeholderPage } from './client-shell.js'
import { attachTerminalBridge } from './bridge.js'
import { startRun, startRunFromPreset, spawnWorker, killAgent, stopRun } from '../../core/runtime.js'
import { normalizeProvider, coerceExtraArgs } from '../../core/providers.js'
import { providerDisplayName } from '../../utils/display.js'
import type { AuthMode, Effort, Permissions } from '../../core/types.js'
import { loadConfig, setConfigValues, CONFIG_FIELDS } from '../../core/config.js'
import { isLanguageCode, LANGUAGE_OPTIONS } from '../../i18n/languages.js'
import { localeCatalog, translatePhrase } from '../../i18n/catalog.js'
import { listPresets, savePresetFromRun, deletePreset } from '../../core/store.js'
import {
  archiveAndRemoveRun,
  autoCleanupRuns,
  deleteAgent,
  deleteRunHistory,
  findAgent,
  listRunHistory,
  readRun,
} from '../../core/runs.js'
import { sweepAgentsThrottled, sweepOrphanSessionsThrottled } from '../../core/reaper.js'
import { resolveRunApproval } from '../../core/approvals.js'
import { sweepAttentionThrottled } from '../../core/attention.js'
import { runDoctor } from '../../core/doctor.js'
import { REEVESAGENTS_VERSION } from '../../version.js'
import {
  hostStatus as mcpHostStatus,
  attach as attachMcpHost,
  detach as detachMcpHost,
  attachAll as attachAllMcpHosts,
  verifyServerLaunch,
} from '../mcp/installer.js'
import type { ToolSet } from '../mcp/server.js'

const HOST = '127.0.0.1'
const DEFAULT_PORT = 8080
const DEFAULT_RANGE = 10
const POLL_MS = 1500
// Pane scan for "this agent is waiting for a human". Slower than the UI tick: detection
// only needs to beat a human's patience, not a render frame.
const ATTENTION_SWEEP_MS = 2500
const MAX_BODY = 64 * 1024
const DEFAULT_WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'web')

// Fixed asset allowlist: route -> file under webRoot. Never joins a client-supplied
// path, so there is no traversal surface.
const STATIC_ROUTES: Record<string, { file: string; type: string }> = {
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/tick-line.js': { file: 'tick-line.js', type: 'text/javascript; charset=utf-8' },
  '/insights-core.js': { file: 'insights-core.js', type: 'text/javascript; charset=utf-8' },
  '/plan-controller.js': { file: 'plan-controller.js', type: 'text/javascript; charset=utf-8' },
  '/plan-error.js': { file: 'plan-error.js', type: 'text/javascript; charset=utf-8' },
  '/xterm.css': { file: 'xterm.css', type: 'text/css; charset=utf-8' },
  '/xterm.js': { file: 'xterm.js', type: 'text/javascript; charset=utf-8' },
  '/addon-fit.js': { file: 'addon-fit.js', type: 'text/javascript; charset=utf-8' },
  '/brand-duck.json': { file: 'brand-duck.json', type: 'application/json; charset=utf-8' },
  '/favicon.png': { file: 'favicon.png', type: 'image/png' },
}

export interface WebServerOptions {
  port?: number
  range?: number
  open?: boolean
  webRoot?: string
}

export interface WebServerHandle {
  url: string
  port: number
  close: () => Promise<void>
}

interface RequestContext {
  port: () => number
  webRoot: string
  cache: Map<string, Buffer>
  sse: SseHub
}

// The ingest route is a local surface, but "local" is not "trusted": a runaway supervisor loop must not fill the
// journal, so a simple per-peer window applies. 60 events per 10 s is far above any real fleet and far below
// "flood".
const INGEST_WINDOW_MS = 10_000
const INGEST_MAX_PER_WINDOW = 60
const ingestWindows = new Map<string, { start: number, count: number }>()

function ingestAllowed(peer: string | undefined): boolean {
  const key = peer ?? 'unknown'
  const now = Date.now()
  const window = ingestWindows.get(key)
  if (!window || now - window.start > INGEST_WINDOW_MS) {
    ingestWindows.set(key, { start: now, count: 1 })
    return true
  }
  if (window.count >= INGEST_MAX_PER_WINDOW) return false
  window.count += 1
  return true
}

// The summary plus the one setting the client needs to draw the pulse. `0` disables it, and the client draws nothing.
function withPulse<T extends object>(summary: T): T & { agent_pulse_ms: number } {
  return { ...summary, agent_pulse_ms: loadConfig().global.agent_pulse_ms }
}

// Map a refused pause/resume to the code a client branches on. Two different layers can refuse: the route's own pre-check, and the
// engine under the lock — which may find a state the pre-check did not see (`already paused`, `cannot resume into state …`, or the
// transition table's `cannot pause a flow in state done`). All of them must answer the same vocabulary; a sentence in a 400 is not an
// answer a button can act on (block 55, MAJOR).
export function flowControlRefusal(message: string): { code: 'not_found' | 'already_paused' | 'not_paused' | 'not_pausable' | null, state?: string } {
  if (/no flow for run|not found/i.test(message) && !/cannot /.test(message)) return { code: 'not_found' }
  if (/is already paused/i.test(message)) return { code: 'already_paused', state: 'paused' }
  const resumeInto = /cannot resume into state (\w+)/.exec(message)
  if (resumeInto) return { code: 'not_paused', state: 'paused' }
  const transition = /cannot (pause|resume) a flow in state (\w+)/.exec(message)
  if (transition) {
    const [, action, state] = transition
    return { code: action === 'pause' ? 'not_pausable' : 'not_paused', state: state! }
  }
  return { code: null }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function send(res: ServerResponse, status: number, body: string | Buffer, contentType: string): void {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, obj: unknown): void {
  send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8')
}

// One query-string parser for the two GET routes that take parameters. It decodes like a
// browser's form encoding (a `+` is a space) and reports a malformed escape instead of
// letting decodeURIComponent throw, which would reach the last-resort handler as a 500.
function parseQuery(raw: string | undefined): Map<string, string> | { error: string } {
  const query = new Map<string, string>()
  const decode = (part: string): string | undefined => {
    try {
      return decodeURIComponent(part.replace(/\+/g, ' '))
    } catch {
      return undefined
    }
  }
  for (const pair of (raw ?? '').split('&')) {
    if (!pair) continue
    const [rawKey, rawValue = ''] = pair.split('=')
    const key = decode(rawKey ?? '')
    const value = decode(rawValue)
    if (key === undefined || value === undefined) return { error: 'malformed query string' }
    query.set(key, value)
  }
  return query
}

function webLanguagePayload(): unknown {
  const current = loadConfig().global.language
  return {
    current,
    languages: LANGUAGE_OPTIONS,
    translations: localeCatalog(current),
  }
}

function serveAsset(res: ServerResponse, file: string, type: string, ctx: RequestContext): void {
  let buf = ctx.cache.get(file)
  if (!buf) {
    try {
      buf = readFileSync(join(ctx.webRoot, file))
    } catch {
      send(res, 404, 'asset missing; run the build', 'text/plain; charset=utf-8')
      return
    }
    ctx.cache.set(file, buf)
  }
  send(res, 200, buf, type)
}

// Serves the built page, falling back to an embedded placeholder when the client
// has not been built yet (also what unit tests hit, since they do not run the build).
function serveIndex(res: ServerResponse, ctx: RequestContext): void {
  let buf = ctx.cache.get('index.html')
  if (!buf) {
    try {
      buf = readFileSync(join(ctx.webRoot, 'index.html'))
      ctx.cache.set('index.html', buf)
    } catch {
      send(res, 200, placeholderPage(), 'text/html; charset=utf-8')
      return
    }
  }
  send(res, 200, buf, 'text/html; charset=utf-8')
}

interface SseHub {
  add: (_res: ServerResponse) => void
  close: () => void
}

// The driver's state as the panel shows it: the receipt the last real pass left, plus — when the machine has one — the
// systemd timer's own answer. Every field is a *fact with a timestamp*, never a countdown: a frame carries nothing that
// changes by itself, so `payload === last` can still say "nothing happened" (block 71). `active`/`next_at` are optional
// on purpose: macOS, a container, or a cron-driven machine has no timer, and none of them should see an error for it.
export interface WebTick {
  driver: string
  // When the last real pass ran (ISO).
  at: string
  // When the next one is due (epoch ms), fixed at the moment the timer was probed — the probe is cached, so the deadline
  // does not drift frame after frame. Absent when the machine has no timer or systemd has no next elapse to give.
  next_at?: number
  advanced: number
  held: number
  skipped: number
  active?: boolean
}

// A frame is built every 1.5 s and `systemctl --user show` is a D-Bus round trip: one probe per minute is enough to
// notice a timer that was installed, stopped or restarted, and it keeps the dashboard's own cost flat.
const SYSTEMD_PROBE_MS = 60_000
let timerProbe: { at: number, state: { active: boolean, next_at?: number } | null } | null = null

function timerStateCached(now: number): { active: boolean, next_at?: number } | null {
  if (timerProbe && now - timerProbe.at < SYSTEMD_PROBE_MS) return timerProbe.state
  const state = systemdTimerState({ now })
  timerProbe = { at: now, state }
  return state
}

// No countdowns here, and never again: "seconds ago" and "seconds left" change on their own, so every frame differed
// from the last one, `payload === last` never matched, and the whole sidebar was rebuilt every 1.5 s (block 71). The
// marks below are stable between receipts; the panel subtracts its own clock.
export function flowTickPayload(now: number = Date.now()): WebTick | null {
  // `null` is the honest answer for a machine whose flows are ticked by hand: no driver has ever recorded a pass, and
  // inventing one would be the same class of lie as the removed setting.
  const status = readTickStatus()
  if (!status) return null
  const payload: WebTick = {
    driver: status.driver,
    at: status.at,
    advanced: status.advanced,
    held: status.held,
    skipped: status.skipped,
  }
  const timer = timerStateCached(now)
  if (timer) {
    payload.active = timer.active
    if (timer.next_at !== undefined) payload.next_at = timer.next_at
  }
  return payload
}

// Pushes the run/terminal state to connected browsers. The poller starts when the
// first client connects and stops when the last disconnects: connection-scoped, not
// a daemon. fs.watch is avoided because recursive watch is unreliable across platforms.
function createSseHub(): SseHub {
  const clients = new Set<ServerResponse>()
  let timer: ReturnType<typeof setInterval> | null = null
  let last = ''

  // The state a frame carries, and its comparison key. The key is the payload without the clock: `now` is added when a
  // frame is actually written, because the panel needs the server's clock to correct its own and a clock inside the
  // compared payload would make every poll a "change" (block 71).
  const snapshot = (): { state: Record<string, unknown>, key: string } => {
    // Web-only users get the same zombie/orphan reaping and stale cleanup the TUI
    // tick performs; both sweeps are throttled internally, so this stays cheap.
    sweepAgentsThrottled()
    sweepOrphanSessionsThrottled()
    autoCleanupRuns()
    // No flow tick here, and none below in `start()`: the flow driver is exactly one external scheduler, and a
    // dashboard that advanced flows itself was a second driver — it died with the browser tab, it raced the timer's
    // dispatch, and every surface then described a setting instead of the driver (block 68). The frame reports the
    // driver's own receipt and nothing more.
    // The journal summary rides along with the state frame: a badge that needs a second request would be a badge
    // that lags the screen it belongs to.
    // `agent_pulse_ms` travels into the state build, not only into the journal summary: the plan badge pulses on the same
    // clock, and a call without it made every card fall back to fifteen minutes (block 27, MINOR).
    const state = {
      ...buildWebState({ agent_pulse_ms: loadConfig().global.agent_pulse_ms }),
      tick: flowTickPayload(),
      notifications: withPulse(notificationSummary()),
    }
    return { state, key: JSON.stringify(state) }
  }
  // The frame as it goes on the wire: the compared state plus the server clock at that moment. Every frame the client
  // receives therefore carries `now`, which is what keeps its locally computed countdown honest (block 71).
  const frame = (state: Record<string, unknown>): string => JSON.stringify({ ...state, now: Date.now() })
  const write = (res: ServerResponse, payload: string): void => {
    try { res.write(`data: ${payload}\n\n`) } catch { /* client gone; close handler will drop it */ }
  }
  const tick = (): void => {
    const { state, key } = snapshot()
    if (key === last) return
    last = key
    const payload = frame(state)
    for (const res of clients) write(res, payload)
  }
  const start = (): void => {
    if (timer) return
    last = snapshot().key
    timer = setInterval(tick, POLL_MS)
    timer.unref()
  }
  const stop = (): void => {
    if (timer) { clearInterval(timer); timer = null }
  }

  return {
    add(res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        'connection': 'keep-alive',
        'x-content-type-options': 'nosniff',
      })
      write(res, frame(snapshot().state))
      clients.add(res)
      start()
      res.on('close', () => {
        clients.delete(res)
        if (clients.size === 0) stop()
      })
    },
    close() {
      stop()
      for (const res of clients) { try { res.end() } catch { /* already closed */ } }
      clients.clear()
    },
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > MAX_BODY) throw new Error('request body too large')
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!parsed || typeof parsed !== 'object') throw new Error('expected a JSON object')
  return parsed as Record<string, unknown>
}

function sanitizeNickname(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 40)
}

function sanitizeRunName(raw: string): string {
  return raw.trim().replace(/[^\p{L}\p{N} _.-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim()
}

// The curated catalog is a suggestion list for the picker, not a whitelist. Accept
// any model the user typed so a brand-new provider model (not yet curated) still
// works here like it already does on the CLI and MCP paths; a blank value falls back
// to the provider default. The provider is validated in createTerminal, and the model
// is passed as an argv value to the CLI (never shelled), so there is no injection risk.
function normalizeModel(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function normalizePermissionsInput(raw: unknown): Permissions | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (raw === 'ask' || raw === 'skip') return raw
  throw new Error('unknown permission mode')
}

function parseAuthModeInput(raw: unknown): AuthMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (raw === 'default' || raw === 'api-key') return raw
  throw new Error('unknown auth mode')
}

function parseEffortInput(raw: unknown): Effort | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (raw === 'default' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'xhigh' || raw === 'max') return raw
  throw new Error('unknown effort')
}

// Creates a terminal: a worker in an existing run, or a fresh single-terminal run.
// Provider is validated against the known set (it maps to the launched binary);
// nickname is sanitized; the prompt is typed into the pane by the runtime, not shelled.
async function createTerminal(body: Record<string, unknown>): Promise<{ id: string; run_id: string }> {
  const provider = body.provider
  const normalizedProvider = normalizeProvider(provider)
  if (!normalizedProvider) throw new Error('unknown provider')
  const model = normalizeModel(body.model)
  const permissions = normalizePermissionsInput(body.permissions)
  const auth_mode = parseAuthModeInput(body.auth_mode)
  const effort = parseEffortInput(body.effort)
  const extra_args = coerceExtraArgs(body.extra_args)
  const nickname = sanitizeNickname(typeof body.nickname === 'string' ? body.nickname : '')
  const runName = sanitizeRunName(typeof body.run_name === 'string' ? body.run_name : '')
  const prompt = typeof body.prompt === 'string' ? body.prompt : ''
  const runId = typeof body.run_id === 'string' && body.run_id ? body.run_id : null

  if (runId) {
    readRun(runId)
    const agent = spawnWorker({ run_id: runId, provider: normalizedProvider, nickname: nickname || undefined, model, permissions, auth_mode, effort, extra_args, task: prompt })
    return { id: agent.id, run_id: agent.run_id }
  }

  const workingDir = typeof body.working_dir === 'string' && body.working_dir.trim()
    ? body.working_dir.trim()
    : process.cwd()
  const result = startRun({
    name: runName || nickname || providerDisplayName(normalizedProvider),
    working_dir: workingDir,
    root: { provider: normalizedProvider, nickname: nickname || undefined, model, permissions, auth_mode, effort, extra_args, task: prompt },
  })
  const root = result.agents[0]
  if (!root) throw new Error('run created no agent')
  return { id: root.id, run_id: result.run.id }
}

function requireConfirm(body: Record<string, unknown>): void {
  if (body.confirm !== true) throw new Error('confirmation required')
}

function updateLanguage(body: Record<string, unknown>): unknown {
  if (!isLanguageCode(body.language)) throw new Error('unknown language')
  // Route through setConfigValues like every other config write, so validation
  // and persistence can never drift from the CLI/MCP/TUI path.
  setConfigValues({ language: body.language })
  return webLanguagePayload()
}

// Agent control: list the MCP-capable host CLIs and attach/detach the
// reevesagents MCP per host by calling that CLI's own mcp add/remove. This only
// touches the host CLI's own config and is gated to loopback by the same origin
// guard as every other state-changing route.
function mcpHostsPayload(): unknown {
  return { hosts: mcpHostStatus() }
}

function parseMcpToolSet(value: unknown): ToolSet {
  if (value === undefined) return 'full'
  if (value === 'core' || value === 'full') return value
  throw new Error('tools must be "core" or "full"')
}

function attachMcpHostAction(body: Record<string, unknown>): unknown {
  const key = typeof body.key === 'string' ? body.key : ''
  if (!key) throw new Error('host key is required')
  const tools = parseMcpToolSet(body.tools)
  const force = body.force === true || body.tools !== undefined
  const result = attachMcpHost(key, force, tools)
  return { result, hosts: mcpHostStatus() }
}

function detachMcpHostAction(body: Record<string, unknown>): unknown {
  const key = typeof body.key === 'string' ? body.key : ''
  if (!key) throw new Error('host key is required')
  const result = detachMcpHost(key)
  return { result, hosts: mcpHostStatus() }
}

// Mirror the CLI: after writing the config, actually launch the server once so the
// response tells the client whether an attached host can start it, not just that the
// entry was written. The verify field is additive; the client still reads results.
async function attachAllMcpHostsAction(body: Record<string, unknown> = {}): Promise<unknown> {
  const tools = parseMcpToolSet(body.tools)
  const force = body.force === true || body.tools !== undefined
  const results = attachAllMcpHosts(force, tools)
  const verify = await verifyServerLaunch()
  return { results, hosts: mcpHostStatus(), verify }
}

// Editable global settings. The config panel reads the field specs plus current
// values, then posts a patch; setConfigValues validates each field the same way
// the CLI, MCP, and TUI do. Language is handled by /api/language (it needs the
// live language payload), so it is excluded from this panel.
function configPayload(): unknown {
  const config = loadConfig().global
  // Localize the field labels with the saved language so the panel reads in the user's language.
  return {
    config,
    fields: CONFIG_FIELDS.filter(field => field.kind !== 'language')
      .map(field => ({ ...field, label: translatePhrase(config.language, field.label) })),
  }
}

function updateConfigAction(body: Record<string, unknown>): unknown {
  const patch: Record<string, unknown> = {}
  // Language is intentionally excluded (handled by /api/language, which returns the
  // live translation payload); mirror the GET filter so the panel cannot set it here.
  for (const field of CONFIG_FIELDS.filter(field => field.kind !== 'language')) {
    if (body[field.key] !== undefined) patch[field.key] = body[field.key]
  }
  if (Object.keys(patch).length === 0) throw new Error('no config fields to set')
  setConfigValues(patch)
  return configPayload()
}

// Saved presets: reusable agent-team templates shared with the CLI, MCP, and TUI.
function presetsPayload(): unknown {
  return { presets: listPresets() }
}

function savePresetAction(body: Record<string, unknown>): unknown {
  const runId = typeof body.run_id === 'string' ? body.run_id : ''
  if (!runId) throw new Error('run_id is required')
  const name = typeof body.name === 'string' ? body.name : ''
  const description = typeof body.description === 'string' ? body.description : ''
  return { preset: savePresetFromRun(runId, name, description), presets: listPresets() }
}

function startPresetAction(name: string): unknown {
  if (!listPresets().some(preset => preset.name === name)) throw new Error('preset not found')
  const result = startRunFromPreset(name)
  return { run: result.run, agents: result.agents }
}

function deletePresetAction(name: string): void {
  if (!listPresets().some(preset => preset.name === name)) throw new Error('preset not found')
  deletePreset(name)
}

function killTerminal(id: string): void {
  killAgent(id)
}

function deleteTerminal(id: string): void {
  const agent = findAgent(id)
  if (!agent.ended_at) throw new Error('Stop agent before deleting it')
  deleteAgent(id)
}

function stopWebRun(id: string): void {
  stopRun(id)
}

function deleteWebRun(id: string): void {
  const run = readRun(id)
  if (run.status !== 'ended' && run.ended_at === null) throw new Error('Stop run before deleting it')
  archiveAndRemoveRun(id, 'ended')
}

function deleteHistoryRecord(id: string): void {
  const history = listRunHistory()
  if (!history.some(record => record.id === id)) throw new Error('history record not found')
  deleteRunHistory(id)
}

// Resolve a pending approval (approve or deny). The decision is the confirmation,
// so no separate confirm flag is required; the origin guard already blocks CSRF.
function resolveApprovalAction(id: string, body: Record<string, unknown>): unknown {
  const decision = body.decision === 'approved' ? 'approved' : body.decision === 'denied' ? 'denied' : null
  if (!decision) throw new Error('decision must be approved or denied')
  const note = typeof body.note === 'string' ? body.note : ''
  return resolveRunApproval(id, decision, note)
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<void> {
  if (!isAllowedHostHeader(req.headers.host)) {
    // Drain before answering: a refusal that leaves the request body unread makes Node tear the socket down, and
    // the caller then sees a reset instead of the 403 it needs (a curl probe reports `000`, undici throws).
    try { req.resume() } catch { /* the stream is already gone */ }
    send(res, 403, 'forbidden host', 'text/plain; charset=utf-8')
    return
  }
  if (isStateChangingMethod(req.method) && !isAllowedOrigin(req.headers.origin, ctx.port())) {
    try { req.resume() } catch { /* the stream is already gone */ }
    send(res, 403, 'forbidden origin', 'text/plain; charset=utf-8')
    return
  }

  const path = (req.url ?? '/').split('?')[0]
  const method = req.method ?? 'GET'

  if (method === 'GET' && (path === '/' || path === '/index.html')) {
    serveIndex(res, ctx)
    return
  }
  const asset = STATIC_ROUTES[path]
  if (method === 'GET' && asset) {
    serveAsset(res, asset.file, asset.type, ctx)
    return
  }
  if (method === 'GET' && path === '/api/state') {
    sweepAgentsThrottled()
    sweepOrphanSessionsThrottled()
    autoCleanupRuns()
    sendJson(res, 200, {
      ...buildWebState({ agent_pulse_ms: loadConfig().global.agent_pulse_ms }),
      tick: flowTickPayload(),
      // The server's clock, once: the panel needs it to turn the marks in `tick` into seconds, and a clock inside the
      // stream would make every frame differ — which is the defect this block removes (block 71).
      now: Date.now(),
      providers: listWebProviders(),
      language: webLanguagePayload(),
      web_theme: loadConfig().global.web_theme,
      // One compact summary, so the Logs button can show a badge without loading the journal. The pulse length
      // travels with it: the client cannot read the config, and a summary without it made every card compute 0 ms.
      notifications: withPulse(notificationSummary()),
      version: REEVESAGENTS_VERSION,
    })
    return
  }
  if (method === 'POST' && path === '/api/provider-models') {
    req.resume()
    const id = normalizeProvider(new URL(req.url ?? '/', 'http://localhost').searchParams.get('provider'))
    if (!id) {
      sendJson(res, 400, { error: 'unknown provider' })
      return
    }
    sendJson(res, 200, await modelDiscovery.discover(id))
    return
  }
  if (method === 'GET' && path === '/api/mcp-hosts') {
    try {
      sendJson(res, 200, mcpHostsPayload())
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/doctor') {
    try {
      sendJson(res, 200, runDoctor())
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/config') {
    try {
      sendJson(res, 200, configPayload())
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/presets') {
    try {
      sendJson(res, 200, presetsPayload())
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/plan') {
    // Read-only plan payload for the Plan tab: the same fields the CLI's `flow plan --json` shows, without the
    // brief bodies (a payload is a transcript, the file is the record).
    const parsed = parseQuery((req.url ?? '').split('?')[1])
    if ('error' in parsed) {
      sendJson(res, 400, { error: parsed.error })
      return
    }
    const query = parsed
    const runId = query.get('run') ?? ''
    if (!runId) {
      sendJson(res, 400, { error: 'run is required' })
      return
    }
    try {
      const resolved = resolveFlowRunId(runId)
      // The derived work view always travels with the answer: a flow without a plan document still knows which task is in
      // work, and the tab would otherwise have nothing to list for the normal spec-queue flow. Read-only — the projection
      // derives rows from the state, the plan and the notes directory and writes nothing.
      const work = readWorkView(resolved)
      if (!planExists(resolved)) {
        sendJson(res, 200, { run_id: resolved, plan: null, work })
        return
      }
      const plan = readPlan(resolved)
      sendJson(res, 200, {
        run_id: resolved,
        plan: {
          source_path: plan.source_path,
          imported_at: plan.imported_at,
          progress: planProgress(plan),
          items: plan.items.map(planItemView),
          conflicts: plan.conflicts,
        },
        work,
      })
    } catch (err) {
      sendJson(res, 404, { error: errMessage(err) })
    }
    return
  }
  // The plan's play/pause. It is the same operator operation the CLI has (`flow pause` / `flow resume`), so the buttons in the UI
  // cannot drift from the command line: the transition table, the parked state and the re-anchoring on resume are the engine's.
  if (method === 'POST' && (path === '/api/flow/pause' || path === '/api/flow/resume')) {
    const pausing = path === '/api/flow/pause'
    try {
      const body = await readJsonBody(req)
      const requested = typeof body.run_id === 'string' ? body.run_id : ''
      if (!requested) {
        sendJson(res, 400, { error: 'run_id is required' })
        return
      }
      let runId: string
      try {
        runId = resolveFlowRunId(requested)
      } catch {
        // A stable code, not a sentence: a client must not have to parse prose to know what happened.
        sendJson(res, 404, { error: 'not_found' })
        return
      }
      const before = readFlow(runId)
      // `done` is terminal: a finished plan has nothing to pause, and saying so is better than pretending it worked.
      if (pausing && before.state === 'done') {
        sendJson(res, 409, { error: 'not_pausable', state: before.state })
        return
      }
      if (pausing && before.state === 'paused') {
        sendJson(res, 409, { error: 'already_paused', state: before.state })
        return
      }
      if (!pausing && before.state !== 'paused') {
        // Resuming a flow that is not parked is not an error the caller can fix by retrying: it is a stale button, and the code says so.
        sendJson(res, 409, { error: 'not_paused', state: before.state })
        return
      }
      const result = pausing ? pauseFlow(runId) : resumeFlow(runId)
      sendJson(res, 200, { run_id: runId, flow: flowStatusPayload(result.state, flowPath(runId)) })
    } catch (err) {
      // The pre-check above reads the state and the call re-reads it under the lock, so the state can change in between — another tab
      // presses Pause, a ticker escalates, the operator stops the flow. The transition table then refuses with a sentence like
      // `cannot pause a flow in state done`, and a client had to parse that prose out of a 400. Every refusal is mapped back to the same
      // stable codes the pre-check uses, so the answer means the same thing whichever check caught it (block 53).
      const refusal = flowControlRefusal(errMessage(err))
      if (refusal.code === 'not_found') {
        sendJson(res, 404, { error: 'not_found' })
        return
      }
      if (refusal.code) {
        sendJson(res, 409, { error: refusal.code, ...(refusal.state ? { state: refusal.state } : {}) })
        return
      }
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/notifications') {
    // The query is parsed by hand: `URLSearchParams` has no global in this lint config, and the surface is three
    // parameters wide. The shared parser answers a malformed escape with a 400 instead of a thrown URIError,
    // and `limit`/`since` must be complete non-negative integers, or the answer is a 400 as well.
    const parsed = parseQuery((req.url ?? '').split('?')[1])
    if ('error' in parsed) {
      sendJson(res, 400, { error: parsed.error })
      return
    }
    const query = parsed
    const rawLimit = query.get('limit')
    const rawSince = query.get('since')
    if (rawLimit !== undefined && !/^\d+$/.test(rawLimit)) {
      sendJson(res, 400, { error: 'limit must be a non-negative integer' })
      return
    }
    if (rawSince !== undefined && !/^\d+$/.test(rawSince)) {
      sendJson(res, 400, { error: 'since must be a non-negative integer' })
      return
    }
    const limit = rawLimit === undefined ? undefined : Number(rawLimit)
    const since = rawSince === undefined ? undefined : Number(rawSince)
    // The cursor is strict: a malformed one would silently restart paging at the newest page and duplicate rows.
    const rawBefore = query.get('before')
    if (rawBefore !== undefined && !/^[1-9]\d*$/.test(rawBefore)) {
      sendJson(res, 400, { error: 'before must be a positive integer' })
      return
    }
    try {
      sendJson(res, 200, readNotifications({
        limit,
        run: query.get('run') ?? undefined,
        since,
        before: rawBefore === undefined ? undefined : Number(rawBefore),
        unread: query.get('unread') === '1' || query.get('unread') === 'true',
      }))
    } catch (err) {
      sendJson(res, 500, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/notifications') {
    // Ingest is for the supervisor on this machine: loopback peer and a same-origin header, both required. The
    // origin guard above already rejects a foreign Origin on a state-changing method; the peer check is what
    // stops a container or a forwarded request from writing history.
    const peer = req.socket.remoteAddress ?? ''
    const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
    if (!loopback) {
      sendJson(res, 403, { error: 'notifications are accepted from loopback only' })
      return
    }
    if (!req.headers.origin) {
      sendJson(res, 403, { error: 'an Origin header is required' })
      return
    }
    if (!ingestAllowed(peer)) {
      // Same reason as the other refusals: an unread body turns the answer into a reset.
      try { req.resume() } catch { /* the stream is already gone */ }
      sendJson(res, 429, { error: 'too many notifications; slow down' })
      return
    }
    try {
      const body = await readJsonBody(req)
      // `source` is decided here, never by the caller: this route is the *external* ingest path, and a body that
      // could claim `product` would let a loopback client forge `flow.escalated` (a "a human is required" state)
      // simply by saying it comes from the product.
      const created = appendNotification({ ...body, source: 'external' })
      sendJson(res, 201, created)
    } catch (err) {
      // Drain what is left of the body before answering: the client may still be writing, and a `res.end()` on a
      // paused request tears the socket down (the caller then sees a reset instead of the status it needs).
      try { req.resume() } catch { /* the stream is already gone */ }
      // A body over the limit and a schema violation are both `400`; an unavailable store is `503`.
      if (err instanceof NotificationError && err.code === 'refused') sendJson(res, 400, { error: err.message })
      else if (err instanceof NotificationError && err.code === 'unavailable') sendJson(res, 503, { error: err.message })
      else sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/notifications/read') {
    try {
      const body = await readJsonBody(req)
      const seq = body.seq
      if (seq !== undefined && (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0)) {
        sendJson(res, 400, { error: 'seq must be a non-negative integer' })
        return
      }
      sendJson(res, 200, markNotificationsRead(seq))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'GET' && path === '/api/events') {
    ctx.sse.add(res)
    return
  }
  if (method === 'GET' && path === '/healthz') {
    send(res, 200, 'ok', 'text/plain; charset=utf-8')
    return
  }

  if (method === 'POST' && path === '/api/terminals') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, await createTerminal(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/language') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, updateLanguage(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/mcp-hosts/attach') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, attachMcpHostAction(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/mcp-hosts/detach') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, detachMcpHostAction(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/mcp-hosts/attach-all') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, await attachAllMcpHostsAction(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/config') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, updateConfigAction(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  if (method === 'POST' && path === '/api/presets/save') {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, savePresetAction(body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const startPresetMatch = path.match(/^\/api\/presets\/([^/]+)\/start$/)
  if (method === 'POST' && startPresetMatch) {
    try {
      sendJson(res, 200, startPresetAction(decodeURIComponent(startPresetMatch[1]!)))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const deletePresetMatch = path.match(/^\/api\/presets\/([^/]+)\/delete$/)
  if (method === 'POST' && deletePresetMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      deletePresetAction(decodeURIComponent(deletePresetMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const killMatch = path.match(/^\/api\/terminals\/([^/]+)\/kill$/)
  if (method === 'POST' && killMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      killTerminal(decodeURIComponent(killMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const deleteTerminalMatch = path.match(/^\/api\/terminals\/([^/]+)\/delete$/)
  if (method === 'POST' && deleteTerminalMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      deleteTerminal(decodeURIComponent(deleteTerminalMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const stopMatch = path.match(/^\/api\/runs\/([^/]+)\/stop$/)
  if (method === 'POST' && stopMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      stopWebRun(decodeURIComponent(stopMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const deleteRunMatch = path.match(/^\/api\/runs\/([^/]+)\/delete$/)
  if (method === 'POST' && deleteRunMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      deleteWebRun(decodeURIComponent(deleteRunMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const deleteHistoryMatch = path.match(/^\/api\/history\/([^/]+)\/delete$/)
  if (method === 'POST' && deleteHistoryMatch) {
    try {
      const body = await readJsonBody(req)
      requireConfirm(body)
      deleteHistoryRecord(decodeURIComponent(deleteHistoryMatch[1]!))
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }
  const resolveApprovalMatch = path.match(/^\/api\/approvals\/([^/]+)\/resolve$/)
  if (method === 'POST' && resolveApprovalMatch) {
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, resolveApprovalAction(decodeURIComponent(resolveApprovalMatch[1]!), body))
    } catch (err) {
      sendJson(res, 400, { error: errMessage(err) })
    }
    return
  }

  send(res, 404, 'not found', 'text/plain; charset=utf-8')
}

function listenWithFallback(server: Server, basePort: number, range: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = basePort
    const attempt = (): void => {
      const onError = (err: Error & { code?: string }): void => {
        if (err.code === 'EADDRINUSE' && port < basePort + range - 1) {
          port += 1
          setTimeout(attempt, 0)
          return
        }
        reject(err)
      }
      server.once('error', onError)
      server.listen(port, HOST, () => {
        server.removeListener('error', onError)
        resolve(port)
      })
    }
    attempt()
  })
}

export async function startWebServer(options: WebServerOptions = {}): Promise<WebServerHandle> {
  const basePort = options.port && Number.isFinite(options.port) ? options.port : DEFAULT_PORT
  const range = options.range && options.range > 0 ? options.range : DEFAULT_RANGE
  const webRoot = options.webRoot ?? DEFAULT_WEB_ROOT
  const cache = new Map<string, Buffer>()
  const sse = createSseHub()

  const sockets = new Set<Socket>()
  let boundPort = basePort
  const ctx: RequestContext = {
    port: () => boundPort,
    webRoot,
    cache,
    sse,
  }
  const server = createServer((req, res) => {
    handleRequest(req, res, ctx).catch(() => {
      try { send(res, 500, 'server error', 'text/plain; charset=utf-8') } catch { /* headers already sent */ }
    })
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  const bridge = attachTerminalBridge(server, () => boundPort)

  // Attention sweep: the point of the badge is to alert an operator who is NOT looking at
  // that tab, so it must run whether or not a browser is connected. One `tmux capture-pane`
  // per live agent every ATTENTION_SWEEP_MS; detection is a pure read, the write happens
  // only when the state changes.
  const attentionTimer = setInterval(() => {
    try {
      sweepAttentionThrottled()
    } catch {
      // A missing tmux server must never take the dashboard down.
    }
  }, ATTENTION_SWEEP_MS)
  attentionTimer.unref()

  boundPort = await listenWithFallback(server, basePort, range)
  const url = `http://${HOST}:${boundPort}`

  if (options.open !== false) {
    const { openBrowser } = await import('./open-browser.js')
    openBrowser(url)
  }

  return {
    url,
    port: boundPort,
    close: async () => {
      clearInterval(attentionTimer)
      sse.close()
      await bridge.close()
      await new Promise<void>(resolve => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      })
    },
  }
}
