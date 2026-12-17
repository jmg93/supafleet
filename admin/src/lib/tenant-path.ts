import fs from 'fs'
import path from 'path'
import { requireTenantFilesystem } from './tenant-filesystem'

const reservedNames = new Set([
  'admin', 'api', 'www', 'localhost', 'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
])

export class TenantInputError extends Error {}

export function validateTenantName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(name) || reservedNames.has(name)) {
    throw new TenantInputError('Invalid or reserved tenant name.')
  }
}

export function tenantPath(base: string, name: string, suffix = ''): string {
  validateTenantName(name)
  const result = path.resolve(base, `${name}${suffix}`)
  const relative = path.relative(base, result)
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative) || relative.includes(path.sep)) {
    throw new TenantInputError('Invalid tenant path.')
  }
  return result
}

export function checkDirectory(dir: string, create = false): boolean {
  requireTenantFilesystem()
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

export function checkFile(file: string): boolean {
  requireTenantFilesystem()
  try {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Unsafe tenant file.')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}
