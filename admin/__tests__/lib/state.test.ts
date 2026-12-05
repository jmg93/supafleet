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

  posixTest('reads regular state and corrects its permissions', () => {
    const directory = path.join(projectDir, '.multidb')
    const statePath = path.join(directory, 'state.json')
    const state = { setupComplete: true, adminPasswordHash: 'hash', sessionSecret: 'secret' }
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.writeFileSync(statePath, JSON.stringify(state))
    fs.chmodSync(statePath, 0o644)

    expect(stateModule.readState()).toEqual(state)
    expect(fs.statSync(statePath).mode & 0o777).toBe(0o600)
  })

  posixTest('rejects a symbolic link without modifying its target', () => {
    const directory = path.join(projectDir, '.multidb')
    const target = path.join(projectDir, 'external-state.json')
    const contents = JSON.stringify({ setupComplete: true, adminPasswordHash: 'hash', sessionSecret: 'secret' })
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.writeFileSync(target, contents)
    fs.chmodSync(target, 0o644)
    fs.symlinkSync(target, path.join(directory, 'state.json'))

    expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
    expect(fs.readFileSync(target, 'utf8')).toBe(contents)
    expect(fs.statSync(target).mode & 0o777).toBe(0o644)
  })

  posixTest('rejects a symbolic link substituted immediately before opening state', () => {
    const directory = path.join(projectDir, '.multidb')
    const statePath = path.join(directory, 'state.json')
    const target = path.join(projectDir, 'external-state.json')
    const contents = JSON.stringify({ setupComplete: true, adminPasswordHash: 'hash', sessionSecret: 'secret' })
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.writeFileSync(statePath, contents, { mode: 0o600 })
    fs.writeFileSync(target, contents)
    fs.chmodSync(target, 0o644)

    const open = fs.openSync.bind(fs)
    const openSpy = jest.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
      if (file === statePath) {
        fs.renameSync(statePath, path.join(directory, 'original-state.json'))
        fs.symlinkSync(target, statePath)
      }
      return open(file, flags, mode)
    })
    try {
      expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
    } finally {
      openSpy.mockRestore()
    }
    expect(fs.readFileSync(target, 'utf8')).toBe(contents)
    expect(fs.statSync(target).mode & 0o777).toBe(0o644)
  })

  posixTest('rejects a non-regular state file and closes its descriptor', () => {
    const directory = path.join(projectDir, '.multidb')
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.mkdirSync(path.join(directory, 'state.json'), { mode: 0o700 })
    const closeSpy = jest.spyOn(fs, 'closeSync')
    try {
      expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
      expect(closeSpy).toHaveBeenCalledTimes(1)
    } finally {
      closeSpy.mockRestore()
    }
  })

  posixTest('reports opening errors instead of treating state as absent', () => {
    const openError = Object.assign(new Error('simulated open failure'), { code: 'EACCES' })
    const openSpy = jest.spyOn(fs, 'openSync').mockImplementation(() => { throw openError })
    try {
      expect(() => stateModule.readState()).toThrow(stateModule.StateUnavailableError)
      expect(() => stateModule.readState()).toThrow(expect.objectContaining({ cause: openError }))
    } finally {
      openSpy.mockRestore()
    }
  })

  posixTest('closes the descriptor when securing file permissions fails', () => {
    const directory = path.join(projectDir, '.multidb')
    fs.mkdirSync(directory, { mode: 0o700 })
    fs.writeFileSync(path.join(directory, 'state.json'), '{}', { mode: 0o600 })
    const chmodError = new Error('simulated chmod failure')
    const chmodSpy = jest.spyOn(fs, 'fchmodSync').mockImplementation(() => { throw chmodError })
    const closeSpy = jest.spyOn(fs, 'closeSync')
    try {
      expect(() => stateModule.readState()).toThrow(expect.objectContaining({ cause: chmodError }))
      expect(closeSpy).toHaveBeenCalledTimes(1)
    } finally {
      chmodSpy.mockRestore()
      closeSpy.mockRestore()
    }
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
