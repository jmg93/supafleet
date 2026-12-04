import fs from 'fs'
import os from 'os'
import path from 'path'

let projectDir: string
const originalProjectDir = process.env.PROJECT_DIR
let stateModule: typeof import('../../src/lib/state')

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supafleet-state-'))
  process.env.PROJECT_DIR = projectDir
  jest.resetModules()
  stateModule = require('../../src/lib/state') as typeof import('../../src/lib/state')
})

afterEach(() => {
  if (originalProjectDir === undefined) delete process.env.PROJECT_DIR
  else process.env.PROJECT_DIR = originalProjectDir
  fs.rmSync(projectDir, { recursive: true, force: true })
})

const posixTest = process.platform === 'win32' ? it.skip : it

describe('persistent state', () => {
  posixTest('allows only one of two concurrent initializations to create state', async () => {
    let readyCount = 0
    let releaseBoth: (() => void) | undefined
    const bothReady = new Promise<void>((resolve) => {
      releaseBoth = resolve
    })
    const createState = (id: number) => async () => {
      readyCount += 1
      if (readyCount === 2) releaseBoth?.()
      await bothReady
      return {
        setupComplete: true as const,
        adminPasswordHash: `admin-${id}`,
        sessionSecret: `secret-${id}`,
      }
    }

    const results = await Promise.allSettled([
      stateModule.createInitialState(createState(1)),
      stateModule.createInitialState(createState(2)),
    ])
    const successes = results.filter((result) => result.status === 'fulfilled')
    const failures = results.filter((result) => result.status === 'rejected')
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    if (failures[0].status === 'rejected') {
      expect(failures[0].reason).toBeInstanceOf(stateModule.SetupConflictError)
    }

    const persisted = stateModule.readState()
    expect(['admin-1', 'admin-2']).toContain(persisted?.adminPasswordHash)
    expect(persisted?.sessionSecret).toBe(`secret-${persisted?.adminPasswordHash.slice(-1)}`)
    await expect(stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'replacement',
      sessionSecret: 'replacement-secret',
    }))).rejects.toBeInstanceOf(stateModule.SetupConflictError)
    expect(stateModule.readState()?.adminPasswordHash).toBe(persisted?.adminPasswordHash)
  })

  posixTest('does not let an abandoned legacy lock block initial setup', async () => {
    const directory = path.join(projectDir, '.multidb')
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.writeFileSync(path.join(directory, 'state.lock'), 'abandoned', { mode: 0o600 })

    await stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'hash',
      sessionSecret: 'persisted-secret',
    }))

    expect(stateModule.readState()?.sessionSecret).toBe('persisted-secret')
  })

  posixTest('creates a private directory and state file', async () => {
    await stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'hash',
      sessionSecret: 'persisted-secret',
    }))

    const directoryMode = fs.statSync(path.join(projectDir, '.multidb')).mode & 0o777
    const fileMode = fs.statSync(path.join(projectDir, '.multidb', 'state.json')).mode & 0o777
    expect(directoryMode).toBe(0o700)
    expect(fileMode).toBe(0o600)
  })

  posixTest('atomically replaces existing state without leaving a temporary file', async () => {
    await stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'initial-hash',
      sessionSecret: 'initial-secret',
    }))

    stateModule.writeState({
      setupComplete: true,
      adminPasswordHash: 'updated-hash',
      sessionSecret: 'updated-secret',
    })

    expect(stateModule.readState()).toEqual({
      setupComplete: true,
      adminPasswordHash: 'updated-hash',
      sessionSecret: 'updated-secret',
    })
    expect(fs.readdirSync(path.join(projectDir, '.multidb')).filter((name) => name.endsWith('.tmp')))
      .toHaveLength(0)
  })

  posixTest('removes a failed temporary write and preserves both write and close errors', async () => {
    const writeError = new Error('simulated write failure')
    const closeError = new Error('simulated close failure')
    const closeDescriptor = fs.closeSync.bind(fs)
    let failedDescriptor: number | undefined
    const writeSpy = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw writeError
    })
    const closeSpy = jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      failedDescriptor = fd
      throw closeError
    })

    let failure: unknown
    try {
      await stateModule.createInitialState(async () => ({
        setupComplete: true,
        adminPasswordHash: 'hash',
        sessionSecret: 'secret',
      }))
    } catch (error) {
      failure = error
    } finally {
      writeSpy.mockRestore()
      closeSpy.mockRestore()
      if (failedDescriptor !== undefined) closeDescriptor(failedDescriptor)
    }

    expect(failure).toBeInstanceOf(stateModule.StateUnavailableError)
    const cause = (failure as Error & { cause: unknown }).cause
    expect(cause).toBeInstanceOf(AggregateError)
    expect((cause as AggregateError).errors).toEqual(expect.arrayContaining([writeError, closeError]))
    expect(fs.readdirSync(path.join(projectDir, '.multidb')).filter((name) => name.endsWith('.tmp')))
      .toHaveLength(0)
  })

  posixTest('removes a temporary file if fsync fails', async () => {
    const syncError = new Error('simulated fsync failure')
    const syncSpy = jest.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw syncError
    })

    try {
      await expect(stateModule.createInitialState(async () => ({
        setupComplete: true,
        adminPasswordHash: 'hash',
        sessionSecret: 'secret',
      }))).rejects.toMatchObject({ cause: syncError })
    } finally {
      syncSpy.mockRestore()
    }

    expect(fs.readdirSync(path.join(projectDir, '.multidb')).filter((name) => name.endsWith('.tmp')))
      .toHaveLength(0)
  })

  posixTest('removes a temporary file if the initial descriptor close fails', async () => {
    const closeError = new Error('simulated close failure')
    const closeDescriptor = fs.closeSync.bind(fs)
    let attempts = 0
    const closeSpy = jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      attempts += 1
      if (attempts === 1) throw closeError
      return closeDescriptor(fd)
    })

    try {
      await expect(stateModule.createInitialState(async () => ({
        setupComplete: true,
        adminPasswordHash: 'hash',
        sessionSecret: 'secret',
      }))).rejects.toMatchObject({ cause: closeError })
    } finally {
      closeSpy.mockRestore()
    }

    expect(attempts).toBe(2)
    expect(fs.readdirSync(path.join(projectDir, '.multidb')).filter((name) => name.endsWith('.tmp')))
      .toHaveLength(0)
  })

  posixTest('distinguishes absent state from unavailable session secrets', () => {
    expect(stateModule.readState()).toBeNull()
    expect(() => stateModule.getSessionSecret()).toThrow(stateModule.StateUnavailableError)
  })

  posixTest('rejects corrupt state', async () => {
    const directory = path.join(projectDir, '.multidb')
    fs.mkdirSync(directory, { mode: 0o700 })
    const statePath = path.join(directory, 'state.json')
    fs.writeFileSync(statePath, '{invalid', { mode: 0o600 })
    expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
    await expect(stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'replacement',
      sessionSecret: 'replacement-secret',
    }))).rejects.toBeInstanceOf(stateModule.StateUnavailableError)
  })

  posixTest('rejects incomplete state', async () => {
    const directory = path.join(projectDir, '.multidb')
    fs.mkdirSync(directory, { mode: 0o700 })
    const statePath = path.join(directory, 'state.json')
    fs.writeFileSync(statePath, JSON.stringify({
      setupComplete: true,
      adminPasswordHash: 'hash',
    }), { mode: 0o600 })
    expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
    expect(() => stateModule.getSessionSecret()).toThrow(stateModule.StateUnavailableError)
    await expect(stateModule.createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: 'replacement',
      sessionSecret: 'replacement-secret',
    }))).rejects.toBeInstanceOf(stateModule.StateUnavailableError)
  })

  if (process.platform === 'win32') {
    it('fails explicitly when secure filesystem permissions cannot be guaranteed', () => {
      expect(() => stateModule.readState()).toThrow(/cannot be guaranteed on Windows/i)
    })
  }
})
