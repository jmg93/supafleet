import { NextRequest, NextResponse } from 'next/server'
import { sessionCookieOptions } from '@/lib/auth'
import { hasValidOrigin } from '@/lib/csrf'

export async function POST(req: NextRequest) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }

  const res = NextResponse.json({ ok: true })
  res.cookies.set(sessionCookieOptions('', 0))
  return res
}
