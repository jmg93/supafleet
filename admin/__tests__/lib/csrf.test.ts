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

  it('matches the actual Host including a non-standard port, not forwarding headers', () => {
    const req = new NextRequest('http://internal:3000/api/tenants', {
      method: 'POST',
      headers: {
        host: 'admin.example.test:8443',
        origin: 'https://admin.example.test:8443',
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'http',
      },
    })
    expect(hasValidOrigin(req)).toBe(true)
    const spoofed = new NextRequest('http://internal:3000/api/tenants', {
      method: 'POST',
      headers: {
        host: 'admin.example.test:8443',
        origin: 'https://attacker.example',
        'x-forwarded-host': 'attacker.example',
        'x-forwarded-proto': 'https',
      },
    })
    expect(hasValidOrigin(spoofed)).toBe(false)
  })

  it('rejects HTTP origins in production without trusting forwarded protocol', () => {
    const previousEnv = process.env
    try {
      Reflect.set(process, 'env', { ...previousEnv, NODE_ENV: 'production', ADMIN_ORIGIN: 'https://admin.example.test' })
      const req = new NextRequest('http://internal:3000/api/tenants', {
        method: 'POST',
        headers: {
          host: 'admin.example.test',
          origin: 'http://admin.example.test',
          'x-forwarded-proto': 'https',
        },
      })

      expect(hasValidOrigin(req)).toBe(false)
      expect(hasValidOrigin(request('https://admin.example.test'))).toBe(true)
    } finally {
      Reflect.set(process, 'env', previousEnv)
    }
  })

  it('requires the configured private HTTPS origin including its port', () => {
    const previousEnv = process.env
    try {
      Reflect.set(process, 'env', { ...previousEnv, NODE_ENV: 'production', ADMIN_ORIGIN: 'https://admin.example.test:8443' })
      const req = new NextRequest('http://internal:3000/api/tenants', {
        method: 'POST',
        headers: { host: 'admin.example.test:8443', origin: 'https://admin.example.test:8443' },
      })
      expect(hasValidOrigin(req)).toBe(true)
      const wrongHost = new NextRequest('http://internal:3000/api/tenants', {
        method: 'POST',
        headers: { host: 'attacker.example', origin: 'https://attacker.example', 'x-forwarded-host': 'admin.example.test:8443' },
      })
      expect(hasValidOrigin(wrongHost)).toBe(false)
    } finally {
      Reflect.set(process, 'env', previousEnv)
    }
  })
})
