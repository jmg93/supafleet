import jwt from 'jsonwebtoken'
import { cookies } from 'next/headers'
import {
  createSessionToken,
  getSession,
  hashPassword,
  sessionCookieOptions,
  verifyPassword,
  verifySessionToken,
} from '../../src/lib/auth'

const mockSessionSecret = 'test-session-secret-32-chars-long!!'
const mockGetSessionSecret = jest.fn(() => mockSessionSecret)

// Mock the Next.js server modules and state — not available in the test runner
jest.mock('next/headers')
jest.mock('../../src/lib/state', () => ({
  getSessionSecret: () => mockGetSessionSecret(),
  readState:        jest.fn(),
  isSetupComplete:  jest.fn(() => false),
}))

// ── hashPassword / verifyPassword ────────────────────────────────────────────

describe('hashPassword / verifyPassword', () => {
  it('verifies a correct password against its hash', async () => {
    const hash = await hashPassword('correct-horse-battery-staple')
    expect(await verifyPassword('correct-horse-battery-staple', hash)).toBe(true)
  })

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('right')
    expect(await verifyPassword('wrong', hash)).toBe(false)
  })

  it('rejects an empty password against a real hash', async () => {
    const hash = await hashPassword('secret')
    expect(await verifyPassword('', hash)).toBe(false)
  })

  it('generates a different bcrypt hash on every call (salt)', async () => {
    const [a, b] = await Promise.all([hashPassword('same'), hashPassword('same')])
    expect(a).not.toBe(b)
  })

  it('starts with the bcrypt identifier $2', async () => {
    const hash = await hashPassword('any')
    expect(hash).toMatch(/^\$2[aby]\$/)
  })
})

// ── sessionCookieOptions ─────────────────────────────────────────────────────

describe('sessionCookieOptions', () => {
  const TOKEN = 'eyJtest.token.here'
  const opts  = sessionCookieOptions(TOKEN)

  it('uses the correct cookie name', () => {
    expect(opts.name).toBe('smdb_session')
  })

  it('stores the provided token as the value', () => {
    expect(opts.value).toBe(TOKEN)
  })

  it('sets httpOnly to true', () => {
    expect(opts.httpOnly).toBe(true)
  })

  it('sets sameSite to lax', () => {
    expect(opts.sameSite).toBe('lax')
  })

  it('sets path to /', () => {
    expect(opts.path).toBe('/')
  })

  it('sets Secure only in production', () => {
    expect(opts.secure).toBe(false)
    const previousEnv = process.env
    try {
      Reflect.set(process, 'env', { ...previousEnv, NODE_ENV: 'production' })
      expect(sessionCookieOptions(TOKEN).secure).toBe(true)
    } finally {
      Reflect.set(process, 'env', previousEnv)
    }
  })

  it('expires in exactly 12 hours', () => {
    expect(opts.maxAge).toBe(60 * 60 * 12)
  })
})

describe('session validation', () => {
  const cookieStore = { get: jest.fn() }

  beforeEach(() => {
    cookieStore.get.mockReset()
    ;(cookies as jest.Mock).mockResolvedValue(cookieStore)
  })

  it('rejects a missing session cookie', async () => {
    cookieStore.get.mockReturnValue(undefined)
    await expect(getSession()).resolves.toBe(false)
  })

  it('rejects an invalid session cookie', async () => {
    cookieStore.get.mockReturnValue({ value: 'not-a-valid-token' })
    await expect(getSession()).resolves.toBe(false)
  })

  it('rejects an expired session cookie', async () => {
    const expiredToken = jwt.sign({ admin: true }, mockSessionSecret, { expiresIn: -1 })
    cookieStore.get.mockReturnValue({ value: expiredToken })
    await expect(getSession()).resolves.toBe(false)
  })

  it('accepts a signed, unexpired admin session cookie', async () => {
    cookieStore.get.mockReturnValue({ value: createSessionToken() })
    await expect(getSession()).resolves.toBe(true)
  })

  it('rejects a signed token without the admin claim', () => {
    const token = jwt.sign({ user: true }, mockSessionSecret, { expiresIn: '12h' })
    expect(verifySessionToken(token)).toBe(false)
  })

  it('rejects a token signed with an algorithm other than HS256', () => {
    const token = jwt.sign(
      { admin: true },
      mockSessionSecret,
      { expiresIn: '12h', algorithm: 'HS384' },
    )
    expect(verifySessionToken(token)).toBe(false)
  })

  it('rejects sessions when the persisted secret is unavailable', () => {
    mockGetSessionSecret.mockImplementation(() => {
      throw new Error('Missing persisted session secret.')
    })
    expect(verifySessionToken('any-token')).toBe(false)
    mockGetSessionSecret.mockReturnValue(mockSessionSecret)
  })
})
