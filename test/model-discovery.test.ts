import { describe, expect, it, vi } from 'vitest'
import { createModelDiscovery, parseDiscoveredModels } from '../src/core/model-discovery.js'
import { PROVIDER_REGISTRY } from '../src/core/provider-registry.js'

const help = 'Available commands:\n  models    List available models\n'
const agyOutput = 'Fetching available models...\r\ngemini/x\tGemini X\r\n'
const codexOutput = JSON.stringify({ models: [
  { slug: 'codex-x', display_name: 'Codex X', instructions: 'not surfaced' },
  { slug: 'codex-x', display_name: 'Not the first label' },
  { slug: 'codex-y', display_name: 'Codex Y' },
  { slug: '--invalid', display_name: 'Invalid' },
  { slug: 'codex-hidden', display_name: 'Hidden', visibility: 'hide' },
  { slug: 'codex-plain', display_name: 'Plain' },
] })

describe('runtime model discovery', () => {
  it('parses only useful fields in each CLI format and forwards the selected model ID unchanged', () => {
    const models = parseDiscoveredModels('agy', agyOutput)
    expect(models).toEqual([{ id: 'gemini/x', label: 'Gemini X' }])
    expect(parseDiscoveredModels('codex', codexOutput)).toEqual([
      { id: 'codex-x', label: 'Codex X' }, { id: 'codex-y', label: 'Codex Y' }, { id: 'codex-plain', label: 'Plain' },
    ])
    expect(parseDiscoveredModels('codex', codexOutput).map(m => m.id)).not.toContain('codex-hidden')
    expect(PROVIDER_REGISTRY.agy.buildArgs({
      model: models[0]!.id, effort: 'default', permissions: 'ask', auth_mode: 'default',
    })).toEqual(['--model', 'gemini/x'])
    expect(parseDiscoveredModels('agy', 'please log in')).toEqual([])
    expect(parseDiscoveredModels('codex', '{}')).toEqual([])
  })

  it('returns a cold empty snapshot, coalesces requests, expires, and never invokes Gemini', async () => {
    let now = 0
    const exec = vi.fn<(_bin: string, _args: readonly string[], _timeout: number) => Promise<string>>()
      .mockResolvedValueOnce(help).mockResolvedValueOnce(agyOutput)
      .mockResolvedValueOnce(help).mockResolvedValueOnce('new\tNew Model\n')
    const discovery = createModelDiscovery(exec, () => now)
    const first = discovery.discover('agy')
    expect(discovery.get('agy')).toEqual([])
    expect(discovery.discover('agy')).toBe(first)
    expect(await first).toEqual([{ id: 'gemini/x', label: 'Gemini X' }])
    expect(await discovery.discover('agy')).toBe(discovery.get('agy'))
    expect(await discovery.discover('gemini')).toEqual([])
    expect(exec.mock.calls).toEqual([['agy', ['--help'], 3000], ['agy', ['models'], 3000]])
    now = 60_001
    expect(discovery.get('agy')).toEqual([])
    expect(await discovery.discover('agy')).toEqual([{ id: 'new', label: 'New Model' }])
  })

  it('returns the default on a stalled help probe and never starts a late list command', async () => {
    vi.useFakeTimers()
    try {
      let finishHelp: (_help: string) => void = () => {}
      const exec = vi.fn(() => new Promise<string>(resolve => { finishHelp = resolve }))
      const discovery = createModelDiscovery(exec)
      const result = discovery.discover('codex')
      await vi.advanceTimersByTimeAsync(3000)
      expect(await result).toEqual([])
      finishHelp(help)
      await Promise.resolve()
      expect(exec).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips unsupported installed commands, briefly caches failures, and shares the timeout budget', async () => {
    let now = 0
    const exec = vi.fn<(_bin: string, _args: readonly string[], _timeout: number) => Promise<string>>()
      .mockResolvedValueOnce('Commands:\n  app-server  Run app server')
      .mockImplementationOnce(async () => { now += 1000; return help })
      .mockResolvedValueOnce('not JSON')
      .mockRejectedValueOnce(new Error('ENOENT'))
    const discovery = createModelDiscovery(exec, () => now)
    expect(await discovery.discover('codex')).toEqual([])
    expect(await discovery.discover('codex')).toEqual([])
    expect(exec.mock.calls).toEqual([['codex', ['debug', '--help'], 3000]])
    now = 10_001
    expect(await discovery.discover('codex')).toEqual([])
    expect(exec.mock.calls.at(-1)).toEqual(['codex', ['debug', 'models'], 2000])
    now = 22_000
    expect(await discovery.discover('codex')).toEqual([])
  })
})
