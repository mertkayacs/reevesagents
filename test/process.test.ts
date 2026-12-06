import { afterEach, describe, expect, it, vi } from 'vitest'

const spawnSyncMock = vi.fn(() => ({ status: 0 }))
vi.mock('node:child_process', () => ({ spawnSync: spawnSyncMock }))

const { processAlive, reapPaneProcess } = await import('../src/core/process.js')

const ORIGINAL_PLATFORM = process.platform

function setPlatform(value: typeof ORIGINAL_PLATFORM): void {
  Object.defineProperty(process, 'platform', { value, configurable: true })
}

function errno(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM)
  vi.restoreAllMocks()
  spawnSyncMock.mockReset()
})

describe('processAlive', () => {
  it('returns true when signal 0 succeeds or fails with EPERM, and false on ESRCH', () => {
    const killSpy = vi.spyOn(process, 'kill')

    killSpy.mockImplementationOnce(() => true)
    expect(processAlive(1234)).toBe(true)
    expect(killSpy).toHaveBeenLastCalledWith(1234, 0)

    killSpy.mockImplementationOnce(() => { throw errno('EPERM') })
    expect(processAlive(1234)).toBe(true)

    killSpy.mockImplementationOnce(() => { throw errno('ESRCH') })
    expect(processAlive(1234)).toBe(false)
  })
})

describe('reapPaneProcess', () => {
  it('is a no-op for null, undefined, zero, negative, or already-dead pids', () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw errno('ESRCH')
    })
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')

    reapPaneProcess(null)
    reapPaneProcess(undefined)
    reapPaneProcess(0)
    reapPaneProcess(-42)
    expect(killSpy).not.toHaveBeenCalled()

    reapPaneProcess(999)
    expect(killSpy).toHaveBeenCalledTimes(1)
    expect(killSpy).toHaveBeenCalledWith(999, 0)
    expect(waitSpy).not.toHaveBeenCalled()
    expect(spawnSyncMock).not.toHaveBeenCalled()
  })

  it('stops after the grace period if the pane exits on its own', () => {
    setPlatform('linux')
    let checks = 0
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (sig === 0) {
        checks += 1
        if (checks === 1) return true
        throw errno('ESRCH')
      }
      throw new Error(`unexpected signal ${String(sig)} to ${pid}`)
    })
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')

    reapPaneProcess(4321)

    expect(waitSpy).toHaveBeenCalledTimes(1)
    expect(killSpy).toHaveBeenCalledTimes(2)
    expect(spawnSyncMock).not.toHaveBeenCalled()
  })

  it('sends SIGTERM then escalates to SIGKILL on the POSIX process group', () => {
    setPlatform('linux')
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')

    reapPaneProcess(5555)

    expect(waitSpy).toHaveBeenCalledTimes(2)
    expect(killSpy.mock.calls).toEqual([
      [5555, 0],
      [5555, 0],
      [-5555, 'SIGTERM'],
      [5555, 0],
      [-5555, 'SIGKILL'],
    ])
  })

  it('falls back to the bare pid when signaling the negative process group fails', () => {
    setPlatform('linux')
    let checks = 0
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (sig === 0) {
        checks += 1
        if (checks <= 2) return true
        throw errno('ESRCH')
      }
      if (pid < 0) throw errno('ESRCH')
      return true
    })
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')

    reapPaneProcess(6789)

    expect(killSpy.mock.calls).toEqual([
      [6789, 0],
      [6789, 0],
      [-6789, 'SIGTERM'],
      [6789, 'SIGTERM'],
      [6789, 0],
    ])
  })

  it('uses taskkill /T /F on Windows', () => {
    setPlatform('win32')
    let checks = 0
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, sig) => {
      if (sig === 0) {
        checks += 1
        if (checks <= 2) return true
        throw errno('ESRCH')
      }
      return true
    })
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')

    reapPaneProcess(2468)

    expect(waitSpy).toHaveBeenCalledTimes(2)
    expect(killSpy.mock.calls).toEqual([[2468, 0], [2468, 0], [2468, 0]])
    expect(spawnSyncMock).toHaveBeenCalledTimes(1)
    expect(spawnSyncMock).toHaveBeenCalledWith(
      'taskkill',
      ['/PID', '2468', '/T', '/F'],
      { stdio: 'ignore' },
    )
  })
})
