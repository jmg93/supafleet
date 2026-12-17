import fs from 'fs'
import { checkDirectory, checkFile } from '../../src/lib/tenant-path'
import { TenantFilesystemUnavailableError } from '../../src/lib/tenant-filesystem'
import {
  createTenant, deleteTenant, listTenants, readTenantConfig,
  restartSingleTenantContainer, restartTenantContainers, upgradeTenant,
} from '../../src/lib/tenant'
import { removeTenantNginxConf, writeTenantNginxConf } from '../../src/lib/nginx'
import { startTenantContainers } from '../../src/lib/docker'

jest.mock('../../src/lib/db', () => ({
  createTenantDatabase: jest.fn(),
  dropTenantDatabase: jest.fn(),
  initTenantDatabase: jest.fn(),
}))
jest.mock('dockerode', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ getImage: jest.fn(), createContainer: jest.fn() })),
}))

it('blocks tenant filesystem operations before checking or writing paths', async () => {
  const lstat = jest.spyOn(fs, 'lstatSync')
  const open = jest.spyOn(fs, 'openSync')
  const readdir = jest.spyOn(fs, 'readdirSync')
  const mkdir = jest.spyOn(fs, 'mkdirSync')
  const write = jest.spyOn(fs, 'writeFileSync')
  const remove = jest.spyOn(fs, 'rmSync')
  const unlink = jest.spyOn(fs, 'unlinkSync')
  const previousDomain = process.env.DOMAIN
  process.env.DOMAIN = 'localhost'
  try {
    expect(() => checkDirectory('/project/tenants', true)).toThrow(TenantFilesystemUnavailableError)
    expect(() => checkFile('/project/tenants/myapp/config.json')).toThrow(TenantFilesystemUnavailableError)
    expect(() => readTenantConfig('myapp')).toThrow(TenantFilesystemUnavailableError)
    expect(() => writeTenantNginxConf('myapp', 'localhost')).toThrow(TenantFilesystemUnavailableError)
    expect(() => removeTenantNginxConf('myapp')).toThrow(TenantFilesystemUnavailableError)
    await expect(listTenants()).rejects.toThrow(TenantFilesystemUnavailableError)
    await expect(createTenant('myapp', 'http://myapp.localhost')).rejects.toThrow(TenantFilesystemUnavailableError)
    await expect(deleteTenant('myapp', true)).rejects.toThrow(TenantFilesystemUnavailableError)
    await expect(upgradeTenant('myapp')).rejects.toThrow(TenantFilesystemUnavailableError)
    await expect(restartTenantContainers('myapp')).rejects.toThrow(TenantFilesystemUnavailableError)
    await expect(restartSingleTenantContainer('myapp', 'auth')).rejects.toThrow(TenantFilesystemUnavailableError)
    expect(lstat).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(readdir).not.toHaveBeenCalled()
    expect(mkdir).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(unlink).not.toHaveBeenCalled()
  } finally {
    if (previousDomain === undefined) delete process.env.DOMAIN
    else process.env.DOMAIN = previousDomain
    jest.restoreAllMocks()
  }
})

it('blocks direct tenant container creation before using Docker', async () => {
  const cfg = {
    tenantName: 'myapp', dbName: 'tenant_myapp', jwtSecret: '', anonKey: '',
    serviceRoleKey: '', s3Key: '', s3Secret: '', siteUrl: 'http://myapp.localhost',
    hostStoragePath: '/project/volumes/storage/myapp',
  }
  await expect(startTenantContainers(cfg)).rejects.toThrow(TenantFilesystemUnavailableError)
})

it('blocks concurrent tenant creation attempts', async () => {
  const previousDomain = process.env.DOMAIN
  process.env.DOMAIN = 'localhost'
  try {
    const outcomes = await Promise.allSettled([
      createTenant('myapp', 'http://myapp.localhost'),
      createTenant('myapp', 'http://myapp.localhost'),
    ])
    for (const outcome of outcomes) {
      expect(outcome.status).toBe('rejected')
      if (outcome.status === 'rejected') expect(outcome.reason).toBeInstanceOf(TenantFilesystemUnavailableError)
    }
  } finally {
    if (previousDomain === undefined) delete process.env.DOMAIN
    else process.env.DOMAIN = previousDomain
  }
})
