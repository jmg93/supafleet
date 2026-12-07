import fs from 'fs'
import path from 'path'
import { generateJWT, generateSecret } from './jwt-gen'
import { createTenantDatabase, dropTenantDatabase, initTenantDatabase } from './db'
import {
  startTenantContainers, stopTenantContainers, stopContainers, getTenantStatus,
  resolveHostPath, reloadNginx, restartTenantContainers as restartAllContainers,
  restartSingleTenantContainer as restartOneContainer,
  pullLatestImages, ContainerStatus,
} from './docker'
import { writeTenantNginxConf, removeTenantNginxConf } from './nginx'

const PROJECT_DIR = path.resolve(process.env.PROJECT_DIR ?? '/project')
const TENANTS_DIR = path.join(PROJECT_DIR, 'tenants')
const STORAGE_DIR = path.join(PROJECT_DIR, 'volumes', 'storage')
const NGINX_DIR = path.join(PROJECT_DIR, 'nginx', 'conf.d')
const activeTenants = new Set<string>()
const reservedNames = new Set([
  'admin', 'api', 'www', 'localhost', 'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
])

export interface TenantConfig {
  name: string
  dbName: string
  siteUrl: string
  jwtSecret: string
  anonKey: string
  serviceRoleKey: string
  s3Key: string
  s3Secret: string
  createdAt: string
}

export interface TenantSummary {
  name: string
  dbName: string
  siteUrl: string
  createdAt: string
  containers: ContainerStatus[]
}

export class TenantInputError extends Error {}

function diagnostic(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown error'
  const value = error as { name?: unknown; code?: unknown; statusCode?: unknown }
  const name = typeof value.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(value.name) ? value.name : 'Error'
  const code = typeof value.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(value.code) ? ` ${value.code}` : ''
  const status = typeof value.statusCode === 'number' && Number.isInteger(value.statusCode) && value.statusCode >= 100 && value.statusCode <= 599 ? ` HTTP ${value.statusCode}` : ''
  return `${name}${code}${status}`
}

export class TenantOperationError extends Error {
  constructor(operation: string, stage: string, readonly rollbackErrors: { stage: string; cause: unknown }[], cause: unknown) {
    super(`${operation} failed at ${stage} (${diagnostic(cause)}).${rollbackErrors.length ? ` Rollback incomplete: ${rollbackErrors.map((error) => `${error.stage} (${diagnostic(error.cause)})`).join(', ')}.` : ''}`, { cause })
    this.name = 'TenantOperationError'
  }
}

export function validateTenantName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(name) || reservedNames.has(name)) {
    throw new TenantInputError('Invalid or reserved tenant name.')
  }
}

function validateSiteUrl(name: string, value: unknown): string {
  const domain = process.env.DOMAIN ?? 'localhost'
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#\s\\]+\/?$/.test(value)) {
    throw new TenantInputError('Invalid tenant site URL.')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TenantInputError('Invalid tenant site URL.')
  }
  if (
    url.username || url.password || url.port || url.search || url.hash ||
    url.pathname !== '/' || url.hostname !== `${name}.${domain}`.toLowerCase() ||
    (url.protocol !== 'https:' && !(domain === 'localhost' && url.protocol === 'http:'))
  ) {
    throw new TenantInputError('Tenant site URL must match its configured domain.')
  }
  return url.origin
}

export function tenantDbName(name: string): string {
  validateTenantName(name)
  return `tenant_${name.replace(/-/g, '_')}`
}

function tenantDir(name: string): string {
  validateTenantName(name)
  const result = path.resolve(TENANTS_DIR, name)
  const relative = path.relative(TENANTS_DIR, result)
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new TenantInputError('Invalid tenant path.')
  }
  return result
}

function checkDirectory(dir: string, create = false): boolean {
  const absolute = path.resolve(dir)
  const root = path.parse(absolute).root
  let current = root
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (!create) return false
      fs.mkdirSync(current)
      stat = fs.lstatSync(current)
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Unsafe tenant directory.')
  }
  return true
}

function checkFile(file: string): boolean {
  try {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Unsafe tenant file.')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export function readTenantConfig(name: string): TenantConfig | null {
  const dir = tenantDir(name)
  if (!checkDirectory(dir)) return null
  const file = path.join(dir, 'config.json')
  if (!checkFile(file)) return null
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('Unsafe tenant file.')
    const cfg: TenantConfig = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!cfg || cfg.name !== name || cfg.dbName !== tenantDbName(name)) throw new Error('Invalid tenant configuration.')
    validateSiteUrl(name, cfg.siteUrl)
    return cfg
  } finally {
    fs.closeSync(fd)
  }
}

export function listTenantNames(): string[] {
  if (!checkDirectory(TENANTS_DIR)) return []
  return fs.readdirSync(TENANTS_DIR).filter((name) => {
    validateTenantName(name)
    return checkDirectory(tenantDir(name))
  })
}

export function publicTenant(cfg: TenantConfig): Omit<TenantSummary, 'containers'> {
  return { name: cfg.name, dbName: cfg.dbName, siteUrl: cfg.siteUrl, createdAt: cfg.createdAt }
}

export function publicContainers(containers: ContainerStatus[]): ContainerStatus[] {
  return containers.map(({ name, status, health, image }) => ({ name, status, health, image }))
}

export async function listTenants(): Promise<TenantSummary[]> {
  return Promise.all(listTenantNames().map(async (name) => {
    const cfg = readTenantConfig(name)
    if (!cfg) throw new Error('Tenant configuration is missing.')
    return { ...publicTenant(cfg), containers: publicContainers(await getTenantStatus(name)) }
  }))
}

async function withTenantLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
  validateTenantName(name)
  if (activeTenants.has(name)) throw new TenantInputError('Tenant operation already in progress.')
  activeTenants.add(name)
  try {
    return await operation()
  } finally {
    activeTenants.delete(name)
  }
}

export async function createTenant(name: string, siteUrl: string): Promise<TenantConfig> {
  validateTenantName(name)
  const safeUrl = validateSiteUrl(name, siteUrl)
  return withTenantLock(name, async () => {
    const dir = tenantDir(name)
    const storage = path.join(STORAGE_DIR, name)
    const nginxFile = path.join(NGINX_DIR, `${name}.conf`)
    const dbName = tenantDbName(name)
    const jwtSecret = generateSecret(40)
    const config: TenantConfig = {
      name, dbName, siteUrl: safeUrl, jwtSecret,
      anonKey: generateJWT(jwtSecret, 'anon'),
      serviceRoleKey: generateJWT(jwtSecret, 'service_role'),
      s3Key: generateSecret(16), s3Secret: generateSecret(32),
      createdAt: new Date().toISOString(),
    }
    let stage = 'directories'
    let directoryCreated = false
    let storageCreated = false
    let databaseCreated = false
    let databaseUncertain = false
    let nginxWritten = false
    const createdContainers: string[] = []
    try {
      checkDirectory(TENANTS_DIR, true)
      checkDirectory(STORAGE_DIR, true)
      checkDirectory(NGINX_DIR, true)
      if (checkDirectory(dir) || checkFile(nginxFile)) throw new TenantInputError('Tenant already exists.')
      const storageExists = checkDirectory(storage)
      fs.mkdirSync(dir)
      directoryCreated = true
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 })
      if (!storageExists) {
        fs.mkdirSync(storage)
        storageCreated = true
      }

      stage = 'database creation'
      databaseUncertain = true
      await createTenantDatabase(dbName)
      databaseUncertain = false
      databaseCreated = true
      stage = 'database initialization'
      await initTenantDatabase(dbName, jwtSecret, Number(process.env.JWT_EXPIRY ?? 3600))
      stage = 'container startup'
      const hostStoragePath = await resolveHostPath(`/project/volumes/storage/${name}`)
      await startTenantContainers({ tenantName: name, ...config, hostStoragePath }, (id) => createdContainers.push(id))
      stage = 'nginx configuration'
      nginxWritten = true
      writeTenantNginxConf(name, process.env.DOMAIN ?? 'localhost')
      await reloadNginx()
      return config
    } catch (error) {
      if (error instanceof TenantInputError && !directoryCreated) throw error
      const rollback: { stage: string; cause: unknown }[] = []
      if (createdContainers.length) {
        try { await stopContainers(createdContainers) } catch (cause) { rollback.push({ stage: 'containers', cause }) }
      }
      if (databaseUncertain) rollback.push({ stage: 'database creation outcome unknown', cause: error })
      if (stage === 'container startup') rollback.push({ stage: 'container creation outcome unknown', cause: error })
      if (!rollback.length && nginxWritten) {
        try {
          checkDirectory(NGINX_DIR)
          if (checkFile(nginxFile)) removeTenantNginxConf(name)
          await reloadNginx()
        } catch (cause) { rollback.push({ stage: 'nginx', cause }) }
      }
      if (!rollback.length && databaseCreated) {
        try { await dropTenantDatabase(dbName) } catch (cause) { rollback.push({ stage: 'database', cause }) }
      }
      if (!rollback.length && storageCreated) {
        try { if (checkDirectory(storage)) fs.rmSync(storage, { recursive: true }) } catch (cause) { rollback.push({ stage: 'storage', cause }) }
      }
      if (!rollback.length && directoryCreated) {
        try { if (checkDirectory(dir)) fs.rmSync(dir, { recursive: true }) } catch (cause) { rollback.push({ stage: 'tenant directory', cause }) }
      }
      throw new TenantOperationError('Tenant creation', stage, rollback, error)
    }
  })
}

export async function restartTenantContainers(name: string): Promise<void> {
  return withTenantLock(name, async () => {
    if (!readTenantConfig(name)) throw new TenantInputError('Tenant not found.')
    await restartAllContainers(name)
  })
}

export async function restartSingleTenantContainer(name: string, service: 'auth' | 'rest' | 'storage'): Promise<void> {
  return withTenantLock(name, async () => {
    if (!readTenantConfig(name)) throw new TenantInputError('Tenant not found.')
    await restartOneContainer(name, service)
  })
}

export async function upgradeTenant(name: string): Promise<void> {
  return withTenantLock(name, async () => {
    const cfg = readTenantConfig(name)
    if (!cfg) throw new Error('Tenant not found.')
    await pullLatestImages()
    await stopTenantContainers(name)
    const hostStoragePath = await resolveHostPath(`/project/volumes/storage/${name}`)
    await startTenantContainers({ tenantName: name, ...cfg, hostStoragePath })
  })
}

export async function deleteTenant(name: string, dropDb: boolean): Promise<void> {
  return withTenantLock(name, async () => {
    const cfg = readTenantConfig(name)
    if (!cfg) throw new TenantInputError('Tenant not found.')
    const dir = tenantDir(name)
    const storage = path.join(STORAGE_DIR, name)
    const nginxFile = path.join(NGINX_DIR, `${name}.conf`)
    let stage = 'path validation'
    try {
      checkDirectory(dir)
      checkDirectory(storage)
      if (checkDirectory(NGINX_DIR)) checkFile(nginxFile)
      stage = 'container removal'
      await stopTenantContainers(name)
      stage = 'nginx removal'
      if (checkDirectory(NGINX_DIR) && checkFile(nginxFile)) removeTenantNginxConf(name)
      await reloadNginx()
      if (dropDb) {
        stage = 'database removal'
        await dropTenantDatabase(tenantDbName(name))
        stage = 'storage removal'
        if (checkDirectory(storage)) fs.rmSync(storage, { recursive: true })
      }
      stage = 'tenant directory removal'
      if (checkDirectory(dir)) fs.rmSync(dir, { recursive: true })
    } catch (error) {
      throw new TenantOperationError('Tenant deletion', stage, [{ stage: 'operation may be incomplete', cause: error }], error)
    }
  })
}
