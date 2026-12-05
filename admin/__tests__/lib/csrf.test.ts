import { NextRequest } from 'next/server'
import { hasValidOrigin } from '../../src/lib/csrf'

function request(origin?: string): NextRequest {
  const headers: Record<string, string> = { host: 'admin.example.test' }
  if (origin) headers.origin = origin
  return new NextRequest('https://admin.example.test/api/tenants', {
    method: 'POST',
    headers,
  })
}

describe('hasValidOrigin', () => {
  it('accepts the HTTPS origin used behind a TLS-terminating proxy', () => {
    expect(hasValidOrigin(request('https://admin.example.test'))).toBe(true)
  })

  it('rejects a missing Origin header', () => {
    expect(hasValidOrigin(request())).toBe(false)
  })

  it('rejects an Origin with a different host', () => {
    expect(hasValidOrigin(request('https://attacker.example'))).toBe(false)
  })

  it('rejects an Origin path or opaque null origin', () => {
    expect(hasValidOrigin(request('https://admin.example.test/path'))).toBe(false)
    expect(hasValidOrigin(request('null'))).toBe(false)
  })
})
