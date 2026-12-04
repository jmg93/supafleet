import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { cookies } from 'next/headers'
import { getSessionSecret, readState } from './state'

export const SESSION_COOKIE_NAME = 'smdb_session'
const SESSION_MAX_AGE = 60 * 60 * 12
const SESSION_EXPIRY = '12h'

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12)
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

export function createSessionToken(): string {
  return jwt.sign({ admin: true }, getSessionSecret(), {
    expiresIn: SESSION_EXPIRY,
    algorithm: 'HS256',
  })
}

export function verifySessionToken(token: string): boolean {
  try {
    const payload = jwt.verify(token, getSessionSecret(), {
      algorithms: ['HS256'],
    })
    return typeof payload === 'object' && payload !== null && payload.admin === true
  } catch {
    return false
  }
}

export async function getSession(): Promise<boolean> {
  const store = await cookies()
  const token = store.get(SESSION_COOKIE_NAME)?.value
  if (!token) return false
  return verifySessionToken(token)
}

export function sessionCookieOptions(token: string, maxAge = SESSION_MAX_AGE) {
  return {
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge,
  }
}

export async function isAuthenticated(): Promise<boolean> {
  const state = readState()
  if (!state?.setupComplete) return false
  return getSession()
}
