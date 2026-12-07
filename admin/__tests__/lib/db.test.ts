const mockConnect = jest.fn()
const mockQuery = jest.fn()
const mockEnd = jest.fn()

jest.mock('pg', () => ({
  ...jest.requireActual('pg'),
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    query: mockQuery,
    end: mockEnd,
  })),
}))

import { createTenantDatabase, dropTenantDatabase } from '../../src/lib/db'

beforeEach(() => {
  jest.clearAllMocks()
  mockConnect.mockResolvedValue(undefined)
  mockQuery.mockResolvedValue(undefined)
  mockEnd.mockResolvedValue(undefined)
})

it('quotes valid database identifiers and parameterizes the value query', async () => {
  await createTenantDatabase('tenant_my_app')
  await dropTenantDatabase('tenant_my_app')
  expect(mockQuery).toHaveBeenCalledWith('CREATE DATABASE "tenant_my_app"')
  expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('datname = $1'), ['tenant_my_app'])
  expect(mockQuery).toHaveBeenCalledWith('DROP DATABASE IF EXISTS "tenant_my_app"')
  expect(mockEnd).toHaveBeenCalledTimes(2)
})

it.each(['postgres', 'tenant_foo"; DROP DATABASE postgres;--', 'tenant_../outside', 'tenant_foo\n'])(
  'rejects invalid database identifiers before connecting: %s',
  async (name) => {
    await expect(createTenantDatabase(name)).rejects.toThrow('Invalid tenant database identifier')
    await expect(dropTenantDatabase(name)).rejects.toThrow('Invalid tenant database identifier')
    expect(mockConnect).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
  },
)
