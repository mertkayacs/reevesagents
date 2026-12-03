// Only registered, non-interactive list commands run here. Never forward output
// (Codex includes model instructions) or send requests to a provider ourselves.
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { win32 } from 'node:path'
import { performance } from 'node:perf_hooks'
import { PROVIDER_REGISTRY } from './provider-registry.js'
import type { Provider } from './types.js'

export interface DiscoveredModel {
  id: string
  label: string
}

const EMPTY: readonly DiscoveredModel[] = []
const TTL_MS = 60_000
const FAILURE_TTL_MS = 10_000
const TIMEOUT_MS = 3_000
const MAX_BUFFER = 8 * 1024 * 1024

// Do not let cmd.exe search the current project for a same-named executable.
async function windowsLaunch(bin: string, args: readonly string[]) {
  for (const raw of (process.env.PATH ?? '').split(';')) {
    const dir = raw.replace(/^"|"$/g, '')
    if (!win32.isAbsolute(dir)) continue
    for (const ext of ['.exe', '.cmd', '.bat']) {
      const file = win32.join(dir, bin + ext)
      try { await access(file) } catch { continue }
      if (ext === '.exe') return { file, args: [...args], verbatim: false }
      // Only fixed registry tokens follow the quoted path. Refuse paths that
      // cmd would expand even inside quotes and disable delayed expansion.
      if (/[%!"\r\n]/.test(file)) continue
      const root = process.env.SystemRoot
      if (!root || !win32.isAbsolute(root)) break
      return {
        file: win32.join(root, 'System32', 'cmd.exe'),
        args: ['/d', '/v:off', '/s', '/c', `""${file}" ${args.join(' ')}"`],
        verbatim: true,
      }
    }
  }
  throw new Error('Model CLI not found on PATH')
}

async function run(bin: string, args: readonly string[], timeout: number): Promise<string> {
  const started = performance.now()
  const launch = process.platform === 'win32'
    ? await windowsLaunch(bin, args)
    : { file: bin, args: [...args], verbatim: false }
  const remaining = timeout - (performance.now() - started)
  if (remaining <= 0) throw new Error('Model discovery timed out')
  return new Promise((resolve, reject) => {
    const isHelp = args.includes('--help')
    const child = execFile(
      launch.file, launch.args,
      { encoding: 'utf8', killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER, windowsHide: true,
        windowsVerbatimArguments: launch.verbatim },
      (error, stdout, stderr) => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(isHelp ? stdout + '\n' + stderr : stdout)
      },
    )
    const timer = setTimeout(() => {
      // Cancel the read even if a shim's descendant inherited its pipes.
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.kill('SIGKILL')
      reject(new Error('Model discovery timed out'))
    }, remaining)
    child.stdin?.end()
  })
}

function validModel(id: unknown, label: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./:+@~-]{0,255}$/.test(id)
    && typeof label === 'string' && label.trim().length > 0 && label.length <= 256
    // Strip no controls silently; an unexpected label simply isn't a model.
    // eslint-disable-next-line no-control-regex
    && !/[\x00-\x1f\x7f-\x9f]/.test(label)
}

export function parseDiscoveredModels(format: 'agy' | 'codex', output: string): readonly DiscoveredModel[] {
  const models = new Map<string, DiscoveredModel>()
  const add = (id: unknown, label: unknown) => {
    if (!validModel(id, label) || typeof label !== 'string') return false
    if (!models.has(id)) models.set(id, { id, label: label.trim() })
    return true
  }
  if (format === 'codex') {
    const data: unknown = JSON.parse(output)
    if (!data || typeof data !== 'object' || !('models' in data) || !Array.isArray(data.models)) return EMPTY
    for (const row of data.models) {
      // Codex hides internal entries (visibility "hide") from its own picker.
      if (row && typeof row === 'object' && row.visibility !== 'hide') add(row.slug, row.display_name)
    }
  } else {
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim() || /^Fetching available models(?:\.{3}|…)?\s*$/.test(line)) continue
      const fields = line.split('\t')
      if (fields.length !== 2 || !add(fields[0]?.trim(), fields[1])) return EMPTY
    }
  }
  return [...models.values()]
}

export function createModelDiscovery(
  execute: typeof run = run,
  now: () => number = () => performance.now(),
) {
  const cache = new Map<Provider, { models: readonly DiscoveredModel[]; expiresAt: number }>()
  const pending = new Map<Provider, Promise<readonly DiscoveredModel[]>>()

  function get(provider: Provider): readonly DiscoveredModel[] {
    const entry = cache.get(provider)
    return entry && entry.expiresAt > now() ? entry.models : EMPTY
  }

  function discover(provider: Provider): Promise<readonly DiscoveredModel[]> {
    const { bin, modelDiscovery } = PROVIDER_REGISTRY[provider]
    if (!modelDiscovery) return Promise.resolve(EMPTY)
    const entry = cache.get(provider)
    if (entry && entry.expiresAt > now()) return Promise.resolve(entry.models)
    const existing = pending.get(provider)
    if (existing) return existing
    const deadline = now() + TIMEOUT_MS
    let expired = false
    let timeout: ReturnType<typeof setTimeout>
    const cutoff = new Promise<readonly DiscoveredModel[]>(resolve => {
      timeout = setTimeout(() => {
        expired = true
        resolve(EMPTY)
      }, TIMEOUT_MS)
    })
    const probe = (async () => {
      try {
        const help = await execute(bin, modelDiscovery.helpArgs, TIMEOUT_MS)
        const remaining = deadline - now()
        if (expired || remaining <= 0 || !/^[ \t]+models(?:[ \t]|\r?$)/m.test(help)) return EMPTY
        const output = await execute(bin, modelDiscovery.args, remaining)
        if (expired || now() >= deadline) return EMPTY
        return parseDiscoveredModels(modelDiscovery.format, output)
      } catch {
        return EMPTY
      }
    })()
    // Limit the caller's wait even if executable resolution is stuck (for
    // example, a Windows PATH entry on an unreachable network drive).
    const promise = Promise.race([probe, cutoff]).then(models => {
      cache.set(provider, { models, expiresAt: now() + (models.length ? TTL_MS : FAILURE_TTL_MS) })
      return models
    }).finally(() => {
      clearTimeout(timeout)
      pending.delete(provider)
    })
    pending.set(provider, promise)
    return promise
  }

  return { get, discover }
}

export const modelDiscovery = createModelDiscovery()
