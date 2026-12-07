import { NextRequest } from 'next/server'
import { middleware } from '../src/middleware'

const mockFetch = jest.fn()

function sessionResponse(status: number, result?: string) {
  const headers = new Map<string, string>()
  if (result) headers.set('x-supafleet-session-check', result)
  return {
    status,
    headers,
  }
}

function request(path: string, method = 'GET', cookie?: string): NextRequest {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost${path}`, { method, headers })
}

describe('middleware session checks', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = mockFetch as typeof fetch
  })

  it('does not allow a fake cookie to access protected pages', async () => {
    mockFetch.mockResolvedValue(sessionResponse(401, 'unauthenticated'))
    const response = await middleware(request('/dashboard', 'GET', 'smdb_session=fake'))
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('http://localhost/login')
    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:3000/api/auth/session-check',
      expect.objectContaining({ headers: { cookie: 'smdb_session=fake' } }),
    )
  })

  it('allows a verified session through to a protected page', async () => {
    mockFetch.mockResolvedValue(sessionResponse(204, 'authenticated'))
    const response = await middleware(request('/dashboard', 'GET', 'smdb_session=valid'))
    expect(response.status).toBe(200)
  })

  it('redirects to setup only when persistent state is absent', async () => {
    mockFetch.mockResolvedValue(sessionResponse(404, 'uninitialized'))
    const response = await middleware(request('/dashboard'))
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('http://localhost/setup')
  })

  it('does not allow setup when state cannot be validated', async () => {
    mockFetch.mockResolvedValue(sessionResponse(500))
    const response = await middleware(request('/setup'))
    expect(response.status).toBe(503)
  })

  it('does not treat an unrelated internal 404 as missing state', async () => {
    mockFetch.mockResolvedValue(sessionResponse(404))
    const response = await middleware(request('/setup'))
    expect(response.status).toBe(503)
  })

  it('uses the configured HTTPS origin even when proxy headers are forged', async () => {
    mockFetch.mockResolvedValue(sessionResponse(401, 'unauthenticated'))
    const req = new NextRequest('http://internal:3000/dashboard', {
      headers: {
        host: 'admin.example.test:8443',
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'http',
      },
    })
    const previousEnv = process.env
    try {
      Reflect.set(process, 'env', { ...previousEnv, NODE_ENV: 'production', ADMIN_ORIGIN: 'https://admin.example.test:8443' })
      const response = await middleware(req)
      expect(response.headers.get('location')).toBe('https://admin.example.test:8443/login')
    } finally {
      Reflect.set(process, 'env', previousEnv)
    }
  })

  it('fails closed when the production admin origin is absent', async () => {
    mockFetch.mockResolvedValue(sessionResponse(401, 'unauthenticated'))
    const previousEnv = process.env
    try {
      Reflect.set(process, 'env', { ...previousEnv, NODE_ENV: 'production', ADMIN_ORIGIN: '' })
      expect((await middleware(request('/dashboard'))).status).toBe(503)
    } finally {
      Reflect.set(process, 'env', previousEnv)
    }
  })
})
