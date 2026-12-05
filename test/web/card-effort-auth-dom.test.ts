import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { expect, it, vi } from 'vitest'

const root = join(process.cwd(), 'src/surfaces/webui/client')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

it('renders effort and api-key marker only when non-default on agent cards', async () => {
  const window = new Window({ url: 'http://localhost' })
  try {
    const { document } = window
    document.body.innerHTML = read('index.html').split('<body>')[1]!.split('</body>')[0]!
      .replace(/<script[^>]*><\/script>/g, '')
    window.localStorage.setItem('reeves.welcomed', '1')

    class Events {}
    const response = (data: unknown) => ({ ok: true, text: async () => JSON.stringify(data) })
    const state = {
      providers: [],
      runs: [
        {
          id: 'r1',
          name: 'run-r1',
          status: 'running',
          working_dir: '/tmp',
          canStop: true,
          canDelete: false,
          flow: null,
          incidents: [],
          work: null,
          terminals: [
            {
              id: 'a-default',
              nickname: 'default-agent',
              provider: 'cc',
              provider_label: 'Claude Code',
              model: 'sonnet',
              role: 'root',
              auth_mode: 'default',
              effort: 'default',
              status: 'working',
              attention: null,
              headless: false,
              hasWindow: true,
              canAttach: true,
              canKill: true,
              canDelete: false,
              disabledReason: null,
              monogram: 'D',
              color: '#888',
              task: '',
            },
            {
              id: 'a-tuned',
              nickname: 'tuned-agent',
              provider: 'cc',
              provider_label: 'Claude Code',
              model: 'opus',
              role: 'worker',
              auth_mode: 'api-key',
              effort: 'high',
              status: 'working',
              attention: null,
              headless: false,
              hasWindow: true,
              canAttach: true,
              canKill: true,
              canDelete: false,
              disabledReason: null,
              monogram: 'T',
              color: '#888',
              task: '',
            },
          ],
        },
      ],
    }

    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/state') return response(state)
      return response(null)
    })

    for (const file of ['tick-line.js', 'insights-core.js', 'plan-controller.js', 'plan-error.js', 'app.js']) {
      new Function('window', 'document', 'fetch', 'EventSource', 'globalThis', read(file))(
        window, document, fetch, Events, { setInterval: vi.fn() },
      )
    }

    await vi.waitFor(() => expect(document.querySelectorAll('.card-meta')).toHaveLength(2))
    const metas = [...document.querySelectorAll('.card-meta')].map(el => el.textContent)
    expect(metas[0]).toBe('Claude Code · root · sonnet')
    expect(metas[1]).toBe('Claude Code · worker · opus · High · api-key')
  } finally {
    window.close()
  }
})
