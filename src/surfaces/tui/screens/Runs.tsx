// Runs list page: displays live runs with optional selection-driven detail.
// Auto-cleanup of ended/stale runs on mount and every 2s refresh. Frame + List template.
// Scrolls run rows when the list exceeds the available terminal height.

import { useEffect, useMemo, useState } from 'react'
import { Box, useInput, useApp, useWindowSize } from 'ink'
import { Frame, frameBodyRows } from '../components/Frame.js'
import { Row } from '../components/Row.js'
import { Section, SectionEnd } from '../components/Section.js'
import { Legend } from '../components/Legend.js'
import { useRouter } from '../router.js'
import { useLanguage } from '../contexts/LanguageContext.js'
import { translatePhrase } from '../../../i18n/catalog.js'
import { agentCountLabel } from '../utils/agentLabel.js'
import { colors } from '../utils/tokens.js'
import { glyphs } from '../utils/glyphs.js'
import { modelBadgeLabel, modelColor, providerColor, providerDisplayName } from '../../../utils/display.js'
import { autoCleanupRuns, computeRunStatus, listAgents, listRuns, runHasLiveTmuxTarget } from '../../../core/runs.js'
import { sweepAgentsThrottled, sweepOrphanSessionsThrottled } from '../../../core/reaper.js'
import { sweepAttentionThrottled } from '../../../core/attention.js'
import type { FlowBadge } from '../../../core/flow-view.js'
import { listFlowBadges, sameFlowBadges } from '../../../core/flow-view.js'
import { flowAttentionText, flowBadgeText } from '../../../core/flow-label.js'
import { notificationSummary } from '../../../core/notifications.js'
import { useLayoutColumns } from '../components/LayoutContext.js'
import type { RunRecord } from '../../../core/types.js'

const ACTIONS = ['NewRun', 'History', 'Main Menu', 'Quit'] as const
const CHROME_ROWS = 18
const ACTION_COPY: Record<typeof ACTIONS[number], { label: string; hint: string }> = {
  NewRun: { label: 'New Run', hint: 'start a run with agents' },
  History: { label: 'History', hint: 'view ended and stale runs' },
  'Main Menu': { label: 'Main Menu', hint: 'settings, doctor, reference, credits' },
  Quit: { label: 'Quit', hint: 'exit the TUI' },
}
const ACTION_LABEL_WIDTH = Math.max(...ACTIONS.map(action => ACTION_COPY[action].label.length))

interface SelectableItem {
  type: 'run' | 'section' | 'action'
  run?: RunRecord
  action?: typeof ACTIONS[number]
}

function statusGlyph(status: string): { char: string; color: string } {
  if (status === 'running') return { char: glyphs.status.ok, color: colors.status.ok }
  if (status === 'stale') return { char: glyphs.status.warn, color: colors.status.warn }
  return { char: glyphs.status.fail, color: colors.status.error }
}

function normalizeSelectedIndex(idx: number, runCount: number): number {
  const firstActionIdx = runCount + 1
  const maxIdx = firstActionIdx + ACTIONS.length - 1
  if (runCount === 0) return Math.min(Math.max(firstActionIdx, idx), maxIdx)
  const clamped = Math.min(Math.max(0, idx), maxIdx)
  return clamped === runCount ? firstActionIdx : clamped
}

function moveSelectedIndex(idx: number, delta: number, runCount: number): number {
  const firstActionIdx = runCount + 1
  const maxIdx = firstActionIdx + ACTIONS.length - 1
  if (runCount === 0) return Math.min(Math.max(firstActionIdx, idx + delta), maxIdx)
  let next = idx + delta
  if (next === runCount) next += delta
  return Math.min(Math.max(0, next), maxIdx)
}

export function Runs() {
  const { exit } = useApp()
  const { t, language } = useLanguage()
  const { push, resetStack, setSelectedRunId } = useRouter()
  const { rows: termRows } = useWindowSize()
  const columns = useLayoutColumns()
  const bodyRows = frameBodyRows(termRows, true, true)
  const compactBody = bodyRows <= 11
  const visibleRunCount = Math.max(1, compactBody ? bodyRows - 3 : Math.min(termRows - CHROME_ROWS, bodyRows - 9))

  const [runs, setRuns] = useState<RunRecord[]>(() => {
    autoCleanupRuns()
    return listRuns()
  })
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [runScroll, setRunScroll] = useState(0)
  // Derived on every refresh from the flow files, never written back into a run record: a badge
  // stored in a lifecycle field would outlive the condition that produced it.
  // Read synchronously with the first run list: the board must never paint a run without its
  // badge and then add it a tick later.
  const [flowBadges, setFlowBadges] = useState<Map<string, FlowBadge>>(
    () => listFlowBadges(listRuns().map(run => run.id), Date.now()),
  )
  // The journal is read once on mount and on the existing refresh tick, never on every render: the
  // unread badge is dashboard state, and the journal is a file, not a subscription.
  const [unread, setUnread] = useState<number>(() => {
    try {
      return notificationSummary().unread
    } catch {
      return 0
    }
  })

  function refresh(): void {
    // Reap zombie agents (dead window or past max_lifetime_ms) before archiving
    // stale runs. Throttled internally, so this fast tick stays cheap.
    sweepAgentsThrottled()
    sweepOrphanSessionsThrottled()
    // Attention is dashboard state, not Web-UI state: the sweep has to run even when the
    // browser panel was never opened (the Web UI is started on demand). Throttled too.
    sweepAttentionThrottled()
    autoCleanupRuns()
    try {
      setUnread(notificationSummary().unread)
    } catch {
      // A missing or damaged journal is not an error on the board: show nothing.
    }
    const next = listRuns()
    setRuns(prev => {
      if (prev.length !== next.length) return next
      for (let i = 0; i < prev.length; i++) {
        const p = prev[i]!, n = next[i]!
        if (p.id !== n.id || p.status !== n.status || p.ended_at !== n.ended_at) return next
      }
      return prev
    })
    setSelectedIdx(idx => normalizeSelectedIndex(idx, next.length))
    const nextBadges = listFlowBadges(next.map(run => run.id), Date.now())
    setFlowBadges(prev => (sameFlowBadges(prev, nextBadges) ? prev : nextBadges))
  }

  useEffect(() => {
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => { setSelectedIdx(idx => normalizeSelectedIndex(idx, runs.length)) }, [runs.length])

  // The first tick of the interval is 2 s away; the board must not show an empty badge until then.
  useEffect(() => {
    const nextBadges = listFlowBadges(runs.map(run => run.id), Date.now())
    setFlowBadges(prev => (sameFlowBadges(prev, nextBadges) ? prev : nextBadges))
  }, [runs])

  const attentionCount = [...flowBadges.values()].filter(badge => badge.attention !== null).length
  // A badge that carries the round budget needs room; below this the bare state is shown so the
  // row never wraps onto a second line at 80 columns.
  const flowBadgeFor = (run: RunRecord) => {
    const badge = flowBadges.get(run.id)
    if (!badge) return null
    return {
      label: flowBadgeText(t, badge, { compact: columns < 96 }),
      color: badge.attention ? colors.status.warn : colors.status.info,
      attention: flowAttentionText(t, badge),
    }
  }

  const items: SelectableItem[] = [
    ...runs.map(run => ({ type: 'run' as const, run })),
    { type: 'section' as const },
    ...ACTIONS.map(action => ({ type: 'action' as const, action })),
  ]

  const activeIdx = normalizeSelectedIndex(selectedIdx, runs.length)
  const selected = items[activeIdx]
  const selectedRun = selected?.type === 'run' ? selected.run : null
  const runStatuses = useMemo(
    () => new Map(runs.map(run => [run.id, computeRunStatus(run, runHasLiveTmuxTarget(run))])),
    [runs],
  )
  const runStatus = (run: RunRecord) => runStatuses.get(run.id) ?? computeRunStatus(run)
  const runningCount = runs.filter(run => runStatus(run) === 'running').length
  const staleCount = runs.filter(run => runStatus(run) === 'stale').length
  const maxRunScroll = Math.max(0, runs.length - visibleRunCount)
  const visibleRuns = runs.slice(runScroll, runScroll + visibleRunCount)
  const runNameWidth = Math.max(8, ...visibleRuns.map(run => run.name.length))
  const actionStartIdx = runs.length + 1
  const selectableEntries = [
    ...runs.map(run => ({ type: 'run' as const, run })),
    ...ACTIONS.map(action => ({ type: 'action' as const, action })),
  ]
  const activeEntryIdx = activeIdx < runs.length ? activeIdx : Math.max(0, activeIdx - 1)
  const compactEntryCount = Math.max(1, bodyRows - 3)
  const compactFirstEntry = Math.min(
    Math.max(0, activeEntryIdx - compactEntryCount + 1),
    Math.max(0, selectableEntries.length - compactEntryCount),
  )
  const compactEntries = selectableEntries.slice(compactFirstEntry, compactFirstEntry + compactEntryCount)

  useEffect(() => {
    setRunScroll(offset => {
      const clampedOffset = Math.min(offset, maxRunScroll)
      if (activeIdx >= runs.length) return clampedOffset
      if (activeIdx < clampedOffset) return activeIdx
      if (activeIdx >= clampedOffset + visibleRunCount) return Math.min(maxRunScroll, activeIdx - visibleRunCount + 1)
      return clampedOffset
    })
  }, [activeIdx, runs.length, maxRunScroll, visibleRunCount])

  function handleActivate(): void {
    if (!selected) return

    if (selected.type === 'run' && selected.run) {
      setSelectedRunId(selected.run.id)
      push('Run')
      return
    }

    if (selected.type === 'action') {
      switch (selected.action) {
        case 'NewRun': push('NewRun'); break
        case 'History': push('RunHistory'); break
        case 'Main Menu': resetStack('Welcome', ['Welcome']); break
        case 'Quit': exit(); break
      }
    }
  }

  useInput((_input, key) => {
    if (key.upArrow) {
      setSelectedIdx(idx => moveSelectedIndex(normalizeSelectedIndex(idx, runs.length), -1, runs.length))
      return
    }
    if (key.downArrow) {
      setSelectedIdx(idx => moveSelectedIndex(normalizeSelectedIndex(idx, runs.length), 1, runs.length))
      return
    }
    if (key.return) { handleActivate(); return }
    if (key.escape || key.backspace) { resetStack('Welcome', ['Welcome']); return }
  })

  const unreadLabel = unread > 0 ? t('runs.unreadCount', { count: unread }) : ''
  let statusContext = ''
  if (selectedRun) {
    const agents = listAgents(selectedRun.id)
    statusContext = `${selectedRun.name} · ${translatePhrase(language, runStatus(selectedRun))} · ${agentCountLabel(t, agents.length)} · ${selectedRun.working_dir}`
  } else if (selected?.type === 'action' && selected.action) {
    statusContext = ACTION_COPY[selected.action]?.hint ?? selected.action
  }
  // Only when something is waiting: an "unread 0" counter is noise in the status line, and with no
  // run or action selected the count is the only context there is.
  if (unreadLabel) statusContext = statusContext ? `${statusContext} · ${unreadLabel}` : unreadLabel


  return (
    <Frame
      breadcrumb={['ReevesAgents', 'Runs']}
      meta={[
        { label: 'running', value: String(runningCount) },
        { label: 'stale', value: String(staleCount) },
        // Only when something is waiting: an "attention 0" counter is noise in a 80x24 header.
        ...(attentionCount > 0 ? [{ label: t('flow.meta.attention'), value: String(attentionCount) }] : []),
      ]}
      tagline="Manage active runs and the agents inside them."
      statusContext={statusContext}
      statusKeys="enter open · ↑↓ scroll · esc main menu"
    >
      {compactBody ? (
        <Box flexDirection="column">
          <Section label={activeIdx < runs.length ? 'Runs' : 'Actions'} />
          {runs.length === 0 && compactFirstEntry === 0 && (
            <Row selected={false} primary="No runs yet" trailing="choose New Run" disabled />
          )}
          {compactEntries.map((entry, idx) => {
            const absoluteEntryIdx = compactFirstEntry + idx
            if (entry.type === 'action') {
              const absoluteIdx = runs.length + 1 + ACTIONS.indexOf(entry.action)
              return (
                <Row
                  key={entry.action}
                  selected={activeIdx === absoluteIdx}
                  primary={ACTION_COPY[entry.action].label}
                  primaryWidth={ACTION_LABEL_WIDTH}
                  hint={ACTION_COPY[entry.action].hint}
                />
              )
            }
            const run = entry.run
            const agents = listAgents(run.id)
            const root = agents.find(a => a.role === 'root')
            const flowBadge = flowBadgeFor(run)
            const badges = [
              { label: 'run', color: colors.accent.primary },
              ...(root
                ? [
                  { label: providerDisplayName(root.provider), color: providerColor(root.provider) },
                  { label: modelBadgeLabel(root.model), color: modelColor(root.model, root.provider) },
                ]
                : []),
              ...(flowBadge ? [{ label: flowBadge.label, color: flowBadge.color }] : []),
            ]
            return (
              <Row
                key={run.id}
                selected={activeEntryIdx === absoluteEntryIdx}
                primary={run.name}
                primaryWidth={runNameWidth}
                glyph={statusGlyph(runStatus(run))}
                badges={badges}
                hint={agentCountLabel(t, agents.length)}
              />
            )
          })}
          {selectableEntries.length > compactEntryCount && (
            <Row
              selected={false}
              primary={t('runtime.pageRange', { from: compactFirstEntry + 1, to: compactFirstEntry + compactEntries.length, total: selectableEntries.length })}
              trailing="scroll with arrows"
              disabled
            />
          )}
          <SectionEnd />
        </Box>
      ) : (
        <Box flexDirection="column">
          <Section label="Runs" />
          {runs.length === 0 ? (
            <Row
              selected={false}
              primary="No runs yet"
              trailing="choose New Run below"
              disabled
            />
          ) : (
            visibleRuns.map((run, idx) => {
              const absoluteIdx = runScroll + idx
              const agents = listAgents(run.id)
              const root = agents.find(a => a.role === 'root')
              const flowBadge = flowBadgeFor(run)
              const badges = [
                { label: 'run', color: colors.accent.primary },
                ...(root
                  ? [
                    { label: providerDisplayName(root.provider), color: providerColor(root.provider) },
                    { label: modelBadgeLabel(root.model), color: modelColor(root.model, root.provider) },
                  ]
                  : []),
                ...(flowBadge ? [{ label: flowBadge.label, color: flowBadge.color }] : []),
              ]
              return (
                <Row
                  key={run.id}
                  selected={activeIdx === absoluteIdx}
                  primary={run.name}
                  primaryWidth={runNameWidth}
                  glyph={statusGlyph(runStatus(run))}
                  badges={badges}
                  hint={agentCountLabel(t, agents.length)}
                />
              )
            })
          )}
          {runs.length > visibleRunCount && (
            <Row
              selected={false}
              primary={t('runtime.pageRange', { from: runScroll + 1, to: runScroll + visibleRuns.length, total: runs.length })}
              trailing="scroll with arrows"
              disabled
            />
          )}
          <SectionEnd />

          <Legend
            items={[
              { glyph: glyphs.status.ok, label: 'running', color: colors.status.ok },
              { glyph: glyphs.status.warn, label: 'stale', color: colors.status.warn },
              ...(attentionCount > 0
                ? [{ glyph: glyphs.status.warn, label: t('flow.legend.attention'), color: colors.status.warn }]
                : []),
            ]}
          />

          <Section label="Actions" />

          {ACTIONS.map((action, idx) => (
            <Row
              key={action}
              selected={activeIdx === actionStartIdx + idx}
              primary={ACTION_COPY[action].label}
              primaryWidth={ACTION_LABEL_WIDTH}
              hint={ACTION_COPY[action].hint}
            />
          ))}
          <SectionEnd />
        </Box>
      )}
    </Frame>
  )
}
