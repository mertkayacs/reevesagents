import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { URL } from 'node:url'
import { Window, type HTMLButtonElement, type HTMLDialogElement, type HTMLSelectElement } from 'happy-dom'
import { expect, it, vi } from 'vitest'

const root = join(process.cwd(), 'src/surfaces/webui/client')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

it('fills an already open model picker without changing its selection on a state refresh', async () => {
  const window = new Window({ url: 'http://localhost' })
  try {
    const { document } = window
    document.body.innerHTML = read('index.html').split('<body>')[1]!.split('</body>')[0]!
      .replace(/<script[^>]*><\/script>/g, '')
    window.localStorage.setItem('reeves.welcomed', '1')
    const providers = [
      { id: 'agy', name: 'Antigravity', available: true, discoverModels: true, models: [''] },
      { id: 'codex', name: 'Codex', available: true, discoverModels: true, models: [''] },
    ]
    let eventSource: { onopen?: () => void } | undefined
    class Events {
      onopen?: () => void
      constructor() { eventSource = this }
    }
    const finish = new Map<string, (_models: Array<{ id: string; label: string }>) => void>()
    const response = (data: unknown) => ({ ok: true, text: async () => JSON.stringify(data) })
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/state') return response({ providers })
      if (url.startsWith('/api/provider-models?')) {
        const id = new URL(url, 'http://localhost').searchParams.get('provider')!
        return await new Promise<ReturnType<typeof response>>(resolve => {
          finish.set(id, models => resolve(response(models)))
        })
      }
      return response(null)
    })
    for (const file of ['tick-line.js', 'insights-core.js', 'plan-controller.js', 'plan-error.js', 'app.js']) {
      new Function('window', 'document', 'fetch', 'EventSource', 'globalThis', read(file))(
        window, document, fetch, Events, { setInterval: vi.fn() },
      )
    }
    const model = document.querySelector<HTMLSelectElement>('#f-model')!
    const dialog = document.querySelector<HTMLDialogElement>('#new-dialog')!
    const choose = (id: string) => document.querySelector<HTMLButtonElement>(`[data-provider="${id}"]`)!.click()
    const ids = () => [...model.options].map(opt => opt.value)
    await vi.waitFor(() => expect(document.querySelector('[data-provider="agy"]')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('#new-run-btn')!.click()
    expect(ids()).toEqual([''])
    choose('codex')
    expect(ids()).toEqual([''])
    finish.get('agy')!([{ id: 'shared', label: 'Antigravity Model' }])
    finish.get('codex')!([{ id: 'shared', label: 'Codex Model' }])
    await vi.waitFor(() => expect(model.options[1]?.textContent).toBe('Codex Model'))
    model.value = 'shared'
    const selected = model.options[1]
    const previousTile = document.querySelector('[data-provider="codex"]')
    eventSource?.onopen?.()
    await vi.waitFor(() => expect(document.querySelector('[data-provider="codex"]')).not.toBe(previousTile))
    expect(model.value).toBe('shared')
    expect(model.options[1]).toBe(selected)
    expect(fetch.mock.calls.filter(([url]) => url.startsWith('/api/provider-models?'))).toHaveLength(2)

    choose('agy')
    expect(model.options[1]?.textContent).toBe('Antigravity Model')
    expect(model.value).toBe('')
    dialog.close()
    document.querySelector<HTMLButtonElement>('#new-run-btn')!.click()
    expect(ids()).toEqual([''])
    expect(fetch.mock.calls.filter(([url]) => url.startsWith('/api/provider-models?'))).toHaveLength(3)
    finish.get('agy')!([])
  } finally {
    await window.happyDOM.close()
  }
})
