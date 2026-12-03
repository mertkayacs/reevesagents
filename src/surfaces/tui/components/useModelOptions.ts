import { useEffect, useState } from 'react'
import { modelDiscovery, type DiscoveredModel } from '../../../core/model-discovery.js'
import { PROVIDER_REGISTRY } from '../../../core/provider-registry.js'
import { modelValuesForProvider } from '../../../core/model-catalog.js'
import type { Provider } from '../../../core/types.js'

export function useModelOptions(provider?: Provider) {
  const [discovered, setDiscovered] = useState<{ provider: Provider; models: readonly DiscoveredModel[] }>()
  useEffect(() => {
    if (!provider || !PROVIDER_REGISTRY[provider].modelDiscovery) return
    let cancelled = false
    void modelDiscovery.discover(provider).then(models => {
      if (!cancelled) setDiscovered({ provider, models })
    })
    return () => { cancelled = true }
  }, [provider])

  const models = provider
    ? discovered?.provider === provider ? discovered.models : modelDiscovery.get(provider)
    : []
  return {
    values: [...(provider ? modelValuesForProvider(provider) : ['']), ...models.map(model => model.id)],
    labels: new Map(models.map(model => [model.id, model.label])),
  }
}
