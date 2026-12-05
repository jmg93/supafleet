import { NextRequest, NextResponse } from 'next/server'
import { verifyPassword, createSessionToken, sessionCookieOptions } from '@/lib/auth'
import { readState } from '@/lib/state'
import { recordFailedAttempt, clearAttempts, isLimited } from '@/lib/rate-limit'
import { hasValidOrigin } from '@/lib/csrf'

export async function POST(req: NextRequest) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }

  const state = readState()
  if (!state?.setupComplete) {
    return NextResponse.json({ error: 'Not set up yet.' }, { status: 400 })
  }

  // No trusted socket IP or proxy is configured, so all clients share this limit.
  // Do not key the limiter on client-controlled forwarding headers.
  const rateLimitKey = 'all-clients'

  // Pre-flight check — reject immediately if already over the limit (avoids
  // running bcrypt on every blocked request, which is expensive by design).
  const preCheck = isLimited(rateLimitKey)
  if (preCheck.limited) {
    return NextResponse.json(
      { error: 'Too many failed login attempts. Try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(preCheck.retryAfter) },
      },
    )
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
  const ok = typeof password === 'string' && await verifyPassword(password, state.adminPasswordHash)

  if (!ok) {
    const result = recordFailedAttempt(rateLimitKey)
    const res = NextResponse.json({ error: 'Invalid password.' }, { status: 401 })
    if (result.limited) {
      // Just tipped over — switch to 429 for this response too.
      return NextResponse.json(
        { error: 'Too many failed login attempts. Try again later.' },
        {
          status: 429,
          headers: { 'Retry-After': String(result.retryAfter) },
        },
      )
    }
    return res
  }

  // Success — clear any accumulated failures so the user isn't penalised for
  // having previously mistyped their password.
  clearAttempts(rateLimitKey)

  const token = createSessionToken()
  const res   = NextResponse.json({ ok: true })
  res.cookies.set(sessionCookieOptions(token))
  return res
}
