import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { Command } from 'commander'
import type { AgentLaunchConfig, SpawnWorkerRequest, StartRunRequest } from '../src/core/runtime.js'

const fixture = vi.hoisted(() => ({ run: { id: 'run_guidance_fixture', name: 'guidance' } }))
vi.mock('../src/core/providers.js', async original => {
  const actual = await original<typeof import('../src/core/providers.js')>()
  return { ...actual, detectAvailable: () => Object.fromEntries(actual.PROVIDERS.map(provider => [provider, true])) }
})
vi.mock('../src/core/runtime.js', async original => {
  const actual = await original<typeof import('../src/core/runtime.js')>()
  return {
    ...actual,
    startRun: vi.fn((request: StartRunRequest) => ({
      run: fixture.run,
      agents: [request.root, ...(request.workers ?? [])].map((config: AgentLaunchConfig, index) => ({
        id: `agent_guidance_${index}`, provider: config.provider,
        nickname: config.nickname ?? config.provider, role: index === 0 ? 'root' : 'worker',
      })),
    })),
    spawnWorker: vi.fn((config: SpawnWorkerRequest) => ({
      id: 'agent_guidance_added', provider: config.provider, nickname: config.nickname ?? config.provider, role: 'worker',
    })),
  }
})
vi.mock('../src/surfaces/cli/helpers.js', async original => {
  const actual = await original<typeof import('../src/surfaces/cli/helpers.js')>()
  return { ...actual, resolveRun: () => fixture.run }
})
import { registerAdd, registerSpawn } from '../src/surfaces/cli/run.js'
import { buildCommand } from '../src/core/providers.js'

let lines: string[]
beforeEach(() => { lines = []; vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) }) })
afterEach(() => { vi.restoreAllMocks() })
async function run(args: string[]): Promise<string> {
  const program = new Command(); program.exitOverride()
  registerSpawn(program); registerAdd(program)
  await program.parseAsync(args, { from: 'user' })
  return lines.join('\n')
}

describe('OMH launch guidance', () => {
  it.each(['spawn', 'add'])('describes the OMH exceptions in %s option help', name => {
    const program = new Command()
    registerSpawn(program); registerAdd(program)
    const command = program.commands.find(candidate => candidate.name() === name)!
    expect(command.options.find(option => option.long === '--prompt')?.description).toMatch(/OMH.*manual|manual.*OMH/i)
    expect(command.options.find(option => option.long === '--skip')?.description).toMatch(/OMH.*profile/i)
  })

  it.each([
    ['spawn', 'omh', '--prompt', 'task'],
    ['spawn', 'omh', '--run', fixture.run.id, '--prompt', 'task'],
    ['add', 'omh', '--run', fixture.run.id, '--prompt', 'task'],
    ['spawn', 'omh', '--skip', '--prompt', 'task'],
  ])('describes manual delivery and profile-owned permissions for %j', async (...args) => {
    const output = await run(args)
    expect(output).not.toContain('re-run with --skip to launch past them')
    expect(output).toMatch(/OMH.*manual/i)
    expect(output).toMatch(/OMH.*profile/i)
    expect(output).toContain('--skip does not bypass OMH')
    expect(buildCommand({ provider: 'omh', model: '', permissions: 'skip' })).toEqual(['omh'])
  })

  it('limits the skip recommendation to non-OMH agents in a mixed run', async () => {
    const output = await run(['spawn', 'cc', 'omh', '--prompt', 'task'])
    expect(output).toContain('non-OMH agents may pause')
    expect(output).toContain('--skip does not bypass OMH')
  })

  it('keeps the existing recommendation for other providers', async () => {
    const output = await run(['spawn', 'cc', '--prompt', 'task'])
    expect(output).toContain('agents may pause on their own permission prompts; re-run with --skip to launch past them')
    expect(output).not.toContain('OMH:')
  })

  it('keeps JSON output free of human guidance', async () => {
    const output = await run(['spawn', 'omh', '--prompt', 'task', '--json'])
    expect(JSON.parse(output)).toMatchObject({ run: { id: fixture.run.id }, agents: [{ provider: 'omh' }] })
  })
})
