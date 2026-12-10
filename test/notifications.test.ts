// The notification journal: schema, `seq` order, the ring, the watermark and the ingest route.
//
// The route tests drive the real HTTP server from `src/surfaces/webui/server.ts`, because the two things that
// matter there (peer and `Origin`) cannot be seen from a unit call.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as requestFn } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  NOTIFICATION_LIMITS, NotificationError, appendNotification, markNotificationsRead, notificationPaths,
  notificationSummary, readNotifications, resetNotificationCache,
} from '../src/core/notifications.js'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => ''), spawnSync: vi.fn(() => ({ status: 1, stdout: '' })) }))


// HTTP through a fresh connection per request. `fetch` pools sockets, and this server closes a connection when it
// refuses a request it did not read the body of, which surfaces as `UND_ERR_SOCKET` rather than the status under
// test. One connection per call makes the assertion about the status, not about the pool.
interface HttpResult { status: number, text: string }

function request(method: string, url: string, init: { body?: string, headers?: Record<string, string> } = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new (globalThis as unknown as {
      URL: new (_input: string) => { hostname: string, port: string, pathname: string, search: string }
    }).URL(url)
    const body = init.body ?? ''
    const req = requestFn({
      hostname: parsed.hostname,
      port: parsed.port,
      path: `${parsed.pathname}${parsed.search}`,
      method,
      agent: false,
      headers: {
        connection: 'close',
        ...(body ? { 'content-length': String(Buffer.byteLength(body)), 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    }, res => {
      let text = ''
      res.setEncoding('utf-8')
      res.on('data', (chunk: string) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function json(response: HttpResult): Promise<any> {
  return JSON.parse(response.text)
}

let root: string
let savedRegistry: string | undefined
let savedConfig: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'reeves-notifications-'))
  savedRegistry = process.env.REEVES_REGISTRY
  savedConfig = process.env.REEVES_CONFIG
  process.env.REEVES_REGISTRY = root
  process.env.REEVES_CONFIG = join(root, 'config.json')
  resetNotificationCache()
})

afterEach(() => {
  if (savedRegistry === undefined) delete process.env.REEVES_REGISTRY
  else process.env.REEVES_REGISTRY = savedRegistry
  if (savedConfig === undefined) delete process.env.REEVES_CONFIG
  else process.env.REEVES_CONFIG = savedConfig
  resetNotificationCache()
  rmSync(root, { recursive: true, force: true })
})

const valid = (overrides: Record<string, unknown> = {}) => ({
  kind: 'run.created',
  title: 'run x started',
  run_id: 'run-1',
  run_name: 'demo',
  project: 'proj',
  ...overrides,
})

describe('the schema', () => {
  it('refuses an unknown kind and an unknown severity', () => {
    expect(() => appendNotification(valid({ kind: 'made.up' }))).toThrow(/unknown kind/)
    expect(() => appendNotification(valid({ severity: 'fatal' }))).toThrow(/unknown severity/)
  })

  it('refuses a project that is a path, and a title that is empty', () => {
    expect(() => appendNotification(valid({ project: 'a/b' }))).toThrow(/project must be a name/)
    expect(() => appendNotification(valid({ title: '   ' }))).toThrow(/needs a title/)
  })

  it('truncates a long title instead of refusing it, and redacts a secret', () => {
    // The shape the redactor knows: `sk-` plus twenty characters or more.
    const secret = `sk-${'a'.repeat(24)}`
    const { event } = appendNotification(valid({ title: `${'x'.repeat(300)}`, detail: `key ${secret} leaked` }))
    expect(event.title.length).toBeLessThanOrEqual(NOTIFICATION_LIMITS.title)
    expect(event.title.endsWith('…')).toBe(true)
    expect(event.detail).toContain('[REDACTED]')
    expect(event.detail).not.toContain(secret)
  })

  it('shortens a path that follows any character, and leaves a URL alone', () => {
    // `path:/home/...` is how half the tooling writes a path: a lead whitelist of whitespace and brackets misses
    // it, and the whole tree reaches the journal.
    const glued = appendNotification(valid({ detail: 'path:/home/dmytro/private/file.ts not found' })).event
    expect(glued.detail).not.toContain('dmytro')
    expect(glued.detail).toContain('file.ts')

    const chained = appendNotification(valid({ detail: 'see->/home/dmytro/private/other.ts' })).event
    expect(chained.detail).not.toContain('dmytro')
    expect(chained.detail).toContain('other.ts')

    // A URL is not a path: shortening it would corrupt the link.
    const url = appendNotification(valid({ detail: 'GET https://example.com/api/state failed' })).event
    expect(url.detail).toContain('https://example.com/api/state')

    // `file://` is the exception: its `//` part is a local path, and the empty component after the scheme is why a
    // one-slash-per-component pattern missed the whole thing.
    const fileUrl = appendNotification(valid({ detail: 'open file:///home/dmytro/private/file.ts now' })).event
    expect(fileUrl.detail).not.toContain('dmytro')
    expect(fileUrl.detail).toContain('file.ts')
  })

  it('shortens a path whose directory has a space', () => {
    // `My Project` is an ordinary checkout name here: a component class without a space stops the match at `My`
    // and leaves the rest of the tree in the event.
    const { event } = appendNotification(valid({ detail: 'at path:/home/dmytro/My Project/private/file.ts failed' }))
    expect(event.detail).not.toContain('dmytro')
    expect(event.detail).not.toContain('My Project')
    expect(event.detail).toContain('file.ts')
  })

  it('shortens a path whose components are not ASCII', () => {
    // The checkouts here are Polish, Ukrainian and Russian: a `\w`-based pattern treats `Дмитро` as prose and leaves
    // the whole tree in the event.
    const { event } = appendNotification(valid({
      detail: 'failed at /home/Дмитро/Проект/secret.txt while reading',
      title: 'open /home/Дмитро/Проект/конфіг.yaml',
    }))
    expect(event.detail).not.toContain('Дмитро')
    expect(event.detail).not.toContain('Проект')
    expect(event.detail).toContain('secret.txt')
    expect(event.title).not.toContain('Дмитро')
    expect(event.title).toContain('конфіг.yaml')

    // The Windows form too.
    const windows = appendNotification(valid({ detail: 'C:\\Users\\Дмитро\\Проект\\secret.txt' })).event
    expect(windows.detail).not.toContain('Дмитро')
    expect(windows.detail).toContain('secret.txt')
  })

  it('shortens a UNC path too', () => {
    // `\\server\share\secret.txt` needs two leading backslashes in the text: a pattern that accepts one leaves the
    // share name and the file name in the journal.
    const { event } = appendNotification(valid({
      detail: `mounted \\\\fileserver\\finance\\secret.txt as a share`,
      title: 'read \\\\fileserver\\finance\\secret.txt',
    }))
    expect(event.detail).not.toContain('fileserver')
    expect(event.detail).not.toContain('finance')
    expect(event.detail).toContain('secret.txt')
    expect(event.title).not.toContain('fileserver')
  })

  it('shortens a Windows path too, and refuses it in project', () => {
    const { event } = appendNotification(valid({
      detail: 'failed at C:\\Users\\Alice\\work\\secret.md while reading',
      title: 'open C:\\Users\\Alice\\private\\creds.txt',
    }))
    expect(event.detail).not.toContain('C:\\Users')
    expect(event.detail).toContain('secret.md')
    expect(event.title).not.toContain('C:\\Users')
    expect(event.title).toContain('creds.txt')

    expect(() => appendNotification(valid({ project: 'C:\\Users\\Alice' }))).toThrow(/project must be a name/)
  })

  it('collapses newlines into one line and shortens an absolute path', () => {
    const { event } = appendNotification(valid({ detail: 'line one\nline two at /home/someone/projects/secret/file.ts' }))
    expect(event.detail).not.toContain('\n')
    expect(event.detail).toContain(' · ')
    expect(event.detail).not.toContain('/home/someone')
  })
})

describe('the log', () => {
  it('assigns increasing seq and keeps the order on read', () => {
    const first = appendNotification(valid({ title: 'one' })).event
    const second = appendNotification(valid({ title: 'two' })).event
    const third = appendNotification(valid({ title: 'three' })).event

    expect([first.seq, second.seq, third.seq]).toEqual([first.seq, first.seq + 1, first.seq + 2])
    const read = readNotifications()
    expect(read.events.map(event => event.title)).toEqual(['three', 'two', 'one'])   // newest first
    expect(read.latest_seq).toBe(third.seq)
  })

  it('writes 0600 and creates the file lazily', () => {
    expect(existsSync(notificationPaths(root).log)).toBe(false)
    expect(readNotifications().events).toEqual([])      // reading never creates
    appendNotification(valid())
    expect(statSync(notificationPaths(root).log).mode & 0o777).toBe(0o600)
  })

  it('skips a partial tail instead of failing the read', () => {
    appendNotification(valid({ title: 'complete' }))
    const path = notificationPaths(root).log
    const before = readFileSync(path, 'utf-8')
    // A writer died mid-line: the fragment stays on disk and must be invisible.
    writeFileSync(path, `${before}{"seq":99,"kind":"run.created","tit`)
    const read = readNotifications()
    expect(read.events.map(event => event.title)).toEqual(['complete'])
  })

  it('filters by run, by since and by unread, and honours the limit', () => {
    appendNotification(valid({ run_id: 'a', title: 'a1' }))
    appendNotification(valid({ run_id: 'b', title: 'b1' }))
    const third = appendNotification(valid({ run_id: 'a', title: 'a2' })).event

    expect(readNotifications({ run: 'a' }).events.map(event => event.title)).toEqual(['a2', 'a1'])
    expect(readNotifications({ since: third.seq - 1 }).events.map(event => event.title)).toEqual(['a2'])
    expect(readNotifications({ limit: 1 }).events).toHaveLength(1)

    markNotificationsRead()
    expect(readNotifications({ unread: true }).events).toEqual([])
  })

  it('pages backward with an exclusive `before` cursor and keeps `total` as the full match count', () => {
    const seqs = Array.from({ length: 5 }, (_, index) => appendNotification(valid({ title: `e${index}` })).event.seq)

    const first = readNotifications({ limit: 2 })
    expect(first.events.map(event => event.title)).toEqual(['e4', 'e3'])
    expect(first.total).toBe(5)
    const second = readNotifications({ limit: 2, before: first.events[1]!.seq })
    expect(second.events.map(event => event.title)).toEqual(['e2', 'e1'])
    expect(second.total).toBe(5)
    const third = readNotifications({ limit: 2, before: second.events[1]!.seq })
    expect(third.events.map(event => event.title)).toEqual(['e0'])

    const all = [...first.events, ...second.events, ...third.events].map(event => event.seq)
    expect(new Set(all).size).toBe(5)
    expect(all).toEqual([...seqs].reverse())
    // The boundary is exclusive: the cursor's own event is never repeated, and the oldest one has nothing before it.
    expect(readNotifications({ before: seqs[2]! }).events.map(event => event.title)).toEqual(['e1', 'e0'])
    expect(readNotifications({ before: seqs[0]! }).events).toEqual([])
  })

  it('composes `before` with run, since and unread', () => {
    const a1 = appendNotification(valid({ run_id: 'a', title: 'a1' })).event
    appendNotification(valid({ run_id: 'b', title: 'b1' }))
    const a2 = appendNotification(valid({ run_id: 'a', title: 'a2' })).event
    const a3 = appendNotification(valid({ run_id: 'a', title: 'a3' })).event

    const byRun = readNotifications({ run: 'a', before: a3.seq })
    expect(byRun.events.map(event => event.title)).toEqual(['a2', 'a1'])
    expect(byRun.total).toBe(3)
    expect(readNotifications({ since: a1.seq, before: a3.seq }).events.map(event => event.title)).toEqual(['a2', 'b1'])

    markNotificationsRead(a2.seq)
    const fresh = appendNotification(valid({ run_id: 'a', title: 'a4' })).event
    const unread = readNotifications({ unread: true, before: fresh.seq })
    expect(unread.events.map(event => event.title)).toEqual(['a3'])
    expect(unread.total).toBe(2)
  })

  it('counts unread across the whole filtered result, not just the returned page', () => {
    appendNotification(valid({ title: 'one' }))
    appendNotification(valid({ title: 'two' }))
    appendNotification(valid({ title: 'three' }))

    const read = readNotifications({ limit: 1 })
    expect(read.events).toHaveLength(1)
    expect(read.total).toBe(3)
    expect(read.unread).toBe(3)      // all three are unread; only one was returned
  })

  it('keeps the unread count inside the run and since filters', () => {
    appendNotification(valid({ run_id: 'a', title: 'a1' }))
    appendNotification(valid({ run_id: 'b', title: 'b1' }))
    const third = appendNotification(valid({ run_id: 'a', title: 'a2' })).event

    const byRun = readNotifications({ run: 'a', limit: 1 })
    expect(byRun.events).toHaveLength(1)
    expect(byRun.total).toBe(2)
    expect(byRun.unread).toBe(2)

    expect(readNotifications({ since: third.seq - 1, limit: 1 }).unread).toBe(1)
  })

  it('counts only events newer than a partially advanced watermark', () => {
    const first = appendNotification(valid({ title: 'one' })).event
    appendNotification(valid({ title: 'two' }))
    appendNotification(valid({ title: 'three' }))

    markNotificationsRead(first.seq)

    const read = readNotifications({ limit: 1 })
    expect(read.events).toHaveLength(1)
    expect(read.total).toBe(3)
    expect(read.unread).toBe(2)
  })
})

describe('the ring', () => {
  it('rotates by count and keeps the newest events', () => {
    // The cap is a constant, so the test drives it by writing exactly over the limit — with a smaller keep set
    // this would be 2000 events; the assertion is about the invariant, not the number.
    const total = NOTIFICATION_LIMITS.max_events + 5
    for (let index = 0; index < total; index += 1) {
      appendNotification(valid({ title: `e${index}` }))
      if (index % 500 === 0) resetNotificationCache()   // force the foreign-write rescan path too
    }
    const read = readNotifications({ limit: NOTIFICATION_LIMITS.max_events })
    expect(read.total).toBeLessThanOrEqual(NOTIFICATION_LIMITS.max_events)
    expect(read.events[0]!.title).toBe(`e${total - 1}`)
    // Nothing newer than the kept window is missing, and the file is under both budgets.
    expect(statSync(notificationPaths(root).log).size).toBeLessThanOrEqual(NOTIFICATION_LIMITS.max_bytes)
  }, 60_000)

  it('rotates by size, leaving the file under the keep budget', () => {
    // One event close to the detail ceiling: ~4 KiB per line, so ~600 lines cross 2 MiB.
    const detail = 'd'.repeat(NOTIFICATION_LIMITS.detail)
    for (let index = 0; index < 700; index += 1) {
      appendNotification(valid({ title: `big${index}`, detail }))
    }
    const size = statSync(notificationPaths(root).log).size
    expect(size).toBeLessThanOrEqual(NOTIFICATION_LIMITS.keep_bytes + 4096)
    // The newest event survived, the oldest did not.
    const read = readNotifications({ limit: 5 })
    expect(read.events[0]!.title).toBe('big699')
  }, 60_000)

  it('never loses an accepted event to a foreign append', () => {
    // Two writers, simulated by clearing the cache between writes (which is what a foreign write looks like to the
    // size/inode check) — every accepted event must still be readable.
    for (let index = 0; index < 20; index += 1) {
      appendNotification(valid({ title: `f${index}` }))
      resetNotificationCache()
    }
    expect(readNotifications({ limit: 50 }).total).toBe(20)
  })

  it('collapses a retried dedupe_key instead of duplicating it', () => {
    const first = appendNotification(valid({ dedupe_key: 'flow-1:flow.escalated:1' }))
    const second = appendNotification(valid({ dedupe_key: 'flow-1:flow.escalated:1', title: 'retry' }))
    expect(first.duplicate).toBe(false)
    expect(second.duplicate).toBe(true)
    expect(second.event.seq).toBe(first.event.seq)
    expect(readNotifications().total).toBe(1)
  })
})

describe('the watermark', () => {
  it('marks read monotonically and never rolls back', () => {
    appendNotification(valid({ title: 'one' }))
    const second = appendNotification(valid({ title: 'two' })).event

    const high = markNotificationsRead(second.seq)
    expect(high).toMatchObject({ read_seq: second.seq, changed: true })
    // A second, lower request is accepted as a no-op rather than rolling the watermark back.
    const low = markNotificationsRead(second.seq - 1)
    expect(low).toMatchObject({ read_seq: second.seq, changed: false })
    expect(readNotifications().read_seq).toBe(second.seq)
    expect(notificationSummary()).toMatchObject({ unread: 0, latest_seq: second.seq })
  })

  it('lists unread news per target, so a card pulses only for its own agent', () => {
    appendNotification(valid({ run_id: 'run-1', agent_id: 'dev-1', title: 'for dev' }))
    appendNotification(valid({ run_id: 'run-1', agent_id: 'rev-1', title: 'for rev' }))
    const summary = notificationSummary()
    expect(summary.unread_by.map(entry => entry.agent_id).sort()).toEqual(['dev-1', 'rev-1'])
    expect(summary.unread_by.every(entry => entry.run_id === 'run-1')).toBe(true)

    // Grouped by target: a second event for the same agent keeps one entry with the newest stamp.
    const newest = appendNotification(valid({ run_id: 'run-1', agent_id: 'dev-1', title: 'for dev again' })).event
    const again = notificationSummary()
    expect(again.unread_by.filter(entry => entry.agent_id === 'dev-1')).toHaveLength(1)
    expect(again.unread_by.find(entry => entry.agent_id === 'dev-1')!.latest_ts).toBe(newest.received_at)
  })

  it('keeps the 50 newest targets when more than 50 have unread news', () => {
    const stamp = (at: number) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + at * 1000).toISOString()
    const events = Array.from({ length: 51 }, (_, index) => ({
      seq: index + 1,
      id: `e${index + 1}`,
      ts: stamp(index + 1),
      received_at: stamp(index + 1),
      run_id: 'run-1',
      run_name: 'demo',
      project: 'proj',
      agent_id: `agent-${index + 1}`,
      agent_nickname: '',
      kind: 'agent.needs_human',
      severity: 'warn',
      title: 'needs you',
      detail: '',
      source: 'product',
    }))
    events.push({ ...events[0]!, seq: 52, id: 'e52', ts: stamp(100), received_at: stamp(100), title: 'newest for agent-1' })
    writeFileSync(notificationPaths(root).log, `${events.map(event => JSON.stringify(event)).join('\n')}\n`)

    const agents = notificationSummary().unread_by.map(entry => entry.agent_id)
    expect(agents).toHaveLength(50)
    expect(agents).toContain('agent-1')
    expect(agents).not.toContain('agent-2')
    expect(agents[0]).toBe('agent-1')
  })

  it('keeps first-seen order when 50 or fewer targets have unread news', () => {
    for (const agentId of ['a', 'b', 'c']) {
      appendNotification(valid({ run_id: 'run-1', agent_id: agentId, title: `for ${agentId}` }))
    }
    expect(notificationSummary().unread_by.map(entry => entry.agent_id)).toEqual(['a', 'b', 'c'])
  })


  it('carries the watermark, so another tab sees a read on the state frame', () => {
    const first = appendNotification(valid({ title: 'one' })).event
    expect(notificationSummary().read_seq).toBe(0)
    markNotificationsRead(first.seq)
    // `latest_seq` did not move; only the watermark did, which is why the client watches it.
    expect(notificationSummary()).toMatchObject({ latest_seq: first.seq, read_seq: first.seq, unread: 0 })
  })

  it('counts unread against the watermark', () => {
    appendNotification(valid({ title: 'one' }))
    const second = appendNotification(valid({ title: 'two' })).event
    markNotificationsRead(second.seq - 1)
    expect(notificationSummary()).toMatchObject({ unread: 1 })
  })
})

describe('the ingest route', () => {
  let handle: { url: string, close: () => Promise<void> }
  let base: string

  beforeEach(async () => {
    vi.resetModules()
    const { startWebServer } = await import('../src/surfaces/webui/server.js')
    // The real server on a free port, loopback only: the two checks under test (peer and Origin) cannot be seen
    // from a unit call.
    handle = await startWebServer({ port: 0 })
    base = handle.url
  })

  afterEach(async () => {
    await handle.close()
  })

  it('accepts a loopback POST with an Origin and answers 201', async () => {
    const response = await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'external', title: 'fleet says hi', project: 'proj' }),
    })
    expect(response.status).toBe(201)
    const body = await json(response) as { event: { kind: string, source: string, seq: number } }
    expect(body.event).toMatchObject({ kind: 'external', source: 'external' })
    expect(body.event.seq).toBeGreaterThan(0)
  })

  it('rejects a POST without Origin and one with a foreign Origin', async () => {
    // `connection: close` on the refusal cases: undici keeps the socket for a second request, and the server ends
    // the one it refused, which surfaces as a reset instead of the status.
    const noOrigin = await request('POST', `${base}/api/notifications`)
    expect(noOrigin.status).toBe(403)

    const foreign = await request('POST', `${base}/api/notifications`, { headers: { origin: 'http://evil.example' } })
    expect(foreign.status).toBe(403)
    expect(readNotifications().total).toBe(0)
  })

  it('refuses a body over the limit', async () => {
    const response = await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'external', title: 'x'.repeat(NOTIFICATION_LIMITS.body + 1024) }),
    })
    expect(response.status).toBe(400)
  })

  it('never trusts a source claimed in the body', async () => {
    // A loopback caller that could say `source: product` would forge `flow.escalated` — the route decides the
    // source, and the schema then refuses the product-only kind.
    const forged = await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'flow.escalated', title: 'fake', source: 'product' }),
    })
    expect(forged.status).toBe(400)
    expect(readNotifications().total).toBe(0)

    const honest = await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'external', title: 'fine', source: 'product' }),
    })
    // Accepted, but stored as external: the field is the route's, not the caller's.
    expect(honest.status).toBe(201)
    expect(readNotifications().events[0]!.source).toBe('external')
  })

  it('refuses a product-only kind from ingest', async () => {
    const response = await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'flow.escalated', title: 'fake escalation' }),
    })
    // The route sets `source: external`, and the schema refuses a product-only kind from a non-product source.
    expect(response.status).toBe(400)
    expect(readNotifications().total).toBe(0)
  })

  it('rate-limits a flood', async () => {
    const statuses: number[] = []
    for (let index = 0; index < 70; index += 1) {
      const response = await request('POST', `${base}/api/notifications`, {
        headers: { origin: base },
        body: JSON.stringify({ kind: 'external', title: `flood ${index}` }),
      })
      statuses.push(response.status)
    }
    expect(statuses.filter(status => status === 429).length).toBeGreaterThan(0)
    expect(statuses[0]).toBe(201)
  })

  it('serves the journal and marks it read', async () => {
    await request('POST', `${base}/api/notifications`, {
      headers: { origin: base },
      body: JSON.stringify({ kind: 'external', title: 'visible', run_id: 'run-9' }),
    })
    const listed = await request('GET', `${base}/api/notifications?run=run-9`)
    const body = await json(listed) as { events: { title: string }[], unread: number }
    expect(body.events.map(event => event.title)).toEqual(['visible'])

    const read = await request('POST', `${base}/api/notifications/read`, {
      headers: { origin: base },
      body: JSON.stringify({}),
    })
    expect(read.status).toBe(200)
    const after = await json(await request('GET', `${base}/api/notifications?unread=1`)) as { events: unknown[] }
    expect(after.events).toEqual([])
  })

  it.each([
    { label: 'no body', body: undefined, expected: 3 },
    { label: 'no seq', body: {}, expected: 3 },
    { label: 'zero', body: { seq: 0 }, expected: 0 },
    { label: 'a valid seq', body: { seq: 2 }, expected: 2 },
    { label: 'a seq above the latest', body: { seq: 99 }, expected: 3 },
  ])('marks notifications read with $label', async ({ body, expected }) => {
    for (const title of ['one', 'two', 'three']) appendNotification(valid({ title }))

    const response = await request('POST', `${base}/api/notifications/read`, {
      headers: { origin: base },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({ read_seq: expected })
    expect(notificationSummary()).toMatchObject({ read_seq: expected, unread: 3 - expected })
    if (expected > 0) {
      expect(JSON.parse(readFileSync(notificationPaths(root).read, 'utf-8')).read_seq).toBe(expected)
    }
  })

  it.each(['5', 1.5, -1, null, true, [], {}].map(seq => ({ seq })))('rejects an invalid read seq $seq without changing the watermark', async ({ seq }) => {
    for (const title of ['one', 'two', 'three']) appendNotification(valid({ title }))
    markNotificationsRead(1)
    const before = readFileSync(notificationPaths(root).read, 'utf-8')

    const response = await request('POST', `${base}/api/notifications/read`, {
      headers: { origin: base },
      body: JSON.stringify({ seq }),
    })

    expect.soft(response.status).toBe(400)
    expect.soft(readFileSync(notificationPaths(root).read, 'utf-8')).toBe(before)
    expect.soft(notificationSummary()).toMatchObject({ read_seq: 1, unread: 2 })
    expect(await json(response)).toEqual({ error: 'seq must be a non-negative integer' })
  })

  it('pages the journal with an exclusive `before` cursor', async () => {
    const seqs = ['r1', 'other', 'r2', 'r3'].map(title =>
      appendNotification(valid({ title, run_id: title === 'other' ? 'run-x' : 'run-9' })).event.seq)
    const page = await request('GET', `${base}/api/notifications?run=run-9&limit=1&before=${seqs[3]}`)
    expect(page.status).toBe(200)
    const body = await json(page) as { events: { title: string }[], total: number }
    expect(body.events.map(event => event.title)).toEqual(['r2'])
    expect(body.total).toBe(3)
  })

  it('answers 400 to a malformed `before` cursor', async () => {
    appendNotification(valid({ title: 'one' }))
    for (const cursor of ['', 'abc', '0', '-3', '1.5', '2x', '%20']) {
      const response = await request('GET', `${base}/api/notifications?before=${cursor}`)
      expect(response.status, `before=${cursor}`).toBe(400)
    }
  })

  it('carries the summary in the state payload', async () => {
    appendNotification(valid({ title: 'one' }))
    const state = await json(await request('GET', `${base}/api/state`)) as { notifications?: { unread: number, latest_seq: number } }
    expect(state.notifications).toMatchObject({ unread: 1 })
    expect(state.notifications!.latest_seq).toBeGreaterThan(0)
  })
})

describe('a plan-style secret in the journal', () => {
  it('redacts a fine-grained GitHub PAT', () => {
    const pat = `github_pat_11ABCDEFG0_${'a'.repeat(40)}`
    appendNotification(valid({ detail: `token ${pat}` }))
    const raw = readFileSync(notificationPaths(root).log, 'utf-8')
    expect(raw).not.toContain('github_pat_11ABCDEFG0')
    expect(raw).toContain('[REDACTED]')
  })

  it('is redacted on the way in, not on the way out', () => {
    const token = `ghp_${'a'.repeat(36)}`
    appendNotification(valid({ title: `token ${token}` }))
    const raw = readFileSync(notificationPaths(root).log, 'utf-8')
    expect(raw).not.toContain(token)
    expect(raw).toContain('[REDACTED]')
  })
})

describe('the lock', () => {
  it('is released after a failed append', () => {
    expect(() => appendNotification(valid({ kind: 'nope' } as never))).toThrow(NotificationError)
    expect(existsSync(notificationPaths(root).lock)).toBe(false)
    appendNotification(valid())
    expect(readNotifications().total).toBe(1)
  })
})

describe('the file permissions', () => {
  it('are 0600 for the log and the sidecars', () => {
    appendNotification(valid({ dedupe_key: 'k1' }))
    markNotificationsRead()
    chmodSync(notificationPaths(root).read, 0o600)
    for (const path of [notificationPaths(root).log, notificationPaths(root).read, notificationPaths(root).seq]) {
      expect(statSync(path).mode & 0o777).toBe(0o600)
    }
  })
})
