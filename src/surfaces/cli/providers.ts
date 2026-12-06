// Provider catalog command: providers.

import type { Command } from 'commander'
import { PROVIDERS, detectAvailable } from '../../core/providers.js'
import { MODEL_CATALOG } from '../../core/model-catalog.js'
import { PROVIDER_REGISTRY } from '../../core/provider-registry.js'
import { modelDiscovery } from '../../core/model-discovery.js'
import { providerDisplayName, providerColor } from '../../utils/display.js'

export function registerProviders(program: Command): void {
  program
    .command('providers')
    .description('list providers with availability and known models')
    .option('--json', 'output JSON array')
    .option('--models', "also print each provider's known models")
    .action(async (opts) => {
      const available = detectAvailable()
      if (opts.json || opts.models) {
        await Promise.all(PROVIDERS.filter(id => available[id]).map(id => modelDiscovery.discover(id)))
      }
      const providers = PROVIDERS.map(id => ({
        id,
        name: providerDisplayName(id),
        available: available[id],
        color: providerColor(id),
        aliases: [...PROVIDER_REGISTRY[id].aliases],
        models: [...MODEL_CATALOG[id].models, ...modelDiscovery.get(id).map(model => model.id)],
      }))
      if (opts.json) {
        console.log(JSON.stringify(providers, null, 2))
        return
      }
      for (const provider of providers) {
        const extra = provider.aliases.filter(a => a !== provider.id)
        const aliasText = extra.length ? `  (aliases: ${extra.join(', ')})` : ''
        console.log(`${(provider.available ? 'ok' : '--').padEnd(3)} ${provider.id.padEnd(10)} ${provider.name}${aliasText}`)
        if (opts.models) {
          for (const model of provider.models) console.log(`      ${model}`)
        }
      }
    })
}
