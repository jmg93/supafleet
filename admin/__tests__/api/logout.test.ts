import { NextRequest } from 'next/server'

const mockCookieOptions = jest.fn()

jest.mock('@/lib/auth', () => ({
  sessionCookieOptions: (...args: unknown[]) => mockCookieOptions(...args),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/auth/logout/route') as
  typeof import('@/app/api/auth/logout/route')

function request(origin?: string, cookie?: string): NextRequest {
  const headers: Record<string, string> = { host: 'admin.example.test' }
  if (origin) headers.origin = origin
  if (cookie) headers.cookie = cookie
  return new NextRequest('https://admin.example.test/api/auth/logout', {
    method: 'POST',
    headers,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  mockCookieOptions.mockReturnValue({
    name: 'smdb_session',
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: true,
    maxAge: 0,
  })
})

describe('POST /api/auth/logout', () => {
  it('clears the session cookie with the shared cookie attributes', async () => {
    const response = await POST(request('https://admin.example.test', 'smdb_session=expired-or-invalid'))
    expect(response.status).toBe(200)
    expect(mockCookieOptions).toHaveBeenCalledWith('', 0)
    expect(response.cookies.set).toHaveBeenCalledWith(mockCookieOptions.mock.results[0].value)
  })

  it('rejects requests without a valid Origin', async () => {
    const response = await POST(request())
    expect(response.status).toBe(403)
    expect(mockCookieOptions).not.toHaveBeenCalled()
  })
})
