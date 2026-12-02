// Add an agent to an existing agent run. Single screen, inline editing.
// Same Field union + picker cycling pattern as NewRun's 04Worker.
// On Add Agent, validates provider and model, then calls spawnWorker.
// On Cancel, resets the worker draft and pops back to Run hub.

import { useState } from 'react'
import { useInput, useWindowSize } from 'ink'
import { Frame, frameBodyRows } from '../../components/Frame.js'
import { Row } from '../../components/Row.js'
import { ModelOptionList } from '../../components/ModelOptionList.js'
import { useModelOptions } from '../../components/useModelOptions.js'
import { Section, SectionEnd } from '../../components/Section.js'
import { TextField } from '../../components/TextField.js'
import { useRouter } from '../../router.js'
import { useToast } from '../../contexts/ToastContext.js'
import { useLanguage } from '../../contexts/LanguageContext.js'
import { useWorkerDraft } from '../../contexts/WorkerDraftContext.js'
import { readRun } from '../../../../core/runs.js'
import { spawnWorker } from '../../../../core/runtime.js'
import { PROVIDERS, providerSupportsAuthMode, providerSupportsEffort, coerceExtraArgs } from '../../../../core/providers.js'
import { modelDisplayName } from '../../../../core/model-catalog.js'
import { modelBadgeLabel, modelColor, providerColor, providerDisplayName } from '../../../../utils/display.js'
import type { Permissions, Provider, AuthMode, Effort } from '../../../../core/types.js'

const PERMISSIONS_VALUES: Permissions[] = ['ask', 'skip']
const EFFORT_VALUES: Effort[] = ['default', 'low', 'medium', 'high', 'xhigh', 'max']
const AUTH_MODE_VALUES: AuthMode[] = ['default', 'api-key']

function permissionDisplay(value: Permissions): string {
  return value === 'skip' ? 'Skip prompts' : 'Ask first'
}

function authModeDisplay(value: AuthMode): string {
  return value === 'api-key' ? 'API key' : 'Default login'
}

type FieldId = 'nickname' | 'provider' | 'model' | 'prompt' | 'workingDir' | 'permissions' | 'authMode' | 'effort' | 'extraArgs'
type ActionId = 'add' | 'cancel'
const ACTION_LABEL_WIDTH = Math.max('Add Agent'.length, 'Cancel'.length)

interface PickerField { kind: 'picker'; id: FieldId; label: string; current: string; values: readonly string[]; display?: string; hint?: string }
interface TextFieldDef { kind: 'text'; id: FieldId; label: string; value: string; helpText: string; required: boolean }
type Field = PickerField | TextFieldDef

function cycle<T>(values: readonly T[], current: T, dir: 1 | -1): T {
  if (values.length === 0) return current
  const idx = values.indexOf(current)
  if (idx === -1) return values[dir === 1 ? 0 : values.length - 1]!
  const next = (idx + dir + values.length) % values.length
  return values[next]!
}

export function AddWorker() {
  const { selectedRunId, pop } = useRouter()
  const { toast } = useToast()
  const { t } = useLanguage()
  const { draft, update, reset } = useWorkerDraft()
  const { rows: termRows } = useWindowSize()
  const bodyRows = frameBodyRows(termRows, true, false)
  const compactBody = bodyRows <= 9
  const run = selectedRunId ? safeReadRun(selectedRunId) : null

  const options = useModelOptions(draft.provider)
  const fields: Field[] = (() => {
    const list: Field[] = [
      { kind: 'text', id: 'nickname', label: 'Nickname', value: draft.nickname, helpText: 'tmux window name; letters, digits, dashes', required: true },
      { kind: 'picker', id: 'provider', label: 'Provider', current: draft.provider, values: PROVIDERS, display: providerDisplayName(draft.provider) },
      {
        kind: 'picker',
        id: 'model',
        label: 'Model',
        current: draft.model,
        values: options.values,
        display: options.labels.get(draft.model) ?? modelDisplayName(draft.model),
        hint: 'optional · blank uses provider default',
      },
      { kind: 'text', id: 'prompt', label: 'Prompt', value: draft.prompt, helpText: 'optional initial prompt · enter newline · esc done', required: false },
      { kind: 'text', id: 'workingDir', label: 'Working Dir', value: draft.workingDir, helpText: 'defaults to the run working dir', required: false },
      {
        kind: 'picker',
        id: 'permissions',
        label: 'Permissions',
        current: draft.permissions,
        values: PERMISSIONS_VALUES,
        display: permissionDisplay(draft.permissions),
        hint: draft.permissions === 'skip' ? 'trusted workspaces only' : 'provider asks before sensitive actions',
      },
    ]
    if (providerSupportsAuthMode(draft.provider)) {
      list.push({ kind: 'picker', id: 'authMode', label: 'Auth', current: draft.authMode, values: AUTH_MODE_VALUES, display: authModeDisplay(draft.authMode), hint: 'api-key uses the API key instead of the default login' })
    }
    if (providerSupportsEffort(draft.provider)) {
      list.push({ kind: 'picker', id: 'effort', label: 'Effort', current: draft.effort, values: EFFORT_VALUES })
    }
    list.push({ kind: 'text', id: 'extraArgs', label: 'Extra Args', value: draft.extraArgs, helpText: 'optional launch flags, e.g. --remote-control', required: false })
    return list
  })()

  const actions: Array<{ id: ActionId; label: string; hint: string }> = [
    { id: 'add', label: 'Add Agent', hint: 'add this agent to the run' },
    { id: 'cancel', label: 'Cancel', hint: 'discard and return' },
  ]

  const totalRows = fields.length + actions.length
  const visibleFormCount = Math.max(1, bodyRows - 3)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [editingFieldId, setEditingFieldId] = useState<FieldId | null>(null)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [modelPickerIdx, setModelPickerIdx] = useState(0)
  const firstVisible = Math.min(
    Math.max(0, selectedIdx - visibleFormCount + 1),
    Math.max(0, totalRows - visibleFormCount),
  )
  const visibleRows = Array.from(
    { length: Math.min(visibleFormCount, totalRows - firstVisible) },
    (_, rowIdx) => firstVisible + rowIdx,
  )

  function moveUp(): void { setSelectedIdx(i => Math.max(0, i - 1)) }
  function moveDown(): void { setSelectedIdx(i => Math.min(totalRows - 1, i + 1)) }

  function openModelPicker(): void {
    const values = options.values
    const idx = values.indexOf(draft.model)
    setModelPickerIdx(idx >= 0 ? idx : 0)
    setModelPickerOpen(true)
  }

  function moveModelPicker(delta: 1 | -1): void {
    const values = options.values
    setModelPickerIdx(idx => (idx + delta + values.length) % values.length)
  }

  function selectModel(): void {
    const values = options.values
    update({ model: values[modelPickerIdx] ?? '' })
    setModelPickerOpen(false)
  }

  function commitText(id: FieldId, value: string): void {
    if (id === 'nickname') update({ nickname: value })
    else if (id === 'prompt') update({ prompt: value })
    else if (id === 'workingDir') update({ workingDir: value })
    else if (id === 'extraArgs') update({ extraArgs: value })
  }

  function cyclePicker(id: FieldId, dir: 1 | -1): void {
    if (id === 'provider') update({ provider: cycle(PROVIDERS, draft.provider, dir), model: '' })
    else if (id === 'model') update({ model: cycle(options.values, draft.model, dir) })
    else if (id === 'permissions') update({ permissions: cycle(PERMISSIONS_VALUES, draft.permissions, dir) })
    else if (id === 'authMode') update({ authMode: cycle(AUTH_MODE_VALUES, draft.authMode, dir) })
    else if (id === 'effort') update({ effort: cycle(EFFORT_VALUES, draft.effort, dir) })
  }

  function handleAdd(): void {
    if (!selectedRunId) { toast(t('addWorker.noRunSelected'), 'error'); return }
    if (!draft.provider) { toast(t('addWorker.providerRequired'), 'error'); return }
    try {
      spawnWorker({
        run_id: selectedRunId,
        nickname: draft.nickname || draft.provider,
        provider: draft.provider,
        model: draft.model,
        task: draft.prompt,
        working_dir: draft.workingDir || undefined,
        permissions: draft.permissions,
        auth_mode: draft.authMode,
        effort: draft.effort,
        extra_args: coerceExtraArgs(draft.extraArgs),
      })
      reset()
      pop()
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  function handleAction(id: ActionId): void {
    if (id === 'add') handleAdd()
    else if (id === 'cancel') { reset(); pop() }
  }

  useInput((_input, key) => {
    if (!run) {
      if (key.escape || key.backspace || key.return) pop()
      return
    }
    if (modelPickerOpen) {
      if (key.upArrow) { moveModelPicker(-1); return }
      if (key.downArrow) { moveModelPicker(1); return }
      if (key.return) { selectModel(); return }
      if (key.escape || key.backspace) { setModelPickerOpen(false); return }
      return
    }
    if (editingFieldId) return
    if (key.upArrow) { moveUp(); return }
    if (key.downArrow) { moveDown(); return }
    if (key.escape || key.backspace) { reset(); pop(); return }
    if (key.leftArrow || key.rightArrow) {
      const f = fields[selectedIdx]
      if (f?.kind === 'picker') cyclePicker(f.id, key.leftArrow ? -1 : 1)
      return
    }
    if (key.return) {
      if (selectedIdx < fields.length) {
        const f = fields[selectedIdx]!
        if (f.kind === 'text') setEditingFieldId(f.id)
        else if (f.id === 'model') openModelPicker()
        else cyclePicker(f.id, 1)
      } else {
        handleAction(actions[selectedIdx - fields.length]!.id)
      }
    }
  })

  if (!run) {
    return (
      <Frame breadcrumb={['ReevesAgents', 'Runs', 'Add Agent']}>
        <Row primary="No run selected" hint="press Esc to go back" selected={true} />
      </Frame>
    )
  }

  return (
    <Frame
      breadcrumb={['ReevesAgents', 'Runs', run.name, 'Add Agent']}
      tagline={t('addWorker.tagline', { name: run.name })}
      statusKeys={modelPickerOpen ? 'enter choose model · ↑↓ move · esc close' : 'enter edit/select · ←→ quick cycle · esc done/back'}
    >
      {compactBody && modelPickerOpen ? (
        <ModelOptionList
          provider={draft.provider}
          values={options.values}
          labels={options.labels}
          current={draft.model}
          selectedIdx={modelPickerIdx}
          visibleCount={Math.max(1, bodyRows - 3)}
        />
      ) : (
        <>
          {compactBody && <Section label={selectedIdx < fields.length ? 'Add Agent' : 'Actions'} />}
          {(compactBody ? visibleRows.filter(rowIdx => rowIdx < fields.length) : fields.map((_field, rowIdx) => rowIdx)).map((fIdx) => {
            const field = fields[fIdx]!
            if (field.kind === 'text') {
              return (
                <TextField
                  key={field.id}
                  label={field.label}
                  value={field.value}
                  helpText={field.helpText}
                  required={field.required}
                  selected={selectedIdx === fIdx}
                  editing={editingFieldId === field.id}
                  multiline={field.id === 'prompt'}
                  onChange={(v) => commitText(field.id, v)}
                  onCommit={() => setEditingFieldId(null)}
                  onCancel={() => setEditingFieldId(null)}
                />
              )
            }
            const badge = pickerBadge(field, draft.provider)
            return (
              <Row
                key={field.id}
                selected={selectedIdx === fIdx}
                primary={field.label}
                badge={badge}
                trailing={`‹ ${field.display ?? field.current} ›`}
                hint={selectedIdx === fIdx ? field.hint ?? '← → cycle' : undefined}
              />
            )
          })}

          {modelPickerOpen && !compactBody && (
            <ModelOptionList
              provider={draft.provider}
              values={options.values}
              labels={options.labels}
              current={draft.model}
              selectedIdx={modelPickerIdx}
            />
          )}

          {!compactBody && <Section label="Actions" />}

          {compactBody ? visibleRows.filter(rowIdx => rowIdx >= fields.length).map(rowIdx => {
            const action = actions[rowIdx - fields.length]!
            return (
              <Row
                key={action.id}
                selected={selectedIdx === rowIdx}
                primary={action.label}
                primaryWidth={ACTION_LABEL_WIDTH}
                hint={action.hint}
              />
            )
          }) : actions.map((action, aIdx) => (
            <Row
              key={action.id}
              selected={selectedIdx === fields.length + aIdx}
              primary={action.label}
              primaryWidth={ACTION_LABEL_WIDTH}
              hint={action.hint}
            />
          ))}
          <SectionEnd />
        </>
      )}
    </Frame>
  )
}

function safeReadRun(id: string): ReturnType<typeof readRun> | null {
  try { return readRun(id) } catch { return null }
}

function pickerBadge(field: PickerField, provider: Provider): { label: string; color: string } | undefined {
  if (field.id === 'provider') return { label: providerDisplayName(field.current as Provider), color: providerColor(field.current as Provider) }
  if (field.id === 'model') return { label: modelBadgeLabel(field.current), color: modelColor(field.current, provider) }
  return undefined
}
