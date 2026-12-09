# Agent Control MCP

[Docs](README.md) / Agent Control MCP

The Agent Control MCP lets one AI CLI spawn and drive other local AI CLIs through
ReevesAgents. It is off by default. Attach it to a host CLI only when you want
that CLI to get ReevesAgents tools.

## Enable It

```sh
reevesagents attach cc
reevesagents hosts
```

Restart the attached CLI after `attach`; MCP tools load when the host CLI starts.
Run `reevesagents attach` without a CLI name to attach every installed host that
ReevesAgents can configure.

To disconnect one host:

```sh
reevesagents detach cc
```

The TUI and Web UI expose the same attach, detach, and status actions from the
Agent control screen.

## Grok Build

`reevesagents attach grok` registers the stdio server through Grok's native MCP
commands in user scope. An existing registration is left intact; use `--force`
to update the user registration in place. `--tools core` is supported as for other
hosts. Detach removes only the user entry. A same-name project entry takes
precedence and remains visible after user detach; manage it through Grok.

The Windows package uses `reevesagents-win attach grok` and the separate server
name `reevesagents-win`. Both packages require Grok's `mcp list --json` support
(verified with Grok Build 2.0.15).

## Core Tool Set

Every attached host loads all 39 tool definitions when it starts. A session that
only spawns agents and reads their output needs eight of them, so the server can
advertise just those:

```sh
reevesagents mcp --tools core
reevesagents attach cc --tools core
```

The first starts the server directly. The second saves the choice in the host's
registered launch command; leave out `cc` to apply it to every installed host.
To switch a host that is already attached, add `--force`
(`reevesagents attach cc --tools full --force`). The `attach_host` tool and the
Web UI's Agent control dialog expose the same `full` / `core` choice.

Set `REEVES_MCP_TOOLS=core` instead when the host launches the server itself and
you cannot pass arguments. The core set is `list_providers`, `spawn`, `read`,
`send_text`, `send_key`, `list`, `kill` and `stop` (3,795 characters of
definitions instead of 20,491). The default is the full list, so nothing changes
unless you ask for it. A call to a tool outside the core set
answers with an error that names the flag rather than running the tool.


## How Runs Work

When a host CLI uses the MCP to spawn agents, ReevesAgents records one run:

- the host CLI appears as the run head when ReevesAgents can identify it
- spawned agents follow as workers
- windowed agents run in tmux windows (on native Windows through the built-in winmux multiplexer, tmux-compatible)
- an external host CLI can be recorded as a headless head, since ReevesAgents
  does not own its terminal

Workers do not receive MCP tools automatically. Attach ReevesAgents to a worker's
own CLI only if you explicitly want that worker to spawn more agents.

## Tools

- `list_providers`: list installed provider CLIs, aliases, model ids, and launch
  capabilities. Antigravity and Codex models come from the installed CLI, with a
  short in-memory cache and a three-second deadline. If discovery fails or
  times out, the list is empty for those providers; omit `model` to use the
  provider's default. Codex may refresh catalog metadata on a cold cache;
  this does not submit a model prompt.
- `list_tools`: list the supported tools (Perplexity CLI, Google Colab CLI, Hugging Face
  CLI, Ollama) with purpose, example command, and install and sign-in state.
- `spawn`: start an agent, either in a new run or an existing run. The result leaves out the task text and the inbox.
  Oh My Hermes (`omh`) is an interactive terminal front end, so two fields work differently for it:
  - `task`: a non-empty task is not pasted on startup. It is stored on the agent record with
    `task_status: "queued"` and a note that it needs manual delivery; ReevesAgents schedules no
    startup capture, paste, Enter or retry for it. Deliver it yourself with `send_text`, then
    `send_key enter`; the first explicit send moves the agent to `working` and clears the note.
  - `permissions`: model choice and approval policy stay in the active OMH/Hermes profile.
    ReevesAgents adds no prompt, model, auth, effort or permission-bypass flag of its own to
    `omh`, so `skip` does not turn off OMH approval prompts.
- `read`: read recent output from one agent. Pass `if_changed` to skip output you have already
  seen: the first call sends `if_changed: ""` and gets `{ "output": "...", "hash": "<h>" }`; a
  later call sends that hash and gets `{ "unchanged": true, "hash": "<h>" }` while the output is
  the same, or the new `output` and `hash` when it is not. The hash is the first 12 hex
  characters of a sha1 of the text the answer carries. Without `if_changed` the answer is the
  plain text. Pass `compact: true` to drop border-only lines and collapse repeated blank lines
  before the answer and its hash are built, so a caller can use both together.
- `send_text`: paste text into an agent. It does not submit.
- `send_key`: send one key. Use `enter` after `send_text` to submit.
- `interrupt`: send Ctrl-C.
- `kill`: stop one agent.
- `stop`: stop a run.
- `list`: list live runs and agents. Task text and inbox are left out unless `verbose` is true.
- `open`: switch tmux to a run or agent window when possible.
- `doctor`: run the environment health checks.
- `reap`: end zombie agents whose tmux window is gone or whose lifetime cap is
  exceeded (`max_lifetime_ms`, when above 0; see `get_config`). It also kills orphan
  `reeves-*`/`reevesweb_*` tmux sessions that no live record owns, but only those tagged by
  this registry; untagged sessions and those of other registries are never touched. The
  answer lists each reaped agent with its reason (`window-gone` or `lifetime-exceeded`) and
  age, plus the killed session names. When this state dir owns no runs but the tmux server
  still has sessions tagged for it, the orphan sweep is skipped
  (`orphan_sweep_skipped: "foreign-registry"`) instead of treating that fleet as orphans.
  reevesagents reaps in the background too; call it to force a sweep, for example after a
  crash or before relying on `list`.
- `list_history`: list archived run history.
- `delete`: delete an ended agent record.
- `delete_run`: delete an ended run record and archive it.
- `delete_history`: delete one archived history record.
- `request_approval`: create an approval request for a proposed action.
- `resolve_approval`: approve or deny a request.
- `check_approval`: read one approval request.
- `list_approvals`: list approval requests.
- `get_config`: read global ReevesAgents settings: every field `set_config` accepts.
- `set_config`: update global ReevesAgents settings. Pass only the fields to change:
  `peek_interval_ms`, `peek_lines`, `max_depth`, `max_agents`, `ready_delay_ms`,
  `max_lifetime_ms`, `default_permissions` (`ask` or `skip`), `language` (a supported code
  such as `en` or `tr`), `web_theme` (`dark` or `light`), the flow settings
  `review_min_seconds` (default 30), `review_evidence_retries` (default 1) and
  `dispatch_confirm_seconds` (default 90), and the Web UI's `agent_pulse_ms` (default 5000, how
  long a new event pulses an agent card). Counts are positive integers; `ready_delay_ms` may be
  0 (no wait), and `max_lifetime_ms`, `review_min_seconds` and `agent_pulse_ms` may be 0 to turn
  lifetime reaping, the review time check and the pulse off. For example `{ "max_agents": 20 }`
  raises the per-run agent cap, and `{ "max_lifetime_ms": 3600000 }` auto-kills agents running
  longer than an hour.
- `list_presets`: list saved run presets. Slot `initial_prompt` text is left out unless `verbose` is true.
- `save_preset`: save a live run as a preset (including each agent's auth mode and effort).
- `start_preset`: launch a saved preset. The result leaves out each agent's task text and inbox.
- `delete_preset`: delete a saved preset.
- `list_hosts`: list host CLIs that can load the MCP.
- `attach_host`: attach ReevesAgents to a host CLI.
- `detach_host`: detach ReevesAgents from a host CLI.
- `install_skills`: install the ReevesAgents skill for skill-aware CLIs.
- `flow_start`: attach a dev -> review -> fix flow to an existing run.
- `flow_status`: read the dev -> review -> fix pipeline attached to one run.
- `flow_add_spec`: queue a block spec file on that pipeline.
- `flow_incidents`: list and route durable flow incidents with an explicit `action`: `list`, `claim`, `ack` or `resolve` (`resolve` needs a note). It never sends text or keys to an agent pane.
- `list_notifications`: list recent notification events (newest first, read-only) with optional `run`, `since`, `unread`, and `limit` filters, an exclusive `before` seq cursor for older pages, plus the unread summary.
  An MCP host cannot append notifications directly, which §2.2 of the notification design deliberately forbids.
- `flow_plan`: read the plan imported from the project document — progress, what waits for a human, the
  next item, and one item with `item_id`.
- `flow_plan_import`: import or re-import that document into a flow; `dry_run` parses and reports.
- `flow_step`: run one engine step (the `flow tick` equivalent) — the only flow tool that can send.
- `flow_control`: pause, resume, stop, queue a block, drop one the engine never sent, or release a lost round, with an explicit `action`.

The provider catalog is also available as the `reevesagents://providers` MCP
resource. The guide is available as `reevesagents://guide`.

## Flows

A flow attaches the dev -> review -> fix pipeline to one run: the dev commits, a
reviewer answers with a verdict, the engine sends the findings back or queues the
next block.

### `flow_start { run_id, dev, review, repo?, max_rounds?, review_timeout_sec?, review_prompt_template?, replace? }`

Attaches a pipeline to a run that already exists. This is the only way to create a
flow: `flow_status` and `flow_add_spec` both need a flow file, and neither of them
creates one.

- `dev` / `review`: agent ids or nicknames *inside that run*. An agent of another run
  is refused, because the engine would otherwise paste into a pane nobody meant to
  drive. A unique prefix is accepted; both must differ.
- `repo`: the directory the flow watches, defaults to the run's working directory. It
  must be a git repository with a commit, since every verdict is bound to a HEAD.
- The flow starts from the current HEAD and waits for the *next* commit, so creating
  one does not review the work that is already there.
- One flow per run: an active flow is refused, and `replace: true` restarts only a
  closed one (`escalated` or `done`).
- `review_prompt_template`: repository-specific review instructions, the same
  contract as `flow start --review-prompt-template`. It must contain `{{HEAD}}` (the
  commit under review) and `{{COMMITS}}` (`<head>^..<head>`); a template without both
  is refused before any file is written. It is rendered once in front of the fixed
  review prompt, so the verdict, evidence and notes-file instructions always follow.
  Status answers carry only `review_prompt_template: { length, has_head, has_commits }`
  (or `null`), never the text.
- Writes one file and sends nothing. Nothing in this server ticks a flow.

### `flow_status { run_id }`

Returns the flow attached to a run. `run_id` is the run's id, or a unique prefix
of it; an unknown id comes back as an error that lists the flows that do exist.
Read-only: it does not tick the flow and sends nothing to an agent.

What the fields mean when you are deciding whether to wait or to act:

- `state`: `idle` (waiting for the dev's next commit), `reviewing` (a review was
  requested), `fixing` (a fix round was handed to the dev), `escalated` (the round
  budget is spent — a human has to decide), `done` (accepted, nothing queued).
- `rounds` / `max_rounds`: the fix budget, cumulative for the whole flow and not
  reset by a new commit.
- `claim.head`: the commit the current review or fix is about. A verdict always
  belongs to this commit; a newer HEAD means the flow will re-request a review
  instead of applying an older answer.
- `claim.verdict` / `claim.verdict_count`: the last verdict read and how many
  verdicts the reviewer's pane held when the claim was taken. A verdict counts as
  new only when that counter goes up, which is why re-reading the same ACCEPT is
  not a second green light.
- `review_started_at` + `review_timeout_sec`: when the outstanding review was
  asked for and how long it may stay unanswered. A tick past the deadline
  escalates; the badge in the TUI and the Web UI shows the same condition.
- `queue`: blocks queued and not yet dispatched, with their source file.
- `pending`: the dispatch a tick has claimed but not settled yet (`kind`, `target`,
  `at`), or `null`. A flow sitting on a claim is waiting for that paste to finish, not
  stuck: the next tick after it settles moves the state, and one that never settles is
  escalated to a human.
- `last_decision` / `log`: the most recent events, which is where
  `dispatch_unconfirmed` shows up when a paste landed but the submit was not
  confirmed.

### `flow_add_spec { run_id, path }`

Queues a block spec file as the next piece of work; it does not dispatch it. A
JSON file is a structured block (id, title, goal, requirements, checks, report); a
markdown file is queued as an unstructured block with the heading as its id and
title. The path must be an existing readable file: a relative path resolves inside
the flow's project directory and may not leave it — the check runs on the
resolved path, so a symlink that lands outside is refused too — while an
absolute path is taken as written. Refused without touching the flow file: a
missing or empty file, a spec without requirements or checks, a block id already
queued or dispatched, and a closed flow (`escalated` or `done`).

### `flow_plan { run_id, item_id? }`

Reads `~/.reeves/flows/<run-id>/plan.json`. Answers `{ run_id, progress: { done, total }, waiting: {
needs_brief, blocked_owner, missing, conflicts }, next, items }`, and with `item_id` a single `item` plus its
conflicts. Items carry no brief body: the payload is a transcript, the file is the record. Answers
`{ error }` when no plan was imported — the tool never imports anything on its own.

### `flow_plan_import { run_id, file, dry_run? }`

The `flow plan import` equivalent. Adds new items, retires the ones the document dropped (as `missing`, not
deleted), retitles, and never demotes a closed item: a document that disagrees produces `conflicts` instead
of rewriting a status. `dry_run: true` parses and reports without writing.

### `flow_step { run_id, dry_run? }`

One engine step: observe, decide, claim, send and settle — the same code path as
`reevesagents flow tick`, and the only flow tool that can type into a pane. It sends
at most one prompt, and only into a pane that is positively idle; the rules (round
budget, review deadline, escalation, pane guard) stay in the engine, so no surface can
talk its way past them.

The answer tells a polling host whether anything happened:

- `changed: false` with `reason` for a hold — `head_unchanged`, `dev_pane_unknown`,
  `dispatch_pending`, `flow_paused`, `flow_closed`, … Polling it is cheap and writes
  nothing.
- `changed: true` when the step moved the flow; `flow` is the same payload
  `flow_status` returns.
- `send: { sent, reason }` names the paste outcome: `sent: false` with `pane_changed`
  or `unconfirmed` is the one case a human should look at.
- `status: "cancelled"` means the claim was dropped before the paste — a `flow pause` or
  `flow stop` landed in between — so nothing was sent and nothing was applied.

Two concurrent calls cannot paste twice. The first writes a `pending` claim into the
flow before the paste; the second reads that claim, answers
`{changed: false, reason: "dispatch_pending"}` and sends nothing. The same claim is
what makes an MCP step, a cron `flow tick` and a manual tick mutually exclusive.

### `flow_control { run_id, action, file?, markdown?, spec_id?, reason?, confirm? }`

One tool, six explicit actions — no implicit anything:

- `pause` parks the flow. A paused flow is never ticked: no git call, no pane capture,
  no send. It also drops an unsettled dispatch claim, so a later resume cannot inherit
  a stuck send.
- `resume` returns the flow to the state it was paused *from* (a paused `fixing` flow
  resumes into `fixing`). On an `escalated` flow it grants a fresh round budget and
  logs that it did.
- `stop` closes the flow for good and requires `confirm: true`; without it the answer
  is an error, never `ok: true`. The file is kept so `flow status`/`flow logs` still
  explain what happened, and nothing is sent afterwards.
- `add_spec` queues one block file per call: `file` for a structured JSON spec
  (`requirements`/`checks` are mandatory), `markdown` for an explicit unstructured
  ingest with the same containment rules as `flow_add_spec`.
- `drop_spec` removes a queued block the engine has not sent yet (`spec_id`, optional
  `reason`) and requires `confirm: true`. It exists for the block whose work was done
  outside the engine: left in the queue, the next tick would paste the same brief to a
  dev who is already done with it. A dispatched block cannot be dropped — that send is a
  fact — and the refusal names its code (`not_found`, `already_dispatched`,
  `dispatch_pending`, `flow_closed`).
- `release_round` frees a round the engine lost on a paused flow (an active plan item with
  no pending dispatch and no live review) and requires `reason` and `confirm: true`. It
  answers with the `flow_status` payload plus `released` naming the freed item id.

Every accepted action answers with the `flow_status` payload; a refused one answers the
reason (`cannot resume a flow in state done (…)`, `stop closes the flow for good; pass
confirm: true`, …). A `pause`/`stop`/`drop_spec`/`release_round` that arrives while a prompt is being typed waits for
that dispatch to settle and then applies; if it cannot within 15 seconds it answers
"a dispatch is in flight — try again in a moment" and changes nothing.

Paths and log text in every flow tool come back home-shortened and redacted: a tool
answer is a transcript, so a spec title carrying a token is reported as
`[REDACTED]` while the flow file keeps the author's text.

The MCP never runs the pipeline by itself: no tool here starts a loop or a timer. A
step happens only when the host calls `flow_step`, or when someone runs
`reevesagents flow tick` on a schedule; the TUI and the Web UI render the badge and
tick nothing. Every call is explicit, which keeps this server flat — it gives a host
control, not an autonomous process.

## Safety Model

The MCP is a direct local control surface. It can start CLIs, type into them, and
stop them, so attach it only to CLIs you trust to drive local tools.

ReevesAgents keeps the safety boundary simple:

- MCP attach is explicit and per host CLI.
- Provider credentials stay inside provider CLIs.
- ReevesAgents does not proxy model traffic.
- Spawned workers do not get MCP tools by default.
- `max_agents` caps how many agents a run can hold.
- `max_lifetime_ms` can cap agent lifetime; `0` disables that cap.
- `stop`, `kill`, and delete tools act only on ReevesAgents run records and tmux
  targets tracked in local state.

For the main user flow, see [Agent control](https://reevesagents.mertkayacs.com/docs/#agent-control) in the online user guide.
