import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

export interface AppState {
  setupComplete: true
  adminPasswordHash: string
  sessionSecret: string
}

const STATE_DIR = path.join(process.env.PROJECT_DIR ?? '/project', '.multidb')
const STATE_PATH = path.join(STATE_DIR, 'state.json')

export class StateUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'StateUnavailableError'
  }
}

export class SetupConflictError extends Error {
  constructor(message = 'Initial setup has already started or completed.') {
    super(message)
    this.name = 'SetupConflictError'
  }
}

function ensureSecureDirectory(): void {
  if (process.platform === 'win32') {
    throw new StateUnavailableError('Secure state permissions cannot be guaranteed on Windows.')
  }

  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(STATE_DIR)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new StateUnavailableError('The state directory must be a real directory.')
    }
    fs.chmodSync(STATE_DIR, 0o700)
    if ((fs.statSync(STATE_DIR).mode & 0o777) !== 0o700) {
      throw new StateUnavailableError('Could not enforce mode 0700 on the state directory.')
    }
  } catch (error) {
    if (error instanceof StateUnavailableError) throw error
    throw new StateUnavailableError('Could not create or secure the state directory.', { cause: error })
  }
}

function validateState(value: unknown): AppState {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('setupComplete' in value) ||
    value.setupComplete !== true ||
    !('adminPasswordHash' in value) ||
    typeof value.adminPasswordHash !== 'string' ||
    value.adminPasswordHash.length === 0 ||
    !('sessionSecret' in value) ||
    typeof value.sessionSecret !== 'string' ||
    value.sessionSecret.length === 0
  ) {
    throw new StateUnavailableError('The state file is invalid or incomplete.')
  }
  return value as AppState
}

function readStateFile(): AppState | null {
  ensureSecureDirectory()

  let linkStat: fs.Stats
  try {
    linkStat = fs.lstatSync(STATE_PATH)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new StateUnavailableError('Could not inspect the state file.', { cause: error })
  }
  if (!linkStat.isFile() || linkStat.isSymbolicLink()) {
    throw new StateUnavailableError('The state path must be a regular file.')
  }

  let fd: number
  try {
    fd = fs.openSync(STATE_PATH, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new StateUnavailableError('Could not read the state file.', { cause: error })
  }

  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw new StateUnavailableError('The state path must be a regular file.')
    }
    fs.fchmodSync(fd, 0o600)
    if ((fs.fstatSync(fd).mode & 0o777) !== 0o600) {
      throw new StateUnavailableError('Could not enforce mode 0600 on the state file.')
    }
    return validateState(JSON.parse(fs.readFileSync(fd, 'utf8')) as unknown)
  } catch (error) {
    if (error instanceof StateUnavailableError) throw error
    throw new StateUnavailableError('The state file could not be read or parsed.', { cause: error })
  } finally {
    fs.closeSync(fd)
  }
}

function writeTemporaryState(state: AppState): string {
  ensureSecureDirectory()
  validateState(state)

  const tempPath = path.join(
    STATE_DIR,
    `.state-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`,
  )
  let fd: number | undefined
  let created = false
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600)
    created = true
    fs.fchmodSync(fd, 0o600)
    if ((fs.fstatSync(fd).mode & 0o777) !== 0o600) {
      throw new StateUnavailableError('Could not enforce mode 0600 on the temporary state file.')
    }
    fs.writeFileSync(fd, JSON.stringify(state, null, 2))
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    return tempPath
  } catch (error) {
    const cleanupErrors: unknown[] = []
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch (closeError) {
        cleanupErrors.push(closeError)
      }
    }
    if (created) {
      try {
        fs.unlinkSync(tempPath)
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
          cleanupErrors.push(cleanupError)
        }
      }
    }
    if (cleanupErrors.length > 0) {
      throw new StateUnavailableError('Writing the temporary state file failed and cleanup was incomplete.', {
        cause: new AggregateError([error, ...cleanupErrors], 'Temporary state cleanup failed.'),
      })
    }
    if (error instanceof StateUnavailableError) throw error
    throw new StateUnavailableError('Could not write the temporary state file.', { cause: error })
  }
}

function removeTemporaryState(tempPath: string): void {
  try {
    fs.unlinkSync(tempPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new StateUnavailableError('Could not remove the temporary state file.', { cause: error })
    }
  }
}

function syncStateDirectory(): void {
  const directoryFd = fs.openSync(STATE_DIR, fs.constants.O_RDONLY)
  try {
    fs.fsyncSync(directoryFd)
  } finally {
    fs.closeSync(directoryFd)
  }
}

function writeAtomically(state: AppState): void {
  const tempPath = writeTemporaryState(state)
  try {
    fs.renameSync(tempPath, STATE_PATH)
    if ((fs.statSync(STATE_PATH).mode & 0o777) !== 0o600) {
      throw new StateUnavailableError('Could not enforce mode 0600 on the state file.')
    }
    syncStateDirectory()
  } catch (error) {
    if (error instanceof StateUnavailableError) throw error
    throw new StateUnavailableError('Could not write the state file atomically.', { cause: error })
  } finally {
    removeTemporaryState(tempPath)
  }
}

export function readState(): AppState | null {
  return readStateFile()
}

export function writeState(state: AppState): void {
  writeAtomically(state)
}

export async function createInitialState(createState: () => Promise<AppState>): Promise<void> {
  if (readStateFile() !== null) throw new SetupConflictError()

  const tempPath = writeTemporaryState(await createState())
  try {
    fs.linkSync(tempPath, STATE_PATH)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      if (readStateFile() !== null) throw new SetupConflictError()
    }
    if (error instanceof StateUnavailableError) throw error
    throw new StateUnavailableError('Could not create the initial state exclusively.', { cause: error })
  } finally {
    removeTemporaryState(tempPath)
  }

  if ((fs.statSync(STATE_PATH).mode & 0o777) !== 0o600) {
    throw new StateUnavailableError('Could not enforce mode 0600 on the state file.')
  }
  syncStateDirectory()
}

export function isSetupComplete(): boolean {
  return readState()?.setupComplete === true
}

export function getSessionSecret(): string {
  const state = readState()
  if (!state?.sessionSecret) {
    throw new StateUnavailableError('The persisted session secret is unavailable.')
  }
  return state.sessionSecret
}
