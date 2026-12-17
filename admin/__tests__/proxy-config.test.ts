import fs from 'fs'
import path from 'path'

const yaml = require('js-yaml') as { load: (text: string) => unknown }
const root = path.resolve(__dirname, '..', '..')

type Service = {
  ports?: string[]
  volumes?: string[]
  networks?: string[] | Record<string, unknown>
  secrets?: string[]
  image?: string
  build?: string
}
type Compose = {
  services: Record<string, Service>
  networks: Record<string, { driver: string; driver_opts?: Record<string, string> }>
}
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const compose = yaml.load(read('docker-compose.yml')) as Compose

function networks(service: Service): string[] {
  return Array.isArray(service.networks) ? service.networks : Object.keys(service.networks ?? {})
}

describe('ingress configuration', () => {
  it('publishes only Caddy publicly and binds admin to IPv4 loopback', () => {
    expect(compose.services.caddy.ports).toEqual(['80:80', '443:443'])
    expect(compose.services.admin.ports).toEqual(['127.0.0.1:3000:3000'])
    expect(compose.services.nginx.ports).toBeUndefined()
    for (const [name, service] of Object.entries(compose.services)) {
      if (name !== 'caddy' && name !== 'admin') expect(service.ports).toBeUndefined()
    }
  })

  it('separates the public proxy from admin and limits the Docker socket mount', () => {
    expect(networks(compose.services.caddy)).toEqual(['edge-net'])
    expect(networks(compose.services.admin)).toEqual(['admin-net'])
    expect(networks(compose.services.nginx)).toEqual(expect.arrayContaining(['edge-net', 'supabase-net']))
    expect(networks(compose.services.db)).toEqual(expect.arrayContaining(['admin-net', 'supabase-net']))
    for (const [name, service] of Object.entries(compose.services)) {
      const socketMounts = (service.volumes ?? []).filter((volume) => volume.includes('/var/run/docker.sock'))
      expect(socketMounts.length).toBe(name === 'admin' ? 1 : 0)
    }
  })

  it('uses the dedicated bridge referenced by the host isolation policy', () => {
    expect(compose.networks['admin-net'].driver).toBe('bridge')
    expect(compose.networks['admin-net'].driver_opts?.['com.docker.network.bridge.name']).toBe('sfadmin0')
  })

  it('routes only tenant traffic and overwrites client forwarding headers', () => {
    const caddy = read('caddy/Caddyfile')
    const nginx = read('nginx/nginx.conf')
    expect(caddy).toContain('*.infra.baraderodevlabs.ar')
    expect(caddy).toContain('request_header -X-Forwarded-*')
    expect(caddy).toContain('request_header -Forwarded')
    expect(caddy).toContain('request_header -X-Real-IP')
    expect(caddy).toContain('request_header -X-Original-*')
    expect(caddy).toContain('request_header -CF-Connecting-IP')
    expect(caddy).toContain('header_up X-Forwarded-Proto https')
    expect(caddy).toContain('header_up X-Forwarded-For {remote_host}')
    expect(caddy).toContain('header_up Host {http.request.hostport}')
    expect(caddy).toContain('reverse_proxy nginx:80')
    expect(caddy).not.toMatch(/supabase-admin|admin:3000/)
    expect(nginx).toContain('allow 172.30.177.2;')
    expect(nginx).toContain('deny all;')
    expect(nginx).toContain('return 404;')
    expect(nginx).not.toContain('supabase-admin')
  })

  it('loads the DNS token at runtime and builds the local admin source', () => {
    expect(compose.services.caddy.secrets).toEqual(['vercel_api_token'])
    expect(read('caddy/Caddyfile')).toContain('{file./run/secrets/vercel_api_token}')
    expect(compose.services.caddy.volumes?.join(' ')).not.toContain('docker.sock')
    expect(compose.services.admin.build).toBe('./admin')
    expect(compose.services.admin.image).toBe('supafleet-admin:local')
  })
})
