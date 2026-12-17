import { NextRequest, NextResponse } from 'next/server'
import { isAuthenticated } from '@/lib/auth'
import { listTenants, createTenant, publicTenant, publicContainers, validateTenantName, TenantInputError, TenantOperationError } from '@/lib/tenant'
import { hasValidOrigin } from '@/lib/csrf'
import { TenantFilesystemUnavailableError } from '@/lib/tenant-filesystem'

export async function GET() {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const tenants = await listTenants()
    return NextResponse.json(tenants.map(({ name, dbName, siteUrl, createdAt, containers }) => (
      { name, dbName, siteUrl, createdAt, containers: publicContainers(containers) }
    )))
  } catch (error) {
    if (error instanceof TenantFilesystemUnavailableError) return NextResponse.json({ error: error.message }, { status: 503 })
    throw error
  }
}

export async function POST(req: NextRequest) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }
  try {
    const { name, siteUrl } = body as { name?: unknown; siteUrl?: unknown }
    validateTenantName(name)
    const domain = process.env.DOMAIN ?? 'localhost'
    const resolvedUrl = siteUrl === undefined || siteUrl === '' ? `${domain === 'localhost' ? 'http' : 'https'}://${name}.${domain}` : siteUrl
    if (typeof resolvedUrl !== 'string') throw new TenantInputError('Invalid tenant site URL.')
    const config = await createTenant(name, resolvedUrl)
    return NextResponse.json(publicTenant(config), { status: 201 })
  } catch (err: unknown) {
    if (err instanceof TenantInputError) return NextResponse.json({ error: err.message }, { status: 400 })
    if (err instanceof TenantFilesystemUnavailableError) return NextResponse.json({ error: err.message }, { status: 503 })
    if (err instanceof TenantOperationError) return NextResponse.json({ error: err.message }, { status: 500 })
    return NextResponse.json({ error: 'Provisioning failed.' }, { status: 500 })
  }
}
