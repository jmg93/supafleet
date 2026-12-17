import { NextRequest, NextResponse } from 'next/server'
import { isAuthenticated } from '@/lib/auth'
import { readTenantConfig, deleteTenant, publicTenant, publicContainers, TenantInputError, TenantOperationError } from '@/lib/tenant'
import { getTenantStatus } from '@/lib/docker'
import { hasValidOrigin } from '@/lib/csrf'
import { TenantFilesystemUnavailableError } from '@/lib/tenant-filesystem'

type Params = { params: Promise<{ name: string }> }

export async function GET(_req: NextRequest, { params }: Params) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { name } = await params
  try {
    const cfg = readTenantConfig(name)
    if (!cfg) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const containers = await getTenantStatus(name)
    return NextResponse.json({ ...publicTenant(cfg), containers: publicContainers(containers) })
  } catch (error) {
    if (error instanceof TenantInputError) return NextResponse.json({ error: error.message }, { status: 400 })
    if (error instanceof TenantFilesystemUnavailableError) return NextResponse.json({ error: error.message }, { status: 503 })
    return NextResponse.json({ error: 'Tenant lookup failed.' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  if (!hasValidOrigin(req)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 })
  }
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { name } = await params
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }
  const { dropDb = false } = body as { dropDb?: unknown }
  if (typeof dropDb !== 'boolean') return NextResponse.json({ error: 'Invalid dropDb value.' }, { status: 400 })
  try {
    await deleteTenant(name, dropDb)
    return NextResponse.json({ ok: true })
  } catch (error) {
    if (error instanceof TenantInputError) return NextResponse.json({ error: error.message }, { status: 400 })
    if (error instanceof TenantFilesystemUnavailableError) return NextResponse.json({ error: error.message }, { status: 503 })
    if (error instanceof TenantOperationError) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ error: 'Tenant deletion failed.' }, { status: 500 })
  }
}
