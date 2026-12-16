#!/usr/bin/env bash
set -Eeuo pipefail

if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted || ${SUPAFLEET_EPHEMERAL_TEST:-} != 1 || $EUID != 0 ]]; then
  echo "This test requires an explicitly authorized GitHub-hosted ephemeral runner and root." >&2
  exit 1
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
unit=/run/systemd/system/supafleet-admin-firewall.service
dropin=/run/systemd/system/docker.service.d/supafleet-admin-firewall.conf
network=sf-h4-ci-admin
control_network=sf-h4-ci-control
containers=(sf-h4-ci-admin sf-h4-ci-db sf-h4-ci-peer sf-h4-ci-control)
policy=
installed=0
dnat_owned=0
db_connection_result="Database connection test not yet attempted."

for cmd in docker nft systemctl node curl timeout ip; do
  command -v "$cmd" >/dev/null || { echo "Missing required tool: $cmd" >&2; exit 1; }
done
[[ -d "$root/admin/node_modules/pg" ]] || { echo "Install the existing admin dependencies first." >&2; exit 1; }
[[ ! -e "$unit" && ! -e "$dropin" ]] || { echo "Test systemd paths already exist." >&2; exit 1; }
existing_containers=$(docker ps -aq)
[[ -z "$existing_containers" ]] || { echo "Refusing to restart Docker with existing containers." >&2; exit 1; }
! ip link show sfadmin0 >/dev/null 2>&1 || { echo "sfadmin0 already exists." >&2; exit 1; }
! nft list table bridge supafleet_admin_bridge >/dev/null 2>&1 || { echo "Bridge table already exists." >&2; exit 1; }
! nft list table inet supafleet_admin_routed >/dev/null 2>&1 || { echo "Routed table already exists." >&2; exit 1; }
! nft list table inet supafleet_h4_ci_dnat >/dev/null 2>&1 || { echo "Test NAT table already exists." >&2; exit 1; }
for name in "$network" "$control_network"; do
  ! docker network inspect "$name" >/dev/null 2>&1 || { echo "Test network already exists: $name" >&2; exit 1; }
done
[[ -f ${H4_TRACE_HOOK:-} ]] || { echo "Missing H4 trace hook." >&2; exit 1; }
# shellcheck source=/dev/null
source "$H4_TRACE_HOOK"

cleanup() {
  local result=$? name tables cleanup_result=0 preserve_policy=0
  trap - EXIT INT TERM
  set +e
  trace_stop || { echo "H4 trace cleanup failed." >&2; cleanup_result=1; }
  if (( dnat_owned )); then
    if tables=$(nft list tables inet); then
      if grep -Fxq 'table inet supafleet_h4_ci_dnat' <<< "$tables"; then
        nft delete table inet supafleet_h4_ci_dnat || { echo "Failed to remove H4 test DNAT table." >&2; cleanup_result=1; }
      fi
    else
      echo "Failed to check H4 test DNAT table." >&2
      cleanup_result=1
    fi
  fi
  if (( installed )); then
    if (( result != 0 )); then
      echo "=== H4 failure diagnostics ===" >&2
      echo "$db_connection_result" >&2
      echo "--- Links ---" >&2
      ip -br link >&2
      for name in "$network" "$control_network"; do
        if docker network inspect "$name" >/dev/null 2>&1; then
          echo "--- Docker network $name ---" >&2
          docker network inspect "$name" >&2
        fi
      done
      echo "--- Database DNS resolution for admin ---" >&2
      timeout 5 docker exec sf-h4-ci-db getent hosts admin >&2
      echo "--- H4 bridge table and counters ---" >&2
      nft -a list table bridge supafleet_admin_bridge >&2
      nft -a list counter bridge supafleet_admin_bridge blocked_ipv4 >&2
      nft -a list counter bridge supafleet_admin_bridge blocked_ipv6 >&2
      echo "--- H4 routed table and counter ---" >&2
      nft -a list table inet supafleet_admin_routed >&2
      nft -a list counter inet supafleet_admin_routed blocked >&2
      echo "--- Complete nftables ruleset ---" >&2
      nft -a list ruleset >&2
    fi
    for name in "${containers[@]}"; do
      if docker inspect "$name" >/dev/null 2>&1; then
        docker rm -f "$name" >/dev/null || cleanup_result=1
      fi
    done
    for name in "$network" "$control_network"; do
      if docker network inspect "$name" >/dev/null 2>&1; then
        docker network rm "$name" >/dev/null || cleanup_result=1
      fi
    done
    if systemctl stop docker.service docker.socket && ! systemctl is-active --quiet docker.service; then
      rm -f "$dropin" || cleanup_result=1
      systemctl stop supafleet-admin-firewall.service || cleanup_result=1
      rm -f "$unit" || cleanup_result=1
      systemctl daemon-reload || cleanup_result=1
      if nft list table bridge supafleet_admin_bridge >/dev/null 2>&1; then
        nft delete table bridge supafleet_admin_bridge || cleanup_result=1
      fi
      if nft list table inet supafleet_admin_routed >/dev/null 2>&1; then
        nft delete table inet supafleet_admin_routed || cleanup_result=1
      fi
      systemctl reset-failed docker.service || cleanup_result=1
      systemctl start docker.service || cleanup_result=1
    else
      echo "Could not stop Docker; preserving the isolation rules and unit." >&2
      cleanup_result=1
      preserve_policy=1
    fi
  fi
  if [[ -n "$policy" ]] && (( ! preserve_policy )); then rm -f "$policy" || cleanup_result=1; fi
  if (( cleanup_result )); then
    echo "H4 cleanup failed." >&2
    (( result != 0 )) || result=1
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "=== Install H4 firewall and start Docker ==="
policy=$(mktemp "${RUNNER_TEMP:?}/supafleet-h4-policy.XXXXXX")
cp "$root/deploy/systemd/admin-isolation.nft" "$policy"
systemctl stop docker.service docker.socket
installed=1
mkdir -p "$(dirname "$dropin")"
sed "s|/etc/supafleet/admin-isolation.nft|$policy|g" "$root/deploy/systemd/supafleet-admin-firewall.service" > "$unit"
sed "s|/etc/supafleet/admin-isolation.nft|$policy|g" "$root/deploy/systemd/docker.service.d/supafleet-admin-firewall.conf" > "$dropin"
systemctl daemon-reload
systemctl start docker.service
nft list table bridge supafleet_admin_bridge >/dev/null
nft list table inet supafleet_admin_routed >/dev/null

create_network_and_containers() {
  docker network create --driver bridge --opt com.docker.network.bridge.name=sfadmin0 \
    --ipv6 --subnet fd43:beef:72::/64 "$network" >/dev/null
  docker run -d --name sf-h4-ci-db --network "$network" --network-alias db \
    -e POSTGRES_PASSWORD=ephemeral-test-password supabase/postgres:15.8.1.085 >/dev/null
  docker run -d --name sf-h4-ci-admin --network "$network" --network-alias admin \
    -p 127.0.0.1:3000:3000 -v "$root/admin/node_modules:/deps/node_modules:ro" \
    -e PGPASSWORD=ephemeral-test-password node:20-alpine node -e \
    'require("net").createServer(s=>s.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK")).listen(3000,"::")' >/dev/null
  docker run -d --name sf-h4-ci-peer --network "$network" node:20-alpine \
    node -e 'setInterval(()=>{},10000)' >/dev/null

  local ready=0
  for _ in {1..90}; do
    if docker exec sf-h4-ci-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 &&
       curl --fail --silent --max-time 2 http://127.0.0.1:3000/ >/dev/null; then
      ready=1
      break
    fi
    sleep 2
  done
  (( ready )) || { echo "Database or admin fixture did not become ready." >&2; return 1; }
}

counter() {
  nft -j list counter "$1" "$2" "$3" | node -e \
    'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const c=JSON.parse(s).nftables.find(x=>x.counter); if(!c) process.exit(1); console.log(c.counter.packets)})'
}

expect_blocked() {
  local addr=$1 family=$2 before after
  before=$(counter bridge supafleet_admin_bridge "blocked_$family")
  docker exec -e TARGET="$addr" sf-h4-ci-peer node -e '
    const s=require("net").connect({host:process.env.TARGET,port:3000});
    s.setTimeout(1500,()=>{s.destroy();process.exit(0)});
    s.on("connect",()=>process.exit(1));
    s.on("error",e=>{console.error(e.code);process.exit(2)});
  '
  after=$(counter bridge supafleet_admin_bridge "blocked_$family")
  (( after > before )) || { echo "No nftables bridge drop recorded for $family." >&2; return 1; }
}

check_isolation() {
  local addr4 addr6 addr family before after status
  echo "=== Verify admin PostgreSQL connectivity ==="
  docker exec sf-h4-ci-admin node -e '
    const {Client}=require("/deps/node_modules/pg");
    const c=new Client({host:"db",user:"postgres",database:"postgres"});
    c.connect().then(()=>c.query("SELECT 1 AS value")).then(r=>{
      if(r.rows[0].value!==1) throw Error("Unexpected database response");
      return c.end();
    }).catch(e=>{console.error(e.message);process.exit(1)});
  '
  addr4=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' sf-h4-ci-admin)
  addr6=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.GlobalIPv6Address}}{{end}}' sf-h4-ci-admin)
  [[ -n "$addr4" && -n "$addr6" ]]
  for family in ipv4 ipv6; do
    echo "=== Verify database-to-admin $family isolation ==="
    if [[ $family == ipv4 ]]; then addr=$addr4; else addr=$addr6; fi
    before=$(counter bridge supafleet_admin_bridge "blocked_$family")
    db_connection_result="Database -> admin $family ($addr:3000): attempting connection; counter before=$before."
    if docker exec -e TARGET="$addr" sf-h4-ci-db timeout 3 bash -c 'exec 3<>/dev/tcp/$TARGET/3000'; then
      status=0
    else
      status=$?
    fi
    db_connection_result="Database -> admin $family ($addr:3000): exit=$status (0=connected, 124=timeout); counter before=$before."
    (( status != 0 )) || { echo "Database connected to the administrative port over $family." >&2; return 1; }
    (( status == 124 )) || { echo "Database $family connection failed for a reason other than timeout." >&2; return 1; }
    after=$(counter bridge supafleet_admin_bridge "blocked_$family")
    db_connection_result="$db_connection_result Counter after=$after."
    (( after > before )) || { echo "No nftables $family drop recorded for the database connection." >&2; return 1; }
  done
  echo "=== Verify peer-to-admin IPv4 and IPv6 isolation ==="
  expect_blocked "$addr4" ipv4
  expect_blocked "$addr6" ipv6
  echo "=== Verify host loopback access ==="
  [[ $(curl --fail --silent --max-time 2 http://127.0.0.1:3000/) == OK ]]
}

echo "=== Create administrative network and fixtures ==="
create_network_and_containers
check_isolation
echo "=== Create control network and verify gateways ==="
docker network create --ipv6 --subnet fd43:beef:73::/64 \
  --gateway fd43:beef:73::1 "$control_network" >/dev/null
gateway4=$(docker network inspect "$control_network" | node -e '
  let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{
    const g=JSON.parse(s)[0].IPAM.Config.map(c=>c.Gateway).find(x=>x && x.includes("."));
    if(!g) { console.error(`Missing IPv4 gateway for network ${process.argv[1]}.`); process.exit(1); }
    console.log(g);
  });
' "$control_network")
gateway6=$(docker network inspect "$control_network" | node -e '
  let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{
    const g=JSON.parse(s)[0].IPAM.Config.map(c=>c.Gateway).find(x=>x && x.includes(":"));
    if(!g) { console.error(`Missing IPv6 gateway for network ${process.argv[1]}.`); process.exit(1); }
    console.log(g);
  });
' "$control_network")
echo "=== Verify unrelated network connectivity ==="
docker run -d --name sf-h4-ci-control --network "$control_network" --network-alias control \
  node:20-alpine node -e 'require("net").createServer(s=>s.end("control")).listen(3000,"0.0.0.0")' >/dev/null
docker run --rm --network "$control_network" node:20-alpine node -e '
  const s=require("net").connect(3000,"control");
  s.setTimeout(3000,()=>process.exit(1));
  s.on("data",d=>process.exit(d.toString()==="control"?0:1));
  s.on("error",()=>process.exit(1));
'
admin_ipv4=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' sf-h4-ci-admin)
admin_ipv6=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.GlobalIPv6Address}}{{end}}' sf-h4-ci-admin)
control_ipv4=$(docker inspect -f '{{with index .NetworkSettings.Networks "sf-h4-ci-control"}}{{.IPAddress}}{{end}}' sf-h4-ci-control)
control_ipv6=$(docker inspect -f '{{with index .NetworkSettings.Networks "sf-h4-ci-control"}}{{.GlobalIPv6Address}}{{end}}' sf-h4-ci-control)
[[ -n "$admin_ipv4" && -n "$admin_ipv6" && -n "$control_ipv4" && -n "$control_ipv6" ]] || {
  echo "Missing control or admin IP address." >&2; exit 1;
}
trace_start
echo "=== Verify direct access from the control network is blocked ==="
trace_begin direct
if docker exec -e TARGET="$admin_ipv4" -e SOURCE="$control_ipv4" sf-h4-ci-control node -e '
  const s=require("net").connect({host:process.env.TARGET,port:3000,localAddress:process.env.SOURCE,localPort:49002});
  s.setTimeout(1500,()=>{s.destroy();process.exit(10)});
  s.on("connect",()=>process.exit(11));
  s.on("error",e=>{console.error(`Direct connection error: ${e.code}`);process.exit(12)});
'; then
  status=0
else
  status=$?
fi
echo "Direct control-to-admin connection: exit=$status."
case $status in
  10) ;;
  11) echo "Control container connected directly to the administrative port." >&2; exit 1 ;;
  *) echo "Direct control-to-admin connection failed unexpectedly (exit=$status)." >&2; exit 1 ;;
esac
trace_verify direct
echo "=== Verify routed IPv4 and IPv6 nftables drops ==="
dnat_owned=1
nft -f - <<NFT
table inet supafleet_h4_ci_dnat {
  chain prerouting {
    type nat hook prerouting priority -101; policy accept;
    ip daddr $gateway4 tcp dport 31337 dnat ip to $admin_ipv4:3000
    ip6 daddr $gateway6 tcp dport 31337 dnat ip6 to [$admin_ipv6]:3000
  }
}
NFT
for family in ipv4 ipv6; do
  if [[ $family == ipv4 ]]; then
    target=$gateway4 source_ip=$control_ipv4 source_port=49003
  else
    target=$gateway6 source_ip=$control_ipv6 source_port=49004
  fi
  echo "=== Verify routed $family drop ==="
  before=$(counter inet supafleet_admin_routed blocked)
  trace_begin "$family"
  if docker exec -e TARGET="$target" -e SOURCE="$source_ip" -e SOURCE_PORT="$source_port" sf-h4-ci-control node -e '
    const s=require("net").connect({host:process.env.TARGET,port:31337,localAddress:process.env.SOURCE,localPort:Number(process.env.SOURCE_PORT)});
    s.setTimeout(1500,()=>{s.destroy();process.exit(10)});
    s.on("connect",()=>process.exit(11));
    s.on("error",e=>{console.error(`DNAT connection error: ${e.code}`);process.exit(12)});
  '; then status=0; else status=$?; fi
  after=$(counter inet supafleet_admin_routed blocked)
  echo "Routed $family connection: exit=$status, counter before=$before after=$after."
  (( status == 10 )) || { echo "Routed $family connection did not time out (exit=$status)." >&2; exit 1; }
  (( after > before )) || { echo "No routed nftables drop recorded for $target." >&2; exit 1; }
  trace_verify "$family"
done
nft delete table inet supafleet_h4_ci_dnat
dnat_owned=0
trace_stop

echo "=== Recreate administrative network and fixtures ==="
old_network_id=$(docker network inspect -f '{{.Id}}' "$network")
docker rm -f sf-h4-ci-admin sf-h4-ci-db sf-h4-ci-peer >/dev/null
docker network rm "$network" >/dev/null
create_network_and_containers
[[ $(docker network inspect -f '{{.Id}}' "$network") != "$old_network_id" ]]
check_isolation

echo "=== Restart Docker and verify isolation ==="
systemctl restart docker.service
docker start sf-h4-ci-db sf-h4-ci-admin sf-h4-ci-peer >/dev/null
for _ in {1..90}; do
  if docker exec sf-h4-ci-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 &&
     curl --fail --silent --max-time 2 http://127.0.0.1:3000/ >/dev/null; then break; fi
  sleep 2
done
check_isolation

echo "=== Verify invalid firewall policy blocks Docker and socket activation ==="
systemctl stop docker.service docker.socket
printf '%s\n' 'invalid nftables policy' > "$policy"
systemctl reset-failed docker.service
if systemctl start docker.service; then
  echo "Docker started despite an invalid firewall policy." >&2
  exit 1
fi
if systemctl is-active --quiet docker.service; then
  echo "Docker is active after a failed firewall validation." >&2
  exit 1
fi
systemctl stop supafleet-admin-firewall.service
systemctl reset-failed docker.service supafleet-admin-firewall.service
systemctl start docker.socket
if timeout 30 docker info >/dev/null 2>&1; then
  echo "Socket activation started Docker despite an invalid firewall policy." >&2
  exit 1
fi
if systemctl is-active --quiet docker.service; then
  echo "Docker is active after a failed dependency during socket activation." >&2
  exit 1
fi
echo "=== Restore firewall policy and verify isolation ==="
cp "$root/deploy/systemd/admin-isolation.nft" "$policy"
systemctl reset-failed docker.service supafleet-admin-firewall.service
docker info >/dev/null
docker start sf-h4-ci-db sf-h4-ci-admin sf-h4-ci-peer >/dev/null
for _ in {1..90}; do
  if docker exec sf-h4-ci-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 &&
     curl --fail --silent --max-time 2 http://127.0.0.1:3000/ >/dev/null; then break; fi
  sleep 2
done
check_isolation
echo "H4 ephemeral network tests passed."
