import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window, type HTMLButtonElement, type HTMLSelectElement } from 'happy-dom'
import { expect, it, vi } from 'vitest'

const root = join(process.cwd(), 'src/surfaces/webui/client')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

it('sends the selected tool set with attach and attach-all requests', async () => {
  const window = new Window({ url: 'http://localhost' })
  try {
    const { document } = window
    document.body.innerHTML = read('index.html').split('<body>')[1]!.split('</body>')[0]!
      .replace(/<script[^>]*><\/script>/g, '')
    window.localStorage.setItem('reeves.welcomed', '1')

    class Events {}
    const response = (data: unknown) => ({ ok: true, text: async () => JSON.stringify(data) })
    const hosts = [
      { key: 'cc', label: 'Claude Code', bin: 'claude', installed: true, attached: false, manual: false },
    ]
    const posts: Array<{ url: string; body: unknown }> = []
    const fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/state') return response({ providers: [], runs: [] })
      if (url === '/api/mcp-hosts') return response({ hosts })
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body || '{}') })
        return response({ result: { ok: true }, results: [{ key: 'cc', ok: true }], hosts })
      }
      return response(null)
    })

    for (const file of ['tick-line.js', 'insights-core.js', 'plan-controller.js', 'plan-error.js', 'app.js']) {
      new Function('window', 'document', 'fetch', 'EventSource', 'globalThis', read(file))(
        window, document, fetch, Events, { setInterval: vi.fn() },
      )
    }

    await vi.waitFor(() => expect(document.querySelector('#agent-control-btn')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('#agent-control-btn')!.click()
    await vi.waitFor(() => expect(document.querySelector('.mcp-host-action')).not.toBeNull())

    const select = document.querySelector<HTMLSelectElement>('#mcp-tools')!
    expect(select.value).toBe('full')

    select.value = 'core'
    document.querySelector<HTMLButtonElement>('.mcp-host-action')!.click()
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ url: '/api/mcp-hosts/attach', body: { key: 'cc', tools: 'core' } })
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#mcp-attach-all')!.disabled).toBe(false))

    select.value = 'full'
    document.querySelector<HTMLButtonElement>('#mcp-attach-all')!.click()
    await vi.waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toEqual({ url: '/api/mcp-hosts/attach-all', body: { tools: 'full' } })
  } finally {
    window.close()
  }
})
