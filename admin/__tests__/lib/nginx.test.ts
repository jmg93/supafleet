import path from 'path'

// Mock fs before importing the module under test
jest.mock('fs')
jest.mock('../../src/lib/tenant-filesystem', () => ({ requireTenantFilesystem: jest.fn() }))
import fs from 'fs'

import { writeTenantNginxConf, removeTenantNginxConf } from '../../src/lib/nginx'

const mockFs      = fs as jest.Mocked<typeof fs>
const PROJECT_DIR = '/project'
const CONF_DIR    = path.resolve(PROJECT_DIR, 'nginx', 'conf.d')

beforeEach(() => {
  process.env.PROJECT_DIR = PROJECT_DIR
  jest.resetAllMocks()
  mockFs.mkdirSync.mockReturnValue(undefined)
  mockFs.writeFileSync.mockReturnValue(undefined)
  mockFs.lstatSync.mockReturnValue({
    isSymbolicLink: () => false,
    isDirectory: () => true,
    isFile: () => true,
  } as fs.Stats)
  mockFs.unlinkSync.mockReturnValue(undefined)
})

// ── writeTenantNginxConf ─────────────────────────────────────────────────────

describe('writeTenantNginxConf', () => {
  it('checks the conf.d directory before writing', () => {
    writeTenantNginxConf('myapp', 'example.com')
    expect(mockFs.lstatSync).toHaveBeenCalledWith(CONF_DIR)
  })

  it('writes to the correct file path', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [filePath] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(filePath).toBe(path.join(CONF_DIR, 'myapp.conf'))
    expect(mockFs.writeFileSync).toHaveBeenCalledWith(filePath, expect.any(String), { flag: 'wx' })
  })

  it.each(['../outside', 'foo%2Fbar', 'foo\\bar', 'admin'])('rejects unsafe names: %s', (name) => {
    expect(() => writeTenantNginxConf(name, 'example.com')).toThrow()
    expect(() => removeTenantNginxConf(name)).toThrow()
    expect(mockFs.writeFileSync).not.toHaveBeenCalled()
    expect(mockFs.unlinkSync).not.toHaveBeenCalled()
  })

  it('rejects domain configuration injection', () => {
    expect(() => writeTenantNginxConf('myapp', 'example.com; include /tmp/x')).toThrow()
    expect(mockFs.writeFileSync).not.toHaveBeenCalled()
  })

  it('rejects symlinked directories and files', () => {
    mockFs.lstatSync.mockReturnValueOnce({
      isSymbolicLink: () => true,
      isDirectory: () => true,
      isFile: () => false,
    } as fs.Stats)
    expect(() => writeTenantNginxConf('myapp', 'example.com')).toThrow('Unsafe tenant directory')
    expect(mockFs.writeFileSync).not.toHaveBeenCalled()
  })

  it('sets server_name to <name>.<domain>', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('server_name myapp.example.com')
  })

  it('proxies /rest/v1/ to rest-<name>:3000', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('http://rest-myapp:3000')
    expect(content).toContain('location /rest/v1/')
  })

  it('proxies /auth/v1/ to auth-<name>:9999', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('http://auth-myapp:9999')
    expect(content).toContain('location /auth/v1/')
  })

  it('proxies /storage/v1/ to storage-<name>:5000', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('http://storage-myapp:5000')
    expect(content).toContain('location /storage/v1/')
  })

  it('proxies /graphql/v1 to rest-<name>:3000/rpc/graphql', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('/rpc/graphql')
    expect(content).toContain('location /graphql/v1')
  })

  it('uses a different tenant name correctly', () => {
    writeTenantNginxConf('client-two', 'acme.io')
    const [filePath, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(filePath).toBe(path.join(CONF_DIR, 'client-two.conf'))
    expect(content).toContain('server_name client-two.acme.io')
    expect(content).toContain('http://rest-client-two:3000')
  })

  it('preserves the external Host and HTTPS for all tenant upstreams', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    for (const header of [
      'proxy_set_header Host              $http_host;',
      'proxy_set_header X-Forwarded-Host  $http_host;',
      'proxy_set_header X-Forwarded-Proto https;',
      'proxy_set_header X-Forwarded-Port  $external_port;',
      'proxy_set_header X-Forwarded-For   $http_x_forwarded_for;',
    ]) {
      expect(content.split(header)).toHaveLength(5)
    }
    expect(content).not.toContain('$proxy_add_x_forwarded_for')
  })

  // Security-header assertions
  it('includes X-Content-Type-Options header', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('X-Content-Type-Options')
    expect(content).toContain('nosniff')
  })

  it('includes X-Frame-Options header', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('X-Frame-Options')
  })

  it('includes Content-Security-Policy header', () => {
    writeTenantNginxConf('myapp', 'example.com')
    const [, content] = (mockFs.writeFileSync as jest.Mock).mock.calls[0] as [string, string]
    expect(content).toContain('Content-Security-Policy')
  })
})

// ── removeTenantNginxConf ─────────────────────────────────────────────────────

describe('removeTenantNginxConf', () => {
  it('deletes the tenant conf file when it exists', () => {
    removeTenantNginxConf('myapp')
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(path.join(CONF_DIR, 'myapp.conf'))
  })

  it('does nothing when the file does not exist', () => {
    mockFs.lstatSync.mockImplementation((p) => {
      if (p === path.join(CONF_DIR, 'myapp.conf')) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return { isSymbolicLink: () => false, isDirectory: () => true } as fs.Stats
    })
    removeTenantNginxConf('myapp')
    expect(mockFs.unlinkSync).not.toHaveBeenCalled()
  })

  it('refuses to unlink a symlinked configuration', () => {
    mockFs.lstatSync.mockImplementation((p) => p === path.join(CONF_DIR, 'myapp.conf')
      ? { isSymbolicLink: () => true, isFile: () => false } as fs.Stats
      : { isSymbolicLink: () => false, isDirectory: () => true } as fs.Stats)
    expect(() => removeTenantNginxConf('myapp')).toThrow('Unsafe tenant file')
    expect(mockFs.unlinkSync).not.toHaveBeenCalled()
  })
})
