#!/bin/bash
set +x
set -euo pipefail
ulimit -c 0
[[ -z "${AERO_CONFIG-}" && "$#" == 1 ]]
case "$1" in
  offline)
    bash diag/box.sh open | bash diag/box.sh worker | node diag/filter.mjs
    exit ;;
  read|fixture) ;;
  *) exit 1 ;;
esac
private=$(mktemp -d)
relay="$private/relay"
mkdir -m 700 "$relay"
node scratch/once/relay.mjs "$relay/rpc" "$private/ready" "$1" </dev/null >/dev/null 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..100}; do if [[ -e "$private/ready" ]]; then break; fi; sleep .05; done
[[ -S "$relay/rpc" && -e "$private/ready" ]]
# The scratch fixture may also run locally with a remapped container UID.
# The containing private directory remains 0700. Live mode keeps the default.
if [[ "$1" == fixture ]]; then
  chmod 755 "$relay"
  chmod 666 "$relay/rpc"
fi
bash diag/box.sh open | bash diag/box.sh worker "$relay" | node diag/filter.mjs
