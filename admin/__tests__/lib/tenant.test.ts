import { tenantDbName } from '../../src/lib/tenant'
import fs from 'fs'
import os from 'os'
import path from 'path'

// tenant.ts imports docker/db/nginx modules — stub them out so the module
// can be loaded without Docker or Postgres available
jest.mock('../../src/lib/docker',  () => ({}))
jest.mock('../../src/lib/db',      () => ({}))
jest.mock('../../src/lib/nginx',   () => ({}))
jest.mock('../../src/lib/jwt-gen', () => ({}))
jest.mock('../../src/lib/tenant-filesystem', () => ({ requireTenantFilesystem: jest.fn() }))

// ── tenantDbName ──────────────────────────────────────────────────────────────

describe('tenantDbName', () => {
  it('prefixes the name with "tenant_"', () => {
    expect(tenantDbName('myapp')).toBe('tenant_myapp')
  })

  describe('tenant operations', () => {
    let project: string
    let tenant: typeof import('../../src/lib/tenant')
    let docker: {
      startTenantContainers: jest.Mock
      stopTenantContainers: jest.Mock
      stopContainers: jest.Mock
      getTenantStatus: jest.Mock
      resolveHostPath: jest.Mock
      reloadNginx: jest.Mock
    }
    let db: {
      createTenantDatabase: jest.Mock
      initTenantDatabase: jest.Mock
      dropTenantDatabase: jest.Mock
    }
    let nginx: { writeTenantNginxConf: jest.Mock; removeTenantNginxConf: jest.Mock }
    const previousProject = process.env.PROJECT_DIR
    const previousDomain = process.env.DOMAIN

    beforeEach(() => {
      project = fs.mkdtempSync(path.join(os.tmpdir(), 'supafleet-tenant-'))
      process.env.PROJECT_DIR = project
      process.env.DOMAIN = 'example.test'
      jest.resetModules()
      docker = {
        startTenantContainers: jest.fn(async (_cfg, onCreated) => { onCreated?.('created-container') }),
        stopTenantContainers: jest.fn().mockResolvedValue(undefined),
        stopContainers: jest.fn().mockResolvedValue(undefined),
        getTenantStatus: jest.fn().mockResolvedValue([]),
        resolveHostPath: jest.fn().mockResolvedValue('/host/storage'),
        reloadNginx: jest.fn().mockResolvedValue(undefined),
      }
      db = {
        createTenantDatabase: jest.fn().mockResolvedValue(undefined),
        initTenantDatabase: jest.fn().mockResolvedValue(undefined),
        dropTenantDatabase: jest.fn().mockResolvedValue(undefined),
      }
      nginx = { writeTenantNginxConf: jest.fn(), removeTenantNginxConf: jest.fn() }
      jest.doMock('../../src/lib/docker', () => docker)
      jest.doMock('../../src/lib/db', () => db)
      jest.doMock('../../src/lib/nginx', () => nginx)
      jest.doMock('../../src/lib/jwt-gen', () => ({
        generateSecret: () => 'synthetic-secret',
        generateJWT: () => 'synthetic-token',
      }))
      tenant = require('../../src/lib/tenant') as typeof import('../../src/lib/tenant')
    })

    afterEach(() => {
      fs.rmSync(project, { recursive: true, force: true })
      if (previousProject === undefined) delete process.env.PROJECT_DIR
      else process.env.PROJECT_DIR = previousProject
      if (previousDomain === undefined) delete process.env.DOMAIN
      else process.env.DOMAIN = previousDomain
    })

    const invalidNames = [
      '', '.', '..', '../outside', '..\\outside', 'abc/def', 'abc\\def', 'abc%2Fdef',
      '%2e%2e', 'foo%252fbar', 'Foo', 'foo bar', 'foo;bar', 'foo-', 'ab', 'admin', 'con', 'lpt1',
    ]

    it.each(invalidNames)('rejects invalid names in all tenant operations: %s', async (name) => {
      expect(() => tenant.tenantDbName(name)).toThrow()
      expect(() => tenant.readTenantConfig(name)).toThrow()
      await expect(tenant.createTenant(name, 'https://x.example.test')).rejects.toThrow()
      await expect(tenant.deleteTenant(name, true)).rejects.toThrow()
      await expect(tenant.upgradeTenant(name)).rejects.toThrow()
      await expect(tenant.restartTenantContainers(name)).rejects.toThrow()
      await expect(tenant.restartSingleTenantContainer(name, 'auth')).rejects.toThrow()
      expect(db.createTenantDatabase).not.toHaveBeenCalled()
      expect(docker.stopTenantContainers).not.toHaveBeenCalled()
    })

    it.each([
      'javascript:alert(1)', 'http://myapp.example.test', 'https://evil.example.test',
      'https://user:pass@myapp.example.test', 'https://myapp.example.test/path',
      'https://myapp.example.test/?token=abc', 'https://myapp.example.test/#fragment',
      'https://myapp.example.test:8443', 'https://myapp.example.test\\@evil.test',
    ])('rejects unsafe site URL %s before provisioning', async (url) => {
      await expect(tenant.createTenant('myapp', url)).rejects.toThrow()
      expect(db.createTenantDatabase).not.toHaveBeenCalled()
    })

    it('creates, reads, lists and deletes a tenant without deleting siblings', async () => {
      const config = await tenant.createTenant('myapp', 'https://myapp.example.test/')
      expect(config.siteUrl).toBe('https://myapp.example.test')
      expect(tenant.readTenantConfig('myapp')).toEqual(config)
      expect(await tenant.listTenants()).toEqual([{
        name: 'myapp', dbName: 'tenant_myapp', siteUrl: 'https://myapp.example.test',
        createdAt: config.createdAt, containers: [],
      }])
      const sibling = path.join(project, 'tenants', 'other')
      fs.mkdirSync(sibling)
      fs.writeFileSync(path.join(sibling, 'keep'), 'safe')
      await tenant.deleteTenant('myapp', true)
      expect(fs.existsSync(path.join(sibling, 'keep'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp'))).toBe(false)
      expect(db.dropTenantDatabase).toHaveBeenCalledWith('tenant_myapp')
    })

    it('allows the documented localhost URL', async () => {
      process.env.DOMAIN = 'localhost'
      await expect(tenant.createTenant('myapp', 'http://myapp.localhost')).resolves.toBeDefined()
    })

    const symlinkTest = process.platform === 'win32' ? it.skip : it
    symlinkTest('rejects a tenant directory symlink without touching its target', async () => {
      const outside = path.join(project, 'outside')
      fs.mkdirSync(outside)
      fs.writeFileSync(path.join(outside, 'keep'), 'safe')
      fs.mkdirSync(path.join(project, 'tenants'))
      fs.symlinkSync(outside, path.join(project, 'tenants', 'myapp'), 'dir')
      expect(() => tenant.readTenantConfig('myapp')).toThrow()
      await expect(tenant.deleteTenant('myapp', true)).rejects.toThrow()
      expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('safe')
      expect(docker.stopTenantContainers).not.toHaveBeenCalled()
    })

    symlinkTest('rejects a symlinked storage directory before stopping containers', async () => {
      await tenant.createTenant('myapp', 'https://myapp.example.test')
      const storage = path.join(project, 'volumes', 'storage', 'myapp')
      fs.rmSync(storage, { recursive: true })
      fs.symlinkSync(path.join(project, 'tenants'), storage, 'dir')
      await expect(tenant.deleteTenant('myapp', true)).rejects.toThrow()
      expect(docker.stopTenantContainers).not.toHaveBeenCalled()
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
    })

    symlinkTest('rejects symlinked config files', async () => {
      await tenant.createTenant('myapp', 'https://myapp.example.test')
      const config = path.join(project, 'tenants', 'myapp', 'config.json')
      fs.unlinkSync(config)
      fs.symlinkSync(path.join(project, 'outside'), config)
      expect(() => tenant.readTenantConfig('myapp')).toThrow()
    })

    symlinkTest('rejects a symlinked tenant root and nginx file', async () => {
      const external = path.join(project, 'outside')
      fs.mkdirSync(external)
      fs.symlinkSync(external, path.join(project, 'tenants'), 'dir')
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow()
      expect(db.createTenantDatabase).not.toHaveBeenCalled()
      fs.unlinkSync(path.join(project, 'tenants'))
      fs.mkdirSync(path.join(project, 'nginx', 'conf.d'), { recursive: true })
      fs.symlinkSync(path.join(external, 'target'), path.join(project, 'nginx', 'conf.d', 'myapp.conf'))
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow()
      expect(fs.readdirSync(external)).toEqual([])
    })

    it('rolls back only newly created resources when initialization fails', async () => {
      const original = new Error('initialization error')
      db.initTenantDatabase.mockRejectedValue(original)
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toMatchObject({
        cause: original, message: expect.stringContaining('database initialization'),
      })
      expect(db.dropTenantDatabase).toHaveBeenCalledWith('tenant_myapp')
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp'))).toBe(false)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(false)
    })

    it('preserves pre-existing storage during rollback', async () => {
      const storage = path.join(project, 'volumes', 'storage', 'myapp')
      fs.mkdirSync(storage, { recursive: true })
      fs.writeFileSync(path.join(storage, 'keep'), 'safe')
      db.initTenantDatabase.mockRejectedValue(new Error('failure'))
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow()
      expect(fs.readFileSync(path.join(storage, 'keep'), 'utf8')).toBe('safe')
    })

    it('preserves data and reports both failures if container rollback fails', async () => {
      const original = new Error('start failed')
      const rollbackError = new Error('Docker unavailable')
      docker.startTenantContainers.mockImplementation(async (_cfg, onCreated) => {
        onCreated('created-container')
        throw original
      })
      docker.stopContainers.mockRejectedValue(rollbackError)
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toMatchObject({
        cause: original, message: expect.stringMatching(/container startup.*Rollback incomplete: containers/),
        rollbackErrors: expect.arrayContaining([expect.objectContaining({ stage: 'containers', cause: rollbackError })]),
      })
      expect(docker.stopContainers).toHaveBeenCalledWith(['created-container'])
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(true)
    })

    it('preserves data when a container creation response is lost', async () => {
      docker.startTenantContainers.mockRejectedValue(new Error('connection lost'))
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow(/container creation outcome unknown/)
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(true)
    })

    it('retains the original and rollback database errors', async () => {
      const original = new Error('init failed')
      const rollbackError = new Error('drop failed')
      db.initTenantDatabase.mockRejectedValue(original)
      db.dropTenantDatabase.mockRejectedValue(rollbackError)
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toMatchObject({
        cause: original, rollbackErrors: [{ stage: 'database', cause: rollbackError }],
      })
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
    })

    it('rejects concurrent operations for the same tenant', async () => {
      let release!: () => void
      db.createTenantDatabase.mockImplementation(() => new Promise<void>((resolve) => { release = resolve }))
      const create = tenant.createTenant('myapp', 'https://myapp.example.test')
      await expect(tenant.deleteTenant('myapp', true)).rejects.toThrow(/already in progress/)
      release()
      await expect(create).resolves.toBeDefined()
    })

    it('keeps state when database creation outcome is uncertain', async () => {
      db.createTenantDatabase.mockRejectedValue(new Error('connection lost'))
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow(/database creation outcome unknown/)
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
    })

    it('removes created containers but preserves data when nginx write outcome is unknown', async () => {
      nginx.writeTenantNginxConf.mockImplementation(() => { throw new Error('nginx write failed') })
      await expect(tenant.createTenant('myapp', 'https://myapp.example.test')).rejects.toThrow(/nginx configuration outcome unknown/)
      expect(docker.stopContainers).toHaveBeenCalledWith(['created-container'])
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(true)
    })

    it('does not delete data if Docker fails during deletion', async () => {
      await tenant.createTenant('myapp', 'https://myapp.example.test')
      docker.stopTenantContainers.mockRejectedValue(new Error('Docker unavailable'))
      await expect(tenant.deleteTenant('myapp', true)).rejects.toThrow(/container removal/)
      expect(db.dropTenantDatabase).not.toHaveBeenCalled()
      expect(nginx.removeTenantNginxConf).not.toHaveBeenCalled()
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(true)
    })

    it('does not remove storage or tenant configuration if database deletion fails', async () => {
      await tenant.createTenant('myapp', 'https://myapp.example.test')
      db.dropTenantDatabase.mockRejectedValue(new Error('database unavailable'))
      await expect(tenant.deleteTenant('myapp', true)).rejects.toThrow(/database removal/)
      expect(fs.existsSync(path.join(project, 'tenants', 'myapp', 'config.json'))).toBe(true)
      expect(fs.existsSync(path.join(project, 'volumes', 'storage', 'myapp'))).toBe(true)
    })
  })

  it('replaces hyphens with underscores', () => {
    expect(tenantDbName('my-app')).toBe('tenant_my_app')
    expect(tenantDbName('a-b-c')).toBe('tenant_a_b_c')
  })

  it('handles names with trailing digits', () => {
    expect(tenantDbName('project123')).toBe('tenant_project123')
  })

  it('handles names with mixed hyphens and digits', () => {
    expect(tenantDbName('client-2')).toBe('tenant_client_2')
  })

  it('handles a name with multiple consecutive hyphens', () => {
    expect(tenantDbName('a--b')).toBe('tenant_a__b')
  })
})
