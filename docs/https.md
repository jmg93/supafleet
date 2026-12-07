# HTTPS and private administration

The public tenant path is Internet → Caddy (TLS) → internal Nginx → tenant
services. The administrative path is tailnet → Tailscale Serve (TLS) →
`127.0.0.1:3000` → admin. Public Caddy and Nginx do not route to admin.

## External prerequisites — not configured by this repository

- Configure only `*.infra.baraderodevlabs.ar` to reach the server, including
  the Vercel DNS-01 challenge. Do not change the main site's apex or `www`
  records. Supply a protected, host-local token file through `VERCEL_TOKEN_FILE`;
  it must be readable by the Compose secret mount. Do not put its contents in
  the repository, image, build arguments, or `.env`.
- Enable Tailscale HTTPS certificates and MagicDNS for the actual tailnet,
  authorize the server and administrators, and restrict access with tailnet
  policy. On the host, after reviewing its existing Serve configuration, an
  operator can configure the private proxy with `tailscale serve --bg 3000`.
  Set `ADMIN_ORIGIN` to the actual HTTPS origin reported by Tailscale, including
  any non-default port and without a path or trailing slash. Do not enable
  Funnel. An absent or invalid production origin blocks admin redirects and
  mutations.
- Configure and verify OCI NSG, host firewall, and Docker networking so that
  only Caddy's public 80/443 are reachable from the Internet. Block direct
  access to Docker bridge addresses and administrative services. Loopback
  publication alone is not a substitute for firewall verification: Docker
  releases before 28 have known same-L2 localhost publishing limitations.
- Restrict local users and Docker access on the host. A local process can
  reach the loopback admin port, and access to the Docker socket is effectively
  host-root access. Check that `172.30.177.0/24` does not overlap existing
  host, Docker, tailnet, or cloud networks before deployment.
- Install and verify the host policy for `sfadmin0` before running the panel;
  see [administrative network isolation](admin-network-isolation.md). The
  Compose network name alone does not enforce the policy.

The Caddy image is built from pinned official ARM64-capable base manifests and
a pinned Vercel plugin commit. The token is mounted as a runtime file. Caddy
certificate storage is persistent and must be protected. The plugin build,
DNS-01, certificate issuance and network isolation must be verified in the
target environment; none is established by this document.

## Proxy contract and migration

Caddy discards incoming forwarding headers and sets a single client address,
the original Host (including its port), and HTTPS. Nginx accepts tenant
traffic only from Caddy's fixed edge-network address and forwards the Host,
external port and HTTPS to tenant services. Do not grant untrusted containers
access to the edge network or privileges allowing IP spoofing; no forwarded
header is used as an authenticated client identity.

Existing `nginx/conf.d/*.conf` files generated before this change retain the
old forwarding rules. Review and migrate them before enabling traffic; do not
recreate or delete tenants merely to update proxy configuration. Also review
existing tenant site URLs for HTTPS. Restart/reload and verify the actual
configuration only through an approved deployment procedure.

The admin app uses Secure cookies in production and requires an HTTPS Origin
for mutations. Tailscale Serve, DNS, certificates, firewall rules and the
actual installed images must be independently verified before it is safe to
consider the deployment protected.
