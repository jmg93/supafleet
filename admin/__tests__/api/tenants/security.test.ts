import { NextRequest } from 'next/server'
import { TenantFilesystemUnavailableError } from '@/lib/tenant-filesystem'

const mockAuth = jest.fn()
const mockCreate = jest.fn()
const mockList = jest.fn()
const mockRead = jest.fn()
const mockDelete = jest.fn()
const mockStatus = jest.fn()

jest.mock('@/lib/auth', () => ({ isAuthenticated: () => mockAuth() }))
jest.mock('@/lib/docker', () => ({ getTenantStatus: (...args: unknown[]) => mockStatus(...args) }))
jest.mock('@/lib/db', () => ({}))
jest.mock('@/lib/nginx', () => ({}))
jest.mock('@/lib/tenant', () => ({
  ...jest.requireActual('@/lib/tenant'),
  createTenant: (...args: unknown[]) => mockCreate(...args),
  listTenants: (...args: unknown[]) => mockList(...args),
  readTenantConfig: (...args: unknown[]) => mockRead(...args),
  deleteTenant: (...args: unknown[]) => mockDelete(...args),
}))

const collection = require('@/app/api/tenants/route') as typeof import('@/app/api/tenants/route')
const detail = require('@/app/api/tenants/[name]/route') as typeof import('@/app/api/tenants/[name]/route')
const params = { params: Promise.resolve({ name: 'myapp' }) }
const cfg = {
  name: 'myapp', dbName: 'tenant_myapp', siteUrl: 'https://myapp.example.test', createdAt: '2026-01-01',
  jwtSecret: 'synthetic-jwt-secret', anonKey: 'synthetic-anon-key',
  serviceRoleKey: 'synthetic-service-key', s3Key: 'synthetic-s3-key',
  s3Secret: 'synthetic-s3-secret', unexpected: 'synthetic-extra-secret',
}

function request(method: string, body?: unknown) {
  return new NextRequest('http://localhost/api/tenants', {
    method,
    headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  mockAuth.mockResolvedValue(true)
  mockCreate.mockResolvedValue(cfg)
  const containers = [{ name: 'auth', status: 'running', env: 'synthetic-container-secret' }]
  mockList.mockResolvedValue([{ ...cfg, containers }])
  mockRead.mockReturnValue(cfg)
  mockStatus.mockResolvedValue(containers)
  mockDelete.mockResolvedValue(undefined)
})

it('returns only allowed fields from create, list and detail APIs', async () => {
  const responses = [
    await collection.POST(request('POST', { name: 'myapp', siteUrl: cfg.siteUrl })),
    await collection.GET(),
    await detail.GET(request('GET'), params),
  ]
  expect(responses.map((response) => response.status)).toEqual([201, 200, 200])
  for (const response of responses) {
    const body = JSON.stringify(await response.json())
    expect(body).not.toContain('synthetic-')
    expect(body).not.toMatch(/jwtSecret|anonKey|serviceRoleKey|s3Key|s3Secret|unexpected/)
  }
})

it('reports the filesystem lockout without treating it as success', async () => {
  const error = new TenantFilesystemUnavailableError()
  mockList.mockRejectedValue(error)
  mockCreate.mockRejectedValue(error)
  mockRead.mockImplementation(() => { throw error })
  mockDelete.mockRejectedValue(error)
  const responses = [
    await collection.GET(),
    await collection.POST(request('POST', { name: 'myapp' })),
    await detail.GET(request('GET'), params),
    await detail.DELETE(request('DELETE', { dropDb: true }), params),
  ]
  expect(responses.map((response) => response.status)).toEqual([503, 503, 503, 503])
  for (const response of responses) expect((await response.json()).error).toBe(error.message)
})

it('rejects unauthenticated access without touching tenant operations', async () => {
  mockAuth.mockResolvedValue(false)
  expect((await collection.GET()).status).toBe(401)
  expect((await collection.POST(request('POST', { name: 'myapp' }))).status).toBe(401)
  expect((await detail.GET(request('GET'), params)).status).toBe(401)
  expect((await detail.DELETE(request('DELETE', { dropDb: true }), params)).status).toBe(401)
  expect(mockCreate).not.toHaveBeenCalled()
  expect(mockDelete).not.toHaveBeenCalled()
  expect(mockRead).not.toHaveBeenCalled()
})

it('rejects non-boolean destructive deletion options', async () => {
  const response = await detail.DELETE(request('DELETE', { dropDb: 'false' }), params)
  expect(response.status).toBe(400)
  expect(mockDelete).not.toHaveBeenCalled()
})

it('rejects malformed or invalid deletion bodies without deleting', async () => {
  for (const body of ['not-json', 'null', '[]']) {
    const req = new NextRequest('http://localhost/api/tenants/myapp', {
      method: 'DELETE', headers: { host: 'localhost', origin: 'http://localhost' }, body,
    })
    expect((await detail.DELETE(req, params)).status).toBe(400)
  }
  expect(mockDelete).not.toHaveBeenCalled()
})

it.each(['../outside', 'foo%2Fbar', 'foo/bar'])('rejects invalid names in create API: %s', async (name) => {
  expect((await collection.POST(request('POST', { name }))).status).toBe(400)
  expect(mockCreate).not.toHaveBeenCalled()
})
