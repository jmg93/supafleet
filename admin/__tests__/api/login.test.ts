/**
 * Tests for POST /api/auth/login
 *
 * Covers the happy path, bad-password rejection, setup-guard, and rate-limit
 * behaviour added in Phase 7.
 */

import { NextRequest } from 'next/server'
import { _resetStore } from '@/lib/rate-limit'

// ── Module mocks ─────────────────────────────────────────────────────────────

const mockReadState  = jest.fn()
const mockVerify     = jest.fn()
const mockCreateToken = jest.fn(() => 'tok-abc')
const mockCookieOpts  = jest.fn((_t?: unknown) => ({ name: 'session', value: 'tok-abc' }))

jest.mock('@/lib/state', () => ({ readState: () => mockReadState() }))
jest.mock('@/lib/auth', () => ({
  verifyPassword:       (p: unknown, h: unknown) => mockVerify(p, h),
  createSessionToken:   () => mockCreateToken(),
  sessionCookieOptions: (t: unknown) => mockCookieOpts(t),
}))

// Import the route **after** mocks are in place.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/auth/login/route') as typeof import('@/app/api/auth/login/route')

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeReq(body: Record<string, unknown>, ip = '1.2.3.4'): NextRequest {
  return new NextRequest('http://localhost/api/auth/login', {
    method:  'POST',
    headers: {
      host: 'localhost',
      origin: 'http://localhost',
      'content-type': 'application/json',
      'x-forwarded-for': ip,
      'x-real-ip': ip,
    },
    body:    JSON.stringify(body),
  })
}

const readyState = { setupComplete: true, adminPasswordHash: '$2b$10$hash' }

// ── Setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks()
  _resetStore()
  mockReadState.mockReturnValue(readyState)
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/auth/login', () => {
  // Setup guard
  it('returns 400 when setup is not complete', async () => {
    mockReadState.mockReturnValue({ setupComplete: false })
    const res = await POST(makeReq({ password: 'x' }))
    expect(res.status).toBe(400)
  })

  // Happy path
  it('returns 200 and sets a session cookie on correct password', async () => {
    mockVerify.mockResolvedValue(true)
    const res = await POST(makeReq({ password: 'correct' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(mockCreateToken).toHaveBeenCalledTimes(1)
    expect(mockCookieOpts).toHaveBeenCalledWith('tok-abc')
  })

  // Wrong password
  it('returns 401 on wrong password (below limit)', async () => {
    mockVerify.mockResolvedValue(false)
    const res = await POST(makeReq({ password: 'bad' }))
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.error).toMatch(/invalid password/i)
  })

  // Rate limiting — exceeded
  it('returns 429 after too many failed attempts', async () => {
    mockVerify.mockResolvedValue(false)

    // Exhaust the 5 default attempts.
    for (let i = 0; i < 5; i++) {
      await POST(makeReq({ password: 'bad' }, '5.5.5.5'))
    }

    // The 6th attempt should be blocked.
    const res = await POST(makeReq({ password: 'bad' }, '5.5.5.5'))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBeTruthy()
    const body = await res.json()
    expect(body.error).toMatch(/too many/i)
  })

  // Forwarding headers are not trusted as client IPs.
  it('does not let spoofed forwarding headers bypass the rate limit', async () => {
    mockVerify.mockResolvedValue(false)

    for (let i = 0; i < 6; i++) {
      await POST(makeReq({ password: 'bad' }, `10.0.0.${i + 1}`))
    }

    mockVerify.mockResolvedValue(true)
    const res = await POST(makeReq({ password: 'correct' }, '192.168.1.99'))
    expect(res.status).toBe(429)
  })

  // Rate limiting — cleared on success
  it('clears rate-limit history after a successful login', async () => {
    mockVerify.mockResolvedValue(false)

    // Build up 4 failures (below the 5-attempt limit).
    for (let i = 0; i < 4; i++) {
      await POST(makeReq({ password: 'bad' }, '7.7.7.7'))
    }

    // Now login successfully.
    mockVerify.mockResolvedValue(true)
    const okRes = await POST(makeReq({ password: 'correct' }, '7.7.7.7'))
    expect(okRes.status).toBe(200)

    // The counter should be reset — we can fail 4 more times without being limited.
    mockVerify.mockResolvedValue(false)
    for (let i = 0; i < 4; i++) {
      const res = await POST(makeReq({ password: 'bad' }, '7.7.7.7'))
      expect(res.status).toBe(401)
    }
  })

  it('rejects requests without a same-origin Origin header', async () => {
    const req = new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { host: 'localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'correct' }),
    })
    mockVerify.mockResolvedValue(true)
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(mockVerify).not.toHaveBeenCalled()
  })

  it('rejects an Origin from another host', async () => {
    const req = new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      headers: {
        host: 'localhost',
        origin: 'https://attacker.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ password: 'correct' }),
    })
    mockVerify.mockResolvedValue(true)
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(mockVerify).not.toHaveBeenCalled()
  })
})
