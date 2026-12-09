// Web client: renders the agent sidebar from /api/state, keeps it live over the
// /api/events SSE stream, and attaches xterm.js to an agent tmux window through
// the /term websocket bridge. Globals Terminal and FitAddon come from the xterm UMD
// bundles loaded before this script. No build step, no framework.

(() => {
  'use strict'

  const TERM_THEMES = {
    dark: {
      background: '#15191f',
      foreground: '#ece7dc',
      cursor: '#7eb8f5',
      selectionBackground: '#3a4b5f',
      black: '#15191f', brightBlack: '#817b70',
      red: '#d56a60', brightRed: '#d56a60',
      green: '#83a36f', brightGreen: '#83a36f',
      yellow: '#d7a84f', brightYellow: '#d7a84f',
      blue: '#7eb8f5', brightBlue: '#7eb8f5',
      white: '#ece7dc', brightWhite: '#ffffff',
    },
    light: {
      background: '#f7f9fc', foreground: '#25313d', cursor: '#1763aa',
      selectionBackground: '#bfd8f1',
      black: '#25313d', brightBlack: '#687987',
      red: '#b43b37', brightRed: '#c44b45',
      green: '#367342', brightGreen: '#448b50',
      yellow: '#916009', brightYellow: '#a67311',
      blue: '#1763aa', brightBlue: '#287ac3',
      white: '#5d6874', brightWhite: '#334252',
    },
  }

  const WEB_EN = {
    'common.delete': 'Delete',
    'web.live': 'live',
    'web.offline': 'offline',
    'web.languageTitle': 'Language',
    'web.activeAgents': 'active agents',
    'web.agents': 'Agents',
    'web.noAgents': 'No agents yet',
    'web.noAgentsBody': 'Create a run first, then add agents as the work grows.',
    'web.noActiveAgents': 'No active agents',
    'web.noActiveAgentsBody': 'Start a new run when you are ready. Ended runs stay in History.',
    'web.noAgentSelected': 'No agent selected',
    'web.noAgentSub': 'Pick an agent on the left, or create a run.',
    'web.addAgent': 'Add agent',
    'web.stop': 'Stop',
    'web.newAgent': 'New agent',
    'web.newRun': 'New run',
    'web.newRunTitle': 'create a new run',
    'web.webAgent': 'web agent',
    'web.noAgentAttached': 'No agent attached',
    'web.overlayBody': 'Select an agent to open its live pane. Closing the browser leaves the run active.',
    'web.unavailableBody': 'This agent does not have a live tmux window to open.',
    'web.newRunSubtitle': 'Create a run and start its first provider agent.',
    'web.addAgentSubtitle': 'Add one provider agent to an active run.',
    'web.createRun': 'Create run',
    'web.run': 'Run',
    'web.runName': 'Run name',
    'web.provider': 'Provider',
    'web.model': 'Model',
    'web.permissionMode': 'Permission mode',
    'web.askFirst': 'Ask first',
    'web.askFirstMeta': 'Keep provider approval prompts',
    'web.skipPrompts': 'Skip prompts',
    'web.skipPromptsMeta': 'Use only in trusted workspaces',
    'web.agentName': 'Agent name',
    'web.optional': 'optional',
    'web.workingDirectory': 'Working directory',
    'web.cwdPlaceholder': 'defaults to the server directory',
    'web.initialPrompt': 'Initial prompt',
    'web.initialPromptOpt': 'optional, typed in on start',
    'web.agentRunHelp': 'Choose the active run that will receive this agent.',
    'web.runNameHelp': 'Shown in the run list and history.',
    'web.providerHelp': 'Choose the provider CLI that will run this agent.',
    'web.modelHelp': 'Provider default is safest when unsure.',
    'web.permissionsHelp': 'Ask first is safer. Skip prompts only in trusted workspaces.',
    'web.agentNameHelp': 'Optional display name and tmux window name.',
    'web.cwdHelp': 'Agents start in this directory.',
    'web.promptHelp': 'Sent to the agent after its window opens.',
    'web.promptPlaceholder': 'What should this agent start working on?',
    'web.extraArgs': 'Extra flags',
    'web.extraArgsHelp': 'Passed to the CLI on launch, after the flags ReevesAgents sets.',
    'web.cancel': 'Cancel',
    'web.create': 'Create',
    'web.providerDefault': 'Provider default',
    'web.notInstalled': 'Not installed',
    'web.ready': 'Ready',
    'web.history': 'History',
    'web.archived': 'archived',
    'web.approvalsTitle': 'Pending approvals',
    'web.approve': 'Approve',
    'web.deny': 'Deny',
    'web.noRootProvider': 'no root provider',
    'web.addAgentTitle': 'add agent to {{name}}',
    'web.stopRunTitle': 'stop run {{name}}',
    'web.deleteRunTitle': 'delete stopped run {{name}}',
    'web.deleteHistoryTitle': 'delete archived run {{name}}',
    'web.stopAgentTitle': 'stop agent {{name}}',
    'web.deleteAgentTitle': 'delete stopped agent {{name}}',
    'web.openAgent': 'Open',
    'web.openAgentTitle': 'open agent {{name}}',
    'web.agentUnavailable': 'agent is unavailable',
    'web.noAgentWindow': 'agent has no tmux window',
    'web.noLiveTmuxTarget': 'run tmux session is unavailable',
    'web.unavailable': 'Unavailable',
    'web.addAgentActiveTitle': 'add an agent to an active run',
    'web.createRunFirstTitle': 'create a run before adding agents',
    'web.connecting': 'connecting',
    'web.closed': 'closed',
    'web.exited': 'exited',
    'web.error': 'error',
    'web.connectionError': 'connection error',
    'web.disconnected': 'disconnected',
    'web.stopAgentConfirm': 'Stop agent "{{name}}"? The running window for this agent will be closed.',
    'web.stopAgentError': 'Could not stop agent: {{message}}',
    'web.stopRunConfirm': 'Stop run "{{name}}"? Every agent in it will be stopped.',
    'web.stopRunError': 'Could not stop run: {{message}}',
    'web.deletePresetConfirm': 'Delete preset "{{name}}"?',
    'web.deleteRunConfirm': 'Delete stopped run "{{name}}"? A simple history record will be kept.',
    'web.deleteRunError': 'Could not delete stopped run: {{message}}',
    'web.deleteAgentConfirm': 'Delete stopped agent "{{name}}"? This removes the saved agent record.',
    'web.deleteAgentError': 'Could not delete stopped agent: {{message}}',
    'web.deleteHistoryConfirm': 'Delete archived run "{{name}}"? This only removes the saved history record.',
    'web.deleteHistoryError': 'Could not delete archived run: {{message}}',
    'web.agentEnded': 'agent has ended',
    'web.createRunFirst': 'Create a run first. Agents are added inside active runs.',
    'web.runInactive': 'This run is no longer active.',
    'web.noProvider': 'No installed provider is available for this mode.',
    'web.addingTo': 'Adding to {{name}} · {{count}}',
    'web.oneAgent': '{{count}} agent',
    'web.manyAgents': '{{count}} agents',
    'web.roleRoot': 'root',
    'web.roleWorker': 'worker',
    'web.statusQueued': 'queued',
    'web.statusWorking': 'working',
    'web.statusDone': 'done',
    'web.statusFailed': 'failed',
    'web.statusBlocked': 'blocked',
    'web.statusEnded': 'ended',
    'web.statusStale': 'stale',
    'web.statusRunning': 'running',
    'web.needsAttention': 'needs attention',
    'web.needsApproval': 'approval needed',
    'web.needsAnswer': 'answer needed',
    'web.hasQuestion': 'question waiting',
    'web.unknown': 'unknown',
    'web.useProvider': 'use {{name}}',
    'web.agentControl': 'Agent control',
    'web.agentControlTitle': 'attach the reevesagents MCP to your CLIs',
    'web.mcpTitle': 'Agent control',
    'web.mcpSubtitle': 'Attach the reevesagents MCP to your CLIs so an agent can spawn and drive other agents.',
    'web.mcpEmpty': 'No MCP-capable CLI was found on this machine.',
    'web.mcpAttachAll': 'Attach all',
    'web.mcpToolsLabel': 'Tool set',
    'web.mcpToolsFull': 'Full (all tools)',
    'web.mcpToolsCore': 'Core (8 tools)',
    'web.mcpClose': 'Close',
    'web.mcpAttach': 'Attach',
    'web.mcpDetach': 'Detach',
    'web.mcpAttached': 'Attached',
    'web.mcpDetached': 'Not attached',
    'web.mcpManual': 'Manual setup',
    'web.mcpNotInstalled': 'Not installed',
    'web.mcpManualHint': 'add it from this CLI by hand',
    'web.mcpAttachHint': 'add the MCP to this CLI',
    'web.mcpDetachHint': 'remove the MCP from this CLI',
    'web.mcpAttachError': 'Could not attach {{name}}: {{message}}',
    'web.mcpDetachError': 'Could not detach {{name}}: {{message}}',
    'web.mcpAttachAllError': 'Could not attach all: {{message}}',
    'web.mcpLoadError': 'Could not load MCP hosts: {{message}}',
    'web.config': 'Config',
    'web.themeDark': 'Dark',
    'web.themeLight': 'Light',
    'web.presets': 'Presets',
    'web.doctor': 'Doctor',
    'web.about': 'About',
    'web.loading': 'Loading...',
    'web.runningChecks': 'Running checks...',
    'web.start': 'Start',
    'web.presetsNoRun': 'Open a run first, then save it as a preset.',
    'web.aboutVersion': 'Version',
    'web.aboutPurpose': 'Purpose',
    'web.aboutPurposeValue': 'Local tmux-first workspace manager for AI CLI agents',
    'web.aboutInterface': 'Interface',
    'web.aboutInterfaceValue': 'Ink TUI, Web UI, and agent run CLI',
    'web.aboutRuntime': 'Runtime',
    'web.aboutRuntimeValue': 'tmux sessions and provider CLI windows',
    'web.aboutProviders': 'Providers',
    'web.aboutProvidersNone': 'none detected',
    'web.aboutLicense': 'License',
    'web.aboutRepository': 'Repository',
    'web.doctorSubtitle': 'Environment health checks for this machine.',
    'web.refresh': 'Refresh',
    'web.aboutSubtitle': 'Local tmux-first workspace manager for AI CLI agents.',
    'web.configSubtitle': 'Edit global settings.',
    'web.save': 'Save',
    'web.presetsSubtitle': 'Saved agent-team templates.',
    'web.saveCurrentRun': 'Save current run',
    'web.auth': 'Auth',
    'web.authDefaultLogin': 'Default login',
    'web.authApiKey': 'API key',
    'web.authHelp': 'Default uses the signed-in CLI session. API key forces key-based auth.',
    'web.effort': 'Reasoning effort',
    'web.effortLow': 'Low',
    'web.effortMedium': 'Medium',
    'web.effortHigh': 'High',
    'web.effortXhigh': 'Extra high',
    'web.effortMax': 'Max',
    'web.effortHelp': 'Higher effort spends more on reasoning. Provider default is safest.',
    'web.logs': 'Logs',
    'web.insightsTitle': 'Plan and logs',
    'web.insightsSubtitle': 'What the flow is doing and what your agents reported.',
    'web.tabPlan': 'Plan',
    'web.tabLogs': 'Logs',
    'web.logsAllRuns': 'All runs',
    'web.planFilterAll': 'All',
    'web.planFilterOpen': 'Open',
    'web.planFilterWaiting': 'Waiting for you',
    'web.planWaitingTitle': 'Waiting for you',
    'web.planNeedsBrief': 'needs a brief',
    'web.planBlockedOwner': 'blocked',
    'web.planEmptyTitle': 'No plan yet',
    'web.planEmptyBody': 'Import the project document with `reevesagents flow plan import`.',
    'web.planSpecOrigin': 'from the spec queue',
    'web.planGated': '{{status}} ({{state}})',
    'web.planDerivedCaption': 'Rows marked "from the spec queue" are derived from the flow state, not from a plan document.',
    'web.planDispatchUnknown': 'A dispatch was sent and never confirmed — the task it belongs to cannot be identified.',
    'web.planStatus_dispatching': 'dispatching',
    'web.planStatus_handed_over': 'handed over',
    'web.logsEmptyTitle': 'No notifications yet',
    'web.logsEmptyBody': 'Runs, approvals and flow events appear here as they happen.',
    'web.logsMarkRead': 'Mark all read',
    'web.logsMarkedRead': 'marked as read',
    'web.logsRun': 'Run',
    'web.logsUnreadOnly': 'Unread only',
    'web.logsCount': '{{shown}} of {{total}}',
    'web.logsLoadOlder': 'Load older',
    'web.planStatus': 'Status',
    'web.planCommit': 'Commit',
    'web.planRounds': 'Rounds',
    'web.planNotes': 'Notes',
    'web.planBrief': 'Brief',
    'web.planStatus_pending': 'pending',
    'web.planStatus_needs_brief': 'needs brief',
    'web.planStatus_queued': 'queued',
    'web.planStatus_in_work': 'in work',
    'web.planStatus_reviewing': 'reviewing',
    'web.planStatus_done': 'done',
    'web.planStatus_blocked_owner': 'blocked',
    'web.planStatus_skipped': 'skipped',
  }

  const el = {
    sidebarList: document.getElementById('sidebar-list'),
    sidebarEmpty: document.getElementById('sidebar-empty'),
    sidebarCount: document.getElementById('sidebar-count'),
    conn: document.getElementById('conn'),
    brandDuck: document.getElementById('brand-duck'),
    languageLabel: document.getElementById('language-label'),
    languageSelect: document.getElementById('language-select'),
    stageTitle: document.getElementById('stage-title'),
    stageSub: document.getElementById('stage-sub'),
    stageStatus: document.getElementById('stage-status'),
    overlay: document.getElementById('stage-overlay'),
    termWrap: document.getElementById('term-wrap'),
    termHost: document.getElementById('term-host'),
    newAgentBtn: document.getElementById('new-agent-btn'),
    newRunBtn: document.getElementById('new-run-btn'),
    emptyNewRun: document.getElementById('empty-new-run'),
    overlayNewRun: document.getElementById('overlay-new-run'),
    overlayNewAgent: document.getElementById('overlay-new-agent'),
    stageAddAgent: document.getElementById('stage-add-agent'),
    dialog: document.getElementById('new-dialog'),
    dialogTitle: document.getElementById('new-dialog-title'),
    dialogSubtitle: document.getElementById('new-dialog-subtitle'),
    targetRunNote: document.getElementById('target-run-note'),
    createRunTab: document.getElementById('create-run-tab'),
    createAgentTab: document.getElementById('create-agent-tab'),
    form: document.getElementById('new-form'),
    fProvider: document.getElementById('f-provider'),
    providerGrid: document.getElementById('provider-grid'),
    fModel: document.getElementById('f-model'),
    fAuthMode: document.getElementById('f-auth-mode'),
    fEffort: document.getElementById('f-effort'),
    authModeField: document.getElementById('auth-mode-field'),
    effortField: document.getElementById('effort-field'),
    fPermissions: document.getElementById('f-permissions'),
    permissionGrid: document.getElementById('permission-grid'),
    fNickname: document.getElementById('f-nickname'),
    fRunName: document.getElementById('f-run-name'),
    fAgentRun: document.getElementById('f-agent-run'),
    agentRunField: document.getElementById('agent-run-field'),
    runNameField: document.getElementById('run-name-field'),
    fCwd: document.getElementById('f-cwd'),
    cwdField: document.getElementById('cwd-field'),
    fPrompt: document.getElementById('f-prompt'),
    fExtraArgs: document.getElementById('f-extra-args'),
    newError: document.getElementById('new-error'),
    newCancel: document.getElementById('new-cancel'),
    newSubmit: document.getElementById('new-submit'),
    agentControlBtn: document.getElementById('agent-control-btn'),
    mcpDialog: document.getElementById('mcp-dialog'),
    mcpDialogTitle: document.getElementById('mcp-dialog-title'),
    mcpDialogSubtitle: document.getElementById('mcp-dialog-subtitle'),
    mcpHostList: document.getElementById('mcp-host-list'),
    mcpEmpty: document.getElementById('mcp-empty'),
    mcpError: document.getElementById('mcp-error'),
    mcpNotice: document.getElementById('mcp-notice'),
    mcpAttachAll: document.getElementById('mcp-attach-all'),
    mcpTools: document.getElementById('mcp-tools'),
    mcpToolsLabel: document.getElementById('mcp-tools-label'),
    mcpClose: document.getElementById('mcp-close'),
    doctorBtn: document.getElementById('doctor-btn'),
    doctorDialog: document.getElementById('doctor-dialog'),
    doctorList: document.getElementById('doctor-list'),
    doctorError: document.getElementById('doctor-error'),
    doctorRefresh: document.getElementById('doctor-refresh'),
    doctorClose: document.getElementById('doctor-close'),
    aboutBtn: document.getElementById('about-btn'),
    logsBtn: document.getElementById('logs-btn'),
    insightsDialog: document.getElementById('insights-dialog'),
    insightsClose: document.getElementById('insights-close'),
    planDialog: document.getElementById('plan-dialog'),
    planDialogTitle: document.getElementById('plan-dialog-title'),
    planClose: document.getElementById('plan-close'),
    planPlayPause: document.getElementById('plan-play-pause'),
    planError: document.getElementById('plan-error'),
    planPanel: document.getElementById('plan-panel'),
    logsPanel: document.getElementById('logs-panel'),
    planList: document.getElementById('plan-list'),
    planEmpty: document.getElementById('plan-empty'),
    planDerived: document.getElementById('plan-derived'),
    planUnknown: document.getElementById('plan-dispatch-unknown'),
    planDetail: document.getElementById('plan-detail'),
    planWaiting: document.getElementById('plan-waiting'),
    planTicks: document.getElementById('plan-ticks'),
    planProgressFill: document.getElementById('plan-progress-fill'),
    planProgressText: document.getElementById('plan-progress-text'),
    planProgressBar: document.querySelector('#plan-panel .plan-progress-bar'),
    planFilterAll: document.getElementById('plan-filter-all'),
    planFilterOpen: document.getElementById('plan-filter-open'),
    planFilterWaiting: document.getElementById('plan-filter-waiting'),
    logsList: document.getElementById('logs-list'),
    logsEmpty: document.getElementById('logs-empty'),
    logsError: document.getElementById('logs-error'),
    logsFilterRun: document.getElementById('logs-filter-run'),
    logsUnread: document.getElementById('logs-unread'),
    logsMarkRead: document.getElementById('logs-mark-read'),
    logsAnnouncer: document.getElementById('logs-announcer'),
    logsCount: document.getElementById('logs-count'),
    logsOlder: document.getElementById('logs-older'),
    aboutDialog: document.getElementById('about-dialog'),
    aboutList: document.getElementById('about-list'),
    aboutClose: document.getElementById('about-close'),
    welcomeDialog: document.getElementById('welcome-dialog'),
    welcomeTitle: document.getElementById('welcome-title'),
    welcomeSubtitle: document.getElementById('welcome-subtitle'),
    welcomeIntro: document.getElementById('welcome-intro'),
    welcomeDoorRun: document.getElementById('welcome-door-run'),
    welcomeDoorConnect: document.getElementById('welcome-door-connect'),
    welcomeConnect: document.getElementById('welcome-connect'),
    welcomeClose: document.getElementById('welcome-close'),
    configBtn: document.getElementById('config-btn'),
    configDialog: document.getElementById('config-dialog'),
    configList: document.getElementById('config-list'),
    configError: document.getElementById('config-error'),
    configSave: document.getElementById('config-save'),
    configClose: document.getElementById('config-close'),
    presetsBtn: document.getElementById('presets-btn'),
    presetsDialog: document.getElementById('presets-dialog'),
    presetsList: document.getElementById('presets-list'),
    presetNameInput: document.getElementById('preset-name-input'),
    presetSave: document.getElementById('preset-save'),
    presetsError: document.getElementById('presets-error'),
    presetsClose: document.getElementById('presets-close'),
  }

  let runs = []
  // Insights dialog state: which tab, which filter, and the payloads it renders. Kept in one object so a refresh
  // from the SSE stream and a click on a tab cannot disagree about what is on screen.
  const insights = {
    tab: 'plan',
    planFilter: 'all',
    runId: '',
    plan: null,
    // The derived work view (rows from the flow state, the plan and the notes): a spec-only flow has no plan document and
    // still knows which task is in work, who holds it and which commit closed the last one.
    work: null,
    logs: [],
    // How many events match the current filters, loaded or not; and a counter that a filter change bumps, so a page
    // fetched for the previous filters is dropped instead of merged into the new list.
    logsTotal: 0,
    logsGeneration: 0,
    readSeq: 0,
    latestSeq: 0,
    notifications: null,
    // The driver's receipt from the last snapshot (`/api/state.tick`): who advances flows and when it last did.
    tick: null,
  }
  // When the client first saw each notification summary, so a reload mid-pulse keeps the remainder.
  const pulseSeenAt = new Map()
  let pulseTimer = null
  let history = []
  let approvals = []
  let providers = []
  // Server snapshots may outlive the discovery TTL. Keep a stable set of
  // options for this form until it closes; a new form probes the server again.
  const dialogModels = new Map()
  const modelRequests = new Map()
  let appVersion = ''
  let language = 'en'
  let webTheme = 'dark'
  let languages = []
  let messages = WEB_EN
  let welcomeChecked = false
  let selectedId = null
  let session = null // { id, ws, term, fit, observer }
  let createContext = { kind: 'run', runId: '' }
  let createSubmitting = false
  let mcpHosts = []
  let mcpBusy = false
  let mcpLoading = false
  let mcpLoadFailed = false
  let doctorLoading = false

  // --- http helpers ---------------------------------------------------------

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { /* non-json error body */ }
    if (!res.ok) {
      const msg = (data && data.error) || text || `request failed (${res.status})`
      throw new Error(msg)
    }
    return data
  }

  // --- initial load + live stream ------------------------------------------

  async function loadState() {
    // The same reader as every later refresh: it is the call that measures the server clock, and a first load without that
    // measurement renders the driver line from a clock the browser has not corrected yet (block 71).
    await refreshState()
  }

  // The server clock, measured once per snapshot: the stream cannot carry it (a clock in the frame is exactly the value
  // that made every frame different), so the offset is refreshed whenever a snapshot is read — including on every
  // (re)connection, which is when a browser tab that slept needs it most.
  let clockOffset = 0

  // Any payload that carries the server clock — the snapshot, or a frame that was actually sent — corrects this browser's
  // clock for the line it computes locally.
  function noteServerClock(data) {
    const offset = ticks.clockOffset(data, Date.now())
    if (offset !== null) clockOffset = offset
  }

  async function refreshState() {
    const data = await api('GET', '/api/state')
    noteServerClock(data)
    applyState(data)
  }

  // One consumer for "a state payload arrived", whether it is the first `/api/state` load or an SSE frame. A field
  // that a frame does not carry (providers, language, theme, version — the stream sends neither) is left untouched
  // instead of being reset to an empty value, which is what a shared consumer must respect.
  function applyState(data) {
    if (Array.isArray(data.providers)) providers = data.providers
    if (Array.isArray(data.runs)) runs = data.runs
    if (Array.isArray(data.history)) history = data.history
    if (Array.isArray(data.approvals)) approvals = data.approvals
    // A snapshot can change the flow's state under an open dialog (another tab pressed Pause, a ticker escalated it). Without this the
    // button kept its old label and a second click answered `already_paused` — a stale button is a bug the operator has to interpret
    // (block 51).
    if (data.tick !== undefined) {
      insights.tick = data.tick
      renderPlanTicks()
    }
    syncPlanPlayPause()
    if (typeof data.version === 'string' && data.version) appVersion = data.version
    if (data.language) applyLanguage(data.language)
    if (data.web_theme) applyTheme(data.web_theme)
    if (Array.isArray(data.providers)) {
      renderProviders()
      if (el.dialog.open) refreshModels()
    }
    if (data.notifications) {
      const previous = insights.notifications
      insights.notifications = data.notifications
      // Remember when each timestamp was first seen (diagnostics only): the remaining time is measured from the
      // event's server stamp to now, so a reload continues the ring instead of restarting it.
      for (const entry of data.notifications.unread_by || []) {
        if (entry.latest_ts && !pulseSeenAt.has(entry.latest_ts)) pulseSeenAt.set(entry.latest_ts, Date.now())
      }
      // The dialog refreshes itself from the same stream. Marking read on another tab does not change
      // `latest_seq` — only `read_seq` and `unread` — so the condition watches those as well, or this tab keeps
      // showing rows highlighted as unread after somebody has read them.
      const changed = previous && (
        previous.latest_seq !== data.notifications.latest_seq
        || previous.read_seq !== data.notifications.read_seq
        || previous.unread !== data.notifications.unread
      )
      if (el.insightsDialog.open && changed) void loadLogs()
      schedulePulseTick()
    }
    renderSidebar()
    reconcileCreateDialog()
    reconcileSelectedAgent()
    if (!welcomeChecked) { welcomeChecked = true; maybeShowWelcome() }
  }

  // The state the last rendered frame described, minus the driver line. A frame whose state is identical changed nothing
  // but time — and time is not an event: it must not rebuild the cards (block 71).
  let lastFrameKey = ''

  function subscribe() {
    const events = new EventSource('/api/events')
    events.onopen = () => {
      setConn('live')
      // A (re)connection re-reads the snapshot: it carries the server clock, and the driver line must be rebuilt from the
      // marks rather than from whatever the previous connection was showing.
      void refreshState().catch(() => {})
    }
    events.onerror = () => setConn('down')
    events.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        // The clock first: the line about to be drawn is computed from this browser's clock, corrected by the server's.
        noteServerClock(data)
        const key = ticks.frameKey(data)
        // The driver line next: a new receipt, a new deadline or a changed `active` is news even when nothing else moved.
        if (data.tick !== undefined) {
          insights.tick = data.tick
          renderPlanTicks()
        }
        if (key === lastFrameKey) return
        lastFrameKey = key
        // Everything a frame carries goes through the same consumer as the first load. The previous version only
        // copied runs/history/approvals and dropped `notifications`, so a read (or a new event) on the stream never
        // reached the badge, the pulse or the open Logs list.
        applyState(data)
      } catch { /* ignore malformed frame */ }
    }
  }

  function setConn(state) {
    el.conn.dataset.state = state
    el.conn.textContent = state === 'down' ? t('web.offline') : t('web.live')
  }

  function t(key, values) {
    let text = messages[key] || WEB_EN[key] || key
    for (const [name, value] of Object.entries(values || {})) {
      text = text.replaceAll(`{{${name}}}`, String(value))
    }
    return text
  }

  function applyLanguage(payload) {
    if (!payload || typeof payload !== 'object') return
    language = payload.current || language
    languages = Array.isArray(payload.languages) ? payload.languages : languages
    messages = { ...WEB_EN, ...(payload.translations || {}) }
    document.documentElement.lang = language
    const current = languages.find(item => item.code === language)
    document.documentElement.dir = current && current.dir === 'rtl' ? 'rtl' : 'ltr'
    renderLanguageSelect()
    applyStaticTranslations()
  }

  function renderLanguageSelect() {
    if (!el.languageSelect) return
    const current = el.languageSelect.value || language
    el.languageSelect.innerHTML = ''
    for (const option of languages) {
      const item = document.createElement('option')
      item.value = option.code
      item.textContent = `${option.flag} ${option.nativeName}`
      item.title = option.name
      el.languageSelect.appendChild(item)
    }
    el.languageSelect.value = [...el.languageSelect.options].some(option => option.value === current) ? current : language
  }

  function applyStaticTranslations() {
    el.languageLabel.textContent = t('web.languageTitle')
    el.languageSelect.setAttribute('aria-label', t('web.languageTitle'))
    el.languageSelect.parentElement.title = t('web.languageTitle')
    el.newAgentBtn.textContent = t('web.newAgent')
    el.newRunBtn.textContent = t('web.newRun')
    el.newRunBtn.title = t('web.newRunTitle')
    el.agentControlBtn.textContent = t('web.agentControl')
    el.agentControlBtn.title = t('web.agentControlTitle')
    el.configBtn.textContent = t('web.config')
    el.presetsBtn.textContent = t('web.presets')
    el.doctorBtn.textContent = t('web.doctor')
    el.aboutBtn.textContent = t('web.about')
    el.welcomeTitle.textContent = t('setup.title')
    el.welcomeSubtitle.textContent = t('setup.subtitle')
    el.welcomeIntro.textContent = t('setup.intro')
    el.welcomeDoorRun.textContent = `${t('setup.startRun')} (${t('setup.startRunHint')})`
    el.welcomeDoorConnect.textContent = `${t('setup.connectAll')} (${t('setup.connectAllHint')})`
    el.welcomeConnect.textContent = t('web.agentControl')
    el.welcomeClose.textContent = t('setup.done')
    el.mcpDialogTitle.textContent = t('web.mcpTitle')
    el.mcpDialogSubtitle.textContent = t('web.mcpSubtitle')
    el.mcpEmpty.textContent = t('web.mcpEmpty')
    el.mcpAttachAll.textContent = t('web.mcpAttachAll')
    if (el.mcpToolsLabel) el.mcpToolsLabel.textContent = t('web.mcpToolsLabel')
    if (el.mcpTools) {
      const fullOpt = el.mcpTools.querySelector('option[value="full"]')
      const coreOpt = el.mcpTools.querySelector('option[value="core"]')
      if (fullOpt) fullOpt.textContent = t('web.mcpToolsFull')
      if (coreOpt) coreOpt.textContent = t('web.mcpToolsCore')
    }
    el.mcpClose.textContent = t('web.mcpClose')
    if (el.mcpDialog.open) renderMcpHosts()
    el.emptyNewRun.textContent = t('web.newRun')
    el.overlayNewRun.textContent = t('web.newRun')
    el.overlayNewAgent.textContent = t('web.newAgent')
    el.stageAddAgent.textContent = t('web.addAgent')
    document.querySelector('.sidebar-title').textContent = t('web.agents')
    document.querySelector('.sidebar-kicker').textContent = t('web.activeAgents')
    document.querySelector('.empty-title').textContent = t('web.noAgents')
    document.querySelector('.empty-body').textContent = t('web.noAgentsBody')
    document.querySelector('.overlay-eyebrow').textContent = t('web.webAgent')
    if (!selectedId) {
      document.querySelector('.overlay-title').textContent = t('web.noAgentAttached')
      document.querySelector('.overlay-body').textContent = t('web.overlayBody')
    } else {
      const found = findAgent(selectedId)
      if (found && !found.terminal.canAttach) {
        setOverlayCopy(disabledReasonLabel(found.terminal), t('web.unavailableBody'))
        setStageStatus('closed', disabledReasonLabel(found.terminal))
      }
    }
    el.createRunTab.textContent = t('web.newRun')
    el.createAgentTab.textContent = t('web.newAgent')
    document.querySelector('#agent-run-field .field-label').textContent = t('web.run')
    document.querySelector('#run-name-field .field-label').textContent = t('web.runName')
    document.querySelector('.provider-field .field-label').textContent = t('web.provider')
    document.querySelector('.model-field .field-label').textContent = t('web.model')
    document.querySelector('.permissions-field .field-label').textContent = t('web.permissionMode')
    document.querySelector('[data-permission="ask"] .permission-title').textContent = t('web.askFirst')
    document.querySelector('[data-permission="ask"] .permission-meta').textContent = t('web.askFirstMeta')
    document.querySelector('[data-permission="skip"] .permission-title').textContent = t('web.skipPrompts')
    document.querySelector('[data-permission="skip"] .permission-meta').textContent = t('web.skipPromptsMeta')
    document.querySelector('#f-permissions option[value="ask"]').textContent = t('web.askFirst')
    document.querySelector('#f-permissions option[value="skip"]').textContent = t('web.skipPrompts')
    document.querySelector('#agent-name-field .field-label').innerHTML = `${t('web.agentName')} <span class="field-opt">${t('web.optional')}</span>`
    document.querySelector('#cwd-field .field-label').textContent = t('web.workingDirectory')
    document.querySelector('#f-cwd').placeholder = t('web.cwdPlaceholder')
    document.querySelector('#prompt-field .field-label').innerHTML = `${t('web.initialPrompt')} <span class="field-opt">${t('web.initialPromptOpt')}</span>`
    document.querySelector('#extra-args-field .field-label').innerHTML = `${t('web.extraArgs')} <span class="field-opt">${t('web.optional')}</span>`
    setText('#extra-args-help', t('web.extraArgsHelp'))
    setText('#agent-run-help', t('web.agentRunHelp'))
    setText('#run-name-help', t('web.runNameHelp'))
    setText('#provider-help', t('web.providerHelp'))
    setText('#model-help', t('web.modelHelp'))
    setText('#permissions-help', t('web.permissionsHelp'))
    setText('#agent-name-help', t('web.agentNameHelp'))
    setText('#cwd-help', t('web.cwdHelp'))
    setText('#prompt-help', t('web.promptHelp'))
    el.newCancel.textContent = t('web.cancel')
    syncCreateFields()
    if (!selectedId) {
      el.stageTitle.textContent = t('web.noAgentSelected')
      el.stageSub.textContent = t('web.noAgentSub')
    }
    document.querySelector('#auth-mode-field .field-label').textContent = t('web.auth')
    document.querySelector('#f-auth-mode option[value=""]').textContent = t('web.authDefaultLogin')
    document.querySelector('#f-auth-mode option[value="api-key"]').textContent = t('web.authApiKey')
    document.querySelector('#auth-mode-field .field-help').textContent = t('web.authHelp')
    document.querySelector('#effort-field .field-label').textContent = t('web.effort')
    document.querySelector('#f-effort option[value=""]').textContent = t('web.providerDefault')
    document.querySelector('#f-effort option[value="low"]').textContent = t('web.effortLow')
    document.querySelector('#f-effort option[value="medium"]').textContent = t('web.effortMedium')
    document.querySelector('#f-effort option[value="high"]').textContent = t('web.effortHigh')
    document.querySelector('#f-effort option[value="xhigh"]').textContent = t('web.effortXhigh')
    document.querySelector('#f-effort option[value="max"]').textContent = t('web.effortMax')
    document.querySelector('#effort-field .field-help').textContent = t('web.effortHelp')
    document.querySelector('#doctor-dialog .dialog-title').textContent = t('web.doctor')
    document.querySelector('#doctor-dialog .dialog-subtitle').textContent = t('web.doctorSubtitle')
    el.doctorRefresh.textContent = t('web.refresh')
    el.doctorClose.textContent = t('web.mcpClose')
    el.logsBtn.textContent = t('web.logs')
    document.querySelector('#insights-dialog .dialog-title').textContent = t('web.logsTitle')
    document.querySelector('#insights-dialog .dialog-subtitle').textContent = t('web.logsSubtitle')
    el.planClose.textContent = t('web.mcpClose')
    el.planFilterAll.textContent = t('web.planFilterAll')
    el.planFilterOpen.textContent = t('web.planFilterOpen')
    el.planFilterWaiting.textContent = t('web.planFilterWaiting')
    el.logsMarkRead.textContent = t('web.logsMarkRead')
    el.logsOlder.textContent = t('web.logsLoadOlder')
    el.insightsClose.textContent = t('web.mcpClose')
    document.querySelector('#logs-panel .logs-filter span').textContent = t('web.logsRun')
    document.querySelector('#logs-panel .logs-toggle span').textContent = t('web.logsUnreadOnly')
    document.querySelector('#plan-derived').textContent = t('web.planDerivedCaption')
    document.querySelector('#plan-dispatch-unknown').textContent = t('web.planDispatchUnknown')
    document.querySelector('#plan-empty .empty-title').textContent = t('web.planEmptyTitle')
    document.querySelector('#plan-empty .empty-body').textContent = t('web.planEmptyBody')
    document.querySelector('#logs-empty .empty-title').textContent = t('web.logsEmptyTitle')
    document.querySelector('#logs-empty .empty-body').textContent = t('web.logsEmptyBody')
    document.querySelector('#about-dialog .dialog-title').textContent = `${t('web.about')} ReevesAgents`
    document.querySelector('#about-dialog .dialog-subtitle').textContent = t('web.aboutSubtitle')
    el.aboutClose.textContent = t('web.mcpClose')
    document.querySelector('#config-dialog .dialog-title').textContent = t('web.config')
    document.querySelector('#config-dialog .dialog-subtitle').textContent = t('web.configSubtitle')
    el.configSave.textContent = t('web.save')
    el.configClose.textContent = t('web.mcpClose')
    document.querySelector('#presets-dialog .dialog-title').textContent = t('web.presets')
    document.querySelector('#presets-dialog .dialog-subtitle').textContent = t('web.presetsSubtitle')
    document.querySelector('#preset-save-field .field-label').textContent = t('web.saveCurrentRun')
    el.presetSave.textContent = t('web.saveCurrentRun')
    el.presetsClose.textContent = t('web.mcpClose')
    renderSidebar()
  }

  function setText(selector, value) {
    const node = document.querySelector(selector)
    if (node) node.textContent = value
  }

  // --- rendering ------------------------------------------------------------

  function findAgent(id) {
    for (const run of runs) {
      for (const t of run.terminals) if (t.id === id) return { run, terminal: t }
    }
    return null
  }

  function runningRuns() {
    return runs.filter(run => run.status === 'running')
  }

  function preferredRunId() {
    const selected = selectedId ? findAgent(selectedId) : null
    if (selected && selected.run.status === 'running') return selected.run.id
    const first = runningRuns()[0]
    return first ? first.id : ''
  }

  function providerById(id) {
    return providers.find(provider => provider.id === id) || null
  }

  function providerColor(id) {
    const provider = providerById(id)
    return provider ? provider.color : '#7eb8f5'
  }

  function renderProviders() {
    const current = el.fProvider.value
    el.fProvider.innerHTML = ''
    el.providerGrid.innerHTML = ''
    for (const p of providers) {
      const opt = document.createElement('option')
      opt.value = p.id
      opt.textContent = p.available ? p.name : `${p.name} (${t('web.notInstalled')})`
      opt.disabled = !p.available
      el.fProvider.appendChild(opt)

      const choice = document.createElement('button')
      choice.className = 'provider-option'
      choice.type = 'button'
      choice.role = 'option'
      choice.dataset.provider = p.id
      choice.style.setProperty('--provider-color', p.color)
      choice.disabled = opt.disabled
      choice.title = opt.disabled ? opt.textContent : t('web.useProvider', { name: p.name })
      choice.addEventListener('click', () => selectProvider(p.id))
      choice.addEventListener('keydown', (ev) => handleProviderKeydown(ev, p.id))

      const swatch = document.createElement('span')
      swatch.className = 'provider-swatch'
      choice.appendChild(swatch)

      const body = document.createElement('span')
      body.className = 'provider-body'
      const name = document.createElement('span')
      name.className = 'provider-name'
      name.textContent = p.name
      body.appendChild(name)
      const meta = document.createElement('span')
      meta.className = 'provider-meta'
      meta.textContent = providerMeta(p)
      body.appendChild(meta)
      choice.appendChild(body)
      el.providerGrid.appendChild(choice)
    }
    const currentOption = [...el.fProvider.options].find(opt => opt.value === current && !opt.disabled)
    const firstAvailable = [...el.fProvider.options].find(opt => !opt.disabled)
    if (currentOption) el.fProvider.value = currentOption.value
    else if (firstAvailable) el.fProvider.value = firstAvailable.value
    if (el.fProvider.value !== current) el.fModel.value = ''
    updateProviderSelection()
    renderModels()
    updateLaunchKnobVisibility()
    updateCreateSubmitState()
  }

  function providerMeta(provider) {
    if (!provider.available) return t('web.notInstalled')
    return t('web.ready')
  }

  function selectProvider(providerId) {
    const option = [...el.fProvider.options].find(item => item.value === providerId)
    if (!option || option.disabled) return
    if (el.fProvider.value !== providerId) el.fModel.value = ''
    el.fProvider.value = providerId
    updateProviderSelection()
    renderModels()
    refreshModels()
    updateLaunchKnobVisibility()
    updateCreateSubmitState()
  }

  function handleProviderKeydown(ev, providerId) {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      selectProvider(providerId)
      return
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown' || ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      focusProvider(providerId, ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : -1)
    }
  }

  function focusProvider(providerId, delta) {
    const choices = [...el.providerGrid.querySelectorAll('.provider-option')].filter(option => !option.disabled)
    if (choices.length === 0) return
    const currentIdx = Math.max(0, choices.findIndex(option => option.dataset.provider === providerId))
    const next = choices[(currentIdx + delta + choices.length) % choices.length]
    if (next) next.focus()
  }

  function updateProviderSelection() {
    const selected = providerById(el.fProvider.value)
    if (selected) el.dialog.style.setProperty('--selected-provider-color', selected.color)
    else el.dialog.style.removeProperty('--selected-provider-color')
    for (const option of el.providerGrid.querySelectorAll('.provider-option')) {
      const active = option.dataset.provider === el.fProvider.value && !option.disabled
      option.setAttribute('aria-selected', String(active))
      option.tabIndex = active ? 0 : -1
    }
  }

  function modelLabel(model) {
    return model || t('web.providerDefault')
  }

  function agentCountLabel(count) {
    return count === 1 ? t('web.oneAgent', { count }) : t('web.manyAgents', { count })
  }

  function refreshModels() {
    const provider = providerById(el.fProvider.value)
    if (!provider?.available || !provider.discoverModels || dialogModels.has(provider.id) || modelRequests.has(provider.id)) return
    const id = provider.id
    const request = api('POST', `/api/provider-models?provider=${encodeURIComponent(id)}`, {})
      .then(models => {
        if (!el.dialog.open || !providerById(id)?.available || !Array.isArray(models)) return
        dialogModels.set(id, models)
        if (el.fProvider.value === id) renderModels()
      })
      .catch(() => { /* Keep the current options when the server is unreachable. */ })
      .finally(() => modelRequests.delete(id))
    modelRequests.set(id, request)
  }

  function renderModels() {
    const selected = providerById(el.fProvider.value)
    const current = el.fModel.value
    const base = selected && Array.isArray(selected.models) ? selected.models : ['']
    const options = base.map(id => ({ id, label: modelLabel(id) }))
      .concat(dialogModels.get(selected?.id) ?? [])
    const existing = [...el.fModel.options]
    if (existing.length !== options.length
      || options.some(({ id, label }, i) => existing[i].value !== id || existing[i].textContent !== label)) {
      el.fModel.innerHTML = ''
      for (const { id, label } of options) {
        const opt = document.createElement('option')
        opt.value = id
        opt.textContent = label
        el.fModel.appendChild(opt)
      }
      el.fModel.value = options.some(({ id }) => id === current) ? current : ''
    }
    el.fModel.disabled = !selectedProviderAvailable()
    updateCreateSubmitState()
  }

  // Auth mode and reasoning effort apply only to providers whose launch command
  // uses them; the flags come from the provider registry via /api/state. Hide the
  // irrelevant knobs and reset them so a stale value is never submitted.
  function updateLaunchKnobVisibility() {
    const provider = providerById(el.fProvider.value)
    const showAuthMode = !!(provider && provider.supportsAuthMode)
    const showEffort = !!(provider && provider.supportsEffort)
    el.authModeField.hidden = !showAuthMode
    el.effortField.hidden = !showEffort
    if (!showAuthMode) el.fAuthMode.value = ''
    if (!showEffort) el.fEffort.value = ''
  }

  function updatePermissionSelection() {
    for (const option of el.permissionGrid.querySelectorAll('.permission-option')) {
      const active = option.dataset.permission === el.fPermissions.value
      option.setAttribute('aria-checked', String(active))
      option.tabIndex = active ? 0 : -1
    }
  }

  function selectPermission(value) {
    if (value !== 'ask' && value !== 'skip') return
    el.fPermissions.value = value
    updatePermissionSelection()
  }

  function handlePermissionKeydown(ev) {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      selectPermission(ev.currentTarget.dataset.permission)
      return
    }
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowUp') return
    ev.preventDefault()
    const values = ['ask', 'skip']
    const currentIdx = Math.max(0, values.indexOf(el.fPermissions.value))
    const delta = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : -1
    const next = values[(currentIdx + delta + values.length) % values.length]
    selectPermission(next)
    const nextButton = el.permissionGrid.querySelector(`[data-permission="${next}"]`)
    if (nextButton) nextButton.focus()
  }

  function selectedProviderAvailable() {
    const selected = el.fProvider.selectedOptions[0]
    return !!selected && !selected.disabled && !!selected.value
  }

  function showDialogError(message) {
    el.newError.textContent = message
    el.newError.hidden = false
  }

  // --- brand animation ------------------------------------------------------

  async function initBrandDuck() {
    try {
      const animation = await api('GET', '/brand-duck.json')
      renderBrandDuck(animation)
    } catch {
      el.brandDuck.dataset.ready = 'error'
    }
  }

  function renderBrandDuck(animation) {
    if (!animation || !Array.isArray(animation.layers) || !Array.isArray(animation.assets)) return

    const svg = svgEl('svg')
    svg.setAttribute('viewBox', `0 0 ${animation.w || 51} ${animation.h || 63}`)
    svg.setAttribute('role', 'img')
    svg.setAttribute('focusable', 'false')

    const title = svgEl('title')
    title.textContent = 'ReevesAgents duck'
    svg.appendChild(title)

    const assets = new Map(animation.assets.map(asset => [asset.id, asset]))
    const animatedLayers = []
    for (const layer of [...animation.layers].reverse()) {
      const asset = assets.get(layer.refId)
      if (!asset || !Array.isArray(asset.layers)) continue
      const group = svgEl('g')
      group.dataset.layer = layer.nm || layer.refId
      renderAssetLayers(group, asset.layers)
      svg.appendChild(group)
      animatedLayers.push({ layer, group })
    }

    el.brandDuck.innerHTML = ''
    el.brandDuck.appendChild(svg)
    el.brandDuck.dataset.ready = 'true'

    const durationFrames = (animation.op || 120) - (animation.ip || 0)
    const frameRate = animation.fr || 60
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const applyFrame = frame => {
      for (const item of animatedLayers) item.group.setAttribute('transform', layerTransform(item.layer, frame))
      el.brandDuck.dataset.frame = String(Math.round(frame))
    }

    applyFrame(animation.ip || 0)
    if (reducedMotion) return

    const startedAt = window.performance.now()
    const tick = now => {
      const elapsed = (now - startedAt) / 1000
      const frame = (animation.ip || 0) + ((elapsed * frameRate) % durationFrames)
      applyFrame(frame)
      window.requestAnimationFrame(tick)
    }
    window.requestAnimationFrame(tick)
  }

  function renderAssetLayers(parent, layers) {
    for (const layer of [...layers].reverse()) {
      const shape = (layer.shapes || []).find(item => item.ty === 'sh')
      const fill = (layer.shapes || []).find(item => item.ty === 'fl')
      if (!shape || !fill) continue
      const path = svgEl('path')
      path.setAttribute('d', shapePath(shape.ks && shape.ks.k))
      path.setAttribute('fill', rgb(fill.c && fill.c.k))
      path.setAttribute('fill-opacity', String(valueOf(fill.o) / 100))

      const group = svgEl('g')
      group.setAttribute('transform', layerTransform(layer, 0))
      group.setAttribute('opacity', String(valueOf(layer.ks && layer.ks.o) / 100))
      group.appendChild(path)
      parent.appendChild(group)
    }
  }

  function svgEl(name) {
    return document.createElementNS('http://www.w3.org/2000/svg', name)
  }

  function shapePath(shape) {
    if (!shape || !Array.isArray(shape.v) || shape.v.length === 0) return ''
    const parts = [`M ${fmt(shape.v[0][0])} ${fmt(shape.v[0][1])}`]
    for (let i = 1; i < shape.v.length; i += 1) {
      addSegment(parts, shape, i - 1, i)
    }
    if (shape.c) {
      addSegment(parts, shape, shape.v.length - 1, 0)
      parts.push('Z')
    }
    return parts.join(' ')
  }

  function addSegment(parts, shape, fromIndex, toIndex) {
    const from = shape.v[fromIndex]
    const to = shape.v[toIndex]
    const out = shape.o && shape.o[fromIndex] ? shape.o[fromIndex] : [0, 0]
    const inn = shape.i && shape.i[toIndex] ? shape.i[toIndex] : [0, 0]
    const c1 = [from[0] + out[0], from[1] + out[1]]
    const c2 = [to[0] + inn[0], to[1] + inn[1]]
    if (samePoint(c1, from) && samePoint(c2, to)) {
      parts.push(`L ${fmt(to[0])} ${fmt(to[1])}`)
    } else {
      parts.push(`C ${fmt(c1[0])} ${fmt(c1[1])} ${fmt(c2[0])} ${fmt(c2[1])} ${fmt(to[0])} ${fmt(to[1])}`)
    }
  }

  function layerTransform(layer, frame) {
    const ks = layer.ks || {}
    const anchor = valueOf(ks.a, frame)
    const position = valueOf(ks.p, frame)
    const scale = valueOf(ks.s, frame)
    const rotation = valueOf(ks.r, frame)
    const sx = Array.isArray(scale) ? scale[0] / 100 : 1
    const sy = Array.isArray(scale) ? scale[1] / 100 : sx
    return [
      `translate(${fmt(position[0])} ${fmt(position[1])})`,
      `rotate(${fmt(rotation || 0)})`,
      `scale(${fmt(sx)} ${fmt(sy)})`,
      `translate(${-fmt(anchor[0])} ${-fmt(anchor[1])})`,
    ].join(' ')
  }

  function valueOf(prop, frame = 0) {
    if (!prop) return [0, 0]
    if (prop.a === 1 && Array.isArray(prop.k)) return keyedValue(prop.k, frame)
    return prop.k
  }

  function keyedValue(keys, frame) {
    if (keys.length === 0) return [0, 0]
    for (let i = 0; i < keys.length - 1; i += 1) {
      const current = keys[i]
      const next = keys[i + 1]
      if (frame < current.t || frame > next.t) continue
      const span = Math.max(1, next.t - current.t)
      const eased = ease((frame - current.t) / span)
      return mix(current.s, next.s, eased)
    }
    return keys[keys.length - 1].s
  }

  function mix(from, to, amount) {
    return from.map((value, index) => value + ((to[index] || 0) - value) * amount)
  }

  function ease(value) {
    const x = Math.max(0, Math.min(1, value))
    return x * x * (3 - (2 * x))
  }

  function rgb(value) {
    if (!Array.isArray(value)) return '#ffffff'
    return `rgb(${Math.round(value[0] * 255)}, ${Math.round(value[1] * 255)}, ${Math.round(value[2] * 255)})`
  }

  function samePoint(a, b) {
    return Math.abs(a[0] - b[0]) < 0.0001 && Math.abs(a[1] - b[1]) < 0.0001
  }

  function fmt(value) {
    return Number.parseFloat(Number(value || 0).toFixed(3))
  }

  function renderSidebar() {
    const runsWithAgents = runs.filter(r => r.status !== 'ended' && r.terminals.length > 0)
    const agentCount = runsWithAgents.reduce((sum, run) => sum + run.terminals.length, 0)
    const attentionCount = runsWithAgents.reduce(
      (sum, run) => sum + run.terminals.filter(agent => agent.attention).length, 0)
    updateAttentionTitle(attentionCount)
    el.sidebarCount.textContent = String(agentCount)
    el.sidebarEmpty.hidden = runsWithAgents.length > 0
    if (!el.sidebarEmpty.hidden) {
      document.querySelector('.empty-title').textContent = history.length > 0 ? t('web.noActiveAgents') : t('web.noAgents')
      document.querySelector('.empty-body').textContent = history.length > 0 ? t('web.noActiveAgentsBody') : t('web.noAgentsBody')
    }
    el.sidebarList.innerHTML = ''

    if (approvals.length > 0) {
      const group = document.createElement('div')
      group.className = 'approvals-group'
      const head = document.createElement('div')
      head.className = 'approvals-head'
      const title = document.createElement('span')
      title.className = 'approvals-title'
      title.textContent = t('web.approvalsTitle')
      head.appendChild(title)
      const count = document.createElement('span')
      count.className = 'approvals-count'
      count.textContent = String(approvals.length)
      head.appendChild(count)
      group.appendChild(head)
      for (const approval of approvals) group.appendChild(renderApproval(approval))
      el.sidebarList.appendChild(group)
    }

    for (const run of runsWithAgents) {
      const group = document.createElement('div')
      group.className = 'run-group'
      const rootColor = run.terminals[0] ? run.terminals[0].color : '#7eb8f5'
      group.style.setProperty('--run-color', rootColor)

      const head = document.createElement('div')
      head.className = 'run-head'
      const headBody = document.createElement('div')
      headBody.className = 'run-head-body'
      const name = document.createElement('span')
      name.className = 'run-name'
      name.textContent = run.name
      name.title = `${run.name} · ${run.working_dir}`
      headBody.appendChild(name)
      const meta = document.createElement('span')
      meta.className = 'run-meta'
      meta.textContent = `${statusLabel(run.status)} · ${agentCountLabel(run.terminals.length)}`
      // The counters are the first thing a narrow card drops; the tooltip is what keeps them reachable there.
      meta.title = meta.textContent
      headBody.appendChild(meta)
      // The flow chip is rendered by the server (core/flow-label.ts), so the client holds no copy of
      // its wording; attention is an attribute on the same chip, painted by app.css.
      if (run.flow) {
        // The badge is a label, not a control: it says what the flow is doing and nothing else. The plan has its own icon
        // beside it, so clicking the status cannot silently navigate somewhere.
        const flow = document.createElement('span')
        const tone = run.flow.tone || 'neutral'
        flow.className = `run-flow flow-badge flow-badge--${tone}${run.flow.pulse ? ' is-pulsing' : ''}`
        flow.textContent = run.flow.label
        // The plan's progress is a **separate** segment: the label above says which task is in work, and folding the plan's
        // arithmetic into it is how "flow: plan 3/7" came to stand in for an answer about the work itself.
        if (run.flow.plan_label) {
          const planSegment = document.createElement('span')
          planSegment.className = 'flow-badge-plan'
          planSegment.textContent = ` · ${run.flow.plan_label}`
          flow.appendChild(planSegment)
        }
        if (run.flow.attention) {
          flow.dataset.attention = run.flow.attention
        }
        flow.title = run.flow.detail || run.flow.attention_label || run.flow.label
        headBody.appendChild(flow)

        // The plan icon: drawn only when the run has a plan (T1.6.6 — no disabled placeholders), and the only control that
        // opens the plan dialog. The controller builds it, so the rules live where a test can drive them.
        const planBtn = planController.createIcon({ ...run.flow, run_id: run.id }, { ariaLabel: t('web.planOpenLabel') })
        if (planBtn) {
          // Whether the plan is running or paused, between the chip and the icon that opens it. A glyph, not a button:
          // pausing belongs to the dialog (one obvious control, with a label), and the card only has to say which state it
          // is in. It is appended *before* the icon so the row reads chip · state · icon — in the old two-column grid this
          // span had no cell of its own and fell to a third row (block 70).
          const planState = document.createElement('span')
          const paused = run.flow.status === 'paused'
          planState.className = `flow-plan-state${paused ? ' is-paused' : ''}`
          planState.dataset.paused = String(paused)
          planState.setAttribute('aria-label', paused ? t('web.planPaused') : t('web.planRunning'))
          planState.title = planState.getAttribute('aria-label')
          planState.innerHTML = paused
            ? '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" focusable="false">'
              + '<path d="M5.5 3.5v9M10.5 3.5v9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>'
            : '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" focusable="false">'
              + '<path d="M5.5 3.2l7 4.8-7 4.8z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" fill="none"/></svg>'
          headBody.appendChild(planState)

          planBtn.addEventListener('click', () => { void openPlanDialog(run.id) })
          headBody.appendChild(planBtn)
        }
      }
      head.appendChild(headBody)

      const actions = document.createElement('div')
      actions.className = 'run-actions'
      // Actions are icons in the corner, like window controls: the label moves into `aria-label`/`title` instead of
      // disappearing, so the meaning survives for a screen reader and for a hover.
      if (run.status === 'running') {
        const add = document.createElement('button')
        add.className = 'run-action'
        add.type = 'button'
        add.innerHTML = runActionIcon('add')
        add.setAttribute('aria-label', t('web.addAgent'))
        add.title = t('web.addAgentTitle', { name: run.name })
        add.addEventListener('click', () => openAgentDialog(run.id))
        actions.appendChild(add)
      }
      if (run.canStop) {
        const stop = document.createElement('button')
        stop.className = 'run-stop'
        stop.type = 'button'
        stop.innerHTML = runActionIcon('stop')
        stop.setAttribute('aria-label', t('web.stop'))
        stop.title = t('web.stopRunTitle', { name: run.name })
        stop.addEventListener('click', () => stopRun(run))
        actions.appendChild(stop)
      }
      if (run.canDelete) {
        const del = document.createElement('button')
        del.className = 'run-delete'
        del.type = 'button'
        del.innerHTML = runActionIcon('delete')
        del.setAttribute('aria-label', t('common.delete'))
        del.title = t('web.deleteRunTitle', { name: run.name })
        del.addEventListener('click', () => deleteRun(run))
        actions.appendChild(del)
      }
      if (actions.childElementCount > 0) head.appendChild(actions)
      group.appendChild(head)

      for (const agent of run.terminals) group.appendChild(renderCard(run, agent))
      el.sidebarList.appendChild(group)
    }

    if (history.length > 0) {
      const group = document.createElement('div')
      group.className = 'history-group'

      const head = document.createElement('div')
      head.className = 'history-head'
      const title = document.createElement('span')
      title.className = 'history-title'
      title.textContent = t('web.history')
      head.appendChild(title)
      const count = document.createElement('span')
      count.className = 'history-count'
      count.textContent = `${history.length} ${t('web.archived')}`
      head.appendChild(count)
      group.appendChild(head)

      for (const record of history) group.appendChild(renderHistoryRecord(record))
      el.sidebarList.appendChild(group)
    }

    updateStageActions()
    updateCreateActions()
  }

  function renderApproval(approval) {
    const item = document.createElement('div')
    item.className = 'approval-card'
    item.dataset.risk = approval.risk
    if (approval.color) item.style.setProperty('--run-color', approval.color)

    const body = document.createElement('div')
    body.className = 'approval-body'
    const action = document.createElement('span')
    action.className = 'approval-action'
    action.textContent = approval.action
    action.title = approval.action
    body.appendChild(action)
    const meta = document.createElement('span')
    meta.className = 'approval-meta'
    meta.textContent = `${approval.agent_nickname} · ${approval.run_name} · ${approval.risk}`
    body.appendChild(meta)
    if (approval.summary) {
      const summary = document.createElement('span')
      summary.className = 'approval-summary'
      summary.textContent = approval.summary
      body.appendChild(summary)
    }
    item.appendChild(body)

    const actions = document.createElement('div')
    actions.className = 'approval-actions'
    const approve = document.createElement('button')
    approve.className = 'approval-approve'
    approve.type = 'button'
    approve.textContent = t('web.approve')
    approve.addEventListener('click', () => resolveApproval(approval, 'approved'))
    actions.appendChild(approve)
    const deny = document.createElement('button')
    deny.className = 'approval-deny'
    deny.type = 'button'
    deny.textContent = t('web.deny')
    deny.addEventListener('click', () => resolveApproval(approval, 'denied'))
    actions.appendChild(deny)
    item.appendChild(actions)
    return item
  }

  async function resolveApproval(approval, decision) {
    try {
      await api('POST', `/api/approvals/${encodeURIComponent(approval.id)}/resolve`, { decision })
      approvals = approvals.filter(item => item.id !== approval.id)
      renderSidebar()
      await refreshState()
    } catch (err) {
      alert(err.message)
    }
  }

  function renderHistoryRecord(record) {
    const item = document.createElement('div')
    item.className = 'history-card'
    item.dataset.status = record.status
    if (record.root_provider) item.style.setProperty('--run-color', providerColor(record.root_provider))

    const body = document.createElement('div')
    body.className = 'history-body'
    const name = document.createElement('span')
    name.className = 'history-name'
    name.textContent = record.name
    name.title = `${record.name} · ${record.working_dir}`
    body.appendChild(name)
    const meta = document.createElement('span')
    meta.className = 'history-meta'
    const provider = record.root_provider_label || t('web.noRootProvider')
    meta.textContent = `${statusLabel(record.status)} · ${agentCountLabel(record.agent_count)} · ${provider}`
    body.appendChild(meta)
    item.appendChild(body)

    const date = document.createElement('span')
    date.className = 'history-date'
    date.textContent = shortIso(record.ended_at || record.archived_at)
    item.appendChild(date)
    const del = document.createElement('button')
    del.className = 'history-delete'
    del.type = 'button'
    del.textContent = t('common.delete')
    del.title = t('web.deleteHistoryTitle', { name: record.name })
    del.addEventListener('click', () => deleteHistoryRecord(record))
    item.appendChild(del)
    return item
  }


  // ---- Insights dialog: the Plan and Logs tabs -------------------------------------------------
  const core = () => window.insightsCore || {
    formatPlanProgress: (d, t) => ({ text: `${d}/${t}`, percent: 0 }),
    pulseRemaining: () => 0,
    filterPlanItems: items => items || [],
    planWaiting: () => ({ needsBrief: [], blocked: [], total: 0 }),
    planIconVisible: flow => Boolean(flow && (flow.plan || flow.work_total > 0)),
    mergeLogRows: (rows, incoming) => incoming || [],
    refreshLogRows: (rows, page) => page || [],
    logsPageState: (loaded, total) => ({ loaded, total, hasMore: false }),
  }

  // The dialog is run-scoped: the agent the operator has selected decides which run's plan opens.
  function selectedRun() {
    if (selectedId) {
      for (const run of runs) {
        const agents = run.agents || []
        const owner = agents.find(entry => entry.id === selectedId)
        if (owner) return run
      }
    }
    return runs[0] || null
  }

  async function openInsightsDialog() {
    const run = selectedRun()
    insights.runId = run ? run.id : ''
    el.insightsDialog.showModal()
    await loadLogs({ reset: true })
    renderLogFilters()
    el.insightsClose.focus()
  }

  // The plan dialog is opened by its own icon on the run card. The element is not remembered: `renderSidebar()` rebuilds
  // every card on each SSE frame, so a held reference would be detached from the document by the time Esc is pressed and
  // the focus would land on `body`. The run id survives a re-render; the button is looked up by it.
  // The run id, the aria attribute and the focus target live in `plan-controller.js`: the card is rebuilt on every SSE frame,
  // so a remembered element would be detached by the time the dialog closes.
  const planController = window.planDialogController.createPlanDialogController(document)

  async function openPlanDialog(runId) {
    if (!runId) return
    // The id is the memory; the element is never kept. A line raised for another run is not this run's news.
    clearPlanError()
    planController.open(runId)
    insights.runId = runId
    const run = runs.find(entry => entry.id === runId)
    el.planDialogTitle.textContent = t('web.planTitle', { run: run ? run.name : runId })
    insights.flowState = run && run.flow ? run.flow.status : null
    renderPlanPlayPause(insights.flowState === 'paused')
    renderPlanTicks()
    el.planDialog.showModal()
    await loadPlan(runId)
    renderPlan()
    el.planClose.focus()
  }

  function closePlanDialog() {
    if (!el.planDialog.open) return
    el.planDialog.close()
  }

  // The dialog's play/pause: the same operation as `flow pause` / `flow resume`, through one route. The button's label and
  // `aria-pressed` follow the flow's state, so "Pause" never lies about a flow that is already parked.
  // Ask the freshest snapshot which state the plan is in, and draw the button from it.
  function syncPlanPlayPause() {
    // A line raised for a run that is no longer the open one is not news: drop it as soon as the snapshot shows the move.
    planErrorLine.bind(insights.runId)
    if (!insights.runId) return
    const run = runs.find(entry => entry.id === insights.runId)
    if (!run || !run.flow) return
    insights.flowState = run.flow.status
    if (el.planDialog.open) renderPlanPlayPause(insights.flowState === 'paused')
  }

  function renderPlanPlayPause(paused) {
    el.planPlayPause.textContent = paused ? t('web.planResume') : t('web.planPause')
    el.planPlayPause.setAttribute('aria-pressed', String(paused))
    el.planPlayPause.setAttribute('aria-label', paused ? t('web.planResumeLabel') : t('web.planPauseLabel'))
  }

  // Who advances the flows, in one line. The panel never drives them — the external ticker does — so this only reports
  // the driver's own receipt, and says so plainly when no pass has been recorded (block 68). A timer that systemd
  // reports as not active takes the attention tone: a driver that stopped is the reason a flow sits still.
  // The driver line, from the marks the frame carries (`at`, `next_at`) and this browser's clock — never from a countdown
  // the server computed, because a countdown makes every frame look new (block 71). `clockOffset` corrects a browser clock
  // that disagrees with the server's; it comes from `/api/state`, the one payload that may carry "now".
  //
  // `tick-line.js` is part of the client build and is served from the same allowlist as this file; the fallback exists so
  // a page that somehow loads without it still draws a (static) line instead of failing inside an SSE handler.
  const ticks = window.tickLine || {
    lineText: (tick, _now, translate) => (tick ? translate('web.ticksNow', { driver: tick.driver, age: 0 }) : translate('web.ticksNone')),
    tone: (tick) => (!tick || tick.active === false ? 'attention' : 'neutral'),
    frameKey: (data) => JSON.stringify([data.runs, data.history, data.approvals, data.notifications]),
    clockOffset: () => null,
  }
  function renderPlanTicks() {
    if (!el.planTicks) return
    el.planTicks.hidden = false
    el.planTicks.dataset.tone = ticks.tone(insights.tick)
    el.planTicks.textContent = ticks.lineText(insights.tick, Date.now() + clockOffset, t)
  }

  // Once a second, and only the line: the sidebar is rebuilt when state changes, not when time passes.
  function updatePlanTicksClock() {
    if (!el.planTicks || !insights.tick) return
    if (el.planDialog && !el.planDialog.open) return
    renderPlanTicks()
  }

  // A refusal is a code (`not_pausable`, `already_paused`, …), and a code is not a sentence: `plan-error.js` owns the translation, the
  // six-second life and the run it belongs to, so the behaviour can be driven in a real DOM with fake timers (block 59).
  const planErrorLine = window.planErrorLine.createPlanErrorLine(document, { t: t })

  function clearPlanError() {
    planErrorLine.clear()
  }

  function showPlanError(code, runId) {
    planErrorLine.show(code, runId)
  }

  async function togglePlanPlayPause() {
    const runId = insights.runId
    if (!runId) return
    const paused = insights.flowState === 'paused'
    el.planPlayPause.disabled = true
    try {
      const payload = await api('POST', `/api/flow/${paused ? 'resume' : 'pause'}`, { run_id: runId })
      clearPlanError()
      insights.flowState = payload && payload.flow ? payload.flow.state : insights.flowState
      renderPlanPlayPause(insights.flowState === 'paused')
      // The card's chip and glyph come from the next snapshot; ask for one now so the click is not invisible until the poll.
      await refreshState()
    } catch (err) {
      // The answer belongs to the run the click was made for. If the operator has moved on to another plan in the meantime, saying
      // anything here would be a story about the wrong plan.
      if (insights.runId !== runId) return
      const message = err instanceof Error ? err.message : String(err)
      showPlanError(String(message || 'unknown'), runId)
    } finally {
      el.planPlayPause.disabled = false
    }
  }

  async function loadPlan(runId) {
    insights.plan = null
    insights.work = null
    if (!runId) return
    try {
      const data = await api('GET', `/api/plan?run=${encodeURIComponent(runId)}`)
      insights.plan = data && data.plan ? data.plan : null
      // Always present: `{ plan: null, work: {…} }` is the normal answer for a flow driven from the spec queue.
      insights.work = data && data.work ? data.work : null
    } catch {
      insights.plan = null
      insights.work = null
    }
  }

  const LOGS_PAGE = 200

  function logsQuery(limit, before) {
    const run = el.logsFilterRun.value
    const unread = el.logsUnread.checked
    // Built by hand: `URLSearchParams` is a browser global the lint config does not know, and the query is a few
    // parameters wide.
    const parts = [`limit=${limit}`]
    if (run) parts.push(`run=${encodeURIComponent(run)}`)
    if (unread) parts.push('unread=1')
    if (before) parts.push(`before=${before}`)
    return `/api/notifications?${parts.join('&')}`
  }

  // Opening the dialog or changing a filter (`reset`) starts again from the newest page. A live refresh re-reads the
  // newest rows and keeps the older pages already loaded below them.
  async function loadLogs({ reset = false } = {}) {
    if (reset) insights.logsGeneration += 1
    const generation = insights.logsGeneration
    // Wide enough to cover every row already shown, so a refresh never opens a gap above the older pages.
    const limit = reset ? LOGS_PAGE : Math.max(LOGS_PAGE, insights.logs.length)
    try {
      const data = await api('GET', logsQuery(limit))
      if (generation !== insights.logsGeneration) return
      const page = data.events || []
      insights.logs = reset ? page : core().refreshLogRows(insights.logs, page, limit)
      insights.logsTotal = data.total || 0
      insights.readSeq = data.read_seq || 0
      insights.latestSeq = data.latest_seq || 0
      el.logsError.hidden = true
    } catch (err) {
      if (generation !== insights.logsGeneration) return
      insights.logs = []
      insights.logsTotal = 0
      el.logsError.textContent = err instanceof Error ? err.message : String(err)
      el.logsError.hidden = false
    }
    renderLogs()
  }

  async function loadOlderLogs() {
    const generation = insights.logsGeneration
    const oldest = insights.logs.length > 0 ? insights.logs[insights.logs.length - 1].seq : 0
    if (!oldest) return
    el.logsOlder.disabled = true
    try {
      const data = await api('GET', logsQuery(LOGS_PAGE, oldest))
      if (generation !== insights.logsGeneration) return
      insights.logs = core().mergeLogRows(insights.logs, data.events || [])
      insights.logsTotal = data.total || 0
      el.logsError.hidden = true
    } catch (err) {
      if (generation !== insights.logsGeneration) return
      // The rows already shown stay: only the next page failed.
      el.logsError.textContent = err instanceof Error ? err.message : String(err)
      el.logsError.hidden = false
    } finally {
      el.logsOlder.disabled = false
    }
    renderLogs()
  }

  function renderLogFilters() {
    const current = el.logsFilterRun.value
    el.logsFilterRun.replaceChildren()
    const all = document.createElement('option')
    all.value = ''
    all.textContent = t('web.logsAllRuns')
    el.logsFilterRun.appendChild(all)
    for (const run of runs) {
      const option = document.createElement('option')
      option.value = run.id
      option.textContent = run.name || run.id
      el.logsFilterRun.appendChild(option)
    }
    el.logsFilterRun.value = runs.some(run => run.id === current) ? current : ''
  }

  function planStatusBadge(status) {
    const badge = document.createElement('span')
    badge.className = 'plan-badge'
    badge.dataset.status = status
    badge.textContent = t(`web.planStatus_${status}`)
    return badge
  }

  function setPlanFilter(filter) {
    insights.planFilter = filter === 'open' || filter === 'waiting' ? filter : 'all'
    for (const [value, button] of [['all', el.planFilterAll], ['open', el.planFilterOpen], ['waiting', el.planFilterWaiting]]) {
      button.classList.toggle('is-active', value === insights.planFilter)
    }
    renderPlan()
  }

  // Which parked state takes the owner away. The tab and the card must agree about it, and the flow state is the one fact
  // both of them already carry (`insights.flowState`, set when the dialog opens).
  const GATED_FLOW_STATES = ['paused', 'escalated', 'orphaned', 'done']
  const ACTIVE_WORK_STATUSES = ['in_work', 'reviewing', 'dispatching']

  function currentRowId() {
    return insights.work && insights.work.current ? insights.work.current.id : null
  }

  function currentChip() {
    const chip = document.createElement('span')
    chip.className = 'plan-current'
    chip.textContent = t('common.current')
    return chip
  }

  // The status as this row must read: a gated row says `reviewing (paused)`, because the stored status is still what the
  // work was doing and the flow's own state is what took the owner away.
  function workStatusText(item) {
    const gated = GATED_FLOW_STATES.indexOf(insights.flowState) !== -1
      && ACTIVE_WORK_STATUSES.indexOf(item.status) !== -1
    const status = t(`web.planStatus_${item.status}`)
    return gated ? t('web.planGated', { status, state: t(`flow.status.${insights.flowState}`) }) : status
  }

  function planRowNode(item, workRow) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'plan-row'
    row.dataset.status = item.status
    row.dataset.origin = 'plan'
    row.setAttribute('role', 'listitem')
    const id = document.createElement('span')
    id.className = 'plan-id'
    id.textContent = item.id
    const title = document.createElement('span')
    title.className = 'plan-title'
    title.textContent = item.title
    // A row the document no longer lists keeps its status, but the badge says so explicitly: without it the row looks like
    // ordinary open work that nobody is picking up. A row the flow still owns reads through the work view, which is what
    // knows whether the ownership gate took the agent away — `reviewing (paused)`.
    const badge = workRow && !item.missing_since ? planStatusBadgeFor(workRow) : planStatusBadge(item.missing_since ? 'missing' : item.status)
    row.append(id, title, badge)
    if (workRow && workRow.note) row.title = workRow.note
    if (currentRowId() === item.id) {
      row.classList.add('is-current')
      row.appendChild(currentChip())
    }
    row.addEventListener('click', () => showPlanDetail(item))
    return row
  }

  // A derived row: an item of the flat spec queue, not of the plan document. It carries its origin, so a reader never
  // mistakes it for a line the document said.
  function workRowNode(item) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'plan-row plan-row--spec'
    row.dataset.status = item.status
    row.dataset.origin = item.origin
    row.setAttribute('role', 'listitem')
    const id = document.createElement('span')
    id.className = 'plan-id'
    id.textContent = item.id
    const title = document.createElement('span')
    title.className = 'plan-title'
    title.textContent = item.title
    const origin = document.createElement('span')
    origin.className = 'plan-origin'
    origin.textContent = t('web.planSpecOrigin')
    row.append(id, title, planStatusBadgeFor(item), origin)
    if (currentRowId() === item.id) {
      row.classList.add('is-current')
      row.appendChild(currentChip())
    }
    if (item.note) row.title = item.note
    row.addEventListener('click', () => showWorkItem(item))
    return row
  }

  function planStatusBadgeFor(item) {
    const badge = document.createElement('span')
    badge.className = 'plan-badge'
    badge.dataset.status = item.status
    badge.textContent = workStatusText(item)
    return badge
  }

  function renderPlan() {
    const plan = insights.plan
    const work = insights.work
    const rows = work && Array.isArray(work.items) ? work.items : []
    // The rows the flow derived from its spec queue: never written into the plan document, and labelled as such.
    const derived = rows.filter(item => item.origin === 'spec')
    // The empty state is only for a flow with neither a plan nor a single row: a spec-only flow has work to show even
    // though nobody imported a document.
    el.planEmpty.hidden = Boolean(plan) || rows.length > 0
    el.planList.replaceChildren()
    el.planWaiting.replaceChildren()
    el.planDetail.hidden = true
    el.planDerived.hidden = derived.length === 0
    el.planUnknown.hidden = !(work && work.dispatch_unknown)
    if (!plan && rows.length === 0) {
      el.planProgressText.textContent = '0/0'
      el.planProgressFill.style.width = '0%'
      el.planWaiting.hidden = true
      return
    }
    // The plan's own arithmetic when a document exists, otherwise how far the flow got through the rows it knows. Two
    // different questions, never mixed into one number.
    const closed = rows.filter(item => item.status === 'done' || item.status === 'skipped').length
    const progress = plan
      ? core().formatPlanProgress(plan.progress.done, plan.progress.total)
      : core().formatPlanProgress(closed, rows.length)
    el.planProgressText.textContent = `${progress.text} · ${progress.percent}%`
    el.planProgressFill.style.width = `${progress.percent}%`
    el.planProgressBar.setAttribute('aria-valuenow', String(progress.percent))

    if (plan) {
      const waiting = core().planWaiting(plan.items)
      if (waiting.total > 0) {
        el.planWaiting.hidden = false
        const title = document.createElement('div')
        title.className = 'plan-waiting-title'
        title.textContent = t('web.planWaitingTitle')
        el.planWaiting.appendChild(title)
        for (const item of [...waiting.needsBrief.map(entry => [entry, 'needs_brief']), ...waiting.blocked.map(entry => [entry, 'blocked_owner'])]) {
          const row = document.createElement('div')
          row.className = 'plan-waiting-row'
          const id = document.createElement('span')
          id.className = 'plan-waiting-id'
          id.textContent = item[0].id
          const why = document.createElement('span')
          why.className = 'plan-waiting-why'
          why.textContent = t(item[1] === 'needs_brief' ? 'web.planNeedsBrief' : 'web.planBlockedOwner')
          row.append(id, why)
          el.planWaiting.appendChild(row)
        }
      } else {
        el.planWaiting.hidden = true
      }
      // The document decides membership and order; the work view answers what each row is doing right now (the gate, the
      // agent, the note), so the same row cannot say two different things in two places.
      const byId = new Map(rows.map(row => [row.id, row]))
      for (const item of core().filterPlanItems(plan.items, insights.planFilter)) {
        el.planList.appendChild(planRowNode(item, byId.get(item.id) || null))
      }
    } else {
      el.planWaiting.hidden = true
    }
    // Derived rows are not plan items, so the plan's filter does not apply: they are listed after the document's rows,
    // with their origin named beside the status.
    for (const item of derived) el.planList.appendChild(workRowNode(item))
  }

  // The detail panel for a derived row: the same shape as a plan item's, minus the plan's own fields (a spec row has no
  // brief record and no document line), plus the agent that holds it and the note that explains the status.
  function showWorkItem(item) {
    el.planDetail.replaceChildren()
    const holder = item.holder
      ? t(item.holder.role === 'dev' ? 'flow.work.holder_dev' : 'flow.work.holder_reviewer', { agent: item.holder.agent_id })
      : '—'
    const rows = [
      [t('web.planStatus'), workStatusText(item)],
      [t('common.agent'), holder],
      [t('web.planCommit'), item.head || '—'],
    ]
    for (const [label, value] of rows) {
      const row = document.createElement('div')
      row.className = 'plan-detail-row'
      const key = document.createElement('span')
      key.className = 'plan-detail-label'
      key.textContent = label
      const val = document.createElement('span')
      val.className = 'plan-detail-value'
      val.textContent = value
      row.append(key, val)
      el.planDetail.appendChild(row)
    }
    if (item.note) {
      const note = document.createElement('div')
      note.className = 'plan-detail-note'
      note.textContent = item.note
      el.planDetail.appendChild(note)
    }
    el.planDetail.hidden = false
  }

  function showPlanDetail(item) {
    el.planDetail.replaceChildren()
    const rows = [
      [`${t('web.planStatus')}`, item.missing_since ? t('web.planStatus_missing') : t(`web.planStatus_${item.status}`)],
      ...(item.missing_since ? [[t('web.planMissingSince'), item.missing_since]] : []),
      [t('web.planCommit'), item.head || '—'],
      [t('web.planRounds'), String(item.rounds ?? 0)],
      [t('web.planNotes'), item.notes_ref || '—'],
      [t('web.planBrief'), item.spec_path || '—'],
    ]
    for (const [label, value] of rows) {
      const row = document.createElement('div')
      row.className = 'plan-detail-row'
      const key = document.createElement('span')
      key.className = 'plan-detail-label'
      key.textContent = label
      const val = document.createElement('span')
      val.className = 'plan-detail-value'
      val.textContent = value
      row.append(key, val)
      el.planDetail.appendChild(row)
    }
    el.planDetail.hidden = false
  }

  function renderLogs() {
    el.logsList.replaceChildren()
    el.logsEmpty.hidden = insights.logs.length > 0
    const paging = core().logsPageState(insights.logs.length, insights.logsTotal)
    el.logsCount.textContent = paging.hasMore ? t('web.logsCount', { shown: paging.loaded, total: paging.total }) : ''
    el.logsCount.hidden = !paging.hasMore
    el.logsOlder.hidden = !paging.hasMore
    for (const event of insights.logs) {
      const row = document.createElement('div')
      row.className = 'logs-row'
      row.setAttribute('role', 'listitem')
      row.tabIndex = -1
      row.dataset.kind = event.kind
      row.dataset.severity = event.severity
      if (event.seq > insights.readSeq) row.dataset.unread = 'true'

      const time = document.createElement('span')
      time.className = 'logs-time'
      time.textContent = new Date(event.received_at).toLocaleTimeString()
      time.title = event.received_at

      const where = document.createElement('span')
      where.className = 'logs-where'
      where.textContent = event.run_name || event.run_id || '—'

      const who = document.createElement('span')
      who.className = 'logs-who'
      who.textContent = event.agent_nickname || event.agent_id || ''

      const what = document.createElement('span')
      what.className = 'logs-what'
      const title = document.createElement('span')
      title.className = 'logs-title'
      title.textContent = event.title
      what.appendChild(title)
      if (event.detail) {
        const detail = document.createElement('span')
        detail.className = 'logs-detail'
        detail.textContent = event.detail
        what.appendChild(detail)
      }
      row.append(time, where, who, what)
      el.logsList.appendChild(row)
    }
  }

  async function markAllRead() {
    try {
      const result = await api('POST', '/api/notifications/read', {})
      insights.readSeq = result.read_seq
      el.logsAnnouncer.textContent = t('web.logsMarkedRead')
      await loadLogs()
      clearPulse()
    } catch (err) {
      el.logsError.textContent = err instanceof Error ? err.message : String(err)
      el.logsError.hidden = false
    }
  }

  // ---- the agent-card pulse --------------------------------------------------------------------
  // One timer for the next expiry, not one per card: a card's remainder is derived from the newest unread event's
  // server timestamp on every render, so a reload keeps the remainder instead of restarting the animation.
  function pulseState() {
    const notifications = insights.notifications || {}
    const pulseMs = Number(notifications.agent_pulse_ms ?? 0)
    return { pulseMs, latestTs: notifications.latest_ts || null }
  }

  // The pulse belongs to the card that has news: `unread_by` lists one entry per (run, agent), so an approval on one
  // agent no longer animates the whole sidebar. An event with no agent is run-level and pulses the run's cards.
  function pulseFor(agent, run) {
    const notifications = insights.notifications || {}
    const pulseMs = Number(notifications.agent_pulse_ms ?? 0)
    if (pulseMs <= 0) return 0
    const entries = Array.isArray(notifications.unread_by) ? notifications.unread_by : []
    // An agent event and a run-level event can both apply to this card: keep the *newest* timestamp, not the last
    // one in the array, or a card can pulse for a stale approval while its own news is newer.
    let latest = null
    for (const entry of entries) {
      const applies = entry.agent_id === agent.id || (entry.agent_id === '' && run && entry.run_id === run.id)
      if (!applies) continue
      if (!latest || entry.latest_ts > latest) latest = entry.latest_ts
    }
    if (!latest) return 0
    const seen = pulseSeenAt.get(latest)
    return core().pulseRemaining(latest, Date.now(), pulseMs, seen)
  }

  function renderPulse(card, agent, run) {
    const remaining = pulseFor(agent, run)
    card.classList.toggle('card-pulse', remaining > 0)
    if (remaining > 0) card.style.setProperty('--pulse-remaining', `${remaining}ms`)
  }

  // One timer for the *earliest* expiry, rescheduled whenever the summary changes: a timer pinned to the old
  // `agent_pulse_ms` would outlive a shorter setting, and a timer started at the full length would repaint long after
  // the last ring finished.
  function schedulePulseTick() {
    if (pulseTimer) { globalThis.clearTimeout(pulseTimer); pulseTimer = null }
    const { pulseMs } = pulseState()
    if (pulseMs <= 0) return
    const entries = (insights.notifications && insights.notifications.unread_by) || []
    let earliest = Number.POSITIVE_INFINITY
    const now = Date.now()
    for (const entry of entries) {
      const remaining = core().pulseRemaining(entry.latest_ts, now, pulseMs)
      if (remaining > 0 && remaining < earliest) earliest = remaining
    }
    if (!Number.isFinite(earliest)) return
    pulseTimer = setTimeout(() => {
      pulseTimer = null
      renderSidebar()
      schedulePulseTick()
    }, earliest + 25)
  }

  function clearPulse() {
    pulseSeenAt.clear()
    if (pulseTimer) { globalThis.clearTimeout(pulseTimer); pulseTimer = null }
    renderSidebar()
  }

  // 16-unit glyphs for the run actions, drawn like the plan icon: `currentColor`, no library, `aria-hidden` because the
  // button carries the label.
  function runActionIcon(kind) {
    const glyph = kind === 'add'
      ? '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>'
      : kind === 'stop'
        ? '<rect x="4" y="4" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.6" fill="none"/>'
        : '<path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.6 8h4.8L11 5" stroke="currentColor" stroke-width="1.4" '
          + 'stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
    return `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">${glyph}</svg>`
  }

  function renderCard(run, agent) {
    const card = document.createElement('div')
    card.className = 'card' + (agent.status === 'ended' ? ' is-ended' : '')
    // The plan dialog returns focus here when the run's card is gone: a keyboard user who pressed Esc must not land on
    // `body`, and the card is the next best place to be ("this is the thing I was looking at").
    card.dataset.runCard = run.id
    card.tabIndex = -1
    card.setAttribute('aria-selected', String(agent.id === selectedId))
    card.dataset.status = agent.status
    card.dataset.provider = agent.provider
    card.dataset.attachable = String(agent.canAttach)
    card.style.setProperty('--agent-color', agent.color)

    const open = document.createElement('button')
    open.className = 'card-main'
    open.type = 'button'

    const avatar = document.createElement('span')
    avatar.className = 'avatar'
    avatar.textContent = agent.monogram
    open.appendChild(avatar)

    const body = document.createElement('span')
    body.className = 'card-body'
    const nm = document.createElement('span')
    nm.className = 'card-name'
    nm.textContent = agent.nickname
    const meta = document.createElement('span')
    meta.className = 'card-meta'
    const prov = document.createElement('span')
    prov.className = 'card-provider'
    prov.textContent = agent.provider_label || agent.provider
    prov.style.setProperty('--provider-color', agent.color)
    meta.appendChild(prov)
    meta.append(document.createTextNode(` · ${roleLabel(agent.role)}`))
    if (agent.model) meta.append(document.createTextNode(` · ${agent.model}`))
    if (agent.effort && agent.effort !== 'default') {
      meta.append(document.createTextNode(` · ${effortLabel(agent.effort) || agent.effort}`))
    }
    if (agent.auth_mode === 'api-key') {
      meta.append(document.createTextNode(' · api-key'))
    }
    body.appendChild(nm)
    body.appendChild(meta)
    if (agent.task) {
      const task = document.createElement('span')
      task.className = 'card-task'
      task.textContent = agent.task
      task.title = agent.task
      body.appendChild(task)
    }
    open.appendChild(body)
    card.appendChild(open)

    const tail = document.createElement('span')
    tail.className = 'card-tail'
    const dot = document.createElement('span')
    dot.className = 'dot'
    dot.dataset.status = agent.status
    if (agent.attention) dot.dataset.attention = agent.attention.reason
    tail.appendChild(dot)
    const status = document.createElement('span')
    status.className = 'card-status'
    // Attention takes over this slot instead of sitting next to it: two indicators on one
    // card read as two different states. The lifecycle value is not lost: it moves into
    // the tooltip and comes back by itself when the prompt is resolved.
    if (agent.attention) {
      const label = attentionLabel(agent.attention.reason)
      status.dataset.attention = agent.attention.reason
      status.textContent = label
      status.title = agent.attention.detail
        ? `${label} · ${statusLabel(agent.status)} · ${agent.attention.detail}`
        : `${label} · ${statusLabel(agent.status)}`
      card.dataset.attention = agent.attention.reason
    } else {
      status.textContent = statusLabel(agent.status)
      status.title = statusLabel(agent.status)
    }
    tail.appendChild(status)
    const availability = document.createElement('span')
    availability.className = 'card-open-hint'
    availability.textContent = agent.canAttach ? t('web.openAgent') : disabledReasonLabel(agent)
    availability.title = agent.canAttach
      ? t('web.openAgentTitle', { name: agent.nickname })
      : disabledReasonLabel(agent)
    tail.appendChild(availability)
    if (agent.canKill || agent.canDelete) {
      const lifecycle = document.createElement('button')
      const isDelete = agent.canDelete
      lifecycle.className = 'card-agent-action'
      lifecycle.dataset.kind = isDelete ? 'delete' : 'stop'
      lifecycle.type = 'button'
      lifecycle.setAttribute('aria-label', t(isDelete ? 'web.deleteAgentTitle' : 'web.stopAgentTitle', { name: agent.nickname }))
      lifecycle.title = t(isDelete ? 'web.deleteAgentTitle' : 'web.stopAgentTitle', { name: agent.nickname })
      lifecycle.textContent = isDelete ? t('common.delete') : t('web.stop')
      lifecycle.addEventListener('click', () => isDelete ? deleteAgentRecord(agent) : stopAgent(agent))
      tail.appendChild(lifecycle)
    }
    card.appendChild(tail)
    renderPulse(card, agent, run)

    if (agent.canAttach) {
      open.title = t('web.openAgentTitle', { name: agent.nickname })
      open.addEventListener('click', () => attach(agent.id))
    } else {
      open.disabled = true
      card.classList.add('is-disabled')
      open.title = disabledReasonLabel(agent)
    }
    return card
  }

  function disabledReasonLabel(agent) {
    if (!agent) return t('web.unavailable')
    if (agent.status === 'ended' || agent.disabledReason === 'agent has ended') return t('web.agentEnded')
    if (agent.disabledReason === 'run tmux session is unavailable') return t('web.noLiveTmuxTarget')
    if (agent.disabledReason === 'agent has no tmux window' || agent.headless || !agent.hasWindow) return t('web.noAgentWindow')
    return agent.disabledReason || t('web.unavailable')
  }

  function setStageStatus(kind, text) {
    if (!kind) { el.stageStatus.hidden = true; return }
    el.stageStatus.hidden = false
    el.stageStatus.dataset.kind = kind
    el.stageStatus.textContent = text
  }

  function updateStageActions() {
    const selected = selectedId ? findAgent(selectedId) : null
    const canAdd = !!selected && selected.run.status === 'running'
    el.stageAddAgent.hidden = !canAdd
    if (canAdd) el.stageAddAgent.title = t('web.addAgentTitle', { name: selected.run.name })
  }

  function updateCreateActions() {
    const hasRunningRun = runningRuns().length > 0
    el.newAgentBtn.disabled = !hasRunningRun
    el.newAgentBtn.title = hasRunningRun ? t('web.addAgentActiveTitle') : t('web.createRunFirstTitle')
    el.overlayNewAgent.hidden = !hasRunningRun
    el.createAgentTab.disabled = !hasRunningRun
    updateCreateSubmitState()
  }

  function updateCreateSubmitState() {
    const validRunTarget = createContext.kind !== 'agent' || !!selectedRunForCreate()
    el.newSubmit.disabled = createSubmitting || !selectedProviderAvailable() || !validRunTarget
  }

  // --- agent attach ---------------------------------------------------------

  function disposeSession() {
    if (!session) return
    try { session.observer.disconnect() } catch { /* not observing */ }
    try { session.ws.close() } catch { /* already closed */ }
    try { session.term.dispose() } catch { /* already disposed */ }
    session = null
  }

  function applyTheme(value) {
    webTheme = value === 'light' ? 'light' : 'dark'
    document.documentElement.dataset.theme = webTheme
    if (session) session.term.options.theme = TERM_THEMES[webTheme]
  }

  function attach(id) {
    if (session && session.id === id) return
    const found = findAgent(id)
    if (found && !found.terminal.canAttach) {
      showUnavailableAgent(id, found)
      return
    }
    disposeSession()

    selectedId = id
    renderSidebar()
    el.overlay.hidden = true
    el.stageTitle.textContent = found ? found.terminal.nickname : id
    el.stageSub.textContent = found ? `${found.terminal.provider_label || found.terminal.provider} · ${found.run.name}` : ''
    if (found) el.termWrap.style.setProperty('--agent-color', found.terminal.color)
    setStageStatus('connecting', t('web.connecting'))

    const term = new Terminal({
      fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 13,
      cursorBlink: true,
      theme: TERM_THEMES[webTheme],
      scrollback: 5000,
    })
    const fit = new FitAddon.FitAddon()
    term.loadAddon(fit)
    el.termHost.innerHTML = ''
    term.open(el.termHost)
    fit.fit()

    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/term?id=${encodeURIComponent(id)}`)

    const sendResize = () => {
      if (ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows }))
    }
    const observer = new ResizeObserver(() => {
      try { fit.fit() } catch { /* host detached */ }
      sendResize()
    })
    observer.observe(el.termHost)

    session = { id, ws, term, fit, observer }
    let finalState = null

    ws.onopen = () => { setStageStatus('live', t('web.live')); fit.fit(); sendResize(); term.focus() }
    ws.onmessage = (e) => {
      let f
      try { f = JSON.parse(e.data) } catch { return }
      if (f.t === 'o') term.write(f.d)
      else if (f.t === 'x') { finalState = 'exited'; setStageStatus('closed', t('web.exited')); term.write(`\r\n\x1b[2m[${t('web.exited')} ${f.code}]\x1b[0m\r\n`) }
      else if (f.t === 'e') { finalState = 'error'; setStageStatus('error', t('web.error')); term.write(`\r\n\x1b[31m[${f.m}]\x1b[0m\r\n`) }
    }
    ws.onerror = () => { finalState = 'error'; setStageStatus('error', t('web.connectionError')) }
    ws.onclose = () => { if (session && session.id === id && !finalState) setStageStatus('closed', t('web.disconnected')) }
    term.onData((d) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'i', d })) })
  }

  function showUnavailableAgent(id, found) {
    disposeSession()
    selectedId = id
    renderSidebar()
    el.termHost.innerHTML = ''
    el.overlay.hidden = false
    if (!found) {
      showOverlay()
      return
    }
    el.stageTitle.textContent = found.terminal.nickname
    el.stageSub.textContent = `${found.terminal.provider_label || found.terminal.provider} · ${found.run.name}`
    el.termWrap.style.setProperty('--agent-color', found.terminal.color)
    setOverlayCopy(disabledReasonLabel(found.terminal), t('web.unavailableBody'))
    setStageStatus('closed', disabledReasonLabel(found.terminal))
    updateStageActions()
  }

  function reconcileSelectedAgent() {
    if (!selectedId) return
    const found = findAgent(selectedId)
    if (!found) {
      disposeSession()
      showOverlay()
      return
    }
    if (!found.terminal.canAttach) {
      showUnavailableAgent(selectedId, found)
    }
  }

  // --- actions --------------------------------------------------------------

  async function stopAgent(agent) {
    if (!confirm(t('web.stopAgentConfirm', { name: agent.nickname }))) return
    const selectedWasAgent = agent.id === (session ? session.id : selectedId)
    try {
      await api('POST', `/api/terminals/${encodeURIComponent(agent.id)}/kill`, { confirm: true })
      markAgentEnded(agent.id)
      if (selectedWasAgent) { disposeSession(); showOverlay() }
      else renderSidebar()
      await refreshState()
      if (selectedWasAgent) showOverlay()
    } catch (err) {
      alert(t('web.stopAgentError', { message: err.message }))
    }
  }

  async function stopRun(run) {
    if (!confirm(t('web.stopRunConfirm', { name: run.name }))) return
    const selectedWasInRun = run.terminals.some(agent => agent.id === (session ? session.id : selectedId))
    try {
      await api('POST', `/api/runs/${encodeURIComponent(run.id)}/stop`, { confirm: true })
      markRunStopped(run.id)
      if (selectedWasInRun) { disposeSession(); showOverlay() }
      else renderSidebar()
      await refreshState()
      if (selectedWasInRun) showOverlay()
    } catch (err) {
      alert(t('web.stopRunError', { message: err.message }))
    }
  }

  async function deleteRun(run) {
    if (!confirm(t('web.deleteRunConfirm', { name: run.name }))) return
    const selectedWasInRun = run.terminals.some(agent => agent.id === (session ? session.id : selectedId))
    try {
      await api('POST', `/api/runs/${encodeURIComponent(run.id)}/delete`, { confirm: true })
      runs = runs.filter(item => item.id !== run.id)
      if (selectedWasInRun) { disposeSession(); showOverlay() }
      else renderSidebar()
      await refreshState()
      if (selectedWasInRun) showOverlay()
    } catch (err) {
      alert(t('web.deleteRunError', { message: err.message }))
    }
  }

  async function deleteAgentRecord(agent) {
    if (!confirm(t('web.deleteAgentConfirm', { name: agent.nickname }))) return
    const selectedWasAgent = agent.id === (session ? session.id : selectedId)
    try {
      await api('POST', `/api/terminals/${encodeURIComponent(agent.id)}/delete`, { confirm: true })
      for (const run of runs) run.terminals = run.terminals.filter(item => item.id !== agent.id)
      if (selectedWasAgent) { disposeSession(); showOverlay() }
      else renderSidebar()
      await refreshState()
      if (selectedWasAgent) showOverlay()
    } catch (err) {
      alert(t('web.deleteAgentError', { message: err.message }))
    }
  }

  async function deleteHistoryRecord(record) {
    if (!confirm(t('web.deleteHistoryConfirm', { name: record.name }))) return
    try {
      await api('POST', `/api/history/${encodeURIComponent(record.id)}/delete`, { confirm: true })
      history = history.filter(item => item.id !== record.id)
      renderSidebar()
      await refreshState()
    } catch (err) {
      alert(t('web.deleteHistoryError', { message: err.message }))
    }
  }

  function markAgentEnded(agentId) {
    const found = findAgent(agentId)
    if (!found) return
    found.terminal.status = 'ended'
    found.terminal.canAttach = false
    found.terminal.canKill = false
    found.terminal.canDelete = true
    found.terminal.disabledReason = t('web.agentEnded')
    if (!found.run.terminals.some(agent => agent.status !== 'ended')) {
      found.run.status = 'ended'
      found.run.canStop = false
      found.run.canDelete = true
    }
  }

  function markRunStopped(runId) {
    const run = runs.find(item => item.id === runId)
    if (!run) return
    run.status = 'ended'
    run.canStop = false
    run.canDelete = true
    for (const agent of run.terminals) {
      agent.status = 'ended'
      agent.canAttach = false
      agent.canKill = false
      agent.canDelete = true
      agent.disabledReason = t('web.agentEnded')
    }
  }

  function showOverlay() {
    selectedId = null
    el.overlay.hidden = false
    setOverlayCopy(t('web.noAgentAttached'), t('web.overlayBody'))
    el.termWrap.style.removeProperty('--agent-color')
    el.stageTitle.textContent = t('web.noAgentSelected')
    el.stageSub.textContent = t('web.noAgentSub')
    setStageStatus(null)
    updateStageActions()
    renderSidebar()
  }

  function setOverlayCopy(title, body) {
    setText('.overlay-title', title)
    setText('.overlay-body', body)
  }

  // --- create dialog --------------------------------------------------------

  function resetCreateForm() {
    dialogModels.clear()
    el.newError.hidden = true
    el.fNickname.value = ''
    el.fRunName.value = ''
    el.fModel.value = ''
    el.fAuthMode.value = ''
    el.fEffort.value = ''
    el.fPermissions.value = 'ask'
    el.fPrompt.value = ''
    el.fCwd.value = ''
    el.fExtraArgs.value = ''
    updatePermissionSelection()
  }

  function openRunDialog() {
    createContext = { kind: 'run', runId: '' }
    resetCreateForm()
    syncCreateFields()
    el.dialog.showModal()
    refreshModels()
    el.fRunName.focus()
  }

  function openAgentDialog(runId) {
    const targetRunId = runId || preferredRunId()
    const run = runs.find(item => item.id === targetRunId && item.status === 'running')
    if (!run && runningRuns().length === 0) {
      openRunDialog()
      showDialogError(t('web.createRunFirst'))
      return
    }
    if (!run) {
      alert(t('web.runInactive'))
      return
    }
    createContext = { kind: 'agent', runId: run.id }
    resetCreateForm()
    syncCreateFields()
    el.dialog.showModal()
    refreshModels()
    el.fAgentRun.focus()
  }

  function populateAgentRunSelect(preferred) {
    const current = preferred || el.fAgentRun.value || preferredRunId()
    el.fAgentRun.innerHTML = ''
    for (const run of runningRuns()) {
      const opt = document.createElement('option')
      opt.value = run.id
      const count = agentCountLabel(run.terminals.length)
      opt.textContent = `${run.name} · ${count}`
      el.fAgentRun.appendChild(opt)
    }
    const hasCurrent = [...el.fAgentRun.options].some(opt => opt.value === current)
    if (hasCurrent) el.fAgentRun.value = current
    else if (el.fAgentRun.options.length > 0) el.fAgentRun.selectedIndex = 0
    createContext.runId = el.fAgentRun.value || ''
  }

  function selectedRunForCreate() {
    if (createContext.kind !== 'agent') return null
    return runs.find(item => item.id === createContext.runId && item.status === 'running') || null
  }

  function syncCreateFields() {
    const addingToRun = createContext.kind === 'agent'
    if (addingToRun) populateAgentRunSelect(createContext.runId)
    const run = selectedRunForCreate()
    el.dialog.dataset.intent = addingToRun ? 'agent' : 'run'
    el.dialogTitle.textContent = addingToRun ? t('web.addAgent') : t('web.newRun')
    el.dialogSubtitle.textContent = addingToRun
      ? t('web.addAgentSubtitle')
      : t('web.newRunSubtitle')
    el.newSubmit.textContent = addingToRun ? t('web.addAgent') : t('web.createRun')
    el.createRunTab.setAttribute('aria-selected', String(!addingToRun))
    el.createAgentTab.setAttribute('aria-selected', String(addingToRun))
    el.agentRunField.hidden = !addingToRun
    el.runNameField.hidden = addingToRun
    el.cwdField.hidden = addingToRun
    el.targetRunNote.hidden = !addingToRun
    if (addingToRun && run) {
      const count = agentCountLabel(run.terminals.length)
      el.targetRunNote.textContent = t('web.addingTo', { name: run.name, count })
    } else {
      el.targetRunNote.textContent = ''
    }
    el.fNickname.placeholder = addingToRun ? 'reviewer' : 'lead'
    el.fPrompt.placeholder = t('web.promptPlaceholder')
    renderProviders()
    updatePermissionSelection()
    updateCreateActions()
    if (addingToRun && !run) {
      showDialogError(t('web.runInactive'))
      return
    }
    if (el.dialog.open && !selectedProviderAvailable()) {
      showDialogError(t('web.noProvider'))
    } else if (el.newError.textContent === t('web.noProvider')) {
      el.newError.hidden = true
    }
    updateCreateSubmitState()
  }

  function reconcileCreateDialog() {
    if (el.dialog.open && createContext.kind === 'agent') syncCreateFields()
  }

  async function submitNew(ev) {
    ev.preventDefault()
    el.newError.hidden = true
    const provider = el.fProvider.value
    if (!selectedProviderAvailable()) {
      showDialogError(t('web.noProvider'))
      return
    }
    const run = selectedRunForCreate()
    if (createContext.kind === 'agent' && !run) {
      showDialogError(t('web.runInactive'))
      return
    }
    const payload = {
      provider,
      model: el.fModel.value,
      auth_mode: el.fAuthMode.value,
      effort: el.fEffort.value,
      permissions: el.fPermissions.value,
      nickname: el.fNickname.value.trim(),
      prompt: el.fPrompt.value,
      extra_args: el.fExtraArgs.value.trim(),
      run_id: createContext.kind === 'agent' ? createContext.runId : undefined,
      run_name: createContext.kind === 'run' ? el.fRunName.value.trim() || undefined : undefined,
      working_dir: createContext.kind === 'run' ? el.fCwd.value.trim() || undefined : undefined,
    }
    createSubmitting = true
    updateCreateSubmitState()
    try {
      const created = await api('POST', '/api/terminals', payload)
      await refreshState()
      el.dialog.close()
      if (created && created.id) {
        selectedId = created.id
        renderSidebar()
        setTimeout(async () => {
          try { await refreshState() } catch { /* keep local state */ }
          const found = findAgent(created.id)
          if (found && found.terminal.canAttach) attach(created.id)
          else showUnavailableAgent(created.id, found)
        }, 400)
      }
    } catch (err) {
      el.newError.textContent = err.message
      el.newError.hidden = false
    } finally {
      createSubmitting = false
      updateCreateSubmitState()
    }
  }

  // --- agent control (MCP installer) ----------------------------------------

  function openAboutDialog() {
    el.aboutList.innerHTML = ''
    const rows = [
      [t('web.aboutVersion'), appVersion || t('web.unknown')],
      [t('web.aboutPurpose'), t('web.aboutPurposeValue')],
      [t('web.aboutInterface'), t('web.aboutInterfaceValue')],
      [t('web.aboutRuntime'), t('web.aboutRuntimeValue')],
      [t('web.aboutProviders'), providers.map(p => p.name).join(', ') || t('web.aboutProvidersNone')],
      [t('web.aboutLicense'), 'Apache-2.0'],
    ]
    for (const [label, value] of rows) {
      const row = document.createElement('div')
      row.className = 'about-row'
      const k = document.createElement('span')
      k.className = 'about-key'
      k.textContent = label
      const v = document.createElement('span')
      v.className = 'about-value'
      v.textContent = value
      row.appendChild(k)
      row.appendChild(v)
      el.aboutList.appendChild(row)
    }
    const repoRow = document.createElement('div')
    repoRow.className = 'about-row'
    const repoKey = document.createElement('span')
    repoKey.className = 'about-key'
    repoKey.textContent = t('web.aboutRepository')
    const link = document.createElement('a')
    link.className = 'about-value about-link'
    link.href = 'https://github.com/EschatiaLabs/reevesagents'
    link.textContent = 'github.com/EschatiaLabs/reevesagents'
    link.target = '_blank'
    link.rel = 'noreferrer'
    repoRow.appendChild(repoKey)
    repoRow.appendChild(link)
    el.aboutList.appendChild(repoRow)
    el.aboutDialog.showModal()
  }

  function openDoctorDialog() {
    el.doctorError.hidden = true
    el.doctorDialog.showModal()
    loadDoctor()
  }

  async function loadDoctor() {
    if (doctorLoading) return
    doctorLoading = true
    el.doctorRefresh.disabled = true
    el.doctorError.hidden = true
    el.doctorList.textContent = t('web.runningChecks')
    try {
      const result = await api('GET', '/api/doctor')
      renderDoctorChecks((result && result.checks) || [])
    } catch (err) {
      el.doctorList.textContent = ''
      el.doctorError.hidden = false
      el.doctorError.textContent = err.message
    } finally {
      doctorLoading = false
      el.doctorRefresh.disabled = false
    }
  }

  function renderDoctorChecks(checks) {
    el.doctorList.innerHTML = ''
    for (const check of checks) {
      const row = document.createElement('div')
      row.className = 'doctor-check'
      row.dataset.status = check.status
      const name = document.createElement('span')
      name.className = 'doctor-check-name'
      name.textContent = check.name
      const status = document.createElement('span')
      status.className = 'doctor-check-status'
      status.textContent = check.status
      const detail = document.createElement('span')
      detail.className = 'doctor-check-detail'
      detail.textContent = check.detail
      detail.title = check.detail
      row.appendChild(name)
      row.appendChild(status)
      row.appendChild(detail)
      el.doctorList.appendChild(row)
    }
  }

  // Show a one-time getting-started popup on a browser's first visit. The flag
  // lives in localStorage, so it never nags after the first dismissal.
  function maybeShowWelcome() {
    let seen
    try {
      seen = window.localStorage.getItem('reeves.welcomed') === '1'
    } catch {
      return
    }
    if (seen) return
    try { window.localStorage.setItem('reeves.welcomed', '1') } catch { /* private mode: skip persistence */ }
    el.welcomeDialog.showModal()
  }

  function openMcpDialog() {
    setMcpError(null)
    setMcpNotice(null)
    mcpHosts = []
    mcpLoading = true
    mcpLoadFailed = false
    renderMcpHosts()
    el.mcpDialog.showModal()
    loadMcpHosts()
  }

  async function loadMcpHosts() {
    mcpLoading = true
    mcpLoadFailed = false
    renderMcpHosts()
    try {
      const data = await api('GET', '/api/mcp-hosts')
      mcpHosts = (data && data.hosts) || []
      setMcpError(null)
    } catch (err) {
      mcpHosts = []
      mcpLoadFailed = true
      setMcpError(t('web.mcpLoadError', { message: err.message }))
    } finally {
      mcpLoading = false
      renderMcpHosts()
    }
  }

  function hostStatusLabel(host) {
    if (!host.installed) return t('web.mcpNotInstalled')
    if (host.manual) return t('web.mcpManual')
    return host.attached ? t('web.mcpAttached') : t('web.mcpDetached')
  }

  function hostStatusKind(host) {
    if (!host.installed) return 'absent'
    if (host.manual) return 'manual'
    return host.attached ? 'attached' : 'detached'
  }

  function renderMcpHosts() {
    el.mcpHostList.innerHTML = ''
    if (mcpLoading) {
      el.mcpEmpty.hidden = true
      const row = document.createElement('div')
      row.className = 'mcp-host-row'
      row.dataset.state = 'loading'
      const body = document.createElement('div')
      body.className = 'mcp-host-body'
      const name = document.createElement('span')
      name.className = 'mcp-host-name'
      name.textContent = t('web.loading')
      body.appendChild(name)
      row.appendChild(body)
      const status = document.createElement('span')
      status.className = 'mcp-host-status'
      status.textContent = t('web.loading')
      row.appendChild(status)
      el.mcpHostList.appendChild(row)
      el.mcpAttachAll.disabled = true
      return
    }
    if (mcpLoadFailed) {
      el.mcpEmpty.hidden = true
      el.mcpAttachAll.disabled = true
      return
    }
    el.mcpEmpty.hidden = mcpHosts.length > 0
    for (const host of mcpHosts) {
      const row = document.createElement('div')
      row.className = 'mcp-host-row'
      row.dataset.state = hostStatusKind(host)

      const body = document.createElement('div')
      body.className = 'mcp-host-body'
      const name = document.createElement('span')
      name.className = 'mcp-host-name'
      name.textContent = host.label
      body.appendChild(name)
      const meta = document.createElement('span')
      meta.className = 'mcp-host-meta'
      meta.textContent = host.bin
      body.appendChild(meta)
      row.appendChild(body)

      const status = document.createElement('span')
      status.className = 'mcp-host-status'
      status.textContent = hostStatusLabel(host)
      row.appendChild(status)

      if (host.installed && !host.manual) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'mcp-host-action'
        btn.dataset.kind = host.attached ? 'detach' : 'attach'
        btn.textContent = host.attached ? t('web.mcpDetach') : t('web.mcpAttach')
        btn.title = host.attached ? t('web.mcpDetachHint') : t('web.mcpAttachHint')
        btn.disabled = mcpBusy
        btn.addEventListener('click', () => host.attached ? detachHost(host) : attachHost(host))
        row.appendChild(btn)
      } else if (host.manual) {
        const note = document.createElement('span')
        note.className = 'mcp-host-note'
        note.textContent = t('web.mcpManualHint')
        row.appendChild(note)
      }
      el.mcpHostList.appendChild(row)
    }
    el.mcpAttachAll.disabled = mcpBusy || mcpLoading || !mcpHosts.some(h => h.installed && !h.manual && !h.attached)
  }

  function setMcpError(message) {
    if (!message) { el.mcpError.hidden = true; el.mcpError.textContent = ''; return }
    el.mcpError.textContent = message
    el.mcpError.hidden = false
  }

  function setMcpNotice(message) {
    if (!message) { el.mcpNotice.hidden = true; el.mcpNotice.textContent = ''; return }
    el.mcpNotice.textContent = message
    el.mcpNotice.hidden = false
  }

  function applyMcpResult(data) {
    if (data && Array.isArray(data.hosts)) {
      mcpLoadFailed = false
      mcpHosts = data.hosts
      renderMcpHosts()
    }
  }

  function mcpToolSet() {
    return el.mcpTools && el.mcpTools.value === 'core' ? 'core' : 'full'
  }

  async function attachHost(host) {
    if (mcpBusy || mcpLoading) return
    mcpBusy = true
    setMcpError(null)
    setMcpNotice(null)
    renderMcpHosts()
    try {
      const data = await api('POST', '/api/mcp-hosts/attach', { key: host.key, tools: mcpToolSet() })
      applyMcpResult(data)
      if (data && data.result && data.result.ok === false) {
        setMcpError(t('web.mcpAttachError', { name: host.label, message: data.result.message }))
      } else {
        setMcpNotice(t('web.mcpRestartHint', { names: host.label }))
      }
    } catch (err) {
      setMcpError(t('web.mcpAttachError', { name: host.label, message: err.message }))
    } finally {
      mcpBusy = false
      renderMcpHosts()
    }
  }

  async function detachHost(host) {
    if (mcpBusy || mcpLoading) return
    mcpBusy = true
    setMcpError(null)
    renderMcpHosts()
    try {
      const data = await api('POST', '/api/mcp-hosts/detach', { key: host.key })
      applyMcpResult(data)
      if (data && data.result && data.result.ok === false) {
        setMcpError(t('web.mcpDetachError', { name: host.label, message: data.result.message }))
      }
    } catch (err) {
      setMcpError(t('web.mcpDetachError', { name: host.label, message: err.message }))
    } finally {
      mcpBusy = false
      renderMcpHosts()
    }
  }

  async function attachAllHosts() {
    if (mcpBusy || mcpLoading || mcpLoadFailed) return
    mcpBusy = true
    setMcpError(null)
    setMcpNotice(null)
    renderMcpHosts()
    try {
      const data = await api('POST', '/api/mcp-hosts/attach-all', { tools: mcpToolSet() })
      applyMcpResult(data)
      const results = (data && data.results) || []
      const failed = results.filter(r => !r.ok)
      const okNames = results.filter(r => r.ok).map(r => r.label || r.key)
      if (data && data.verify && data.verify.ok === false) {
        setMcpError(t('web.mcpVerifyFailed', { detail: data.verify.detail }))
      } else if (failed.length > 0) {
        setMcpError(t('web.mcpAttachAllError', { message: failed.map(r => r.message).join('; ') }))
      } else if (okNames.length > 0) {
        setMcpNotice(t('web.mcpRestartHint', { names: okNames.join(', ') }))
      }
    } catch (err) {
      setMcpError(t('web.mcpAttachAllError', { message: err.message }))
    } finally {
      mcpBusy = false
      renderMcpHosts()
    }
  }

  // --- config panel ---------------------------------------------------------

  function openConfigDialog() {
    el.configError.hidden = true
    el.configDialog.showModal()
    loadConfig()
  }

  async function loadConfig() {
    el.configError.hidden = true
    el.configList.textContent = t('web.loading')
    try {
      const payload = await api('GET', '/api/config')
      renderConfigFields(payload)
      applyTheme(payload.config.web_theme)
    } catch (err) {
      el.configList.textContent = ''
      el.configError.hidden = false
      el.configError.textContent = err.message
    }
  }

  function renderConfigFields(payload) {
    el.configList.innerHTML = ''
    const config = (payload && payload.config) || {}
    const fields = (payload && payload.fields) || []
    for (const field of fields) {
      const row = document.createElement('label')
      row.className = 'field config-field'
      const label = document.createElement('span')
      label.className = 'field-label'
      label.textContent = field.label
      row.appendChild(label)
      if (field.kind === 'permissions' || field.kind === 'web-theme') {
        const select = document.createElement('select')
        select.dataset.key = field.key
        const values = field.kind === 'web-theme' ? ['dark', 'light'] : ['ask', 'skip']
        for (const value of values) {
          const opt = document.createElement('option')
          opt.value = value
          opt.textContent = field.kind === 'web-theme'
            ? t(value === 'light' ? 'web.themeLight' : 'web.themeDark')
            : t(value === 'ask' ? 'web.askFirst' : 'web.skipPrompts')
          select.appendChild(opt)
        }
        select.value = config[field.key] || values[0]
        row.appendChild(select)
      } else {
        const input = document.createElement('input')
        input.type = 'number'
        input.dataset.key = field.key
        input.min = field.kind === 'nonneg-int' ? '0' : '1'
        input.step = '1'
        input.value = String(config[field.key] ?? '')
        row.appendChild(input)
      }
      el.configList.appendChild(row)
    }
  }

  async function saveConfig() {
    el.configError.hidden = true
    const patch = {}
    for (const node of el.configList.querySelectorAll('[data-key]')) {
      const key = node.dataset.key
      patch[key] = node.tagName === 'SELECT' ? node.value : Number(node.value)
    }
    try {
      const payload = await api('POST', '/api/config', patch)
      renderConfigFields(payload)
      applyTheme(payload.config.web_theme)
    } catch (err) {
      el.configError.hidden = false
      el.configError.textContent = err.message
    }
  }

  // --- presets panel --------------------------------------------------------

  function openPresetsDialog() {
    el.presetsError.hidden = true
    el.presetNameInput.value = ''
    el.presetsDialog.showModal()
    loadPresets()
  }

  async function loadPresets() {
    el.presetsError.hidden = true
    el.presetsList.textContent = t('web.loading')
    try {
      const payload = await api('GET', '/api/presets')
      renderPresets((payload && payload.presets) || [])
    } catch (err) {
      el.presetsList.textContent = ''
      el.presetsError.hidden = false
      el.presetsError.textContent = err.message
    }
  }

  function renderPresets(presets) {
    el.presetsList.innerHTML = ''
    for (const preset of presets) {
      const row = document.createElement('div')
      row.className = 'mcp-host-row'

      const body = document.createElement('div')
      body.className = 'mcp-host-body'
      const name = document.createElement('span')
      name.className = 'mcp-host-name'
      const agents = 1 + (Array.isArray(preset.workers) ? preset.workers.length : 0)
      name.textContent = `${preset.name} (${agentCountLabel(agents)})`
      body.appendChild(name)
      if (preset.description) {
        const meta = document.createElement('span')
        meta.className = 'mcp-host-meta'
        meta.textContent = preset.description
        body.appendChild(meta)
      }
      row.appendChild(body)

      const start = document.createElement('button')
      start.type = 'button'
      start.className = 'mcp-host-action'
      start.textContent = t('web.start')
      start.addEventListener('click', () => startPreset(preset.name))
      row.appendChild(start)

      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'mcp-host-action'
      del.dataset.kind = 'detach'
      del.textContent = t('common.delete')
      del.addEventListener('click', () => deletePreset(preset.name))
      row.appendChild(del)

      el.presetsList.appendChild(row)
    }
  }

  async function startPreset(name) {
    el.presetsError.hidden = true
    try {
      await api('POST', `/api/presets/${encodeURIComponent(name)}/start`, {})
      el.presetsDialog.close()
      await refreshState()
    } catch (err) {
      el.presetsError.hidden = false
      el.presetsError.textContent = err.message
    }
  }

  async function deletePreset(name) {
    if (!confirm(t('web.deletePresetConfirm', { name }))) return
    el.presetsError.hidden = true
    try {
      await api('POST', `/api/presets/${encodeURIComponent(name)}/delete`, { confirm: true })
      await loadPresets()
    } catch (err) {
      el.presetsError.hidden = false
      el.presetsError.textContent = err.message
    }
  }

  async function savePreset() {
    el.presetsError.hidden = true
    const runId = preferredRunId()
    if (!runId) {
      el.presetsError.hidden = false
      el.presetsError.textContent = t('web.presetsNoRun')
      return
    }
    const name = el.presetNameInput.value.trim()
    try {
      const payload = await api('POST', '/api/presets/save', { run_id: runId, name, description: '' })
      el.presetNameInput.value = ''
      renderPresets((payload && payload.presets) || [])
    } catch (err) {
      el.presetsError.hidden = false
      el.presetsError.textContent = err.message
    }
  }

  // --- wire up --------------------------------------------------------------

  el.newAgentBtn.addEventListener('click', () => openAgentDialog(preferredRunId()))
  el.newRunBtn.addEventListener('click', openRunDialog)
  el.agentControlBtn.addEventListener('click', openMcpDialog)
  el.mcpClose.addEventListener('click', () => el.mcpDialog.close())
  el.mcpAttachAll.addEventListener('click', attachAllHosts)
  el.doctorBtn.addEventListener('click', openDoctorDialog)
  el.doctorRefresh.addEventListener('click', loadDoctor)
  el.doctorClose.addEventListener('click', () => el.doctorDialog.close())
  el.aboutBtn.addEventListener('click', openAboutDialog)
  el.logsBtn.addEventListener('click', () => { void openInsightsDialog() })
  el.insightsClose.addEventListener('click', () => el.insightsDialog.close())
  el.planClose.addEventListener('click', closePlanDialog)
  el.planPlayPause.addEventListener('click', () => { void togglePlanPlayPause() })
  // Esc closes the dialog natively; the focus has to come back to the icon that opened it, or the keyboard user lands on
  // `body`. The button is looked up by run id at this moment, because the card may have been rebuilt by an SSE frame while
  // the dialog was open — and if the card is gone entirely, the focus still has to land somewhere sensible.
  planController.attach(el.planDialog)
  el.planFilterAll.addEventListener('click', () => setPlanFilter('all'))
  el.planFilterOpen.addEventListener('click', () => setPlanFilter('open'))
  el.planFilterWaiting.addEventListener('click', () => setPlanFilter('waiting'))
  el.logsFilterRun.addEventListener('change', () => { void loadLogs({ reset: true }) })
  el.logsUnread.addEventListener('change', () => { void loadLogs({ reset: true }) })
  el.logsOlder.addEventListener('click', () => { void loadOlderLogs() })
  el.logsMarkRead.addEventListener('click', () => { void markAllRead() })
  el.aboutClose.addEventListener('click', () => el.aboutDialog.close())
  el.welcomeConnect.addEventListener('click', () => { el.welcomeDialog.close(); openMcpDialog() })
  el.welcomeClose.addEventListener('click', () => el.welcomeDialog.close())
  el.configBtn.addEventListener('click', openConfigDialog)
  el.configSave.addEventListener('click', saveConfig)
  el.configClose.addEventListener('click', () => el.configDialog.close())
  el.presetsBtn.addEventListener('click', openPresetsDialog)
  el.presetSave.addEventListener('click', savePreset)
  el.presetsClose.addEventListener('click', () => el.presetsDialog.close())
  el.emptyNewRun.addEventListener('click', openRunDialog)
  el.overlayNewRun.addEventListener('click', openRunDialog)
  el.overlayNewAgent.addEventListener('click', () => openAgentDialog(preferredRunId()))
  el.stageAddAgent.addEventListener('click', () => {
    const selected = selectedId ? findAgent(selectedId) : null
    if (selected) openAgentDialog(selected.run.id)
  })
  el.createRunTab.addEventListener('click', () => {
    createContext = { kind: 'run', runId: '' }
    syncCreateFields()
    el.fRunName.focus()
  })
  el.createAgentTab.addEventListener('click', () => {
    if (runningRuns().length === 0) return
    createContext = { kind: 'agent', runId: preferredRunId() }
    syncCreateFields()
    el.fAgentRun.focus()
  })
  el.newCancel.addEventListener('click', () => el.dialog.close())
  el.fAgentRun.addEventListener('change', () => {
    createContext.runId = el.fAgentRun.value
    syncCreateFields()
  })
  el.fProvider.addEventListener('change', () => {
    el.fModel.value = ''
    updateProviderSelection()
    renderModels()
    refreshModels()
    updateLaunchKnobVisibility()
  })
  el.languageSelect.addEventListener('change', async () => {
    try {
      const payload = await api('POST', '/api/language', { language: el.languageSelect.value })
      applyLanguage(payload)
      await refreshState()
    } catch (err) {
      alert(err.message)
      el.languageSelect.value = language
    }
  })
  el.fPermissions.addEventListener('change', updatePermissionSelection)
  for (const option of el.permissionGrid.querySelectorAll('.permission-option')) {
    option.addEventListener('click', () => {
      selectPermission(option.dataset.permission)
    })
    option.addEventListener('keydown', handlePermissionKeydown)
  }
  el.form.addEventListener('submit', submitNew)

  function roleLabel(role) {
    return role === 'root' ? t('web.roleRoot') : t('web.roleWorker')
  }

  function effortLabel(effort) {
    if (effort === 'low') return t('web.effortLow')
    if (effort === 'medium') return t('web.effortMedium')
    if (effort === 'high') return t('web.effortHigh')
    if (effort === 'xhigh') return t('web.effortXhigh')
    if (effort === 'max') return t('web.effortMax')
    return ''
  }

  function statusLabel(status) {
    if (status === 'queued') return t('web.statusQueued')
    if (status === 'working') return t('web.statusWorking')
    if (status === 'done') return t('web.statusDone')
    if (status === 'failed') return t('web.statusFailed')
    if (status === 'blocked') return t('web.statusBlocked')
    if (status === 'ended') return t('web.statusEnded')
    if (status === 'stale') return t('web.statusStale')
    if (status === 'running') return t('web.statusRunning')
    return status
  }

  function attentionLabel(reason) {
    if (reason === 'approval') return t('web.needsApproval')
    if (reason === 'input') return t('web.needsAnswer')
    if (reason === 'question') return t('web.hasQuestion')
    return t('web.needsAttention')
  }

  // An inactive tab keeps its title: "(!2) ReevesAgents web" is the only signal that
  // survives when the browser chrome hides the badge. The prefix is stripped from the
  // live title instead of a captured one, so brand/theme changes to the title survive.
  function updateAttentionTitle(count) {
    const raw = document.title.replace(/^\(\d+\)\s*/, '')
    document.title = count > 0 ? `(${count}) ${raw}` : raw
  }

  function shortIso(value) {
    if (!value) return t('web.unknown')
    return `${String(value).replace('T', ' ').slice(0, 16)}Z`
  }

  // A second of local clock for the driver line only. It touches `#plan-ticks` and nothing else: the cards are rebuilt
  // when the state changes, never because time passed (block 71).
  globalThis.setInterval(updatePlanTicksClock, 1000)
  document.addEventListener('visibilitychange', () => {
    // A tab that slept comes back with a stale countdown; the marks and the corrected clock fix it without a request.
    if (!document.hidden) updatePlanTicksClock()
  })

  initBrandDuck()
  loadState().catch((err) => {
    el.sidebarEmpty.hidden = false
    el.sidebarEmpty.querySelector('.empty-body').textContent = `Could not load state: ${err.message}`
  })
  subscribe()
})()
