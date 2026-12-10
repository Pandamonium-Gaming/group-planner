#!/usr/bin/env bash
set -euo pipefail

directory=/opt/group-planner-dev
mkdir -p "$directory"
chmod 700 "$directory"
touch "$directory/compose.yml" "$directory/garage.toml" "$directory/dev.env"
chmod 600 "$directory/dev.env"

cat > /usr/bin/curl <<'EOF'
#!/usr/bin/env bash
case "$*" in
  *api.github.com*) printf '{"object":{"sha":"%s"}}' "$(cat /tmp/current-sha)" ;;
  *127.0.0.1:31958*) printf '{"stack":"v2","authenticated":false}' ;;
  *) exit 1 ;;
esac
EOF
cat > /usr/bin/docker <<'EOF'
#!/usr/bin/env bash
if [[ -n ${DOCKER_HOST:-} || -n ${COMPOSE_FILE:-} ]]; then
  echo "Unexpected inherited Docker configuration." >&2
  exit 1
fi
printf '%s|%s\n' "$DEV_APP_IMAGE" "$*" >> /tmp/deploy-calls
if [[ -e /tmp/fail-pull && $* == *"pull app"* ]]; then exit 9; fi
EOF
cat > /usr/bin/sudo <<'EOF'
#!/usr/bin/env bash
printf 'sudo: %s\n' "$*"
EOF
chmod 755 /usr/bin/curl /usr/bin/docker /usr/bin/sudo

cp /workspace/docker/development/deploy.sh /tmp/deploy-test
chmod 755 /tmp/deploy-test
deploy=/tmp/deploy-test
command=/workspace/docker/development/ssh-command.sh
sha=0123456789abcdef0123456789abcdef01234567
other=1123456789abcdef0123456789abcdef01234567
printf '%s\n' "$sha" > /tmp/current-sha

if SSH_ORIGINAL_COMMAND="deploy $sha; id" bash "$command" >/dev/null 2>&1; then
  echo "SSH command injection was accepted." >&2
  exit 1
fi
if SSH_ORIGINAL_COMMAND= bash "$command" >/dev/null 2>&1; then
  echo "An empty SSH command was accepted." >&2
  exit 1
fi
result=$(SSH_ORIGINAL_COMMAND="deploy $sha" bash "$command")
[[ $result == "sudo: -n /usr/local/sbin/group-planner-dev-deploy $sha" ]]

if "$deploy" 'not-a-commit' >/dev/null 2>&1; then
  echo "An invalid deployment SHA was accepted." >&2
  exit 1
fi
chmod 660 "$directory/dev.env"
if "$deploy" "$sha" >/dev/null 2>&1; then
  echo "Group-writable deployment secrets were accepted." >&2
  exit 1
fi
chmod 600 "$directory/dev.env"
chmod 644 "$directory/dev.env"
if "$deploy" "$sha" >/dev/null 2>&1; then
  echo "World-readable deployment secrets were accepted." >&2
  exit 1
fi
chmod 600 "$directory/dev.env"
ln -s /tmp/lock-target "$directory/deploy.lock"
if "$deploy" "$sha" >/dev/null 2>&1; then
  echo "A symbolic-link deployment lock was accepted." >&2
  exit 1
fi
rm "$directory/deploy.lock"

if "$deploy" "$other" >/dev/null 2>&1; then
  echo "A stale deployment SHA was accepted." >&2
  exit 1
fi
[[ ! -e /tmp/deploy-calls ]]

touch /tmp/fail-pull
if "$deploy" "$sha" >/dev/null 2>&1; then
  echo "A failed image pull was accepted." >&2
  exit 1
fi
calls=$(cat /tmp/deploy-calls)
[[ $calls != *"migrate deploy"* ]]
rm /tmp/fail-pull /tmp/deploy-calls

printf 'touch /tmp/untrusted-bash-env-ran\n' > /tmp/untrusted-bash-env
BASH_ENV=/tmp/untrusted-bash-env DOCKER_HOST=tcp://invalid COMPOSE_FILE=invalid "$deploy" "$sha"
[[ ! -e /tmp/untrusted-bash-env-ran ]]
calls=$(cat /tmp/deploy-calls)
[[ $calls == *"ghcr.io/pandamonium-gaming/group-planner-development:$sha"* ]]
[[ $calls == *"pull app"* && $calls == *"migrate deploy"* && $calls == *"up --detach --no-deps app"* ]]
echo "Restricted development deployment checks passed."
