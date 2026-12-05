// The Logs dialog's paging, driven through the real `app.js` and `index.html` in happy-dom, against a fake journal that
// answers `/api/notifications` the way the server does: filters first, then `before`, newest first, `total` counting
// every matching event.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { URL } from 'node:url'
import { Window, type HTMLButtonElement, type HTMLInputElement } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const root = join(process.cwd(), 'src/surfaces/webui/client')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

interface Journal { latest: number, readSeq: number }

let window: Window
let journal: Journal
let stream: { onmessage?: (_event: { data: string }) => void }
let fetch: ReturnType<typeof vi.fn>
// When set, a `before=` request waits for the test to release it: the reply then lands after whatever happened meanwhile.
let holdOlder: Promise<void> | null

const response = (data: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) })
const summary = () => ({ latest_seq: journal.latest, read_seq: journal.readSeq, unread: journal.latest - journal.readSeq, unread_by: [] })

function answer(url: string) {
  const params = new URL(url, 'http://localhost').searchParams
  const limit = Number(params.get('limit'))
  const before = params.get('before')
  const matching = []
  for (let seq = 1; seq <= journal.latest; seq += 1) {
    if (params.get('unread') === '1' && seq <= journal.readSeq) continue
    matching.push({ seq, kind: 'external', severity: 'info', title: `e${seq}`, received_at: '2026-12-05T10:00:00Z' })
  }
  const page = before === null ? matching : matching.filter(event => event.seq < Number(before))
  return { events: page.slice(-limit).reverse(), total: matching.length, read_seq: journal.readSeq, latest_seq: journal.latest }
}

const $ = <T = any>(selector: string) => window.document.querySelector(selector) as T
const seqs = () => [...window.document.querySelectorAll('#logs-list .logs-row .logs-title')].map(node => Number(node.textContent!.slice(1)))
const notificationCalls = () => fetch.mock.calls.map(([url]) => url as string).filter(url => url.startsWith('/api/notifications?'))
const older = () => $<HTMLButtonElement>('#logs-older')
const count = () => $('#logs-count')

async function openDialog(): Promise<void> {
  $<HTMLButtonElement>('#logs-btn').click()
  await vi.waitFor(() => expect(seqs().length).toBeGreaterThan(0))
}

beforeEach(async () => {
  window = new Window({ url: 'http://localhost' })
  const { document } = window
  document.body.innerHTML = read('index.html').split('<body>')[1]!.split('</body>')[0]!
    .replace(/<script[^>]*><\/script>/g, '')
  window.localStorage.setItem('reeves.welcomed', '1')
  journal = { latest: 450, readSeq: 0 }
  stream = {}
  holdOlder = null
  class Events {
    constructor() { stream = this }
  }
  fetch = vi.fn(async (url: string) => {
    if (url === '/api/state') return response({ runs: [], history: [], notifications: summary() })
    if (url.startsWith('/api/notifications?')) {
      const data = answer(url)
      if (holdOlder && url.includes('before=')) await holdOlder
      return response(data)
    }
    return response(null)
  })
  for (const file of ['tick-line.js', 'insights-core.js', 'plan-controller.js', 'plan-error.js', 'app.js']) {
    new Function('window', 'document', 'fetch', 'EventSource', 'globalThis', read(file))(
      window, document, fetch, Events, { setInterval: vi.fn() },
    )
  }
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/state', expect.anything()))
})

afterEach(async () => {
  await window.happyDOM.close()
})

describe('Logs paging', () => {
  it('opens on the newest 200 and says how many there are', async () => {
    await openDialog()
    expect(notificationCalls()).toEqual(['/api/notifications?limit=200'])
    expect(seqs()).toHaveLength(200)
    expect(seqs()[0]).toBe(450)
    expect(seqs()[199]).toBe(251)
    expect(count().hidden).toBe(false)
    expect(count().textContent).toBe('200 of 450')
    expect(older().hidden).toBe(false)
    expect(older().tagName).toBe('BUTTON')
    expect(older().textContent).toBe('Load older')
  })

  it('appends older pages before the oldest loaded row and hides the button at the end', async () => {
    await openDialog()
    older().click()
    await vi.waitFor(() => expect(seqs()).toHaveLength(400))
    expect(notificationCalls()[1]).toBe('/api/notifications?limit=200&before=251')
    expect(seqs()[0]).toBe(450)
    expect(seqs()[399]).toBe(51)
    expect(new Set(seqs()).size).toBe(400)
    expect(count().textContent).toBe('400 of 450')

    older().click()
    await vi.waitFor(() => expect(seqs()).toHaveLength(450))
    expect(notificationCalls()[2]).toBe('/api/notifications?limit=200&before=51')
    expect(seqs()[449]).toBe(1)
    expect(older().hidden).toBe(true)
    expect(count().hidden).toBe(true)
  })

  it('shows neither the count nor the button when everything fits on one page', async () => {
    journal.latest = 3
    await openDialog()
    expect(seqs()).toEqual([3, 2, 1])
    expect(older().hidden).toBe(true)
    expect(count().hidden).toBe(true)
  })

  it('goes back to the newest page when a filter changes', async () => {
    await openDialog()
    older().click()
    await vi.waitFor(() => expect(seqs()).toHaveLength(400))

    journal.readSeq = 100
    const unread = $<HTMLInputElement>('#logs-unread')
    unread.checked = true
    unread.dispatchEvent(new window.Event('change'))
    await vi.waitFor(() => expect(seqs()).toHaveLength(200))
    expect(notificationCalls().at(-1)).toBe('/api/notifications?limit=200&unread=1')
    expect(seqs()[0]).toBe(450)
    expect(seqs()[199]).toBe(251)
    expect(count().textContent).toBe('200 of 350')
  })

  it('drops an older page that arrives after the filter changed', async () => {
    await openDialog()
    let release!: () => void
    holdOlder = new Promise(resolve => { release = resolve })
    older().click()
    await vi.waitFor(() => expect(notificationCalls()).toHaveLength(2))

    journal.readSeq = 440
    const unread = $<HTMLInputElement>('#logs-unread')
    unread.checked = true
    unread.dispatchEvent(new window.Event('change'))
    await vi.waitFor(() => expect(seqs()).toHaveLength(10))
    release()
    await vi.waitFor(() => expect(older().disabled).toBe(false))
    expect(seqs()).toEqual([450, 449, 448, 447, 446, 445, 444, 443, 442, 441])
  })

  it('merges a live update above the older pages instead of dropping them', async () => {
    await openDialog()
    older().click()
    await vi.waitFor(() => expect(seqs()).toHaveLength(400))

    journal.latest = 453
    stream.onmessage!({ data: JSON.stringify({ runs: [], history: [], notifications: summary() }) })
    await vi.waitFor(() => expect(seqs()[0]).toBe(453))
    expect(notificationCalls().at(-1)).toBe('/api/notifications?limit=400')
    expect(seqs()).toHaveLength(403)
    expect(seqs()[402]).toBe(51)
    expect(new Set(seqs()).size).toBe(403)
    expect(count().textContent).toBe('403 of 453')
    expect(older().hidden).toBe(false)
  })
})
