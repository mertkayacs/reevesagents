import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { request } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tmpdir } from 'node:os'
import { startWebServer, type WebServerHandle } from '../../src/surfaces/webui/server.js'
import { PROVIDERS } from '../../src/core/providers.js'

let tmpDir: string
let handles: WebServerHandle[]
let originalConfig: string | undefined

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'reeves-web-server-'))
  originalConfig = process.env.REEVES_CONFIG
  process.env.REEVES_REGISTRY = tmpDir
  process.env.REEVES_CONFIG = join(tmpDir, 'config.json')
  handles = []
})

afterEach(async () => {
  for (const handle of handles) await handle.close()
  delete process.env.REEVES_REGISTRY
  if (originalConfig === undefined) delete process.env.REEVES_CONFIG
  else process.env.REEVES_CONFIG = originalConfig
  rmSync(tmpDir, { recursive: true, force: true })
})

async function start(port?: number): Promise<WebServerHandle> {
  const handle = await startWebServer({ port, open: false })
  handles.push(handle)
  return handle
}

interface RawResponse { status: number | undefined; body: string }

function raw(port: number, opts: { path?: string; method?: string; headers?: Record<string, string> } = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: opts.path ?? '/', method: opts.method ?? 'GET', headers: opts.headers, agent: false },
      res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function post(port: number, path: string, body: unknown): Promise<RawResponse> {
  const payload = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        agent: false,
        headers: {
          origin: `http://127.0.0.1:${port}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      res => {
        let responseBody = ''
        res.on('data', chunk => { responseBody += chunk })
        res.on('end', () => resolve({ status: res.statusCode, body: responseBody }))
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

describe('startWebServer', () => {
  it('binds loopback and serves the page, state, and health', async () => {
    const handle = await start()
    expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`)

    const page = await raw(handle.port)
    expect(page.status).toBe(200)
    expect(page.body).toContain('ReevesAgents')

    const state = await raw(handle.port, { path: '/api/state' })
    expect(state.status).toBe(200)
    const parsed = JSON.parse(state.body)
    expect(parsed.runs).toEqual([])
    expect(parsed.history).toEqual([])
    expect(Array.isArray(parsed.providers)).toBe(true)
    expect(parsed.providers).toHaveLength(PROVIDERS.length)
    expect(parsed.providers[0]).toHaveProperty('available')
    expect(parsed.providers[0]).toHaveProperty('name')
    expect(parsed.providers[0]).toHaveProperty('models')
    expect(parsed.providers[0]).toHaveProperty('supportsAuthMode')
    expect(parsed.providers[0]).toHaveProperty('supportsEffort')
    expect(parsed.providers[0].models).toContain('')
    expect(parsed.language.current).toBe('en')
    expect(parsed.language.languages).toHaveLength(10)
    expect(parsed.language.translations['web.newRun']).toBe('New run')

    const health = await raw(handle.port, { path: '/healthz' })
    expect(health.status).toBe(200)
    expect(health.body).toBe('ok')
  })

  it.skipIf(process.platform === 'win32')('discovers options separately from the initial web state', async () => {
    const originalPath = process.env.PATH
    writeFileSync(join(tmpDir, 'agy'), [
      '#!/bin/sh',
      'case "$1" in',
      '  --help) printf "  models  List available models\\n" >&2 ;;',
      '  models) printf "test-model\\tTest display name\\n" ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'), { mode: 0o755 })
    process.env.PATH = [tmpDir, originalPath].join(delimiter)
    try {
      const handle = await start()
      const initial = await raw(handle.port, { path: '/api/state' })
      const provider = JSON.parse(initial.body).providers.find((item: { id: string }) => item.id === 'agy')
      expect(provider).toMatchObject({ available: true, discoverModels: true, models: [''] })
      const discovered = await post(handle.port, '/api/provider-models?provider=agy', {})
      expect(JSON.parse(discovered.body)).toEqual([{ id: 'test-model', label: 'Test display name' }])
      const unsupported = await post(handle.port, '/api/provider-models?provider=gemini', {})
      expect(JSON.parse(unsupported.body)).toEqual([])
      const proto = await post(handle.port, '/api/provider-models?provider=__proto__', {})
      expect(proto.status).toBe(400)
    } finally {
      process.env.PATH = originalPath
    }
  })

  it('returns 404 for unknown paths', async () => {
    const handle = await start()
    const res = await raw(handle.port, { path: '/nope' })
    expect(res.status).toBe(404)
  })

  it('rejects a foreign Host header', async () => {
    const handle = await start()
    const res = await raw(handle.port, { headers: { host: 'evil.com' } })
    expect(res.status).toBe(403)
  })

  it('rejects a state-changing request with a foreign or missing Origin', async () => {
    const handle = await start()
    const foreign = await raw(handle.port, { method: 'POST', path: '/api/state', headers: { origin: 'http://evil.com' } })
    expect(foreign.status).toBe(403)
    const missing = await raw(handle.port, { method: 'POST', path: '/api/state' })
    expect(missing.status).toBe(403)
  })

  it('allows a state-changing request from our own origin (no route yet -> 404)', async () => {
    const handle = await start()
    const res = await raw(handle.port, {
      method: 'POST',
      path: '/api/state',
      headers: { origin: `http://127.0.0.1:${handle.port}` },
    })
    expect(res.status).toBe(404)
  })

  it('saves the shared web language setting', async () => {
    const handle = await start()
    const changed = await post(handle.port, '/api/language', { language: 'tr' })
    expect(changed.status).toBe(200)
    const parsed = JSON.parse(changed.body)
    expect(parsed.current).toBe('tr')
    expect(parsed.translations['web.newRun']).toBe('Yeni run')

    const state = await raw(handle.port, { path: '/api/state' })
    expect(JSON.parse(state.body).language.current).toBe('tr')
  })

  it('falls back to the next free port when the preferred one is taken', async () => {
    const first = await start()
    const second = await start(first.port)
    expect(second.port).toBe(first.port + 1)
  })

})

describe('query parsing on the read-only GET routes', () => {
  it('answers 400 with a JSON error for a malformed escape on /api/plan', async () => {
    const handle = await start()
    const res = await raw(handle.port, { path: '/api/plan?run=%E0' })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.body)).toEqual({ error: 'malformed query string' })
  })

  it('answers 400 with a JSON error for a malformed escape on /api/notifications', async () => {
    const handle = await start()
    const res = await raw(handle.port, { path: '/api/notifications?run=%E0' })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.body)).toEqual({ error: 'malformed query string' })
  })

  it('answers 400 for a limit or since that is not a complete non-negative integer', async () => {
    const handle = await start()
    for (const path of [
      '/api/notifications?limit=abc',
      '/api/notifications?limit=5x',
      '/api/notifications?since=abc',
      '/api/notifications?since=-1',
      '/api/notifications?since=5x',
      '/api/notifications?limit=',
    ]) {
      const res = await raw(handle.port, { path })
      expect(res.status, path).toBe(400)
      expect(JSON.parse(res.body).error).toMatch(/non-negative integer/)
    }
  })

  it('keeps the 400 for a non-positive before cursor', async () => {
    const handle = await start()
    const res = await raw(handle.port, { path: '/api/notifications?before=0' })
    expect(res.status).toBe(400)
    expect(JSON.parse(res.body)).toEqual({ error: 'before must be a positive integer' })
  })

  it('serves a well-formed query the same way as before', async () => {
    const handle = await start()
    const notifications = await raw(handle.port, { path: '/api/notifications?limit=5&run=abc&unread=1&before=7' })
    expect(notifications.status).toBe(200)
    expect(JSON.parse(notifications.body)).toEqual({ events: [], read_seq: 0, latest_seq: 0, total: 0, unread: 0 })
    // A valid run id reaches the flow lookup (404 for an unknown flow), not the query parser.
    const plan = await raw(handle.port, { path: '/api/plan?run=abc' })
    expect(plan.status).toBe(404)
  })
})
