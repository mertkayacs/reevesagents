import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'ink-testing-library'
import { ModelOptionList } from '../../src/surfaces/tui/components/ModelOptionList.js'
import { useModelOptions } from '../../src/surfaces/tui/components/useModelOptions.js'
import { modelDiscovery, type DiscoveredModel } from '../../src/core/model-discovery.js'

function Picker() {
  const options = useModelOptions('codex')
  return <ModelOptionList provider="codex" {...options} current="" selectedIdx={0} />
}

afterEach(() => vi.restoreAllMocks())

describe('dynamic model picker', () => {
  it('updates while open, with the provider default first', async () => {
    let finish!: (_models: readonly DiscoveredModel[]) => void
    vi.spyOn(modelDiscovery, 'discover').mockReturnValue(new Promise(resolve => { finish = resolve }))
    const { lastFrame, unmount } = render(<Picker />)
    try {
      expect(lastFrame()).toContain('provider default')
      expect(lastFrame()).not.toContain('Test Codex')
      finish([{ id: 'my-codex-model', label: 'Test Codex' }])
      await vi.waitFor(() => expect(lastFrame()).toContain('Test Codex'))
      const frame = lastFrame() ?? ''
      expect(frame.indexOf('provider default')).toBeLessThan(frame.indexOf('Test Codex'))
    } finally {
      unmount()
    }
  })
})
