/**
 * Tests for POST /api/auth/login
 *
 * Covers authentication, origin checks, and concurrent verification limits.
 */

import { NextRequest } from 'next/server'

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

function makeReq(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/auth/login', {
    method:  'POST',
    headers: {
      host: 'localhost',
      origin: 'http://localhost',
      'content-type': 'application/json',
    },
    body:    JSON.stringify(body),
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const readyState = { setupComplete: true, adminPasswordHash: '$2b$10$hash' }

// ── Setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks()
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
  it('returns 401 on wrong password', async () => {
    mockVerify.mockResolvedValue(false)
    const res = await POST(makeReq({ password: 'bad' }))
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.error).toMatch(/invalid password/i)
  })

  it('does not globally block login after repeated failures', async () => {
    mockVerify.mockResolvedValue(false)
    for (let i = 0; i < 6; i++) {
      expect((await POST(makeReq({ password: 'bad' }))).status).toBe(401)
    }
    mockVerify.mockResolvedValue(true)
    expect((await POST(makeReq({ password: 'correct' }))).status).toBe(200)
  })

  it('limits concurrent verification without affecting another active login', async () => {
    const first = deferred<boolean>()
    const second = deferred<boolean>()
    const third = deferred<boolean>()
    const bothStarted = deferred<void>()
    const thirdStarted = deferred<void>()
    let thirdLogin: Promise<{ status: number }> | undefined
    mockVerify.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => {
      bothStarted.resolve()
      return second.promise
    })

    const firstLogin = POST(makeReq({ password: 'first' }))
    const secondLogin = POST(makeReq({ password: 'second' }))
    try {
      await Promise.race([
        bothStarted.promise,
        secondLogin.then(() => { throw new Error('Second verification did not start') }),
      ])
      const saturated = await POST(makeReq({ password: 'third' }))
      expect(saturated.status).toBe(503)
      expect(mockVerify).toHaveBeenCalledTimes(2)

      first.resolve(true)
      expect((await firstLogin).status).toBe(200)
      mockVerify.mockImplementationOnce(() => {
        thirdStarted.resolve()
        return third.promise
      })
      thirdLogin = POST(makeReq({ password: 'third' }))
      await Promise.race([
        thirdStarted.promise,
        thirdLogin.then(() => { throw new Error('Third verification did not start') }),
      ])
      expect(mockVerify).toHaveBeenCalledTimes(3)
      expect((await POST(makeReq({ password: 'fourth' }))).status).toBe(503)
      expect(mockVerify).toHaveBeenCalledTimes(3)

      third.resolve(false)
      second.resolve(false)
      expect((await thirdLogin).status).toBe(401)
      expect((await secondLogin).status).toBe(401)
    } finally {
      first.resolve(false)
      second.resolve(false)
      third.resolve(false)
      await Promise.allSettled([firstLogin, secondLogin, ...(thirdLogin ? [thirdLogin] : [])])
    }
  })

  it.each(['rejects', 'throws'])('releases capacity when bcrypt %s', async (failure) => {
    const error = new Error('simulated bcrypt failure')
    if (failure === 'rejects') mockVerify.mockRejectedValueOnce(error)
    else mockVerify.mockImplementationOnce(() => { throw error })
    await expect(POST(makeReq({ password: 'bad' }))).rejects.toBe(error)
    const first = deferred<boolean>()
    const second = deferred<boolean>()
    const bothStarted = deferred<void>()
    mockVerify.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => {
      bothStarted.resolve()
      return second.promise
    })
    const firstLogin = POST(makeReq({ password: 'first' }))
    const secondLogin = POST(makeReq({ password: 'second' }))
    try {
      await Promise.race([
        bothStarted.promise,
        secondLogin.then(() => { throw new Error('Second verification did not start') }),
      ])
      first.resolve(true)
      second.resolve(false)
      expect((await firstLogin).status).toBe(200)
      expect((await secondLogin).status).toBe(401)
    } finally {
      first.resolve(false)
      second.resolve(false)
      await Promise.allSettled([firstLogin, secondLogin])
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
