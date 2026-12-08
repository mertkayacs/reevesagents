import { describe, expect, it } from 'vitest'
import { buildCommand, helpCommand, normalizeProvider, providerSupportsAuthMode, providerSupportsEffort } from '../src/core/providers.js'
import { MODEL_CATALOG, modelSourceForProvider, modelValuesForProvider } from '../src/core/model-catalog.js'
import { providerHasBusyDetector } from '../src/core/activity.js'

function omhProvider() {
  const provider = normalizeProvider('omh')
  if (!provider) throw new Error('OMH is missing from the provider registry')
  return provider
}

describe('Oh My Hermes terminal provider', () => {
  it('keeps OMH distinct from the native Hermes frontend', () => {
    expect(normalizeProvider('oh-my-hermes')).toBe('omh')
    expect(normalizeProvider('Oh My Hermes')).toBe('omh')
    expect(normalizeProvider('hermes')).toBe('hermes')
  })

  it('uses the interactive launcher without unsupported model or permission flags', () => {
    for (const permissions of ['ask', 'skip'] as const) {
      expect(buildCommand({
        provider: omhProvider(), permissions, model: 'configured-inside-omh',
        auth_mode: 'api-key', effort: 'high',
      })).toEqual(['omh'])
    }
    expect(helpCommand(omhProvider())).toEqual(['omh', '--help'])
  })

  it('preserves explicit profile and native resume arguments as separate tokens', () => {
    expect(buildCommand({
      provider: omhProvider(), permissions: 'ask', model: '',
      extra_args: ['-p', 'work', '--resume', 'native-session'],
    })).toEqual(['omh', '-p', 'work', '--resume', 'native-session'])
  })

  it('does not claim an unverified busy detector or externally selected model', () => {
    const provider = omhProvider()
    expect(providerHasBusyDetector(provider)).toBe(false)
    expect(providerSupportsAuthMode(provider)).toBe(false)
    expect(providerSupportsEffort(provider)).toBe(false)
    expect(MODEL_CATALOG[provider].models).toEqual([])
    expect(modelValuesForProvider(provider)).toEqual([''])
    expect(modelSourceForProvider(provider)).toMatch(/no model flag$/)
  })
})
