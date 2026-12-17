#!/usr/bin/env bash
set -Eeuo pipefail

if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ]]; then
  echo "This test requires an ephemeral GitHub-hosted runner." >&2
  exit 1
fi

temporary=
container=
label=
cleanup() {
  local result=$? existing cleanup_error=0
  trap - EXIT
  trap ':' INT TERM
  set +e
  if [[ -n "$container" ]]; then
    if existing=$(docker ps -aq --filter "name=^/${container}$" --filter "label=com.supafleet.h3=$label"); then
      if [[ -n "$existing" ]]; then docker rm -f "$existing" >/dev/null || cleanup_error=1; fi
    else
      echo "Failed to check the test container." >&2
      cleanup_error=1
    fi
  fi
  if [[ -n "$temporary" ]]; then rm -rf -- "$temporary" || cleanup_error=1; fi
  if (( cleanup_error )); then
    echo "Failed to clean up the imgproxy test." >&2
    (( result != 0 )) || result=1
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

temporary=$(mktemp -d "${RUNNER_TEMP:?}/supafleet-h3-imgproxy.XXXXXX")
container="sf-h3-imgproxy-${temporary##*.}"
label=${temporary##*.}

docker compose --env-file /dev/null config --no-interpolate --format json > "$temporary/compose.json"
image=$(node - "$temporary/compose.json" "$PWD/volumes/storage" <<'NODE'
const fs = require('node:fs')
const path = require('node:path')
const compose = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const service = compose.services.imgproxy
const mounts = service.volumes.filter((volume) => volume.target === '/var/lib/storage')
if (mounts.length !== 1 || mounts[0].type !== 'bind' || mounts[0].read_only !== true ||
    path.resolve(mounts[0].source) !== path.resolve(process.argv[3]) ||
    service.volumes.some((volume) => volume.target.startsWith('/var/lib/storage/') && !volume.read_only)) {
  throw new Error('imgproxy must have one read-only bind mount for storage')
}
if (typeof service.image !== 'string' || !service.image) throw new Error('Missing imgproxy image')
console.log(service.image)
NODE
)

mkdir "$temporary/storage"
chmod 755 "$temporary/storage"
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC' |
  base64 --decode > "$temporary/storage/input.png"
chmod 644 "$temporary/storage/input.png"

existing=$(docker ps -aq --filter "name=^/${container}$")
if [[ -n "$existing" ]]; then
  echo "The test container name already exists." >&2
  container=
  exit 1
fi
docker run -d --name "$container" --label "com.supafleet.h3=$label" --network bridge -p 127.0.0.1::5001 \
  -e IMGPROXY_BIND=:5001 -e IMGPROXY_LOCAL_FILESYSTEM_ROOT=/ \
  --mount "type=bind,src=$temporary/storage,dst=/var/lib/storage,readonly" "$image" >/dev/null

port=$(docker port "$container" 5001/tcp)
port=${port##*:}
[[ "$port" =~ ^[0-9]+$ ]] || { echo "Could not determine imgproxy port." >&2; exit 1; }
ready=0
for _ in {1..60}; do
  if curl --silent --fail --max-time 2 "http://127.0.0.1:$port/health" >/dev/null; then
    ready=1
    break
  fi
  if [[ $(docker inspect --format '{{.State.Running}}' "$container") != true ]]; then
    echo "imgproxy exited before becoming ready." >&2
    docker logs "$container" >&2
    exit 1
  fi
  sleep 0.5
done
(( ready )) || { echo "imgproxy did not become ready." >&2; docker logs "$container" >&2; exit 1; }

curl --silent --show-error --fail --max-time 15 \
  "http://127.0.0.1:$port/insecure/rs:fit:1:1/plain/local:///var/lib/storage/input.png@png" \
  -o "$temporary/output.png"
node - "$temporary/output.png" <<'NODE'
const fs = require('node:fs')
const image = fs.readFileSync(process.argv[2])
if (image.length < 24 || !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    image.readUInt32BE(16) !== 1 || image.readUInt32BE(20) !== 1) {
  throw new Error('imgproxy did not return the expected PNG')
}
NODE

if docker exec --user 0 "$container" sh -c 'echo test > /var/lib/storage/write-test' 2>"$temporary/write-error"; then
  echo "imgproxy storage allowed a write." >&2
  exit 1
fi
if ! grep -qi 'read-only file system' "$temporary/write-error" || [[ -e "$temporary/storage/write-test" ]]; then
  echo "Could not verify that the mount itself denied the write." >&2
  cat "$temporary/write-error" >&2
  exit 1
fi
echo "imgproxy processed a local image and its storage mount denied writes."
