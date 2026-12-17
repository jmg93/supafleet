import { NextRequest, NextResponse } from 'next/server'
import { verifyPassword, createSessionToken, sessionCookieOptions } from '@/lib/auth'
import { readState } from '@/lib/state'
import { hasValidOrigin } from '@/lib/csrf'

// This limit coordinates only this Node process and resets when it restarts.
const MAX_CONCURRENT_VERIFICATIONS = 2
let activeVerifications = 0

export async function POST(req: NextRequest) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }

  const state = readState()
  if (!state?.setupComplete) {
    return NextResponse.json({ error: 'Not set up yet.' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const password = typeof body === 'object' && body !== null && 'password' in body
    ? body.password
    : undefined
  if (typeof password !== 'string') {
    return NextResponse.json({ error: 'Invalid password.' }, { status: 401 })
  }

  if (activeVerifications >= MAX_CONCURRENT_VERIFICATIONS) {
    return NextResponse.json({ error: 'Authentication is temporarily unavailable. Try again later.' }, { status: 503 })
  }

  activeVerifications += 1
  let ok: boolean
  try {
    ok = await verifyPassword(password, state.adminPasswordHash)
  } finally {
    activeVerifications -= 1
  }

  if (!ok) return NextResponse.json({ error: 'Invalid password.' }, { status: 401 })

  const token = createSessionToken()
  const res   = NextResponse.json({ ok: true })
  res.cookies.set(sessionCookieOptions(token))
  return res
}
