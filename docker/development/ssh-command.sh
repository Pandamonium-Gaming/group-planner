#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

if [[ ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  exec /usr/bin/sudo -n /usr/local/sbin/group-planner-dev-deploy "${BASH_REMATCH[1]}"
fi
echo "Only a development deployment with a lowercase commit SHA is permitted." >&2
exit 1
