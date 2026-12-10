#!/bin/bash -p
set -euo pipefail

export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

if [[ $EUID -ne 0 || $# -ne 1 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo "Expected root and one lowercase 40-character commit SHA." >&2
  exit 1
fi

sha=$1
directory=/opt/group-planner-dev
for path in /opt "$directory" "$directory/compose.yml" "$directory/garage.toml" "$directory/dev.env"; do
  if [[ ! -e $path || -L $path ]]; then
    echo "Missing or symbolic-link deployment path: $path" >&2
    exit 1
  fi
  owner=$(stat -c '%u' "$path")
  mode=$(stat -c '%a' "$path")
  if [[ $owner != 0 ]] || (( (8#$mode & 8#022) != 0 )); then
    echo "Deployment path must be root-owned and not group- or world-writable: $path" >&2
    exit 1
  fi
done
mode=$(stat -c '%a' "$directory/dev.env")
if (( (8#$mode & 8#077) != 0 )); then
  echo "Development secrets must not be accessible to group or other users." >&2
  exit 1
fi

if [[ -L $directory/deploy.lock ]]; then
  echo "Deployment lock must not be a symbolic link." >&2
  exit 1
fi
exec 9>"$directory/deploy.lock"
if ! flock -w 600 9; then
  echo "Timed out waiting for the development deployment lock." >&2
  exit 1
fi

current=$(/usr/bin/env -i PATH="$PATH" HOME=/root /usr/bin/curl -q --fail --silent --show-error --max-time 15 \
  https://api.github.com/repos/Pandamonium-Gaming/group-planner/git/ref/heads/develop |
  /usr/bin/python3 -I -c 'import json,sys; print(json.load(sys.stdin)["object"]["sha"])')
if [[ $sha != "$current" ]]; then
  echo "Refusing to deploy a commit that is not the current develop tip." >&2
  exit 1
fi

image="ghcr.io/pandamonium-gaming/group-planner-development:$sha"
compose() {
  /usr/bin/env -i PATH="$PATH" HOME=/root DEV_APP_IMAGE="$image" \
    /usr/bin/docker compose --project-name group-planner-dev \
    --env-file "$directory/dev.env" --file "$directory/compose.yml" "$@"
}

compose config --quiet
compose pull app
compose up --detach --wait --wait-timeout 120 db garage
ready=false
for _ in {1..60}; do
  if compose exec -T garage /garage bucket info group-icons >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo "Development Garage bucket is not ready or has not been provisioned." >&2
  exit 1
fi
compose run --rm --no-deps app node node_modules/prisma/build/index.js migrate deploy
compose up --detach --no-deps app

ready=false
for _ in {1..60}; do
  if response=$(/usr/bin/env -i PATH="$PATH" HOME=/root /usr/bin/curl -q --fail --silent --max-time 3 http://127.0.0.1:31958/api/auth/session) &&
    printf '%s' "$response" |
      /usr/bin/python3 -I -c 'import json,sys; d=json.load(sys.stdin); assert d["stack"] == "v2" and d["authenticated"] is False' >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo "Development application did not pass its anonymous session check." >&2
  exit 1
fi
echo "Development deployment $sha passed its local session check."
