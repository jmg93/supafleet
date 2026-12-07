import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { readState } from '@/lib/state'

export const dynamic = 'force-dynamic'

// Read-only status used by middleware; never returns state or token contents.
export async function GET() {
  const state = readState()
  if (!state) return response('uninitialized', 404)
  if (!(await getSession())) return response('unauthenticated', 401)
  return response('authenticated', 204)
}

function response(status: string, statusCode: number): NextResponse {
  return new NextResponse(null, {
    status: statusCode,
    headers: {
      'cache-control': 'no-store',
      'x-supafleet-session-check': status,
    },
  })
}
