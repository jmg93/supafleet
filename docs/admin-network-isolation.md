# Administrative network isolation

The public tenant path remains Internet -> Caddy -> Nginx -> tenants. The
administrative and database paths are:

```text
tailnet -> Tailscale Serve -> host 127.0.0.1:3000 -> admin:3000
                                                       |
                                         sfadmin0      +--> db:5432
                                         db/other ----X---> admin:3000
```

`admin-net` uses Docker bridge `sfadmin0`. Admin and the Supafleet database
share it; Caddy, Nginx and tenant containers do not. This is separate from the
host's general PostgreSQL. Only the admin container has the Docker socket.

## Policy and prerequisites

`deploy/systemd/admin-isolation.nft` owns only the two
`supafleet_admin_bridge` and `supafleet_admin_routed` tables. A single nft
transaction creates or replaces both, without flushing any other table. The
bridge `forward` hook filters switched IPv4 and IPv6 packets whose outgoing
bridge is `sfadmin0`. The inet `forward` hook filters routed IPv4 and IPv6
packets whose outgoing interface is `sfadmin0`. Both drop TCP destination port
3000, except tracked replies to connections initiated in the other direction.
Packets to `db:5432` do not match these drops.

Both base chains have priority -10: lower numbers run first, so these normally
precede filter chains at priority 0. Existing chains, including bridge netfilter
and flowtables, must be inspected; ordering at the same priority is undefined.
`return` in a base chain applies its accept policy only to that chain: other
base chains and Docker's rules still apply. A drop is final. No global firewall
accept is added. Locally generated host traffic normally uses output rather
than forward, but the actual Docker port-publishing path must be tested.

Requirements: Linux kernel 5.3 or later with nftables bridge connection
tracking, IPv4/IPv6 conntrack and defragmentation, nftables userspace at
`/usr/sbin/nft`, systemd, and a Docker bridge network. Required kernel modules
must be available and loadable; test `nft -c -f` and load the policy on the
target kernel. No `br_netfilter` sysctl or Docker firewall backend change is
required by this design. Do not configure flowtable offload, tc/eBPF redirects
or another path that bypasses these hooks for the protected traffic.

Do not allow untrusted users to change Docker networks, configure bridge ports,
access the Docker socket, alter the host firewall or enter the host network
namespace. A local host process can still reach the loopback port. Do not attach
another service that needs inbound TCP 3000 to this dedicated network.

## Installation and maintenance

These are operator instructions, not an automated deployment. Arrange an
approved maintenance window: stopping or restarting Docker affects **all**
containers, potentially including unrelated services. Do not stop or change
the host's general PostgreSQL. Check Docker's live-restore setting: stopping
the daemon alone might leave containers running. Stop the admin container
explicitly and verify that it is stopped before the first installation.

1. Review the existing firewall, Docker daemon options and systemd drop-ins.
   Ensure `sfadmin0` is unused and that Docker will manage it. Review IPv4,
   IPv6, direct routing and the tailnet policy.
2. With admin stopped, install the files as root, then reload systemd:

   ```sh
   sudo install -d -m 0755 /etc/supafleet /etc/systemd/system/docker.service.d
   sudo install -m 0644 deploy/systemd/admin-isolation.nft /etc/supafleet/admin-isolation.nft
   sudo install -m 0644 deploy/systemd/supafleet-admin-firewall.service /etc/systemd/system/
   sudo install -m 0644 deploy/systemd/docker.service.d/supafleet-admin-firewall.conf /etc/systemd/system/docker.service.d/
   sudo systemctl daemon-reload
   sudo systemctl start supafleet-admin-firewall.service
   sudo nft list table bridge supafleet_admin_bridge
   sudo nft list table inet supafleet_admin_routed
   ```

3. During the approved maintenance window, stop Docker and its socket,
   verify that the admin container is stopped even with live-restore, and
   start Docker through systemd. The unit is required and ordered before
   Docker; Docker's `ExecStartPre` checks and reloads the policy on **every**
   daemon start, including socket or indirect activation. A failed validation
   or load makes that start fail. Never start dockerd outside this unit.
4. Recreate only the dedicated `admin-net` through the approved deployment
   procedure if the previous network used a different bridge name. Review
   its members first; avoid removing unrelated networks or database data.
   Confirm the actual bridge name and container membership before starting
   admin. Do not assume Compose changes an existing bridge in place.
5. Test the paths below, including after a Docker restart and network
   recreation. Do not declare the isolation operational until they pass.

The policy unit is `After=nftables.service` if that service participates in the
same transaction; this does not prevent a later firewall reload from removing
the tables. Integrate with the actual UFW, firewalld or nftables configuration:
ensure reloads never flush these tables, or atomically restore them before
traffic is allowed. UFW rules alone do not necessarily filter Docker-published
ports. `Requires` and `Before` do not continuously monitor policy drift.
Monitor the two tables and stop admin if they disappear or change. Reloading
the nft policy resets its counters. Existing inbound connections can remain
tracked across reload; the rules drop their original-direction packets too.

## Verification and diagnosis

On an isolated test host, check real PostgreSQL queries from admin and failed
TCP connects to admin:3000 from db, another member of `sfadmin0`, and another
Docker network. Check that the host reaches `127.0.0.1:3000`, then separately
verify HTTPS through the actual Tailscale Serve configuration and tailnet
policy. Do not enable Funnel. The repository does not define the administrative
hostname.

Inspect counters with:

```sh
sudo nft list counter bridge supafleet_admin_bridge blocked_ipv4
sudo nft list counter bridge supafleet_admin_bridge blocked_ipv6
sudo nft list counter inet supafleet_admin_routed blocked
sudo systemctl status supafleet-admin-firewall.service docker.service
```

An increasing drop counter demonstrates that a test reached that rule. A zero
counter does not prove a bypass: an earlier firewall rule may have dropped the
packet. Inspect `nft list ruleset`, Docker's network configuration and systemd
journal without publishing sensitive configuration. Test IPv6 separately.
Also verify that unrelated networks and services still work.

CI's `tests/h4-network.sh` is restricted to an explicitly authorized,
GitHub-hosted ephemeral runner. It requires root, systemd, Docker, nftables,
IPv6 bridge support and the existing admin npm dependencies. It starts test
containers, reloads Docker, and temporarily installs test systemd units under
`/run`; it refuses existing containers and named resources. It uses disposable
database data and a test-only password. A temporary NAT table directs traffic
from a test-only network to the admin fixture to exercise the routed hook and
its counter; Docker may otherwise block direct routing earlier. Lack of a
required capability fails the job rather than proving isolation. The test uses
an HTTP listener in place of the application and does not verify a real
Tailscale Serve installation.

## Residual limitations

This is not a boundary against host root, Docker-socket access, host-network
containers, local users reaching loopback, firewall replacement, or privileged
network manipulation. Docker releases before 28 have known same-L2 localhost
publishing risks; review the deployed version and firewall. The panel still
requires HTTPS, private tailnet authorization, NSG and host firewall checks.
Passing CI does not establish these external conditions or prove the target
host's kernel, systemd ordering and firewall integration.
