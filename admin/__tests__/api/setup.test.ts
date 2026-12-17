import { NextRequest } from 'next/server'

const mockCreateInitialState = jest.fn()
const mockHashPassword = jest.fn()
const mockCreateSessionToken = jest.fn()
const mockCookieOptions = jest.fn()

jest.mock('@/lib/state', () => {
  const actual = jest.requireActual('@/lib/state')
  return {
    ...actual,
    createInitialState: (...args: unknown[]) => mockCreateInitialState(...args),
  }
})

jest.mock('@/lib/auth', () => ({
  hashPassword: (...args: unknown[]) => mockHashPassword(...args),
  createSessionToken: () => mockCreateSessionToken(),
  sessionCookieOptions: (...args: unknown[]) => mockCookieOptions(...args),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/setup/route') as typeof import('@/app/api/setup/route')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { SetupConflictError } = require('@/lib/state') as typeof import('@/lib/state')

function makeReq(origin = 'https://admin.example.test'): NextRequest {
  return new NextRequest('https://admin.example.test/api/setup', {
    method: 'POST',
    headers: {
      host: 'admin.example.test',
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ password: 'a-secure-password' }),
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockHashPassword.mockResolvedValue('$2b$12$password-hash')
  mockCreateSessionToken.mockReturnValue('session-token')
  mockCookieOptions.mockReturnValue({ name: 'smdb_session', value: 'session-token' })
  mockCreateInitialState.mockImplementation(async (createState: () => Promise<unknown>) => {
    await createState()
  })
})

describe('POST /api/setup', () => {
  it('creates the first administrator and sets the session cookie', async () => {
    const response = await POST(makeReq())
    expect(response.status).toBe(200)
    expect(mockCreateInitialState).toHaveBeenCalledTimes(1)
    expect(mockCreateSessionToken).toHaveBeenCalledTimes(1)
    expect(mockCookieOptions).toHaveBeenCalledWith('session-token')
  })

  it('rejects repeated setup', async () => {
    mockCreateInitialState.mockRejectedValue(new SetupConflictError())
    const response = await POST(makeReq())
    expect(response.status).toBe(409)
  })

  it('allows only one of two concurrent setup requests', async () => {
    let setupStarted = false
    mockCreateInitialState.mockImplementation(async (createState: () => Promise<unknown>) => {
      if (setupStarted) throw new SetupConflictError()
      setupStarted = true
      await createState()
    })

    const responses = await Promise.all([POST(makeReq()), POST(makeReq())])
    expect(responses.map((response: { status: number }) => response.status).sort()).toEqual([200, 409])
  })

  it.each([
    ['missing', ''],
    ['incorrect', 'https://attacker.example'],
    ['invalid protocol', 'ftp://admin.example.test'],
  ])('rejects a %s Origin', async (_label, origin) => {
    const response = await POST(makeReq(origin))
    expect(response.status).toBe(403)
    expect(mockCreateInitialState).not.toHaveBeenCalled()
  })
})
