# Flow engine — architecture and design history

**Status:** implemented in the flow-engine feature. Historical block references record design and regression decisions; see [the user guide](GUIDE.md) for current operation.
**Scope:** architecture of the `flow` pipeline (dev → review → fix) *inside* the existing
ReevesAgents architecture instead of beside it.

The initial inventory in §1 describes the pre-feature baseline. Historical line-number
references and rollout notes are retained for context; current behavior is defined by
`src/core/flow*.ts`, `src/core/plan*.ts`, their tests, and the user guide.

---

## 1. What already exists and gets reused

| What the pipeline needs | Existing mechanism | Reference | What is missing |
| --- | --- | --- | --- |
| Durable per-run state, atomic writes, a lock | `stateRoot()`, `withRunsLock()`, `atomicWriteJson()`, `writeRun/updateRun`, `writeAgent/updateAgent` | `src/core/runs.ts:37`, `:82`, `:117`, `:267`, `:275`, `:378`, `:386` | Nothing for a pipeline; the lock and the write path are reusable as-is |
| Where state lives | `~/.reeves/runs/<run-id>/{run.json,agents/<id>.json}` | `src/core/runs.ts:41`, `:49`, `:57`, `:61` | No place for pipeline state (see §3) |
| Paste text into an agent | `sendText()` (load-buffer + paste-buffer), `sendKey()`, `pasteTextToPane()` | `src/core/runtime.ts:598`, `:621`, `:146` | **No busy guard**: both are public and will happily write into a working pane |
| Is the agent busy? | `paneLooksReady()` is a *startup* heuristic only | `src/core/runtime.ts:137` | **No busy detector at all**. `attention` (branch `web/attention-badges`, not in `master`: `src/core/attention.ts:17`, `:190`) detects human-blocking modals, which is a different question |
| Read what the agent printed | `peekAgent()` — capture-pane, ANSI-stripped and secret-redacted | `src/core/runtime.ts:579` | No verdict parser; and redaction makes it unusable as a parser input (see §5) |
| A periodic tick to hang the step on | `Runs.tsx` refresh on `setInterval(…, 2000)`; Web SSE poller; MCP `list`; the throttle pattern in the reaper | `src/surfaces/tui/screens/Runs.tsx:77`, `:95`; `src/surfaces/webui/server.ts:148`, `:170`, `:439`; `src/surfaces/mcp/server.ts:334`; `src/core/reaper.ts:170`, `:178` | No flow sweep, no throttle state for one |
| A set of roles inside a run | presets: `PresetSlot`, `savePresetFromRun`, `startRunFromPreset`, `start-preset` | `src/core/types.ts:87`, `src/core/store.ts:135`, `src/core/runtime.ts:429`, `src/surfaces/cli/presets.ts:58` | Presets capture a *run*, they do not designate "this agent is dev, that one is review" |
| Block spec (what a "block" is) | Nothing — block specs live as private files under `specs/`, which is gitignored (`.gitignore:21`) | — | A structured spec model: id, title, goal, requirements, checks, report (§3.2) |
| "A human is needed" signal | approvals: create / list / resolve, with TUI page and MCP tools | `src/core/approvals.ts:27`, `:141`, `:166`, `:192` | Nothing for a pipeline escalation. `attention` is pane-derived, so it cannot carry a flow state |
| CLI scaffolding | per-domain command files registered in one place, `resolveRun/resolveAgent`, `--yes` gate, `--json` idiom | `src/surfaces/cli/index.ts:13`, `:41`; `src/surfaces/cli/helpers.ts:7`, `:17`, `:31`; `src/surfaces/cli/agents.ts:117` | No `flow` commands |
| MCP surface | one `TOOLS` array of schema+handler, `MCP_TOOLS`, `handleAgentMcpTool` | `src/surfaces/mcp/server.ts:220`, `:624`, `:630` | Nothing for flows; the "no loops" wording of the contract needs an explicit amendment (§4.3, D3) |
| Run card / web view model | `WebRun`, `buildWebState()`, derived run status in the TUI list | `src/surfaces/webui/state.ts:42`, `:102`; `src/surfaces/tui/screens/Runs.tsx:111` | No flow field in the view model |
| Config keys with one validator for four surfaces | `DEFAULT_GLOBAL`, `CONFIG_FIELDS`, `setConfigValues` | `src/core/config.ts:12`, `:105`, `:155` | No `flow_*` keys. Note `peek_interval_ms` now drives the TUI output poll (`RunOutput.tsx`, `AgentOutput.tsx`), which previously hardcoded 5000 |
| i18n for new UI copy | `translate()`, `translatePhrase()`, `locales/en.ts` | `src/i18n/catalog.ts:41`, `:53`; `src/i18n/locales/en.ts:3` | New `flow.*` / `web.flow*` keys in 10 locales |
| Windows package parity | byte-identical copies of three core files, enforced | `packages/reevesagents-win/test/catalog-drift.test.ts:43`; `sync:shared` at `packages/reevesagents-win/package.json:21` | Any edit to `src/core/types.ts` must be synced (§5) |

Two mechanisms exist that are genuinely close to what a pipeline needs, and should be
extended rather than re-invented:

1. **The reaper's throttled-sweep pattern** (`src/core/reaper.ts:170`–`:192`): a module-level
   `lastSweepAt`, a `*Throttled(minIntervalMs, options)` wrapper, and a `reset…Throttle()`
   test seam. Its comment names the exact three tick sites the project considers periodic:
   *TUI refresh, web SSE tick, MCP list*. A flow runner should copy this shape, not invent a
   timer of its own.
2. **Approvals** (`src/core/approvals.ts`): an escalation is *literally* "a human must decide".
   The record, the TUI page, and `list_approvals` / `approve` / `deny` already exist, so an
   escalated flow should raise an approval instead of growing a second notification channel.

---

## 2. Integration points

### 2.1 New core modules (no change to existing behaviour)

| File | Contents | Why a separate module |
| --- | --- | --- |
| `src/core/activity.ts` | `detectPaneBusy(paneText, provider)` per-provider busy detectors (the runtime method of the same name wraps this one), a `DETECTORS` map like `src/core/attention.ts:190` (same unmerged branch) | Busy detection is provider knowledge; it belongs next to the other pane reader, not in the caller |
| `src/core/verdict.ts` | `parseVerdict(paneText)` → `{verdict, notes, count}` | Pure, unit-testable, no tmux |
| `src/core/flow.ts` | `FlowState`, `FlowDefinition`, `tickFlow(flow, ports)` — a pure step | The whole state machine is testable without tmux, git or a clock |
| `src/core/flow-store.ts` | `~/.reeves/flows/<id>.json` read/list/save/delete, atomic, versioned | Own file set and normalizer; it adds **no** second lock — claim/settle use the existing `withRunsLock` (§2.4) |
| `src/core/flow-runner.ts` | `FlowPorts` implemented over `runtime.ts` + git, `stepFlow()`; the external pass uses `tickAllFlows()` in `flow-ticker.ts` | The only place that knows both the engine and the runtime |
| `src/core/spec.ts` | Block-spec model and validation, plus the deterministic dispatch-prompt renderer | A spec is data the owner authors; it is validated once at add time, never re-parsed at dispatch |

### 2.2 One required change in the existing runtime

`src/core/runtime.ts` is the project's single agent-I/O path (`sendText`, `sendKey`,
`peekAgent`, `killAgent`, `stopRun`). The missing capability — **"write only when the pane is
free"** — must land here, not in the flow caller:

```ts
type PaneBusyState = 'busy' | 'idle' | 'unknown'   // unknown = no verified detector for this provider
type SendOutcome =
  | { sent: true }
  | { sent: false; reason: 'busy' | 'unknown' | 'stale_pane' | 'unconfirmed' | 'unconfirmed_paste' }

runtime.paneBusy(agentId): PaneBusyState        // reads via the injected driver
runtime.sendWhenIdle(agentId, text): SendOutcome // paste → Enter → confirm; never writes when busy or unknown
```

The tri-state is the whole point: a boolean would force the caller to guess what "not busy"
means for a provider nobody has verified, and the guess would be "free".

Rationale: today any caller (CLI `send`, MCP `send_text`, a future flow) can paste into a
working agent, and the paste lands in the provider's *queued input*, which the CLI will then
submit on its own next Enter. Guarding in the caller means the next surface forgets the guard
again. `sendText`/`sendKey` stay untouched for backward compatibility (and because `send` is
documented as "paste only, no submit" in `AGENTS.md`); `sendWhenIdle` becomes the only path
the engine uses.

The gate is **fail-closed**. `paneBusy(agentId)` returns `busy | idle | unknown`, and `unknown`
is treated as busy: `sendWhenIdle` refuses and reports `busy_unknown`. A provider whose busy
indicator has not been verified on a live pane cannot be declared idle from a heuristic, and a
gate that silently answers "free" for an unknown provider is worse than no gate — it looks like
protection. Provider detection must positively establish an idle pane. Unsupported or ambiguous panes
hold the flow; there is no `--assume-idle` bypass. The pane tail is
re-read immediately before the paste, not only at the start of the tick.

**What "free" is read from (block 73).** The glyph is one way to a composer, not the only one. On 2026-11-03 a live codex
pane drew the placeholder and the footer but no `›` in front of the placeholder, and the engine held on
`review_pane_unknown` for ten minutes while the reviewer sat idle. `inspectPane` (`src/core/activity.ts`) therefore reads the
frame's structure, with the asymmetry stated in its rules:

- a busy marker **on the status rows only** — the bottom four rows of the frame, and from the first row of the provider's
  status shape downwards (codex draws `◦ Working (… • esc to interrupt)` — glyph, status verb, parenthesised progress — and
  hermes puts the interruption word on its status bar or on the box row it takes over while a turn runs), joined so a wrapped
  status line still matches → `busy`. A report bullet that merely quotes that line carries prose after the parenthesis and is
  not the status shape. An *exact* quotation that lands in the status position is decided by where it sits, not by what it
  says: nothing transcript-like may lie between the status row and the composer — a finding line, a fence, a blockquote, or
  simply prose at the left margin (the box draws its own rows at its text column). A hint of the status shape on the status rows
  *is* the turn: how the pane spaces it — a blank row of padding or none, a paragraph break or not — never downgrades it, because
  a real status line has to read `busy`. A row in the status position with the report still around it is the answer's, and the
  pane is not busy because of it. A row that carries the hint, sits in the status position and continues the answer
  is read `unknown` (`status_ambiguous`), never `busy`: it refuses the paste the same way, and it does not call a quoting
  report a running turn. The body of a pane is
  prose: an agent may quote `◦ Working (… • esc to interrupt)` or `enter прервать` in a report, a diff or a log, and on
  2026-11-03 exactly that held a free `flow-finish` pane `busy` for six minutes;
- copy mode, no composer row, or a frame without the provider's own footer under it → `unknown`;
- the glyph, but only where the composer is: on the composer row, or introducing the block of rows that runs down to it and
  holds nothing but the box's own text (a one-line draft, or a thirty-line brief that was pasted and not sent) → `idle`. The
  walk stops at the first row that is not the box's own: a chrome row, a dialog's frame, or a line of a finished turn's output
  *at the left margin* (an answer bullet, a tool ledger row, a diff line, a `VERDICT:`/`MAJOR:`/`MINOR:` line). The box draws
  its own continuation rows at its text column, so a brief pasted into it may carry Markdown bullets and diff rows of its own
  without stopping the walk — only rows left of that column are transcript. A marker above transcript belongs to an earlier
  turn: reading it as the composer let a paste land on a pane whose input box a modal had replaced, and on a pane whose
  composer simply drew no glyph (that pane now falls through to the placeholder path and stays `unknown` until a
  second capture confirms the frame);
- the exact placeholder *where the composer belongs*, with the provider's footer below it, no busy marker anywhere, and the
  same frame captured twice at least a second apart → `idle`;
- anything else → `unknown`, and `unknown` never becomes `idle` with time.

`paneBusy` performs the confirming second capture itself, and `sendWhenIdle` refuses a pane that was observed `busy` inside
the confirm window (`recent_busy`): a frame mid-transition is not an idle pane. A hold that lasts two minutes is journalled
with the detector's own words — `pane_state_unknown: review: footer_absent` — so the operator reads what was looked for and
not found instead of a bare `review_pane_unknown`.

### 2.3 Where the step runs

The engine is a pure function (`flowTick`) wrapped by `stepFlow`, and **nothing in `src/core` starts a timer**.
Automatic progression uses an external scheduler. Manual CLI ticks and explicit MCP steps also advance flows; none of the viewing surfaces starts a loop:

| Tick site | Reference | State |
| --- | --- | --- |
| External scheduler | `reeves-flow-tick.timer` (or a cron entry) running `node dist/cli.js flow tick --all`; it names itself through `REEVES_TICK_DRIVER` (`systemd:reeves-flow-tick.timer`, `cron:…`) | **automatic driver**: one pass per interval |
| CLI | `reevesagents flow tick --run <id>` / `flow tick --all` | **shipped**: explicit single-run or all-flow steps |
| MCP | `flow_step { run_id, dry_run? }` | **shipped**: one explicit step, no background loop |
| Web UI SSE hub and `GET /api/state` | `src/surfaces/webui/server.ts` | **never ticks**: the frame and the route report the driver's receipt (`tick`) and nothing else |
| TUI flow section | `flowSectionLines` (`src/core/flow-view.ts`) | **never ticks**: it renders the same receipt |

`tickAllFlows()` (`src/core/flow-ticker.ts`) is the single entry point for the external pass: one step per flow, skipping
`paused`/`orphaned`/`escalated`/`done`, and a failing flow never stops the pass.

**The receipt.** Every *real* pass — `flow tick --run <id>` or `flow tick --all`, never `--dry-run` — writes
`~/.reeves/tick-status.json`: `{ at, mode: "run"|"all", driver, pid, advanced, held, skipped }`. That file is the
only thing a surface reports about the driver: `flow status` and the TUI print
`tick last <N>s ago · driver <driver>`, `/api/state` carries the same fields as `tick` (plus `active`/`next_at` when the
machine's own `systemctl --user show reeves-flow-tick.timer` answers — the elapse is parsed out of whatever shape systemd
prints, a formatted date, microseconds, or the monotonic elapse a `OnBootSec` timer reports, and leaves as an absolute
moment; an empty elapse simply yields no deadline), and a machine that has never recorded a pass says so instead of
guessing. The payload carries marks only, never a countdown: `at` and `next_at` are stable between receipts, the panel
subtracts its own clock (corrected by the `now` that `/api/state` — not the stream — carries), and a frame whose state did
not change is therefore not a frame at all (block 71). `--dry-run` writes nothing: a question is not a pass.

**Two tickers cannot double-paste.** The claim (`pending` + `op_id`, §2.4) is what makes that true: the second
passenger re-reads the state inside the lock, sees a claim it did not make, and holds. The test
`test/flow-ticker.test.ts` exercises exactly that. A second *driver* is nonetheless forbidden by design: the Web UI
used to keep its own timer, which died with the browser tab and raced the systemd timer over the same claim.

**No setting.** `flow_tick_ms` was removed in block 68 — it described a driver that no longer exists, and it said
"off" on machines where the timer ran every minute. A config that still carries the key loads fine and is told once,
on stderr: `flow_tick_ms is ignored: the flow driver is the external ticker (reeves-flow-tick.timer / cron)`.

**Cheap when nothing changed, but never silent.** A hold is written into the state (`hold: { reason, since }`) and journalled
once with that reason; a repeat of the same reason writes nothing at all — no file write, no journal line. So a flow that
stands still can say why (`flow status` prints `hold tree_dirty since …`, `flow status --json` carries the field), while a
tick every two seconds still costs nothing. A hold does not move `updated_at`: the badge and `flow status` read that stamp
to say when the last real move happened, and a hold that changed nothing must not make the flow look fresh.

**A browser is not a requirement — and not a driver.** A dashboard shows the flows and the driver's receipt; it never
advances one. A flow on a machine nobody watches needs the external pass: `reeves-flow-tick.timer`, a cron entry, or a
`flow tick --all` by hand. A background worker inside the product is a separate, later decision.

### 2.4 Dispatch protocol — two phases, never a lock across a send

The lock is the **existing** one, `withRunsLock` (`src/core/runs.ts:82`) — the flow store adds no
second lock implementation, because two locks over the same state tree is how ordering bugs are
born. It is **not reentrant**: it creates a lock file, a nested acquisition spins, and after 5 s
(`staleMs`, `runs.ts:85`) it breaks the lock as stale. `sendText`
(`src/core/runtime.ts:598`) calls `updateAgent` (`:605` → `src/core/runs.ts:386`), which takes
that very lock. So "lock the flow → send → save" deadlocks and then resolves by stealing the
lock from itself. It also loses work: a crash between the paste and the save either forgets a
dispatch or lets the next ticker repeat it.

The dispatch is three steps with an explicit intent record in the flow file:

1. **claim** — short lock, no runtime calls: re-read the flow, decide the action, write
   `state.pending = { op_id, target, kind, head, spec_id?, at }`, release.
2. **act** — no lock: `sendWhenIdle(...)`, which may take the runs lock internally.
3. **settle** — short lock: on success write the post-state and clear `pending`; on refusal
   write `dispatch_unconfirmed` / `busy_unknown` and clear `pending`.

Recovery is by observation, never by a blind retry: a `pending` older than `PENDING_TTL`
(**shipped as `PENDING_TTL_SEC` = 120 s**) stops the flow and escalates it with
`dispatch_unresolved`, because the process that took the claim is gone and nobody can tell whether
the paste landed; a human reads the flow and restarts it. The earlier proposal settled such a claim
by looking at the pane ("working" = delivered, otherwise `dispatch_unconfirmed` + `flow resume
--retry`) — that needs the whole decision delta stored in the record to rebuild the post-state, so it
is not in this build: escalating is the answer that cannot send the same prompt twice.
`op_id` makes the settle idempotent, and a concurrent ticker that finds an unexpired `pending` does
nothing at all. This is the only concurrency rule the engine has, and it is what makes a cron
`flow tick` safe to run next to a manual one.

**The claim protects a ticker from another ticker; it does not protect the flow from a human.**
`flow pause` and `flow stop` drop the claim precisely so nothing lands in a pipeline the operator just
stopped, and a check-then-paste alone cannot stop them winning the window between the check and the
send (review round 6 added the check, round 7 closed the window). Three pieces make the act atomic:

1. The runner re-reads the flow **inside the dispatch gate** and pastes only when the `pending`
   `op_id` is still its own and the flow is still live. A claim that is gone, or a flow that is
   `paused`/`orphaned`/`done`, means nothing is pasted and the step answers `cancelled`; a claim that
   survived while the flow was parked is released with a journal line, so a resume cannot inherit a
   send that never happened.
2. The gate (`src/core/flow-dispatch-gate.ts`, `<state dir>/.flow-dispatch.lock`) is held for the
   whole act — verify, paste, settle — not only for a moment, so nothing can be inserted between the
   check and the paste.
3. `pause` and `stop` take the same gate before touching the flow, so they land either before the
   check (the runner sees the claim gone) or after the settle (there is nothing left to cancel),
   never in between. While a prompt is being typed they wait for it (bounded by
   `DISPATCH_GATE_TIMEOUT_MS`, 15 s) and answer "a dispatch is in flight — try again in a moment"
   rather than hanging or pretending they succeeded.

The gate exists because the runs lock cannot do this job: `sendWhenIdle` takes it internally and it is
not reentrant, so holding it across the paste deadlocks (§3.4). It is a **second lock domain with a
fixed ordering — gate first, runs lock second — and no path takes them the other way round**: the
runner writes its claim under the runs lock, releases it, and only then takes the gate; a control
command takes the gate and then the runs lock inside it. A tick that cannot take the gate pastes
nothing, releases its claim and answers `locked`.

**The gate is not a lock file with a takeover — it is Lamport's bakery over files** (rounds 8–12).
Every form of takeover produced the same defect one level down, because POSIX has no *conditional*
removal: stat-then-unlink, renaming the stale file aside, a token keyed by inode, an age-cleared token,
a pid-checked token, and a takeover serialised by a lock that itself expires by age all leave a check
that a second process can invalidate before the removal. So nothing is ever taken over and nothing is
ever removed by someone who did not create it:

- every contender publishes a **ticket** (`<state>/.flow-dispatch.cand.<pid>.<token>`, written to a
  temp file and renamed into place, so no reader sees half of it) whose `ts` is one more than the
  largest ticket it can see;
- before that it raises a live **choosing** marker
  (`<state>/.flow-dispatch.choosing.<pid>.<token>`), so nobody computes "the minimum" while a ticket
  is being selected — without it two contenders could each pick a `ts` the other never saw;
- a contender enters when its own ticket is the smallest live `(ts, pid, token)` and no live marker
  exists. Between that check and its entry nobody can obtain a smaller ticket, which is the mutual
  exclusion the runner and the control commands need;
- a participant that died leaves its files behind, and they are ignored and collected. "Died" is
  decided on the **process instance**, not on the pid alone (rounds 13–14): a recycled pid answers
  "alive" to `kill(pid, 0)`, so a dead contender's ticket could otherwise block the gate for ever and
  a stale choosing marker could make every operation wait out its timeout. Each entry records the pid
  plus a value that never changes for a live process and cannot be repeated by a later one, tagged
  with the probe that produced it: `linux:<starttime>` from `/proc/<pid>/stat` (field 22), or
  `ps:<lstart>` from `ps -o lstart= -p <pid>` on a host without `/proc` (macOS, the BSDs). The tag is
  part of the value, so an entry written under one probe is never read as a different process under
  another — those are simply not comparable and count as alive. One probe per pid per acquisition is
  cached, so a 25 ms poll loop does not spawn `ps` on every pass.
- an entry that records **no** instance at all (written by a build that did not record one) cannot be
  judged, and both guesses are wrong: alive blocks the gate for ever, dead admits a second holder. It
  is reported instead — `gate file … records no process instance (written by an older reevesagents);
  check that no dispatch is running, then remove …` — so the operator decides with the evidence in
  front of them;
- a host that cannot identify **its own** process instance does not bid at all (round 15). Publishing
  a ticket with an empty instance would leave exactly the file the previous rule refuses, so the
  process would break the gate for itself on the next scan; it refuses up front instead — `cannot
  identify this process instance (no /proc and no working ps), so the dispatch gate cannot tell a dead
  contender from a live one; nothing was dispatched`. Every failure inside an attempt — this one or an
  entry it cannot judge — withdraws the marker and the ticket, so a failed bid never becomes tomorrow's
  blocker;
- collecting a dead participant's file needs no coordination (it can neither read nor be waited on
  again), so it is the only removal anybody performs; a live contender's ticket and marker are never
  touched;
- the field is only usable if it can be **read** (round 13). A state directory this process can write
  but not list is not an empty field: publishing a ticket into it would enter the gate blind, next to
  a contender it cannot see. The gate probes the directory before writing anything and refuses with a
  named error; a failure after the bid starts withdraws the bid, so no half-finished entry is left.

Release removes this call's own ticket, which is why no token check is needed: the name is unique to
the call and nobody else can own it.

---

## 3. State model: where the pipeline lives

Three candidates were examined against the code, not against taste.

**(a) Fields inside `RunRecord` / `AgentRecord`** (`src/core/types.ts:33`, `:62`).
Rejected:

- those types are **byte-identical copies** in the Windows package
  (`packages/reevesagents-win/test/catalog-drift.test.ts:43` requires
  `src/core/types.ts` ≡ `src/shared/types.ts`), so every flow field becomes a two-repo change;
- run records are re-read on every UI render (`listRuns()` in `Runs.tsx:83`,
  `buildWebState()` in `state.ts:102`) — pipeline history does not belong on that hot path;
- `updateAgent` rewrites the whole record (`src/core/runs.ts:386`), so a tick that touches
  flow state would contend with the runtime on the same file;
- `archiveAndRemoveRun` / `autoCleanupRuns` (`src/core/runs.ts:437`, `:521`) delete the run
  directory wholesale: pipeline state stored there dies mid-flight.

**(b) A file inside the run directory** (`~/.reeves/runs/<id>/flow.json`). Rejected for the
last reason above alone: `autoCleanupRuns` removes stale run dirs on every UI tick, and a
flow whose agents died is exactly a stale run.

**(c) A separate store: `~/.reeves/flows/<flow-id>.json`** — **chosen**.

- Writes are flow-only: a tick never rewrites `run.json` or an agent record, so it cannot
  lose an inbox message (`appendAgentInbox`, `src/core/runs.ts:477`) to a read-modify-write race.
- The file format can evolve with a `version` field and a normalizer, exactly like
  `normalizeRun` (`src/core/runs.ts:159`) and `normalizePreset` (`src/core/store.ts:57`), without
  touching any shared type.
- It is a **child of the run**, not a peer: `run_id` + two agent ids are the foreign keys. A
  flow without live agents is parked, never ticked.
- Cost accepted: the flow dies with the **history record**, not with the run directory. The one
  cascade hook lives in `deleteRunHistory` (`src/core/runs.ts:377`); run archival
  (`src/core/runs.ts:451`) and `autoCleanupRuns` (`:535`) only make the flow `orphaned` (§3.3).

### 3.1 Shape (draft)

```jsonc
{
  "version": 1,
  "id": "…",                     // uuid; the file name
  "run_id": "…",
  "name": "feature-x",
  "roles": { "dev": "<agent-id>", "review": "<agent-id>" },
  "repo": "/abs/git/worktree",
  "max_rounds": 6,
  "review_timeout_sec": 900,
  // null = the fixed prompt. A string must carry both tokens: {{HEAD}} is the commit under review,
  // {{COMMITS}} is `<head>^..<head>`. It is rendered once, in front of the fixed verdict, evidence and
  // notes-file instructions, so it can add rules but never remove them. A file without the field, or with a
  // value that is not a string carrying both tokens, reads as null, like any other damaged optional field.
  "review_prompt_template": "…{{HEAD}}…{{COMMITS}}…",
  "specs": [ /* §3.2 */ ],
  "state": {
    "head": "abc1234", "req_head": "abc1234", "req_at": 1730000000000,
    "verdict_count_at_request": 3, "verdict_head": "abc1234",
    "verdict": "CHANGES_REQUESTED", "dispatched_head": "abc1234",
    "dispatched_specs": ["block_01"],
    "rounds_total": 3, "reviews_this_head": 1,
    "pending": { "op_id": "…", "target": "dev", "kind": "fix", "head": "abc1234", "at": 1730000000000 },
    "status": "dispatching"
  },
  // Operator lifecycle (shipped in block 07). Null unless the flow is parked or was stopped by hand.
  "paused_from": "idle",              // where `flow resume` returns to
  "paused_at": 1730000000000,         // epoch ms, so `flow status` can say since when
  "orphan_reason": "the run is no longer in the registry (archived, stopped or swept)",
  "close_reason": "stopped by the operator",
  "log": [{ "at": "…", "event": "fix_dispatched", "detail": "abc1234 round 1" }]
}
```

The shape as this branch writes it is the flat one in `src/core/flow.ts` (`FlowState`): the fields
above plus `schema_version`, `repo`, `roles`, `state`, `rounds`, `max_rounds`, `review_timeout_sec`,
`review_started_at`, `claim`, `specs`, `dispatched_specs`, `pending`, the four lifecycle fields and
the bounded `log`. Every field added after the first release is optional on read, which is why
`schema_version` is still 1.

Two fields carry the notification key and **ship in this build** (blocks 14 and 17):

- `flow_id` — a uuid written once by `createFlowState` and never reused. It is the first component of every
  notification key: `flow start --replace` keeps the `run_id` of the run it replaces but writes a new flow file, so
  a run-scoped key would collide with the closed flow's keys and the durable dedupe index would suppress the new
  flow's first escalation;
- `active_plan_item` — **invariant: it names an open item or nothing.** Only a plan item that is `in_work` or `reviewing`
  counts as work in flight; a value pointing at a `done`, `pending` or `queued` item is stale, is cleared on the next tick
  (journal: `stale_active_item_cleared`), and never blocks the plan. Closing an item writes `active_plan_item: null` in the
  same transition that records it as `done` (block 31 — a closed item left in the field stopped every following item from
  starting);
- `claim.verdict_applied` — has this claim's verdict been carried out? Written in the same state transition as the
  dispatch or the close it caused, so "the answer is known" and "the answer was used" are two facts on disk rather than
  one inference. A file written before the field existed is **migrated on read**: when `verdict_handled_for` already names the current
  head, the answer was applied by the older code and reads as `true`; without that trace it reads as `false` and is applied
  once. (The earlier text here claimed the opposite for every legacy file, which is how an old ACCEPT ended up closing a
  *new* item — repaired by hand on 02.11.) The tick decides from this field, never from the current
  observation: once an answer is collected, the next observation no longer contains it — that inference is what left a
  completed item open while every tick answered `plan_incomplete` (block 25);
- `notify_episode` — a per-flow counter incremented on every transition into `escalated`, so a second escalation
  after a `resume` is a new key rather than a suppressed duplicate. The notification key is
  `<flow_id>:<kind>:<notify_episode>`, and the same number is what the escalation approval checks before it lets a
  human's decision touch the flow (§4.5).

Both are optional on read, like every other field added after the first release.

One field from the same work is **shipped** (block 09): `notes_ref` / `notes_counts` on a `log` entry,
written by `applyDecisionToState` when the round answered from a notes file, and printed by `flow logs`.
The reference is relative to the flow directory (`notes/<head>-r<N>.md`); the text never enters the
journal, and `flow status --json` carries only `last_notes: { ref, counts }`.

### 3.2 Block spec — structured from day one (D2)

A block is not a file path; it is a record on the flow, so a dispatch is reproducible and the
brief the dev receives can be inspected without opening a second file:

```jsonc
{
  "id": "block_02",                          // unique inside the flow; the dedupe key
  "title": "Core primitives: busy detection + sendWhenIdle",
  "goal": "One paragraph: what this block must achieve.",
  "requirements": ["…", "…"],                // what to build or change
  "checks": ["pnpm typecheck", "pnpm test"], // commands the dev must run and report
  "report": ["changed files", "commit sha", "check output"],
  "body": "optional full markdown",          // long-form specification, if any
  "source_path": "/abs/block_02.md"          // provenance; optional
}
```

Validation runs at `add-spec` time, not mid-round at 3 a.m.: non-empty `id` and `title` (trimmed,
length-capped), at least one non-empty requirement and one check, every list entry a trimmed
string with a size cap, and `id` unique in the flow *and* absent from
`state.dispatched_specs`. A malformed spec is refused with the field name, never silently
coerced. The dispatch prompt is rendered from these fields by a fixed
renderer (`src/core/spec.ts`), so the dev receives a self-contained brief — title, goal,
requirements, the exact checks to run, the report format — instead of "read this path".

Markdown ingestion is a convenience, not a second contract: `add-spec --markdown file.md` stores
the file as `body`, takes the title from the first heading, leaves `requirements`/`checks`
empty, and records `"unstructured": true`. Such a block is refused unless
`--allow-unstructured` is passed **and** it carries a visible marker in the flow file, the
dispatch prompt starts with an explicit "this block has no structured acceptance criteria"
line, and `flow status` flags it. `report` is a requirement addressed to the reviewer (the dev
must produce it), not something the engine validates — the reviewer is the gate.

**Explicit `null` is a wrong type** (review `d9f66c6`, resolved in `src/core/spec.ts`). JSON has
no `undefined`, so a key that is present was written deliberately: `"goal": null` is not "the field
was omitted", it is a value of the wrong type, and it is reported as
`goal must be a string` exactly like a number or a list where a string belongs. A missing key stays
valid and reads as empty — that is the only "absent" this contract knows, and `readText()`
therefore distinguishes `undefined` from `null` instead of collapsing both into `''`. Silently
reading `null` as empty would make the add-time validator the one place that coerces, which is what
§3.2 forbids everywhere else. `test/spec.test.ts` pins both halves: a present `null` is refused with
its field name, an omitted key is accepted.

**Containment is decided on real paths, not on the spelled one** (review round 5). A relative path
resolves against the flow's project directory and may not leave it, but a lexical comparison is not
enough: `stat` and `read` follow symlinks, so a link inside the project pointing at a file outside it
used to pass the check and copy that file's content into the flow record. `readSpecFile` therefore
resolves both sides with `realpathSync` and compares those: a link that lands outside the project is
refused with `resolves outside the project directory`, a link that stays inside is followed, and a
broken link is reported as a missing spec file (which is what it is). An absolute path is still taken
as written — the caller named that file themselves, and a symlink does not change what they asked
for.

### 3.3 Lifecycle against run archival (D7)

The run lifecycle here is stricter than it looks: `stop` (`src/core/runtime.ts:715`–`:717`) and
`delete-run` (`src/surfaces/cli/history.ts:19`) both call `archiveAndRemoveRun`
(`src/core/runs.ts:451`), which **deletes the run directory** and leaves only a compact record
`~/.reeves/history/runs/<id>.json` (`src/core/types.ts:49`). The panel's "delete archived run"
calls `deleteRunHistory` directly (`src/surfaces/tui/screens/RunHistory.tsx:132` →
`src/core/runs.ts:377`).

So "keep the flow until the run is deleted" resolves to:

| Event | Flow file | Flow status |
| --- | --- | --- |
| run is live | present | normal states |
| run ended / stopped / swept as stale — run dir gone, **history record kept** (`stop`: `runtime.ts:800`, archives at `:835`, `delete-run`: `src/surfaces/cli/history.ts:10`, `delete_run`: `src/surfaces/mcp/server.ts:463`, Web `deleteWebRun`: `src/surfaces/webui/server.ts:396`–`:401`, sweep `autoCleanupRuns`: `runs.ts:535`) | **kept** | `orphaned` — listed, never ticked; `flow status` / `flow stop` only |
| **history record** deleted (`delete-history`: `src/surfaces/cli/history.ts:48`, `delete_history`: `src/surfaces/mcp/server.ts:478`, Web `deleteHistoryRecord`: `src/surfaces/webui/server.ts:402`–`:406`, TUI panel: `src/surfaces/tui/screens/RunHistory.tsx:132`) | **deleted** | cascade hook in `deleteRunHistory` (`src/core/runs.ts:377`) — the single function all four paths funnel into |
| `flow stop --run <id>` | **kept** (block 07) | `done` + `close_reason: stopped by the operator`; a tick sends nothing, `flow status`/`flow logs` still explain it, and `delete-history` is what removes the file |

Note what is *not* in the second row: `delete-run` / `delete_run` / the panel's "delete run" do
**not** delete a history record — they archive the run (the record is written, not removed). A
first draft of this table said otherwise; the review caught it, and the code agrees with the
review (`archiveAndRemoveRun` writes the record at `src/core/runs.ts:455`).

`orphaned` is a status, not an error: `flow status` prints it with the reason (agents gone), the
TUI/Web badge shows it muted, and a tick logs one line and parks instead of throwing every 2 s.

Shipped in block 07 exactly as written here: `flow-runner.ts` reports `run_present` /
`agents_present` from the registry, the engine returns an `orphan` decision, and
`applyDecisionToState` writes `orphaned` plus `orphan_reason` **once** — the next tick holds on
`flow_orphaned` and writes nothing.

The presence probe distinguishes three cases (review round 6), because parking is irreversible from
the engine's side: a **missing run file** is a run that is gone (archiving removes the directory); a
run file that **exists but does not read** is a broken probe, reported as "not seen" (`undefined`),
which the engine refuses to treat as absence — `readRun` answers "Run not found" for both, so
existence is checked first; a **directory that cannot be listed or a role-agent record that does not
parse** is "not seen" as well, which is why the probe uses the failure-aware `tryListAgents` (an
unreadable `agents/` directory is not an empty one); and an agent whose record is still there but has
**ended** (`ended_at !== null`) is not a live pane, so it counts as gone. The cascade
is `deleteFlowFileForRun` called from `deleteRunHistory` (`src/core/runs.ts:377`), inside the runs
lock it already holds; no other path deletes a flow file.

Because the run registry imports the flow store for that cascade, `stateRoot()` moved to
`src/core/state-path.ts` (re-exported from `runs.ts`), so `runs.ts` and `flow-store.ts` are not a
module cycle.

### 3.4 State automaton (what a tick may do in each state)

| Status | Meaning | A tick may | Leaves via |
| --- | --- | --- | --- |
| `idle` | nothing pending; either waiting for the dev's next HEAD, or holding a verdict recorded with `verdict_applied: false` — **decided from the state, not from an observation**: A collected `CHANGES_REQUESTED` sends the fix; a collected `ACCEPT` with an open plan item closes it and takes the next item with a brief (or holds on `plan_incomplete`) — an ACCEPT is never "not yet"; the marker is `(verdict_handled_for, verdict_handled_item)`, so a verdict already applied to another item does not close this one. A commit that touched only the plan or its briefs re-anchors the baseline instead of asking for a review | a verdict already collected for `claim.head` is settled first — `CHANGES_REQUESTED` → `fixing` (budgets checked), `ACCEPT` with a plan → the item closes and the next one is dispatched; then queued work is started; then a moved HEAD is reviewed. `head_unchanged` is the *last* answer, not the first (block 21) | `reviewing` / `fixing` |
| `reviewing` | review requested for `req_head` | record a verdict, log a timeout once | `fixing` / `accepted` / `escalated` |
| `dispatching` | a claim is out (`pending` set, send in flight) | nothing — another ticker owns it | `pending` cleared by settle, or by a control command (`pause`/`stop`), in which case the runner re-checks the claim before pasting and answers `cancelled` |
| `fixing` | fix request delivered | request review for a new HEAD | `reviewing` |
| `dispatch_unconfirmed` | the paste/Enter did not visibly start the agent | nothing without a human | `flow resume --retry` (one explicit retry) |
| `accepted` | reviewer said ACCEPT, no spec left | nothing but `need_spec` once | `flow add-spec` → next tick dispatches |
| `escalated` | round budget spent | nothing | `flow resume` or an approved escalation approval |
| `paused` | operator stopped it | nothing | `flow resume` |
| `orphaned` | the run's agents are gone (run archived) | nothing | `flow stop`, or the history record's deletion deletes the file |

Two invariants make the table safe: a transition is written only inside a short lock
(§2.4), and no state re-sends the same text for the same `(head, verdict, spec_id)` — the
`dispatched_*` keys are the memory that survives a crash. The verdict half of that memory is
`verdict_handled_for`: the commit whose answer this flow has already acted on, set by every path that
consumes a verdict and cleared when the HEAD moves. Without it an ACCEPT collected in `idle` would be
re-applied on the following tick and would close the item the tick before had just dispatched.

**An item is closed by its own round (block 44).** The claim records the item whose brief was dispatched (`spec_id`), and the
close reads it back — never "whichever item is active now": the live run closed P2.2 with P2.1's commit, the header went into the
next commit, and P2.3 ("About") was closed with work nobody did. One commit closes one item: a second close on a head that already
closed something is refused — the item is not closed by somebody else's commit, `plan_item_double_close` is journalled once (and
recorded in the plan's conflicts), and the flow carries on. It does not escalate: a historical inconsistency can never be repaired,
so an escalation would make every resumed run escalate again for ever.

**The "pane verdict is not bound" hold has an exit (block 84).** A pane `CHANGES_REQUESTED` says nothing about *this* head — the
capture window still holds earlier rounds — so the flow waits for the notes file that names its commit. That wait had no exit at
all: while the pane kept the old verdict and the counter stayed above the baseline, every tick returned the same hold, `sameHold`
skipped it, and a live run sat sixteen minutes past a deadline that could never fire. The branch now escalates once the round's
deadline passes with no file (`review_timeout`, the last resort), and a file that is there but unusable never reaches it — the
invalid-file handling above has already named it and asked for its one rewrite.

**A notes file is read in either order, and an unreadable one is named (block 83).** The live run of 04.11 held `awaiting_verdict` —
"waiting for its notes file" — for the whole 900-second deadline while the file sat on disk: the reviewer had written
`VERDICT: CHANGES_REQUESTED` on line 1 and its MINOR on line 2, and the parser only looked at the last line. The panel answer puts
the verdict first and the file paragraph asked for it last, so both orders are now accepted (`validateNotesText`: last line, then
first; a `CHANGES_REQUESTED` without a finding is still not an answer), and the prompt says plainly that the file is the reverse of
the answer above — findings first, verdict last. An unusable file is no longer reported as a missing one, and it outranks everything else the state can be waiting for: a pane
verdict printed beside it and an expired deadline alike (the rewrite request is issued before either is looked at). The tick asks
once — strictly — for a rewrite (`review_notes_invalid_retry`); every later look at the same unusable file holds with
`the notes file for <head> is not usable: <reason>`, past the deadline included, instead of escalating on an answer that already
exists.

**An answered review never times out (block 82).** A regression caused `review_timeout` on reviews
whose verdict had been applied: the close was refused (the head had already closed another item), the refusal left the flow in
`reviewing` with the review clock still armed, and fifteen minutes later the ticker escalated a review nobody was waiting for — in
one repeat eleven seconds before the dev's own commit arrived. The refusal now spends the verdict completely: the flow returns to
`idle` and `review_started_at` is `null`, because the next step is a moved head or a dispatch, not an answer. `tickReviewing` also
refuses to time out a flow whose current head has already been answered (`claim.verdict_applied && verdict_handled_for ===
claim.head`) — the state says it, so the safety net is a check and not a guess — which is what keeps a resumed run from re-arming a
deadline on the same head.

**A refused close refuses the close, not the binding (block 81).** A regression dispatched one item's brief, then
refused an ACCEPT on a head that had already closed another item — and the refusal also cleared `active_plan_item` and put the active item back in
the queue. The dev kept working on the brief while `plan.json` held `queued, rounds 0`: every fix round went uncounted, the per-item
cap never fired, and the panel printed `round 7 of 6`. So the refusal keeps the binding of the item the **claim** names (it was just
dispatched and is being worked on) and puts back only a stale one — a refusal that is already history re-queues its item and says
`plan_item_requeued` instead of repeating the conflict. Rounds are counted for the round's owner (`claim.spec_id ?? active_plan_item`)
in `addItemRound` and in the per-item budget check, and a prompt prints the **item's** round against the item's cap, clamped: the
flow's own counter is a separate fuse (`max_total_rounds`) and never appears as `round N of M` with N > M.

**Play/pause is the operator's, and it is the engine's own operation (blocks 49, 51).** Two routes carry it:

| route | body | success | refusals |
| --- | --- | --- | --- |
| `POST /api/flow/pause` | `{ run_id }` | `200 { run_id, flow }` (the `flow status --json` payload) | `404 not_found`, `409 not_pausable` (`done`), `409 already_paused` |
| `POST /api/flow/resume` | `{ run_id }` | `200 { run_id, flow }` | `404 not_found`, `409 not_paused` (it was not parked) |

`error` is a stable code, not a sentence: a client branches on it. The route checks the state and the engine checks it again under the
lock, so the refusal can come from either; both are mapped to this same vocabulary (`not_found`, `already_paused`, `not_paused`,
`not_pausable`) — a sentence in a `400` is not something a button can act on. Both call `pauseFlow`/`resumeFlow` — the same functions the CLI
uses — so the transition table, the parked state and the re-anchoring on resume cannot drift between the two surfaces. While a flow
is `paused` the tick observes nothing and sends nothing; `resume` returns it to the state it was paused from, keeping an answer the
flow still owes (`anchorOnHead` asks the plan whether the bound item is still open, the same question the settle asks).

In the UI the plan dialog's header carries `#plan-play-pause`: the label follows the flow (`Pause` / `Resume`), `aria-pressed` says
which state it is in, and a refusal is shown as the code (`not_pausable`) under the dialog's actions. The button is kept in step by
every state snapshot — an SSE frame that parks the flow from another tab flips it, so a second click cannot answer `already_paused`.
On the card a small glyph beside the plan icon reports the same state (`flow-plan-state`, `data-paused`); the chip stays a label,
and the plan icon stays the only opener.

**The reviewer receives the brief, and judges conformance to it (blocks 61, 62).** A review request carries the round's plan item and the
path to its brief, plus one paragraph of contract: the
verdict answers "does this commit do what the brief requires, no more and no less", a requirement that is not in the brief is not a reason
for a verdict, and a brief that contradicts a general rule is a BLOCKER that quotes the line. Without it the reviewer had only the diff and
the general prohibitions, and filled the gap with its own expectations — it rejected an empty `faq.html` that the brief explicitly asked to be empty.

The path travels **with the round**, in `claim.brief_path`, recorded at dispatch and carried through the review request and the fix rounds:
a plan item's `spec_path`, or the file a spec was read from (repository-relative inside the project, shortened outside it). It has to: a
spec queued with `flow start --spec` or `flow add-spec` has no plan row at all — `claim.spec_id` is `null` by design — so a lookup through
the plan finds nothing, and the prompt for exactly that kind of round arrived with no brief. Older state files read as `brief_path: null`,
and the lookup falls back to the plan, then to the conventional `docs/briefs/<id>.md`. The general rules did not change: secrets, safety and weakened tests are still failures, but they are prohibitions on the work
rather than a licence to invent what the work should contain.

**The panel receives a pointer, not the brief — for a plan item and for a spec alike (blocks 47, 52).** A brief of fifteen to thirty lines pasted into a terminal pushes the input
line out of the detector's window, the Enter is never confirmed, and the round ends in `dispatch_unconfirmed` and an escalation —
measured on three live runs, while a two-line "read `docs/briefs/<id>.md` and carry it out" went through on the first Enter and
produced the work. What is dispatched is therefore a pointer (`renderPointerPrompt`, ≤ `DISPATCH_POINTER_MAX` = 400 characters) that names the brief
file; the body stays in the repository, where the dev and the reviewer read it. There is **one** path for both kinds of dispatch, and no fallback to the body. Which file the pointer names depends on where the brief
came from, and in this order:

1. a **plan item**: its `spec_path`, which the plan mirror stores repository-relative (`docs/briefs/<id>.md`);
2. a spec handed to **`flow start --spec`** or **`flow add-spec`**: the `source_path` recorded when the file was read — the operator's own
   file. It arrives absolute, so a path inside the repository is shortened to its relative form and one outside is shown the way every
   other message shows it, never as a raw `/home/...`;
3. nothing recorded: the conventional `docs/briefs/<id>.md`.

Point 2 is the one that matters in practice: naming the conventional path for a spec that lives elsewhere sends dev to a file that may not
exist. A pointer that somehow exceeds the ceiling is truncated, not replaced by the body.

**An answer that arrives after an unconfirmed send is still the answer (block 47).** `claim.verdict_applied` says the answer was used;
an item still open for that answer proves it was not, and the settle closes it instead of the flow escalating. A dispatch starts its
round with no verdict, so the answer that closed the previous item cannot be read as belonging to the new one.

**A long paste must not hide the composer (block 44).** The input line is found structurally — the marked block above the status
line, whatever its length — and the idle probe falls back to the whole screen when the tail shows neither a busy hint nor a
composer. A composer holding exactly our text gets one more Enter, and if that fails once, `Escape` then `Enter`, the way an
operator unsticks it; only then `dispatch_unconfirmed`.

**The notes file is the source of truth for its round (block 41).** A valid `notes/inbox/<head>-r<N>.md` — or its published
copy under `notes/` — answers the round it belongs to, whatever `state` the flow is in and wherever `claim.head` points: the file
names its own head, and the claim moves there (that is the commit the reviewer actually read). Two live runs broke on the two
halves of this: one had returned to `idle` with `claim.head` still on the commit *before* the one reviewed, the other sat on the
right head with the answer on disk and dispatched its item again. The settle is the first thing a tick does, before the state
machine can ask for another review, and the marker `claim.verdict_applied` does not outrank it — a marker with an item still
open is exactly the close that is owed.

**Claims settle by observation (block 23, D7).** A claim is not a lock on the world: when the round's notes file answers,
or the pane's verdict counter grows, the claim is *stale*, not pending — and the answer is read for the claim's own
`(head, round)` regardless of the state the file is in, because a review claim is written while the flow is still `idle`
or `fixing`. Settling does not re-run the tick from the pre-dispatch state (that could produce a second request); it applies
the round that was already asked for — the tick settles it with the decision it would have
taken anyway (`settled_by_observation`), and only a claim nothing observes waits for `PENDING_TTL_SEC`. The decision is
"changes the state on disk", not `kind: 'none'`, because `flow_done` is also a `none`.

**A valid notes file is evidence (D8).** The evidence rule exists to reject a one-second ACCEPT typed into a pane. A file
carrying `VERDICT:` is a record the reviewer chose to write, so it counts on its own (`notes_accept_verified`); the pane
path keeps the older, stricter rule (time plus a finding).

**A send is confirmed by what the pane shows (D9).** "Became busy within N seconds" is one witness among others; the others
are the composer no longer holding our text and the pane's ledger having grown. A provider that prints its busy marker late
— or never — used to look like a failed dispatch while the agent was already running the prompt.

**Documents are not work (block 22, D6).** A commit is what the flow reviews, and the engine cannot know what a commit
*means* — so it asks git what it touched. A range that changed only the imported plan document or `docs/briefs/` is a
document commit: the tick re-anchors `claim.head` on it, writes one journal line (`head_reanchored`), and asks for no
review. That is what happened on the sandbox, where the plan and a brief were committed after `flow start` and the flow
spent a review round — and a fix round — on documentation while the item it was supposed to build never started. The
same rule backs two operators' paths: `flow plan import`/`attach` re-anchor after they write, and `flow resume` re-anchors
on the current HEAD, because a new working spell starts from what is already on disk. An unreadable range is treated as
work — the safe side is a review nobody needed, not a commit nobody saw.

**The table is code, not prose (block 07).** `FLOW_TRANSITIONS` in `src/core/flow.ts` lists the
allowed target of every state, `assertTransition` refuses anything else with the state named
(`cannot pause a flow in state done (this flow is closed; start a new one with \`flow start
--replace\`)`), and both the operator commands (`applyOperatorTransition`) and the engine's own
writes (`applyDecisionToState`) go through it. `done` is terminal: no pair leaves it. A paused flow
records `paused_from` and `paused_at`, and `resume` returns it there — never to "the beginning".
Pausing drops an unsettled claim, so a resume cannot inherit a send that would later escalate.

**The journal.** The `log` array *is* the journal `flow logs` prints: a ring buffer capped at
`FLOW_LOG_LIMIT` (50) entries, each `{ at, event, detail }` where `detail` is the reason, the HEAD
prefix, the block id or a short refusal — never a prompt body and never an absolute path. Events a
reader will meet: `flow_started`, `flow_paused`, `flow_resumed`, `flow_stopped`, `flow_orphaned`,
`dispatch_claimed`, `dispatch_refused`, `dispatch_unconfirmed`, `request_review`, `dispatch_fix`,
`dispatch_spec`, `spec_queued`, `escalate`.

**Rules that make the store safe (3.1–3.4):**

- **Atomic and private, with no fallback**: temp file + rename, mode 0600, following
  `src/core/runs.ts:117`–`:123` (which has no fallback). Deliberately **not** the
  `src/core/store.ts:21`–`:31` variant: its `catch` writes the target file directly, so a crash
  during that fallback leaves torn JSON where a reader expects a whole document. For a flow file
  a failed rename must fail the save, and the caller reports it — losing one tick is cheaper than
  losing the state.
- **Locked, but never across a send**: state transitions use the existing global lock
  (`withRunsLock`, `src/core/runs.ts:82`) in short claim/settle sections, the paste itself happens
  outside it — `withRunsLock` is not reentrant and `sendText` takes it internally (§2.4) — and the
  act is serialised by the *dispatch gate* instead (`src/core/flow-dispatch-gate.ts`). Two lock
  domains, one ordering: **gate → runs lock**, never the reverse. The runs lock stays coarse but
  correct for a 25 ms section; the failure mode of holding it across a send is a self-deadlock, not
  a slow tick.
- **Idempotent by construction**: every dispatch carries an `op_id` and is keyed on
  `(target, kind, head, verdict, spec_id)`, recorded *before* the send and settled after it, so a
  second ticker cannot re-send the same request and a crash cannot lose it silently.
- **Self-healing reads**: missing fields fall back to defaults; a damaged file is reported as
  `flow state is not valid JSON: <path>` by `flow status <id>`, and the plain listing prints a
  `corrupt <path>` row instead of hiding it — a dashboard skips it so one bad file cannot break
  the board, but a human always sees that it exists. `flow stop <id>` deletes a corrupt file by
  id, since it can never be read again.
- **The budget is cumulative** (`max_rounds` → `state.rounds_total`): it counts fix dispatches
  for the whole flow and is *not* reset when a new HEAD goes to review. A separate
  `reviews_this_head` counter bounds re-reviews of one HEAD. `resume` resets `rounds_total`
  explicitly and logs that it did — a human granting a new budget is a decision, not a side
  effect of a commit.
- **One active flow per run** in v1. "Active" means a flow attached to a live run in any status
  except `paused`/`escalated`/`orphaned`; those three still occupy the slot while the run is
  live (a second `flow start` is refused), and `orphaned` flows never block a fresh start on a
  *new* run. Two flows over the same run would write into the same panes and both claim the
  HEAD.

### 3.5 What block 03 ships, stated against the table above

The engine landed first as the smallest honest subset: **five** statuses
(`idle`, `reviewing`, `fixing`, `escalated`, `done`), the cumulative budget, the claim and the
verdict counter. The mapping to §3.4, so the next block does not have to guess:

| §3.4 status | this build |
| --- | --- |
| `idle` | `idle` — waiting for the dev's next HEAD |
| `reviewing` | `reviewing` |
| `fixing` | `fixing` — a fix round was dispatched, waiting for the new HEAD |
| `accepted` | `done` — ACCEPT and no queued block; nothing is sent, the flow stops |
| `escalated` | `escalated` — the round budget is spent; an approval pickup is not wired yet |
| `dispatching` / `dispatch_unconfirmed` / `paused` / `orphaned` | **not yet** — a dispatch in flight is the `pending` claim on the state, not a status of its own (§2.4, shipped in review round 4) |

What is deliberately *not* in this build, and must not be assumed by the next block:

- the `pending`/`op_id` claim (§2.4) **is** in the build: a tick writes the dispatch it is about
  to send before it pastes, a tick that finds an unsettled claim does nothing, and a claim nobody
  settled within `PENDING_TTL_SEC` escalates with `dispatch_unresolved` instead of being re-sent.
  A status called `dispatching` would be a second way to say the same thing, so there is none;
- `dispatched_specs` and the verdict baseline still stop a duplicate *block* dispatch after a
  settle, which is what covers the case where the claim is already gone;
- an ambiguous paste (the text landed, the submit was not confirmed) consumes the verdict and logs
  `dispatch_unconfirmed`, but has no status of its own: the next tick sees the consumed baseline
  and does not paste again, and a human reads the log;
- `paused`, `orphaned`, the `flow-escalated` approval and the `add-spec` CLI arrive with the
  surfaces and the approval pickup, so a flow file is written by the engine's tests and by the
  next block, not by a command yet.

The review **timeout** is implemented, because "wait for a verdict" without a deadline is a flow
that hangs on a crashed reviewer: `review_started_at` (epoch ms) is stamped by the review request,
`review_timeout_sec` defaults to `REVIEW_TIMEOUT_SEC` (900, §3.1) per flow, and a tick that finds no
new verdict past the deadline moves to `escalated` with reason `review_timeout` — no send, no round
counted, a human decides. The deadline is evaluated **before** the blind spots a tick may have: an
unreadable reviewer pane, and an unreadable HEAD. Both are ways a hang presents itself, so neither
may extend a deadline that has already expired; before it expires they still hold the flow, and
`idle`/`fixing` keep refusing to act on a HEAD they cannot read. A state that carries no clock (written before the field existed) is
stamped on the first pass instead of waiting forever, and a dispatch that was not confirmed keeps
the running clock rather than restarting it.

One consequence worth stating plainly: a fix or a block is dispatched **only** into a pane the
gate classified as `idle` on this tick, and a review is requested only when the dev's own pane is
idle and the tree is clean — reviewing a commit the dev is still building on spends a round on a
moving target.

---

### 3.5 Evidence and readiness (block 10)

Two rules that came out of two live incidents on 2026-11-01, and that the engine has to enforce itself
because a human watching the pane is exactly what the pipeline is meant to replace.

**A verdict needs evidence.** A reviewer that had lived sixteen hours answered `ВЕРДИКТ: ACCEPT` in one
or two seconds, with no tool call, three times in a row; the engine would have closed the plan on it. So
before a verdict is applied, the tick measures three numbers — `elapsed_ms` since the review request,
`notes_findings` / `notes_bytes` of the round's notes file, and `pane_tool_lines` as a support signal
only — and accepts the answer when **both** halves hold:

- `elapsed_ms >= review_min_seconds * 1000` (`0` disables only this half), and
- at least one `BLOCKER|MAJOR|MINOR` line, **or** an explicit "no findings" statement *in a notes file* —
  a bare ACCEPT in a pane is never admissible, because that is the shape the stamping took.

The evidence counts the findings either channel produced: the notes file when it answered, **and** the
finding lines scraped from the pane when it did not — "no notes file" is not "no review". The record of a
round is published only when the tick **accepts** its answer: a rejected (too fast, no findings) file keeps
its staging copy and writes nothing, so the reviewer's second answer to the same `(head, round)` can become
the record instead of being shadowed by the rejected one.

**An answer is consumed once.** A file answer is bound to `(head, round)` and therefore fresh without the
pane's verdict counter — but the state also records `answered_round`, the key a dispatch was built from.
`dispatch_unconfirmed` releases the claim while keeping the staging file, and without that record every
following tick rebuilt the identical fix prompt and pasted it again (a duplicate a reviewer caught in the
fleet). A *refused* dispatch (`target_not_ready`, `busy`) does not set it: nothing was pasted, so the round
is still the reviewer's to answer and the next tick may dispatch. A new commit changes the key, so the next
round starts clean without any cleanup step.

The head check outranks this one: a head that moved is a fact about the repository, not about the reviewer.
Checking freshness first held the tick in `awaiting_verdict` after an `dispatch_unconfirmed`, so the dev's
new commit went unseen until the review timeout escalated the flow; the moved head now always re-requests
the review for the new commit.

A rejected verdict does not touch the claim. The journal gets `review_unsubstantiated` with the numbers
(`elapsed=2s notes=0/0b tool=0`), `unsubstantiated_attempts` in the state goes up, and the flow re-requests
the review **once** with a prompt that says the previous answer was rejected and what has to change. When
the counter passes `review_evidence_retries` (default 1) the flow escalates with the same reason and a text
a human can act on ("the reviewer is not reviewing: …"). A substantiated verdict resets the counter, so
every round gets its own allowance.

**A pane must be ready before it is written to.** A freshly added Codex agent gave no busy signal for 45 s;
the supervisor called the dispatch failed — after pasting into a composer that did not exist yet. And a pane
in tmux copy mode ate the Enter. So the dispatch path now, in `runtime.sendWhenIdle`:

1. cancels copy mode (`send-keys -X cancel`) and re-reads the pane; still in copy mode → `target_not_ready`;
2. requires the provider's **composer** hints on top of the idle input box (`Ask Codex to do anything` /
   `← for agents`; Hermes `ctx --` / the `☤` status line); a provider with no verified hints keeps the older
   idle-only gate;
3. reads the composer: empty → paste; exactly our pending text (normalised) → one Enter, **no second paste**;
   anything else → `composer_dirty`, which escalates and pastes nothing — a blind re-paste is how nine copies
   of one prompt ended up in one pane;
4. waits for the busy marker inside `dispatch_confirm_seconds` (default 90) instead of a fixed nap, and if
   the pane never turns busy, presses Enter again **only** when the pane right now reads positively idle
   *and* ready (an `unknown` pane takes no keystroke at all) **and** the composer still holds exactly our
   text.

Both thresholds are global config keys (`review_min_seconds`, `review_evidence_retries`,
`dispatch_confirm_seconds`), so they are visible in `reevesagents config`, the MCP `get_config`, the TUI
settings and the Web config panel without a per-flow flag.

### 3.5b Dispatch confirmation: what `pane_changed` means (block 20)

A send is not "typed and done". `sendWhenIdle` types the prompt, waits for the paste to settle, presses Enter, and then
waits inside `dispatch_confirm_seconds` (90 s, polled) for the pane to show the provider's busy hint. Everything that
happens before that hint is a guess, and the guesses are named:

| outcome | what was seen | what the flow does |
| --- | --- | --- |
| `sent: true` | the busy hint appeared within the window | the round (or the fix) begins |
| `composer_dirty` | the composer held text that is not ours | nothing is pasted; the flow escalates, a human reads the pane |
| `pane_changed` | the pane stopped reading `idle` right before the Enter, and the composer did **not** hold our text | the claim is released and the next tick retries when the pane is free |
| `unconfirmed_paste` | the Enter never started a turn and the composer still holds our paste (the exact text or our collapsed marker) | nothing was submitted, so **no round exists**: the claim is released, `dispatch_retry_enter` is journalled, and the next tick presses Enter only — three attempts, then a human (block 69, §3.6c) |
| `unconfirmed` | the Enter went in, the busy hint never came, and the composer no longer holds our text (a second Enter, only while the text is still ours, did not wake the pane either) | `dispatch_unconfirmed` in the journal; for a review request the round still starts (§3.6b) |

**What "our text" looks like in a real composer.** Not what we typed. A live Codex pane renders a long paste on one
line and cuts it (`› Review commit d096765…`), and folds a very long one into `[Pasted Content 1020 chars]`. Exact
equality with the prompt therefore never holds there, and the check that required it reported `pane_changed` for a
paste that was sitting in the box — the live run of 2026-11-02 did exactly that. `composerHoldsOurs` accepts three
shapes: the exact text, the paste placeholder, and a visible prefix of at least 32 characters (the floor keeps a bare
`› ` from matching). The placeholder is a *collapsed* paste — it no longer carries the text, so it counts as ours only
while a paste of ours into that pane is recent (`dispatch_confirm_seconds`, refreshed whenever the composer is read as
ours). The stamp may come from this process's map or from the record a caller persisted, but the window is the same for
both: a record older than `dispatch_confirm_seconds` is not evidence any more. Without that limit a marker somebody else
pasted would be submitted as our prompt (block 69).

**`pane_changed` is not `unconfirmed`.** The first is the pre-Enter refusal: the pane moved on, the composer did not
hold our text, and **nothing was submitted** — so no round exists, the decision is not consumed, the claim is released
and the next tick asks again (the Enter goes in without a second paste, because our text is still in the box). The
second is post-Enter ambiguity, and a review request there still starts its round. Conflating them cost the live run a
review: the request was consumed as if it had been delivered, the reviewer had never received it, and the flow waited
for notes that could not arrive. Block 69 split the ambiguous case in two: a box that still holds our paste is
`unconfirmed_paste` (nothing was submitted, no round exists), and only a box that no longer holds it stays `unconfirmed`.

**Why Codex needs the composer test and not a longer timeout.** On this machine a Codex pane redraws while our paste
settles: the frame reflows, the busy probe sees a half-drawn `Working` line, and the old code called that
`pane_changed` — leaving a perfectly good prompt sitting in the composer until a human pressed Enter (D2 of the live
run). Waiting longer does not fix that, because the pane is not late, it is *different*. So the decision before the
Enter is made on the composer, never on the busy probe: exact text (normalised) in the box means our paste landed and
one Enter is all that is missing; anything else means the pane moved on and the send is refused. This is not a blind
retry — a blind retry types the prompt again, and nine copies of one prompt in a box is how a queued Enter answers
something nobody asked for. One paste, at most two Enters, both of them justified by what the box holds.

### 3.6b An unconfirmed review request is still a round (block 20)

"Not confirmed" is not "did not happen". The reviewer may be working on the commit we pasted and answers by writing
`notes/inbox/<head>-r<N>.md`; a flow left in `idle` with `review_started_at === null` never reads that file — notes are
read only in `reviewing`, and the next tick answers `head_unchanged` — so the answer is lost and the work is repeated
(D1 of the live run). An unconfirmed `request_review` therefore applies its transition and its clock exactly as a
confirmed one would; what it does not do is paste again, because the claim is consumed in that write and the claim is
what a paste needs. A fix round keeps the older rule: it does not advance, and a human reads the journal line.

**An unconfirmed *paste* is not a round (block 69, D1 amended).** The live `flow-finish` run of 2026-11-03 put a 1510
character review request into the codex composer, the single Enter never started a turn, and `applyUnconfirmedDispatch`
spent the round anyway: the flow went to `awaiting_verdict`, read a `CHANGES_REQUESTED` from the scrollback of an older
commit three minutes later, and dispatched a fix for a review nobody had made of that head. Two facts separate that case
from the "still a round" rule above: the prompt was *still in the box* (nothing was submitted), and the verdict it read
was not bound to the commit. So a paste that is still there answers `unconfirmed_paste` and the flow keeps its round; a
send whose text is gone but whose busy hint never came keeps the older rule unchanged.

### 3.6c One driver of the composer, and a verdict that names its commit (block 69)

- **Bracketed paste.** `pasteTextToPane` uses `tmux paste-buffer -p`, so the provider receives the prompt as one paste
  instead of a stream of keystrokes. Without it codex renders the whole request into its input box, folds it into
  `[Pasted Content N chars]`, and a single Enter does not submit it.
- **Three Enter retries, then a human.** A dispatch that answers `unconfirmed_paste` is journalled as
  `dispatch_retry_enter ... attempt N/3`, the claim is released, and the next tick presses Enter without pasting again
  (the composer still holds our text, so `sendWhenIdle` sends the keystroke only). After the third attempt the flow
  escalates with `review_dispatch_unconfirmed`: the prompt is in the pane and only a human can submit it.
- **The paste outlives the process.** Every scheduled tick is a new process, so the runtime's in-process paste map is
  empty by the time the retry runs — a collapsed marker would look like somebody else's text and the tick would refuse
  as `composer_dirty`. The flow therefore writes `dispatch_paste: { agent, head, at }` into its own state on every
  `unconfirmed_paste`, and `ports.send` carries it back into `sendWhenIdle`. For an ordinary retry, the timestamp is still
  bounded by `dispatch_confirm_seconds`; `at` is refreshed whenever the composer is re-read as ours, which keeps a 60 s tick
  well inside the 90 s window. For an expired pending claim, the runner also checks the recorded agent and head against the
  live pane before choosing recovery, then caps the recovery send at one Enter. `sendWhenIdle` still validates the composer
  before pressing that key; if ownership cannot be confirmed, it refuses rather than pasting again. The record is dropped
  as soon as the dispatch settles, and it authorises nothing for a different head.
- **A non-ACCEPT verdict must come from the file.** The pane capture still holds the verdicts of earlier rounds, and
  `claim.verdict_count` is a counter, not a binding: when one more verdict line appeared in the window it was applied to
  whatever head the flow was on. A `CHANGES_REQUESTED` read from the pane is therefore refused (`hold awaiting_verdict`
  with the reason); only the notes file the prompt asked for names the commit it judged. A pane ACCEPT is still accepted
  — it closes work and the head plus the baseline already pin it down.
- **The answer is found by its commit, not by the round counter.** `readRoundNotes` reads the round the prompt named and,
  when that file is missing, the newest file of the *head* — `<head>-r*.md`, staging first, durable second. A counter
  that moved without a review (a phantom fix, an operator's retry) used to send the reader to a file nobody had written
  while the answer sat next to it (the live `6f25848`). The journal and `answered_round` carry the file's own reference.
- **The inbox exists before the prompt names it.** Observing a flow with a valid head creates `notes/inbox` (0700), so a
  prompt never names a path whose parent is missing — `flow start --replace` removes the whole notes directory.
- **The fact is visible.** `flow status` prints `dispatch unconfirmed — <reason>` and `/api/state` carries it as the
  flow's attention (`dispatch_unconfirmed`, red chip). Until block 69 only the journal knew, so a flow whose prompt was
  never submitted looked healthy.
**Evidence counts the file, not its finding lines (D3).** The evidence rule measured `notes_text`, which is the filtered
finding lines — so a 16-byte `VERDICT: ACCEPT` with `no findings` measured `notes=0/0b` and the first honest answer of a
fast reviewer was rejected as unsubstantiated. The observation now carries the whole text of the round's file
(staging first, durable second) for evidence, while the prompt and the journal keep the findings.

### 3.6d One prompt, one line, and up to three Enters (block 75)

The live `fix_dispatched` of 2026-11-03 left its prompt in the hermes composer: the engine recorded `dispatch_refused
pane_changed` at 17:38:55, the first Enter only *closed* the paste, and a second Enter two seconds later — a human's — started
the turn.

- **The prompt leaves as one line.** `pasteTextToPane` flattens it (`flattenPrompt`: CR and LF become spaces) at the moment of
  the paste. Briefs, review notes and criteria live in files and the prompt is a short pointer, so nothing is lost; a
  multi-line bracketed paste arrives as one block and a provider's first Enter closes it instead of submitting. The templates
  (`renderReviewPrompt`, `renderFixPrompt`) stay multi-line — they are what the journal and the tests read.
- **A swallowed Enter is retried, up to three.** After the paste and `pasteSettleMs` the engine presses Enter, polls for the
  turn (`waitForBusy`) and, while the fresh frame shows no busy marker and the box still holds exactly our prompt, presses again
  — three Enters per send at most, never a second paste. The decision is taken where the ownership of the text is known: a
  `busy` marker is a turn already running (the key would interrupt it), a box holding somebody else's text is not ours to
  submit, and a copy-mode pane that survives its cancel cannot be submitted at all — but `idle` is *not* required, because a pane
  whose composer holds our prompt and shows no turn is precisely the case this loop exists for (block 76, replacing block 75's
  `idle` rule).
- **Copy mode is recovered, not unknown.** A pane in tmux's copy mode scrolls instead of typing and tmux eats the Enter, so a
  prompt in it never submits; on 2026-11-03 a dispatch sat that way from 18:27 to 19:38 while the observation reported `unknown`.
  The observation path (`paneBusy` → `inspectAgentPane`) asks tmux itself (`#{pane_in_mode}`), cancels the mode once, re-reads
  the frame and classifies it again; `unknown` remains only for a pane that is still in the mode afterwards. `sendWhenIdle`
  shares that path instead of carrying its own copy of the cancel.
- **The repeat is on the record.** `sendWhenIdle` reports `enter_retries`, and the runner journals one `submit_retry enter <n>`
  line per repeat with the head the prompt was for. Three Enters without a turn fall through to the existing
  `dispatch_unconfirmed` escalation — no new mechanism.
- **The composer comparison ignores whitespace.** A pane wraps a long prompt by breaking a word, which inserts a space that was
  never typed; comparing with whitespace removed is what keeps a wrapped prompt reading as ours (the pre-Enter check called one
  `pane_changed` for exactly that reason).

### 3.6e The engine never reviews its own mark commit (block 77)

A live `flow-a` run of 2026-11-03 marked A2 (`chore(flow): mark A2 done in the plan`, `39a9ffa`), re-anchored onto it, and then asked
a reviewer to read that very commit — `review rejected as unsubstantiated`, `fix_dispatched 39a9ffa` — spending a round on its own
bookkeeping. The commit was left dangling: `2fc1488` marked the same item on the same parent.

- **The mark commit is bookkeeping, not work.** `headIsDocsOnly` asks git for the files of the one commit the flow is on; when they
  are all plan or brief paths, `fixDispatch` refuses (`fix_refused docs_commit`) and no round is spent. The head that is re-anchored
  onto is then the baseline, not a subject.
- **A verdict read on the engine's own mark is not an answer.** `headIsMarkCommit` (docs-only *and* the mark subject) drops a pane
  verdict read on that commit, puts the verdict counter back where the re-anchor left it and journals
  `docs_commit_verdict_ignored <sha>` once — so an ACCEPT or a CHANGES_REQUESTED about a checkbox tick cannot close an item on a head
  nobody reviewed. A human's documentation commit is still work: its verdict is honoured, only a fix against it is refused.
- **The mark is idempotent by head.** `markPlanItems` reads the item ids already named by `chore(flow): mark … done in the plan`
  subjects reachable from HEAD and skips them, so the branch cannot grow a second mark for the same item on the same parent.
- **The item closes on the dev's commit.** The plan row records `head` = the dev's commit; the mark commit is what the baseline
  moves to afterwards, and nothing is ever asked of a reviewer about it.

### 3.6 Starting the plan from `idle` (block 19)

`planNext` used to be reached **only** from `planAcceptDecision`, and `tickIdle` returned `head_unchanged` on its first
line. Together those two facts made the first item of a freshly imported plan impossible to start: no dispatch → no
commit → no review → no ACCEPT → no picker. The sandbox showed exactly that — `decision: none head_unchanged` on a flow
whose plan reported `next P1.1.1 ready`.

`tickIdle` now consults a bootstrap branch when, and only when, the head has not moved:

| order | condition | decision |
| --- | --- | --- |
| 1 | a new head | `request_review` for it — the older promise wins, the plan never jumps over a commit |
| 2 | a block queued with `flow add-spec` | `spec_dispatch` (same precedence as after an ACCEPT) |
| 3 | a plan item with a brief, nothing `in_work`/`reviewing`, no active item | `plan_item_dispatched` through `planItemDispatch`, i.e. the same claim → act → settle path |
| 4 | nothing to start | `head_unchanged` — a hold per tick would drown the journal |
| — | dirty tree, pane not positively idle, or an item already active | `hold` (`tree_dirty` / `dev_busy` / `dev_pane_unknown`), and nothing is pasted |

`needs_brief`, `blocked_owner` and `in_flight` deliberately do **not** turn into holds or escalations here: they are
states of the document, reported by `flow plan status` on every read, and holding on them from `idle` would repeat one
line every tick while letting a ready item later in the document be picked over a blocked one. Idempotence comes from
the claim, not from a second flag: the tick after a dispatch sees `active_plan_item` and holds.

`flow plan next` is now strictly a **read**: with the picker reachable from `idle`, queueing the brief through the CLI was
a duplicate path with its own failure modes (a brief whose id differs from the item left an off-plan spec that then
outranked the plan). The claim protocol is the only sender, and the command says so — `ready for dispatch`, plus a line
stating that nothing was sent. `--dry-run` is accepted and changes nothing.

An `in_work` or `reviewing` plan row is not sufficient proof of a live round: it must match `claim.spec_id` (or a
legacy flow still in `reviewing` with a non-null claim head and no `spec_id`). A stale reviewing row with no claim is
returned to `queued`; if its head is null and the imported document has a `ticked_by_hand` checkbox conflict, it is
closed through the normal ACCEPT plan mutation using the observed HEAD. A contradictory checked row with a non-null
head gets a detailed `plan_in_flight` hold and escalates as `plan_item_stale_in_flight` after 15 minutes. ACCEPT notes
references are consumed even when the accepted item waits behind a valid in-flight row, so the same file cannot re-run
the close on every tick.

### 3.7 Durable incidents, agent questions and interrupted sends

The flow state machine still decides what work can advance. Incident reconciliation records conditions that need attention in
`~/.reeves/flows/<run-id>/incidents.json`; it does not send a prompt, press a key, edit the project or repair the condition itself.
The flow log records incident open/resolve events for history, while `flow status` and the run attention surfaces show incidents that
are still open.

Incident identity is deduplicated per flow episode, kind and plan item: `(flow, episode, kind, item)`. Repeated observations update
the same row's `count`, latest evidence and `last_seen`, rather than opening a new incident each tick. Current signals include
`agent_question`, `dev_stalled`, `pane_unknown`, `dispatch_unconfirmed`, `review_timeout`, `rounds_exhausted`,
`plan_item_stale_in_flight` and `unknown_hold`.

Severity controls who owns the next action:

- A `warn` starts with the orchestrator as owner. Examples include an agent question, an idle dev with a dirty tree, or a pane that
  remains unreadable after its grace period.
- A `blocker` also starts with the orchestrator, but has a ten-minute ACK deadline. If it is not ACKed by then, ownership moves to
  the human and the engine creates an approval. Review timeouts, spent round budgets, unresolved dispatch delivery and stale
  in-flight plan rows use this route.
- `claim` assigns an incident to the orchestrator. `ack` records that the orchestrator has accepted responsibility and changes its
  status to `acked`; it remains open and is not thereby fixed. `resolve --note` is the explicit resolution and requires a non-empty
  note.

On a later live observation, an incident whose condition is no longer signalled is marked resolved automatically. Parked flows are
not observed for condition clearing, and an escalated blocker remains visible until it is handled. A resolved episode is not reopened
as a second incident for the same dedupe key.

An agent question is durable flow state as well as a warning incident. `flow status` prints `agent question <agent>: <text>`, and a
plan item waiting on the answer is marked `blocked_owner` with reason `agent_question`. The engine waits for the human to answer in
the agent pane through the ordinary interaction surface; it never sends a guessed answer or automated keys. When the pane is
confirmed working or idle again, the question is recorded as answered and the item returns to work. An unanswered question escalates
once as `question_unanswered` after twenty minutes.

Dispatch recovery preserves the distinction between text that is still in our composer and a send whose delivery is ambiguous.
`submit_retry` records an additional Enter within a send when the composer still proves it holds our prompt. If an interrupted
dispatch is recovered across ticks, `dispatch_retry_enter` records the Enter-only retry; the recorded prompt is not pasted again,
and recovery is bounded to one Enter. `dispatch_unconfirmed` means the send did not produce confirmation; `dispatch_unresolved`
means an expired pending claim has ambiguous delivery and needs a human to inspect it. A `flow tick --all` pass may send at most
one prompt, then observes the remaining flows without sending.

## 4. How it meets the surfaces

### 4.1 CLI (`src/surfaces/cli/flow.ts`, registered in `index.ts:41`–`:71` so `--help` order stays intentional)

Planned shape and what ships today (`shipped` = in this branch, `planned` = not written):

```
reevesagents flow start  --run <id> --dev <agent> --review <agent>                # shipped (round 4)
    [--repo <dir>] [--max-rounds 6] [--review-timeout 900] [--review-prompt-template <text>] [--spec <file…>] [--replace] [--json]
reevesagents flow status --run <id> [--json]                        # shipped
reevesagents flow tick   --run <id> [--json] [--dry-run]            # shipped
reevesagents flow add-spec --run <id> [--file <spec.json…>] [--markdown <file…>] [--json]  # shipped
reevesagents flow drop-spec --run <id> --id <spec-id> [--reason <text>] [--yes] [--json]  # shipped (block 65)
reevesagents flow pause  --run <id> [--json]                        # shipped
reevesagents flow resume --run <id> [--json]                        # shipped
reevesagents flow stop   --run <id> [--yes] [--json]                # shipped
reevesagents flow logs   --run <id> [-n N] [--json]                 # shipped
reevesagents flow notes  --run <id> [--head <sha>] [-r N] [--json]  # shipped (block 09)
reevesagents flow incidents list --run <id>                            # shipped
reevesagents flow incidents claim --run <id> --incident <id>           # shipped
reevesagents flow incidents ack --run <id> --incident <id>             # shipped
reevesagents flow incidents resolve --run <id> --incident <id> --note <text> # shipped
reevesagents flow tick   --all [--json] [--dry-run]                 # shipped (block 15): one pass for cron
reevesagents flow plan   --run <id> [--json]                        # shipped (block 12)
reevesagents flow plan import --run <id> --file <path> [--dry-run]   # shipped
reevesagents flow plan attach --run <id> --item <id> --spec <file> [--queue]  # shipped
reevesagents flow plan status --item <id> [--run <id>] [--json]      # shipped
reevesagents flow plan set   --run <id> --item <id> --status <s> [--yes] [--note <t>]  # shipped
reevesagents flow plan next  --run <id> [--json]                     # shipped (block 13); reads only (block 19)
reevesagents notifications list [--run <id>] [--unread] [--limit N]  # shipped (block 14)
reevesagents notifications read [--seq N]                            # shipped
```

`start` is the only way a flow is created (§4.6): it resolves the run and both agents, refuses an
agent that belongs to another run, refuses a second flow on a run with an active one, and replaces a
closed one only with `--replace`. It writes the file and sends nothing.

`add-spec`, `drop-spec`, `pause`, `resume`, `stop` and `logs` are the operator's controls (block 07), and all of
them live in `src/core/flow-control.ts` so the CLI and the MCP cannot drift: `add-spec` validates
every file before it takes the lock (one bad path queues nothing), `--markdown` is the explicit
unstructured downgrade and prints a warning, `drop-spec` removes a queued block the engine never sent
(needs `--yes`; a dispatched block cannot be dropped, because the record of that send is what keeps it
honest), `pause` parks the flow and drops an unsettled claim,
`resume` returns it to the state it was paused from (an escalated flow gets a fresh budget, logged),
`stop` needs `--yes` and closes the flow as `done` with a reason, and `logs` prints the bounded
journal tail. None of them sends into a pane.

`status` and `tick` take the run id (`--run`, unique prefix accepted) because a flow is keyed by
its run; the flow file itself is `~/.reeves/flows/<run-id>.json`.

Conventions taken from the neighbouring command files: `resolveRun`/`resolveAgent` for
prefix matching (`src/surfaces/cli/helpers.ts:7`, `:17`), `requireDestructiveConfirmation` for
anything irreversible (`:31`), `console.error(message)` + `process.exit(1)` for a clean
failure (`src/surfaces/cli/agents.ts:54`–`:55`), and stable `--json` payloads (`:117`).

`--json` output is a published surface, so it follows the record rules:

- secret-looking values pass through `redactSecrets` (`src/core/redact.ts`, already applied to
  agent tasks at `src/core/runs.ts:222`). That covers more than the log: a queued block's **title**
  is user text and goes through the same redactor in the payload and in the MCP answer, while the
  flow file keeps the author's text — the payload is a view, the document is the record;
- the review prompt template is **summarised** (length + whether the `{{HEAD}}`/`{{COMMITS}}`
  tokens are present), never dumped: its text is repository-authored and may carry private
  instructions. The payload field is `review_prompt_template: { "length": n, "has_head": bool,
  "has_commits": bool }`, or `null` when the flow uses the fixed prompt; CLI `--json` and every MCP
  flow answer build it with the same helper (`reviewPromptTemplateSummary`);
- paths: the flow file stores absolute paths because git needs them, but **every payload renders
  them home-shortened** — anything under `$HOME` prints as `~/…`, so a transcript never carries
  `/home/<user>/…`. A path the caller passed is echoed the way the caller wrote it (a relative
  argument stays relative), never silently expanded. An **error** is stricter, because a host may
  quote it verbatim: `displayPath` renders a path under `$HOME` as `~/…` and a path outside it as its
  last component only (`run-1.json`, never `/srv/deploy/registry/flows/run-1.json`), since the parent
  chain of an outside path is deployment layout the reader did not ask for while the component still
  names what failed. Errors are covered by the same rule: a spec
  file that cannot be read is named `~/…` in the message, because an MCP host quotes that message
  into its own transcript. The rule covers **error messages** as well as
  payloads: `flow status` on a damaged file names it as `~/.reeves/flows/<id>.json`, and
  `src/utils/paths.ts` is the single implementation both sides use, so the shorthand cannot drift
  between the store that knows the path and the command that prints it. An fs failure is reported
  by its error code (`ENOENT`, `EISDIR`), never by the raw message: node embeds the absolute path it
  failed on — including the `.tmp` name — and repeating that would undo the shorthand in front of
  it. If an error carries no code, its text is cut at the first path separator and marked `<path>`;
  scrubbing word by word is not enough, because a path may contain spaces.

The same payload shape feeds the MCP tools, so both surfaces obey one redaction rule.

### 4.2 TUI

- **Runs list**: one derived flow badge per run row, computed the same way the run status is
  derived today (`src/surfaces/tui/screens/Runs.tsx:111`–`:115` maps `computeRunStatus`,
  `src/core/runs.ts:373`). Nothing is stored in the record.
- **Run page**: a `Flow` section beside `Actions`/`Lifecycle`
  (`src/surfaces/tui/screens/run/Run.tsx:196`, `:229`): status, rounds, HEAD, queue depth,
  last event, and the actions the CLI already offers.
- Copy goes through `translate()`; new keys `flow.*` in `locales/en.ts` and the nine other
  locales.

What the runs list ships (`src/core/flow-view.ts` + `src/surfaces/tui/screens/Runs.tsx`): one
badge per run row read from the flow file on every tick — `flow: review (2/6)` where the row has
room, the bare `flow: review` below ~96 columns so it cannot wrap the row at 80x24, and
`flow: escalated` / `flow: done` without a ratio because the budget is spent or irrelevant. A run
without a flow has no badge at all.

Attention reuses the product's existing warn signal instead of adding a widget: an `escalated` flow,
and a `reviewing` flow past `review_timeout_sec`, colour the badge with `colors.status.warn`, add an
`attention` counter to the frame header and a `needs attention` legend entry. Both are computed on
read (`flowBadge(state, now)`) with the same `>= timeout` comparison the tick uses, so the badge can
never claim "overdue" while the engine still waits. Nothing is written to `task_status` or any other
lifecycle field: `test/screens/FlowBadge.test.tsx` renders an escalated flow, swaps it for a closed
one, and asserts both the badge going away and the run/agent records being byte-identical.

### 4.3 MCP — full control, with an explicit contract amendment (D3)

The owner's decision: an MCP host must be able to *drive* a flow, not only read it. That
changes a written contract, so the change is deliberate and recorded:

- Today `src/surfaces/mcp/server.ts:1`–`:14` and `.github/CONTRIBUTING.md:59` say the MCP stays
  flat: *"no roles, autonomous loops, or coordination protocol"*. The amendment keeps the
  spirit and narrows the letter to **no implicit loops**: the server never starts a timer or a
  loop of its own, every step is an explicit call by the host, and the flow engine owns the
  loop. `.github/CONTRIBUTING.md:59`, the `server.ts:1`–`:14` header and `docs/mcp.md` are
  edited in the same commit as the tools.
- Tools follow the one-entry-per-action convention of `server.ts:220`:

| Tool | Effect | Notes |
| --- | --- | --- |
| `list_flows` | every flow with status, rounds, HEAD, queue depth | read-only |
| `flow_status` | one flow plus its recent log | **shipped**, read-only |
| `flow_start` | attach a flow to an existing run (`run_id`, `dev`, `review`, `repo`, `review_prompt`) | **shipped**; validates like the CLI; refuses a second flow on the same run (D6) |
| `flow_add_spec` | queue a block spec file | **shipped**; same validator as §3.2, takes a JSON or markdown path |
| `flow_step` | one engine step (the `flow tick` equivalent) | **shipped** (block 07); shares the claim protocol, so an MCP step and a cron tick cannot paste twice |
| `flow_control` | `action: pause \| resume \| stop \| add_spec \| drop_spec` | **shipped** (block 07, `drop_spec` block 65); one tool, five intents, so the surface does not grow five near-identical entries. `stop` needs `confirm: true`, and only a block the engine never dispatched can be dropped — `drop_spec` takes `spec_id`, an optional `reason`, and `confirm: true`, and refuses a dispatched block with `already_dispatched` |

- Guardrails, because a host holding these tools can spend money: `flow_step` answers
  `{changed: false, events: []}` when nothing happened, so an agent polling it in a loop is cheap
  and visible in its own transcript. `flow_step` is **not** the exclusive owner of a flow: the
  claim protocol (§2.4) makes a step from the MCP, a step from the TUI tick and a step from cron
  mutually exclusive, and a step that finds an unexpired `pending` returns `{changed: false,
  reason: "busy"}` instead of queueing work. Round, timeout, escalation and the pane guard live
  in the engine, never in the tool, so no surface can talk its way past them.
- `flow_control` is the one place where an `action` enum is used instead of one tool per
  action; splitting it into `flow_pause` / `flow_resume` / `flow_stop` is equally defensible and
  can be revised in review.
- Every tool returns the redacted, path-summarised shape of §4.1 — the MCP transcript is a log,
  and a review prompt or a repository path in it is a leak with no upside.

### 4.4 Web UI

- `WebRun` (`src/surfaces/webui/state.ts:42`) gains `flow?: { status, rounds, max_rounds,
  head, queue, last_event }`; `buildWebState()` (`:102`) joins it from the flows store.
- The card's status slot shows it; new `web.flow*` keys must exist in
  `locales/en.ts` because `test/i18n.test.ts:48`–`:59` reads every `'web.*'` key out of
  `src/surfaces/webui/client/app.js` and fails the build otherwise.

#### Pausing and resuming from the UI

The dialog's header carries `#plan-play-pause` (`client/index.html`): the label follows the flow (`Pause` / `Resume`), `aria-pressed`
says which state it is in, and a refusal is shown as the code (`not_pausable`, `already_paused`, `not_paused`) under the dialog's
actions. The button is kept in step by every state snapshot — `syncPlanPlayPause()` runs from `applyState`, so an SSE frame that parks
the flow from another tab flips it and a second click cannot answer `already_paused`.

The routes behind it are the CLI's own functions, and their answers are codes rather than prose:

| route | body | success | refusals |
| --- | --- | --- | --- |
| `POST /api/flow/pause` | `{ run_id }` | `200 { run_id, flow }` | `404 not_found`, `409 not_pausable` (`done`), `409 already_paused` |
| `POST /api/flow/resume` | `{ run_id }` | `200 { run_id, flow }` | `404 not_found`, `409 not_paused` (it was not parked) |

Both check the state before calling and map the transition's own refusal (the state can change in between) to the same codes, so the
answer means the same thing whichever check caught it. While a flow is `paused` the tick observes nothing and sends nothing; `resume`
returns it to the state it was paused from and keeps an answer the flow still owes.

#### A lost round is an operator's to free

The engine holds a row while a round is in flight, and `HUMAN_TRANSITIONS` has no entries for `in_work`/`reviewing` — a running pipeline
owns them. That rule assumes the round exists. When the flow's bookkeeping moves on without the step it owed (a `resume` anchored over a
work commit), the row is `in_work`, no review was requested, and the operator cannot touch it: the refusal says "pause or stop the flow to
intervene" and the pause changes nothing.

Two things follow, and they are the whole of §4.4's operator escape:

- **A parked flow hands the row to the human.** `flow plan set` passes `intervention: { paused, round_live }`; `paused` is true for the two
  states that are the operator's — `paused` itself and `done` (what `flow stop` closes into: no ticker will ever run that round, so the row
  cannot usefully be "in flight"). When it is set and `round_live` is false, `in_work`/`reviewing` may become `queued`, `pending`,
  `blocked_owner`, `done` or `skipped`. With a live round the refusal stands — closing an item without the review it waits for is the one
  shortcut the engine must not allow.
- **`flow release-round`** frees a round that is gone: the flow must be `paused`, an item must be in flight, and `review_started_at` and
  `pending` must both be empty, and it **requires a reason**. It puts the row back in `queued` (the plan mutation happens first, so a failure there leaves the round held
  rather than the row orphaned), clears the flow's hold, and journals `round_released <item>: <reason>`. The next tick dispatches the item
  again.

#### The plan indicator on a run card

The chip under a run's name answers one question: **does this flow still need me?** It carries the numbers in the label,
because a colour alone is not information — `done` used to mean both "the plan finished" and "a flow without a plan
stopped".

| flow state | plan | label | tone | pulse |
| --- | --- | --- | --- | --- |
| `idle` / `reviewing` / `fixing` | `1/3` | `flow: plan 1/3` | `progress` (amber) | no |
| `done` | `3/3` | `flow: done 3/3` | `done` (green) | while fresh |
| any | attention: `escalated`, `review_timeout`, `needs_brief`, `blocked_owner`, `composer_dirty`/`dispatch_unconfirmed` | `flow: needs attention` (+ the item in the tooltip) | `attention` (red) | while fresh |
| `paused` / `orphaned` | any | `flow: paused (1/3)` — the chip stays a label; a small glyph beside the plan icon (`flow-plan-state`, `data-paused`) shows the same state and is not a control | `paused` | no |
| `done` | none | `flow: closed` | `neutral` | no |
| any | none | `flow: review (2/3)` — the round budget | `neutral` | no |

The card's head is a 2×2 grid: name and counters on the first row, the chip and its plan icon on the second, and the run
actions as 24×24 icon buttons in the top-right corner (their labels live in `aria-label`/`title`). Below 520 px the counters
are dropped (their text stays in `title`, which the card sets) so the chip and its icon stay on one line.

The chip is a **label**, never a control: it reports the tone, the numbers and the pulse, and clicking it does nothing.
Beside it, and only when the run has a plan, sits the plan button — a small icon (`#plan-btn`, `.flow-plan-btn`) with
`aria-label` "Plan", `aria-haspopup="dialog"` and `aria-expanded`. It opens `#plan-dialog`, filled from
`GET /api/plan?run=…`; closing it (Esc or Close) returns focus to the icon. What
`test/web/plan-dialog-dom.test.ts` covers is the close handler on a real `<dialog>` — the test dispatches `cancel` and calls
`close()` itself; what it cannot cover is Escape producing that close, because happy-dom leaves a `<dialog>` open on an Escape
keydown (measured, `open` stays `true`). That hop is a manual check in a browser.

A run without a plan draws no icon at all (no disabled placeholder). The log dialog has no Plan tab: logs are logs.

The mapping is `flowBadgeView` (`src/core/flow-label.ts`) and it decides the tone, the words and the pulse in one place;
the browser maps a tone to a class and holds no second copy of the rule. `pulse` is an expiry, not a state: the server
sets it only while the flow file is younger than `agent_pulse_ms` (0 turns it off), so nothing breathes for ever — and a
closed flow never pulses at all. `prefers-reduced-motion: reduce` drops the animation and keeps the colour and the words.

### 4.5 Escalation rides the approvals mechanism

On `escalated` the tick calls `raiseEscalationApproval` (`src/core/flow-escalation.ts:39`), which creates one approval
per **episode** with `action: "flow_escalation"` and `details: { key, run_id, flow_id, episode, reason, item_id }`. The
key (`<flow_id>:<episode>`) is what makes it idempotent: a ticker that sees the same escalated flow again finds the
open ticket instead of creating a second one, and two tickers that race into creating one keep the oldest and drop
their own duplicate.

The decision is carried into the flow by `resolveRunApproval` (`src/core/approvals.ts:238`) the moment the human
answers — no wait for the next tick, because nothing else has to observe it:

- `approved` → the flow returns to `idle` with a fresh round counter, the item goes back to `queued`, and the journal
  records `escalation_approved`;
- `denied` → the flow closes as `done` with a `close_reason` (`escalation denied: <reason> · <note>`) and the item is
  closed through `queued → skipped`; the journal records `escalation_denied`.

Two guards make that safe: the side effect runs only on the transition out of `pending` (decided inside the runs lock,
so two concurrent resolves move the flow once), and only when the flow is still `escalated` with the same
`notify_episode` — an old ticket cannot act on a newer episode.

`flow stop --reason` remains the manual close; an escalation is the case where the engine asks instead of stopping.

### 4.6 Surfaces: shipped vs planned (state of the branch)

| Surface | State |
| --- | --- |
| Engine, store, CLI `flow status` / `flow tick` | **shipped** (`src/core/flow.ts`, `flow-store.ts`, `flow-runner.ts`, `src/surfaces/cli/flow.ts`) |
| The `pending`/`op_id` dispatch claim (§2.4) | **shipped** (`flow.ts` claim/release, `flow-runner.ts` claim -> act -> settle); a claim nobody settled escalates with `dispatch_unresolved` |
| CLI `flow start` | **shipped** (`src/core/flow-start.ts`, `src/surfaces/cli/flow.ts`) |
| TUI runs-list badge + attention | **shipped** (`src/core/flow-view.ts`, `src/core/flow-label.ts`, `src/surfaces/tui/screens/Runs.tsx`) |
| Web run-card badge + attention | **shipped** (`src/surfaces/webui/state.ts` `WebRun.flow`, `client/app.js`, `client/app.css`) |
| MCP `flow_status`, `flow_add_spec`, `flow_start` | **shipped** (`src/surfaces/mcp/server.ts`); no tool here ticks a flow on its own |
| MCP `flow_step` | **shipped** (block 07) — one explicit step per call, same claim protocol as `flow tick`, answers `{changed:false, reason}` on a hold |
| MCP `flow_control` | **shipped** (block 07) — `pause` / `resume` / `stop` (needs `confirm`) / `add_spec` / `drop_spec` (needs `confirm`; only a block that was never dispatched), answers the status payload |
| CLI `flow add-spec` / `drop-spec` / `pause` / `resume` / `stop` / `logs` | **shipped** (block 07; `drop-spec` block 65) |
| TUI Flow section on the run page (§4.2) | **shipped** (block 17) — `flowSectionLines()` (`src/core/flow-view.ts`) renders state and round budget, the item in flight, queue depth, the waiting item, the attention line and the driver's receipt (`tick last 12s ago · driver …`); every line is capped at 78 columns |
| `flow-escalated` approval pickup (§4.5) | **shipped** (block 17) — the tick raises one `flow_escalation` approval per episode, approve resumes the flow and re-queues the item, deny closes it with `close_reason`; the decision is only applied on the transition out of `pending` and only to the episode it belongs to |
| `paused` / `orphaned` + the transition table | **shipped** (block 07) — `FLOW_TRANSITIONS` gates every operator and engine transition; `paused` is inert (a tick observes nothing and sends nothing), `orphaned` is written once with its reason, and the only automatic deletion is the cascade in `deleteRunHistory` |
| Journal (`flow logs`) | **shipped** (block 07) — the bounded `log` array (`FLOW_LOG_LIMIT` = 50) is the journal: event, time, head, short reason, never a prompt body |
| Review prompt template stored per flow | **shipped** — `review_prompt_template` (null = the fixed prompt; an older file reads as null), set by `flow start --review-prompt-template` and MCP `flow_start`, refused before any write unless it carries `{{HEAD}}` and `{{COMMITS}}` (`<head>^..<head>`); rendered once in front of the fixed prompt, whose verdict, evidence and notes-file lines follow unchanged; payloads carry `{ length, has_head, has_commits }` only |
| Review notes as files (`notes/<head>-r<N>.md`, `notes_ref` in the journal, `flow notes`) | **shipped** (block 09) — the file is the primary channel and the pane scan is the fallback (`docs/notifications-design.md` §11) |
| Verdict evidence (`review_unsubstantiated`) | **shipped** (block 10) — `unsubstantiated_attempts` in the state, one re-request with a stricter prompt, then escalation; numbers in the journal and in `flow status` |
| Dispatch readiness (`target_not_ready`, `composer_dirty`, `dispatch_confirm_seconds`) | **shipped** (block 10) — `runtime.sendWhenIdle` probes the composer, cancels copy mode, and refuses instead of pasting twice |
| The plan as an object (`plan.json`, import/attach/set) | **shipped** (block 12) — `src/core/plan.ts` parses the two real document shapes, mirrors them into `flows/<run-id>/plan.json`, and the flow state carries a one-line summary; `flow plan` / `plan import` / `plan attach` / `plan status` / `plan set` and the MCP `flow_plan` + `flow_plan_import` read and edit it. `done` is only ever set by a substantiated ACCEPT or an explicit human `set`, and a document that disagrees produces a conflict, never a silent rewrite |
| Plan auto-advance and completion (`plan next`, `plan_incomplete`, per-item rounds) | **shipped** (blocks 13, 19) — the first item is dispatched from `idle` (§3.6) — the tick takes the first item with a brief from the plan (`plan_item_dispatched`), an ACCEPT closes *that* item with its head, rounds and notes, a spent item budget blocks the item (`blocked_owner` / `rounds_exhausted`), `max_total_rounds` escalates the flow, and the flow refuses `done` while anything is open (`plan_incomplete`). A flow without a plan keeps the old `max_rounds` behaviour |
| Notification journal (`notifications.jsonl`, `GET/POST /api/notifications`, `notifications list`) | **shipped** (block 14) — append-only ring with a read watermark, at-least-once with a durable `dedupe_key`; the two flow kinds are emitted from this engine's attention (`flow.escalated`, `flow.review_timeout`) plus `plan.item_done` / `plan.item_blocked` / `plan.item_needs_brief` |
| Agent-card pulse in the Web UI | **shipped** (block 16) — `pulseRemaining` from the summary's `unread_by`, `agent_pulse_ms` (`0` disables) |
| Plan dialog, opened by its own icon | **shipped** (block 32) — `#plan-dialog` (progress, filter chips, "waiting for you", item list, empty state) filled from `GET /api/plan?run=…`; opened by `#plan-btn` (`.flow-plan-btn`, an SVG list glyph) that sits **beside** the flow chip and is drawn only when the run has a plan. The chip itself is a label — tone, numbers, pulse — and never a control. Closing the dialog (Esc or Close) returns focus to the icon, found again by `data-plan-run` because the card is rebuilt on every SSE frame, with the run's card and `#logs-btn` as fallbacks (`client/plan-controller.js`, blocks 32–33) |
| Logs dialog | **shipped** (blocks 14/32) — `#logs-btn` opens `#insights-dialog`, which holds **only** the notification journal: run filter, unread only, mark all read, live refresh over SSE. It has no Plan tab: the plan has its own dialog |

Every row above describes code that runs, with the block that shipped it. A section of this document that still reads
as a plan is history, not a promise: where the two disagree, the row above and the code win.

---

### 4.7 The gate this branch closes with, and what is left to the owner

Run on the tree this document ships with, every probe against an isolated state and tmux socket
(`REEVES_REGISTRY`, `REEVES_CONFIG`, `TMUX_TMPDIR` in a temp dir, `unset TMUX`), with the live `reeves-*` sessions
counted before and after each step:

| Step | Result |
| --- | --- |
| `pnpm typecheck` | `exit=0` |
| `pnpm lint` | `exit=0` |
| `pnpm exec vitest run` | `exit=0` — 121 files passed, 1 skipped; 1340 tests passed, 5 skipped (the Windows-only `winmux-e2e`) |
| `pnpm build` | `exit=0` |
| `pnpm smoke:cli` | `exit=0` — 4 checks |
| `pnpm check:package` | `exit=0` — `package contents ok (38 files)` |
| `pnpm --dir packages/reevesagents-win run test` | `exit=0` — 52 tests |
| `git diff --check` | `exit=0` |
| `pnpm check:install-matrix` | **not run**: it starts a real Web UI against the shared tmux server and the sweep can archive live runs. The guard it needs came with 2.1.0, so the owner or CI can run it on an idle fleet |

Left to the owner: push and open the PR (nothing here was pushed), run `check:install-matrix` on an idle host, install
the build if wanted (`~/.local` still carries the previous one). No rebase is needed: the branch is merged up to 2.1.0,
and `git rev-list --left-right --count upstream/master...HEAD` reports **zero commits behind** — the exact commit count
is deliberately not written here, because a number written into a document is stale the moment the document is
committed.

## 5. Risks and contract changes

**A flow assumes three things about the project's repository**, and all three are contracts rather than incidental
behaviour:

1. **It is a git repository with at least one commit.** `flow start` refuses otherwise (`cannot read HEAD in <dir> (is it
   a git repository with a commit?)`, `src/core/flow-start.ts:113`) and a tick that cannot read a HEAD stops on
   `head_unknown`. A verdict, a notes file and an item closed as `done` are all bound to a *commit*: without commits
   there is nothing to review and nothing to prove.
2. **Any commit is treated as work.** The tick compares HEAD with the commit it has already accounted for; a moved head
   is "the dev made progress" whoever made it. The plan, the briefs and other documentation therefore belong in a
   commit **before** `flow start` (or during a pause) — otherwise the flow asks for a review of the document. Observed
   on the sandbox, where a plan committed mid-flow sent the reviewer after the plan.
3. **Briefs live inside the repository.** `flow plan attach` refuses a path outside the project (`… is outside the
   repository`) because the brief travels with the code it describes and the mirror stores a repository-relative path;
   `docs/briefs/<item-id>.md` is the recommended place.

| Risk | Where it bites | Mitigation |
| --- | --- | --- |
| Touching `src/core/types.ts` | `packages/reevesagents-win/test/catalog-drift.test.ts:43` fails until `sync:shared` runs and the copy is committed | Keep **all** flow types in `src/core/flow.ts`; add nothing to `types.ts` |
| New config key | `test/config-set.test.ts:22`–`:27` pins the exact `CONFIG_FIELDS` order | Extend `DEFAULT_GLOBAL` (`config.ts:12`), `mergeDefaults` (`:45`, merge block `:54`–`:64`) and that test in the same commit. The flow tick has no key at all: its driver is external (block 68) |
| `peek_interval_ms` and the output screens | The two TUI output screens (`RunOutput.tsx`, `AgentOutput.tsx`) read `peek_interval_ms` on mount for their refresh timer; they no longer hardcode 5000 | Do not advertise "the flow tick follows `peek_interval_ms`" — the flow tick is separate from output polling |
| **Writing into a busy pane** | `sendText`/`sendKey` have no guard (`runtime.ts:598`, `:621`) | `sendWhenIdle` in core (§2.2), fail-closed for providers without a verified marker; a unit test asserts zero sends against a busy pane and a refusal for `unknown` |
| **A bypassable round budget** | With `rounds` reset per HEAD, a normal cycle never reaches `max_rounds` and `escalated` is unreachable | Cumulative `rounds_total` + `reviews_this_head` (§3.1); escalation tested by the engine tests, not by hand |
| **Self-deadlock on the runs lock** | `withRunsLock` is not reentrant and `sendText` takes it (`runs.ts:82`, `runtime.ts:605`) | Two-phase claim/settle, never a lock across a send (§2.4); `pending` + `op_id` make a crash recoverable |
| **The second Enter** | The bash prototype sent a second Enter when the pane did not look busy. This is the documented project hazard: a queued Enter later answers someone else's prompt | Never blind-retry. Paste → one Enter → confirm busy; if not confirmed, record `dispatch_unconfirmed`, do not re-send, surface it. (D5) |
| Torn flow state after a failed write | `src/core/store.ts:28`–`:30` degrades to a direct write when rename fails; copying that pattern can leave half a JSON document | The flow store follows `src/core/runs.ts:117`–`:123`: no fallback, the save fails loudly (§3.1) |
| Private text in `--json` / MCP output | The review prompt is repository-authored content; absolute paths leak the home layout | Summarise the template, redact via `redactSecrets`, keep caller-given paths (§4.1, §4.3) |
| Verdict parsing on redacted text | `peekAgent` strips ANSI *and* redacts secrets (`runtime.ts:579`) | Parse a raw capture. Either add `peekAgentRaw` or make the parser tolerate `[redacted]`; decide before writing the parser |
| **The MCP contract changes** | `.github/CONTRIBUTING.md:59` promises a flat MCP; six flow tools that can start/step a pipeline contradict the old wording | Amend the sentence to "no implicit loops" in the same commit as the tools (§4.3, D3), and say it in `docs/mcp.md` |
| Structured specs are authoring work | A spec with empty `requirements`/`checks` produces a vacuous brief, and validation only catches it at add time | Validate hard (§3.2), keep `--markdown` explicitly downgraded, and show a full example in `docs/flows.md` |
| Flow outlives its run directory | `archiveAndRemoveRun` (`runs.ts:437`) removes the run dir; a naive cascade would delete the flow on every `stop` | Cascade only in `deleteRunHistory` (`runs.ts:367`); `orphaned` status otherwise (§3.3, D7) |
| Two tickers (TUI + cron + MCP) | Duplicate prompts, double round counting | Claim protocol: an unexpired `pending` makes every other ticker a no-op (§2.4); `dispatched_*` keys survive a crash |
| Run removed under a live flow | `autoCleanupRuns` (`runs.ts:521`) deletes stale run dirs on every UI tick | `Agent not found` parks the flow as `orphaned` with one log line instead of throwing every tick |
| Cost | Every send spends provider tokens | `max_rounds`, `review_timeout_sec`, 15 s throttle, and no send while busy |
| i18n surface | 10 locales × new keys, plus the commands table in `README.md:130`–`:160` and the nine translated READMEs under `docs/i18n/` | Budget it in the surfaces block, not as an afterthought |
| `AGENTS.md` is protected | Hermes' write guard blocks edits to it | Flow documentation goes to `docs/` only |

---

## 6. Block plan

| Block | Deliverable | Definition of done | How it is verified |
| --- | --- | --- | --- |
| **01 — recon (this)** | `docs/flows-design.md` | Decisions recorded in §7; no code written | Reviewed read-only by a second model (this document) |
| **02 — core primitives only** | `src/core/activity.ts` (busy per provider + fail-closed allow-list), `verdict.ts`, `spec.ts` (model + validator + prompt renderer), `runtime.paneBusy` / `sendWhenIdle`; no flow yet | Existing behaviour unchanged; a busy or unknown pane is never written to; a malformed spec is refused at add time | `pnpm typecheck && pnpm lint && pnpm test` green, plus new unit tests: busy markers per provider, refusal against a busy pane, one-Enter-and-confirm, verdict/notes parsing |
| **03 — engine + store + CLI** | `flow.ts` (cumulative budget + §3.4 automaton), `flow-store.ts`, `flow-runner.ts` (claim/settle dispatch, approval pickup), `src/surfaces/cli/flow.ts` (structured `add-spec`), `orphaned` lifecycle, TUI tick wiring only | A full ACCEPT → next dispatched spec runs end-to-end on a temp registry with real tmux fake agents; three concurrent tickers produce exactly one send, and a repeated verdict for the same HEAD sends exactly once; a crashed claim is recovered by observation, never by a blind retry; an orphaned flow survives archival and dies with the history record | `vitest run test/flow*.test.ts` + the real-tmux rehearsal script + `pnpm verify`; i18n untouched (CLI copy is English, like every other command) |
| **04 — surfaces + contract** | TUI Flow section + run badge, `WebRun.flow` + card + `web.flow*` in 10 locales, the six MCP flow tools **and** the `CONTRIBUTING.md:59` / `server.ts:1`–`:14` / `docs/mcp.md` amendment, `flow-escalated` approval, `docs/flows.md` + README command table | The state is visible without reading a JSON file; a human can resolve an escalation from the existing Approvals page | `pnpm verify`, `pnpm check:package`, manual TUI pass (narrow terminal too), Web UI pass with a fresh browser tab |

Each block is one commit with an English conventional message; `AGENTS.md` stays untouched;
nothing is pushed to the fork without an explicit go-ahead.

---

## 7. Decisions (owner, block 01)

| # | Question | Decision | Consequence in this design |
| --- | --- | --- | --- |
| D1 | Attachment vs peer | **Child of a run** | `run_id` + two agent ids are the keys; a flow never outlives its run record (§3.3) |
| D2 | What is a "block"? | **Structured spec now** | `specs[]` on the flow, validated at add time, dispatch prompt rendered from fields (§3.2) |
| D3 | MCP control? | **Yes — control, not only read** | six tools including `flow_step`; contract amended to "no implicit loops" (§4.3) |
| D4 | Escalation surface | **Reuse `RunApproval`** (recommendation accepted) | `flow-escalated` approval: `approve` resumes, `deny` parks (§4.5) |
| D5 | Second Enter | **Forbidden** (recommendation accepted) | paste → one Enter → confirm; an unconfirmed dispatch is logged, never re-sent (§5) |
| D6 | Several flows per run | **One dev/review pair per run in v1** (recommendation accepted) | `flow_start` refuses a second active flow on the same run |
| D7 | Retention | **Keep while the run record exists; delete when the run is deleted** | `orphaned` after archival, cascade in `deleteRunHistory` (`src/core/runs.ts:377`) (§3.3) |

Work these decisions create:

- **Contract edits** (block 04, same commit as the MCP tools): `.github/CONTRIBUTING.md:59`, the
  `src/surfaces/mcp/server.ts:1`–`:14` header, `docs/mcp.md` — "no implicit loops: the server
  never starts a timer or a loop of its own; a host may drive a flow with explicit calls".
- **Specs are first-class** (D2): the validator ships before any surface accepts a spec, and
  `docs/flows.md` carries a complete worked example.
- **One new status** (D7): `orphaned` enters `flow status`, the TUI badge and the Web card; it is
  never ticked.

---

## Appendix — state of the branch

`feature/flow-engine` now carries this design document and nothing else on top of
`origin/master` (`39ce3ac`). The throw-away `flow` implementation written before the recon
(`src/core/flow.ts`, `src/core/flow-store.ts`, `src/surfaces/cli/flow.ts`, `test/flow.test.ts`,
`docs/flows.md`) was **dropped from the branch by the owner's decision** — it was never a
baseline, it put the busy heuristic in the CLI layer, and it is superseded by §2 of this
document. Its review survives as Appendix C, because the findings were real and two of them
changed the design.

---

## Appendix B — review round 1 (block 01)

Reviewed read-only by a second model (Codex, agent `agents-review`, run `reevesagents-flow`) at
commit `dafac03`. Verdict: **reject** — four blocking items. All four were checked against the
code before acceptance; all four were accepted and are fixed in this revision.

| Blocking item | Verdict on it | Fix |
| --- | --- | --- |
| D7 conflated archiving with deletion: `delete-run` does **not** delete a history record | **Correct.** `src/surfaces/cli/history.ts:19` archives; `delete_history` (`src/surfaces/mcp/server.ts:465`) and the panel (`RunHistory.tsx:132`) delete | §3.3 rewritten with every path and its reference; cascade stays in `deleteRunHistory` (`runs.ts:367`) |
| `max_rounds` resets per HEAD, so a normal cycle never escalates | **Correct**, and it was the weakest part of the draft | Cumulative `rounds_total` + `reviews_this_head`, resume makes a new budget explicit (§3.1) |
| Holding `withRunsLock` across a send self-deadlocks (`sendText` → `updateAgent` takes the same non-reentrant lock) and a crash between send and save loses or duplicates the dispatch | **Correct and serious** | Two-phase claim/settle with `pending` + `op_id` and observation-based recovery (§2.4) |
| The busy gate is permissive for a provider with no marker | **Correct** | Fail-closed tri-state `busy / idle / unknown`, verified idle detection, no bypass (§2.2) |

Non-blocking items accepted: a formal state automaton (§3.4), a recovery/visibility policy for
a corrupt flow file (§3.1), a definition of "one active flow" (§3.1), `report` described as a
reviewer requirement rather than an engine guarantee (§3.2), stronger spec validation and a
visible marker on unstructured blocks (§3.2), raw-capture parsing confined to the parser with
redaction on everything that is logged (§5), and "who reacts to the approval" spelled out
(§4.5).

Deferred on purpose: a background worker (documented as a later decision, §2.3), wiring
`peek_interval_ms` (separate chore), and the exact splitting of `flow_control` into three tools
(left to implementation review).

---

## Appendix C — review round 2: the prototype code (CHANGES_REQUESTED → resolved)

While this design was being finalised, a second read-only review ran against the branch HEAD
that still contained the prototype (`5182a12`, before the rebase). Verdict:
**CHANGES_REQUESTED** — four blockers, two majors, two minors, all of them about the prototype
code, none about this document.

| Finding | Status | Where the design answers it |
| --- | --- | --- |
| BLOCKER: the CLI still sends a second Enter when no busy marker appears | Real; the prototype copied the bash loop | D5 + §2.2: one Enter, confirm, `dispatch_unconfirmed` — never a retry |
| BLOCKER: an unknown busy marker counts as a free pane, and there is no runtime gate between check and send | Real | §2.2 fail-closed tri-state in `runtime`, no caller-side gate at all |
| BLOCKER: the send happens inside the state step, before the state is saved, without claim/settle — a parallel tick or a crash re-sends | Real, and the deepest one | §2.4 claim → act → settle with `pending`/`op_id` and observation-based recovery |
| BLOCKER: rounds reset on a new HEAD and on resume, so the limit is bypassed | Real | §3.1 cumulative `rounds_total` + explicit budget on `resume` |
| MAJOR: the store falls back to a direct write when rename fails, so a crash can leave torn JSON | Real, and it warns against copying `store.ts`'s pattern | §3.1 "no fallback"; the flow store follows `runs.ts:117`–`:123` |
| MAJOR: `status --json` emits the review template unredacted and expands absolute paths | Real | §4.1 / §4.3 payload hygiene: summarise the template, `redactSecrets`, keep caller-given paths |
| MINOR: the idempotency test never covers a repeated verdict for the same HEAD | Real | Block 03 definition of done now requires "a repeated verdict for the same HEAD sends exactly once" |
| MINOR: the full suite reported 39 failures (EPERM on git and the loopback server) | **Environment, not code**: the reviewer ran in a sandbox without those permissions. The same suite on this machine is green (90 files, 746 tests after the prototype was dropped; 91/775 while it was still in the tree) | No design change; recorded here so a later reader does not re-chase it |

The prototype was dropped instead of patched: every one of its blockers is a *design* decision
that this document now makes explicitly, and rewriting the prototype to match would be block 02's
job, done once, against the reviewed design.

### Round 3 — the fixes above, verified

The first patch after round 2 was itself reviewed and came back **CHANGES_REQUESTED** with three
internal contradictions, all of them fair:

| Open item | Fix |
| --- | --- |
| §2.2 mandates a tri-state gate, but the documented signature still returned `boolean` | §2.2 now declares `PaneBusyState` and `SendOutcome` (`busy`/`idle`/`unknown`, and a refusal reason), so no caller can collapse "unknown" into "free" |
| §2.1 said the store has its own lock domain while §2.4 used the shared `withRunsLock` | One lock, named once: the flow store adds no second lock; claim/settle use `withRunsLock` for short sections (§2.1, §2.4). *(Round 7 added one deliberate exception — the dispatch gate around the act, §2.4 — which is not a store lock and has a fixed ordering against `withRunsLock`.)* |
| Paths: the rule only covered "as the caller wrote it", so an absolute argument still leaked an absolute home path | §4.1 now states the full rule: absolute paths are stored, every payload renders them `~/…`-shortened, a caller's relative argument stays relative |

A name clash the review did not name but the rule implies was also removed: the pure detector in
`activity.ts` is `detectPaneBusy`, the runtime method is `paneBusy`.

---

## Appendix D — review round 4 on the shipped branch (CHANGES_REQUESTED → resolved)

The review of `0675780` (block 05) came back **CHANGES_REQUESTED** with two majors and one minor,
all against the branch, none against the intent of this document. Each one is answered in code, and
each is recorded here because the same design said so and the build had drifted from it:

| Finding | Verdict | Where it is fixed |
| --- | --- | --- |
| MAJOR `src/core/flow-runner.ts:134` — two `flow tick` processes can paste the same prompt twice: the decision was saved only *after* the send finished, and nothing was written before it | Real, and it is exactly §2.4 | `pending`/`op_id` claim in the flow file, written under `withRunsLock` before the paste; `stepFlow` is now claim → act → settle, the act holds no lock, the settle applies only its own `op_id`. A tick that finds an unexpired claim holds (`dispatch_pending`); one past `PENDING_TTL_SEC` escalates (`dispatch_unresolved`) instead of re-sending |
| MAJOR `src/surfaces/cli/flow.ts:98` — no supported way to create a flow: the CLI had only `status`/`tick` and the MCP only read-and-queue, so both required a file nobody could write | Real, and §4.1/§4.3 already planned it | `flow start` (CLI) and `flow_start` (MCP) share `src/core/flow-start.ts`: the run and both agents are resolved inside the run, the repo must carry a HEAD, one flow per run, `--replace` only for a closed one, `--spec` queues the first blocks |
| MINOR `docs/GUIDE.md:135` — the guide told the operator to keep the TUI/Web UI open to keep a flow running, but those surfaces only render the badge | Real; §2.3 had it as a plan and the guide read it as shipped | the guide then said nothing ticks a flow except `flow tick`, §2.3 marked both dashboard tick sites **not shipped**, and `docs/mcp.md` stopped promising a TUI/Web tick — **superseded by block 15**: §2.3 then shipped the Web UI tick (hub timer + state frame) and `flow tick --all` — **and superseded again by block 68**: the Web UI ticks nothing, the only driver is the external timer, and the surfaces report `tick-status.json` |

Two things the review did not name are also corrected here, because they were the same kind of drift:
`docs/mcp.md` described the flow tools as read-and-queue only (there are three now, one of which
writes) and the `flow status` field list did not mention `pending`, which is the field that explains
why a flow is sitting still.

---

## Appendix E — review round 5 on the shipped branch (CHANGES_REQUESTED → resolved)

The review of `daa0c05` came back **CHANGES_REQUESTED** with one major and one minor. Both were real,
and the minor was worse than it looked: the test guarding it passed for the wrong reason.

| Finding | Verdict | Where it is fixed |
| --- | --- | --- |
| MAJOR `src/core/flow-queue.ts:50`–`:63` — the project-containment check compared the spelled path only, while `statSync`/`readFileSync` follow symlinks, so a link inside the project read a file outside it and stored that content in the flow | Real; §3.2 said "may not leave the project" and the implementation checked a string | containment is now decided on `realpathSync` of both the spec and the repo, after the cheap spelled-path pass: a link that lands outside is refused, one that stays inside is followed, a broken link reads as a missing file. `test/flow-queue.test.ts` covers a link to an outside file, a symlinked directory that leaves, an inside link and a dangling one |
| MINOR `src/core/flow-start.ts:110` — the `flow start` error printed `shortHomePath(repo)`, which is the whole absolute path for a repo outside `$HOME`; the test meant to catch it passed only because `TMPDIR` happened to sit under the home directory | Real, and the test proved nothing in a sandbox whose temp dir is elsewhere | `displayPath` in `src/utils/paths.ts` renders an outside-home path as its last component; both `flow start` errors (the repo, and a flow file that already exists) use it, and the CLI tests now pin `HOME` away from the temp tree, so the assertion cannot pass by accident |

The same round also closed a family the review named only once: the "already has a flow" error printed
the registry path the same way, and it is now rendered by the same helper.

**Round 2 on the same block** (review of `b5102f4`) found the rule still applied in only one of the
three modules that print paths: `flow-queue.ts` and `flow-store.ts` kept `shortHomePath`, so a project
under `/srv` or a registry outside `$HOME` stayed absolute in the answer a host keeps. Every path in
those messages now goes through `displayPath`, and three tests pin it with `HOME` deliberately away
from both the project and the registry — the previous tests pinned `HOME` *around* the temp tree, which
is the arrangement that let the leak through twice. The same review caught a `git diff --check`
failure (a blank line at the end of this document); it is removed, not configured away.

---

## Appendix F — block 07: control and lifecycle (shipped)

Block 07 implemented the first slice of "full control": the lifecycle states, the operator commands
and the MCP tools that drive a flow. What it changed against the plan above, and why:

| Item | Shipped as | Why this shape |
| --- | --- | --- |
| `paused` | `flow pause`, `flow_control { action: "pause" }`; `paused_from` + `paused_at` in the state | `resume` must return to the state the flow was paused *in* (§3.4); recording the origin is the only way to do that without guessing. A paused flow's tick short-circuits before `observeFlow` — no git call, no pane capture, no verdict scan — and `flowTick` holds with reason `flow_paused` |
| `orphaned` | `run_present` / `agents_present` observations, an `orphan` decision, `orphan_reason` written once | Parked is a status, not an error: one journal line, then the tick holds. The registry probe reports "not seen" when it cannot answer, so a broken probe can never archive a live pipeline; only an explicit `false` parks a flow |
| Transition validation | `FLOW_TRANSITIONS` + `assertTransition` + `applyOperatorTransition` | One table for operator and engine writes; `done` is terminal, `orphaned` leaves only through `stop`, and a refusal names the state and the alternatives |
| Claim vs operator | `pause` and `stop` clear `pending` | A human decision outranks an unsettled claim; leaving it behind would make `resume` wait out `PENDING_TTL_SEC` and then escalate a flow nobody is driving. The claim still outranks the orphan check, so an in-flight send settles or expires before the flow is parked |
| `flow stop` | keeps the file (`done` + `close_reason`) | The plan's table said "deleted explicitly"; keeping it is more useful and equally safe — the tick holds on `flow_closed`, `flow status`/`flow logs` still explain what happened, and `delete-history` is the only deletion. Recorded here because it changes a written line |
| `--markdown` | the explicit unstructured downgrade, with a warning line | §3.2 named an `--allow-unstructured` flag; `add-spec --markdown` *is* that opt-in, per file group, and the CLI prints the warning and the badge shows `(unstructured)` |
| Journal | the existing bounded `log` (50 entries) | It already carried event + short reason and never a prompt body, so `flow logs` reads it instead of a second file. `-n` bounds the tail, `--json` makes it scriptable |
| `stateRoot` | moved to `src/core/state-path.ts`, re-exported from `runs.ts` | `deleteRunHistory` owns the flow cascade, and the flow store needs the state path: sharing the path module keeps `runs.ts` and `flow-store.ts` acyclic instead of relying on import order |
| MCP `flow_step` | one step per call, same claim protocol | The tool adds no rule of its own: rounds, deadline, pane guard and the claim live in the engine, and a second concurrent call answers `{changed: false, reason: "dispatch_pending"}` with one paste for both |
| MCP `flow_control` | `pause` / `resume` / `stop` (needs `confirm`) / `add_spec` | One tool with an explicit action, as §4.3 planned; mutating actions answer the `flow_status` payload, refusals answer the reason (never `ok: true`) |
