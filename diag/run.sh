#!/bin/bash
set +x
exec 2>/dev/null
set -euo pipefail
ulimit -c 0
[[ -z "${AERO_CONFIG-}" && "$#" == 0 ]]
relay=$(mktemp -d)
node diag/relay.mjs "$relay/rpc" "$relay/ready" paired </dev/null >/dev/null 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$relay/rpc" "$relay/ready"; rmdir "$relay"' EXIT
for i in {1..100}; do if [[ -e "$relay/ready" ]]; then break; fi; sleep .1; done
[[ -S "$relay/rpc" ]]
# Do not tee, save or log the private pipe between the two sandboxes.
bash diag/box.sh open | bash diag/box.sh full "$relay" | node diag/filter.mjs
