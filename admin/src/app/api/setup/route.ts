import { NextRequest, NextResponse } from 'next/server'
import { hashPassword, createSessionToken, sessionCookieOptions } from '@/lib/auth'
import { createInitialState, SetupConflictError, StateUnavailableError } from '@/lib/state'
import { hasValidOrigin } from '@/lib/csrf'
import crypto from 'crypto'

export async function POST(req: NextRequest) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  if (typeof body !== 'object' || body === null) {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const password = 'password' in body ? body.password : undefined
  if (typeof password !== 'string' || password.length < 8) {
    return NextResponse.json({ error: 'Password must be at least 8 characters.' }, { status: 400 })
  }

  try {
    await createInitialState(async () => ({
      setupComplete: true,
      adminPasswordHash: await hashPassword(password),
      sessionSecret: crypto.randomBytes(32).toString('hex'),
    }))
  } catch (error) {
    if (error instanceof SetupConflictError) {
      return NextResponse.json({ error: 'Already set up.' }, { status: 409 })
    }
    if (error instanceof StateUnavailableError) {
      console.error('Initial setup could not secure persistent state.', error)
      return NextResponse.json({ error: 'Secure state storage is unavailable.' }, { status: 503 })
    }
    throw error
  }

  const token = createSessionToken()
  const res   = NextResponse.json({ ok: true })
  res.cookies.set(sessionCookieOptions(token))
  return res
}
