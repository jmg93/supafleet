import { NextRequest, NextResponse } from 'next/server'
import { configuredAdminOrigin } from './lib/admin-origin'

const SESSION_CHECK_PATH = '/api/auth/session-check'
const SESSION_CHECK_HEADER = 'x-supafleet-session-check'

// These routes are public by design. Setup access is handled separately and only before state exists.
const PUBLIC_API_REQUESTS = new Set([
  'GET /api/health',
  'POST /api/auth/login',
  'POST /api/auth/logout',
])

type SessionStatus = 'authenticated' | 'unauthenticated' | 'uninitialized' | 'unavailable'

function redirectTo(path: string, req: NextRequest) {
  const origin = process.env.NODE_ENV === 'production' ? configuredAdminOrigin() : req.url
  if (!origin) return new NextResponse('Admin HTTPS origin is not configured.', { status: 503 })
  return NextResponse.redirect(new URL(path, origin))
}

async function getSessionStatus(req: NextRequest): Promise<SessionStatus> {
  const port = process.env.PORT ?? '3000'
  try {
    // Next 14 middleware runs on Edge, so state-file and JWT checks run in the local Node route.
    const response = await fetch(`http://127.0.0.1:${port}${SESSION_CHECK_PATH}`, {
      headers: { cookie: req.headers.get('cookie') ?? '' },
      cache: 'no-store',
      redirect: 'manual',
    })
    const status = response.headers.get(SESSION_CHECK_HEADER)
    if (response.status === 204 && status === 'authenticated') return 'authenticated'
    if (response.status === 401 && status === 'unauthenticated') return 'unauthenticated'
    if (response.status === 404 && status === 'uninitialized') return 'uninitialized'
    console.error(`Session check failed with status ${response.status}.`)
    return 'unavailable'
  } catch (error) {
    console.error('Could not reach the local session validator.', error)
    return 'unavailable'
  }
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl
  const method = req.method.toUpperCase()

  if (
    (pathname === SESSION_CHECK_PATH && method === 'GET') ||
    PUBLIC_API_REQUESTS.has(`${method} ${pathname}`) ||
    (pathname === '/login' && method === 'GET')
  ) {
    return NextResponse.next()
  }

  if (
    (pathname === '/setup' && method === 'GET') ||
    (pathname === '/api/setup' && method === 'POST')
  ) {
    const status = await getSessionStatus(req)
    if (status === 'uninitialized') return NextResponse.next()
    if (pathname === '/setup') {
      if (status === 'authenticated') {
        return redirectTo('/dashboard', req)
      }
      if (status === 'unauthenticated') {
        return redirectTo('/login', req)
      }
    } else if (status === 'authenticated' || status === 'unauthenticated') {
      return NextResponse.json({ error: 'Already set up.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Session state is unavailable.' }, { status: 503 })
  }

  const status = await getSessionStatus(req)
  if (status === 'authenticated') return NextResponse.next()

  if (pathname.startsWith('/api/')) {
    if (status === 'uninitialized') {
      return NextResponse.json({ error: 'Not set up yet.' }, { status: 401 })
    }
    if (status === 'unavailable') {
      return NextResponse.json({ error: 'Session state is unavailable.' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (status === 'uninitialized') {
    return redirectTo('/setup', req)
  }
  if (status === 'unavailable') {
    return new NextResponse('Session state is unavailable.', { status: 503 })
  }
  return redirectTo('/login', req)
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
