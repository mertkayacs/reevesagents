import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let tmpDir: string
let cfgPath: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-config-test-'))
  cfgPath = join(tmpDir, 'config.json')
  process.env.REEVES_CONFIG = cfgPath
})

afterEach(() => {
  delete process.env.REEVES_CONFIG
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('config', () => {
  it('configExists returns false when no file', async () => {
    const { configExists } = await import('../src/core/config.js')
    expect(configExists()).toBe(false)
  })

  it('defaultConfig returns valid v4 structure', async () => {
    const { defaultConfig } = await import('../src/core/config.js')
    const cfg = defaultConfig()
    expect(cfg.version).toBe(2)
    expect(typeof cfg.global).toBe('object')
    expect(typeof cfg.global.peek_interval_ms).toBe('number')
    expect(typeof cfg.global.max_agents).toBe('number')
    expect(cfg.global.language).toBe('en')
  })

  it('saveConfig then loadConfig roundtrip', async () => {
    const { saveConfig, loadConfig, defaultConfig } = await import('../src/core/config.js')
    const original = defaultConfig()
    original.global.peek_lines = 20
    original.global.max_agents = 5
    saveConfig(original)
    const loaded = loadConfig()
    expect(loaded.global.peek_lines).toBe(20)
    expect(loaded.global.max_agents).toBe(5)
  })

  it('loadConfig returns defaults when file missing', async () => {
    const { loadConfig, defaultConfig } = await import('../src/core/config.js')
    const loaded = loadConfig()
    const defaults = defaultConfig()
    expect(loaded.version).toBe(defaults.version)
    expect(loaded.global.peek_interval_ms).toBe(defaults.global.peek_interval_ms)
  })

  it('configExists returns true after save', async () => {
    const { saveConfig, defaultConfig, configExists } = await import('../src/core/config.js')
    saveConfig(defaultConfig())
    expect(configExists()).toBe(true)
  })

  it('ignores a pre-block-68 flow_tick_ms and warns exactly once (block 68)', async () => {
    // The setting is gone; the key in an existing config is not an error and not a setting — it is ignored, and the
    // operator is told once, because a file that is silently ignored is a file that keeps misleading its owner.
    writeFileSync(cfgPath, JSON.stringify({ version: 2, global: { flow_tick_ms: 60000, peek_lines: 7 } }), 'utf-8')
    const writes: string[] = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk))
      return true
    }) as never)
    try {
      const { loadConfig } = await import('../src/core/config.js')
      const loaded = loadConfig()
      // The rest of the file still loads, and the removed key is not part of the config any more.
      expect(loaded.global.peek_lines).toBe(7)
      expect('flow_tick_ms' in loaded.global).toBe(false)

      loadConfig()
      loadConfig()
      const warned = writes.filter(line => line.includes('flow_tick_ms is ignored'))
      expect(warned).toHaveLength(1)
      expect(warned[0]).toContain('flow_tick_ms is ignored: the flow driver is the external ticker (reeves-flow-tick.timer / cron)')
    } finally {
      spy.mockRestore()
    }
  })

  it('ignores fractional and negative numeric values in config.json and falls back to defaults', async () => {
    writeFileSync(cfgPath, JSON.stringify({
      version: 2,
      global: {
        peek_lines: 1.5,
        peek_interval_ms: 500.5,
        max_depth: 2.5,
        max_agents: 2.5,
        ready_delay_ms: 10.5,
        max_lifetime_ms: 0.5,
        review_min_seconds: 3.5,
        review_evidence_retries: 1.5,
        dispatch_confirm_seconds: 1.5,
        agent_pulse_ms: 100.5,
      },
    }), 'utf-8')
    const { loadConfig, defaultConfig } = await import('../src/core/config.js')
    const loaded = loadConfig()
    const defaults = defaultConfig()
    expect(loaded.global).toEqual(defaults.global)

    writeFileSync(cfgPath, JSON.stringify({
      version: 2,
      global: {
        peek_lines: 0,
        peek_interval_ms: -100,
        max_depth: -1,
        max_agents: '10',
        ready_delay_ms: -1,
        max_lifetime_ms: -5,
        review_min_seconds: -1,
        review_evidence_retries: 0,
        dispatch_confirm_seconds: true,
        agent_pulse_ms: -1,
        unknown_key: 42,
      },
    }), 'utf-8')
    const loadedBad = loadConfig()
    expect(loadedBad.global).toEqual(defaults.global)
    expect('unknown_key' in loadedBad.global).toBe(false)
  })

  it('preserves valid integer values including zero for nonneg-int fields', async () => {
    writeFileSync(cfgPath, JSON.stringify({
      version: 2,
      global: {
        peek_lines: 25,
        peek_interval_ms: 2500,
        max_depth: 3,
        max_agents: 50,
        ready_delay_ms: 0,
        max_lifetime_ms: 0,
        review_min_seconds: 0,
        review_evidence_retries: 2,
        dispatch_confirm_seconds: 45,
        agent_pulse_ms: 0,
      },
    }), 'utf-8')
    const { loadConfig } = await import('../src/core/config.js')
    const loaded = loadConfig()
    expect(loaded.global.peek_lines).toBe(25)
    expect(loaded.global.peek_interval_ms).toBe(2500)
    expect(loaded.global.max_depth).toBe(3)
    expect(loaded.global.max_agents).toBe(50)
    expect(loaded.global.ready_delay_ms).toBe(0)
    expect(loaded.global.max_lifetime_ms).toBe(0)
    expect(loaded.global.review_min_seconds).toBe(0)
    expect(loaded.global.review_evidence_retries).toBe(2)
    expect(loaded.global.dispatch_confirm_seconds).toBe(45)
    expect(loaded.global.agent_pulse_ms).toBe(0)
  })

  it('rejects fractional and negative values for every numeric config field', async () => {
    const { CONFIG_FIELDS, defaultConfig, loadConfig } = await import('../src/core/config.js')
    const fields = CONFIG_FIELDS.filter(field => field.kind === 'posint' || field.kind === 'nonneg-int')
    const defaults = defaultConfig().global

    for (const { key } of fields) {
      for (const value of [1.5, -1]) {
        writeFileSync(cfgPath, JSON.stringify({ version: 2, global: { [key]: value } }), 'utf-8')
        expect(loadConfig().global[key], `${key}: ${value}`).toBe(defaults[key])
      }
    }
  })
})
