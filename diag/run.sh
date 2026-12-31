#!/bin/bash
set +x
exec 2>/dev/null
set -euo pipefail
ulimit -c 0
[[ -z "${AERO_CONFIG-}" && "$#" == 0 ]]
[[ -d "${PAIR_DIR:?}" && ! -L "$PAIR_DIR" && "$PAIR_DIR" == "$HOME/paired" ]]
# The run-scoped marker survives a failure for the lifetime of the runner.
( set -C; : >"$PAIR_DIR/consumed" )
relay=$(mktemp -d)
node diag/relay.mjs "$relay/rpc" "$relay/ready" paired </dev/null >/dev/null 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  for file in "$PAIR_DIR"/{open,full}.cid; do
    if [[ -f "$file" ]]; then
      id=$(cat "$file")
      if [[ "$id" =~ ^[a-f0-9]{64}$ ]]; then docker rm -f "$id" >/dev/null || true; fi
    fi
  done
  rm -f "$relay/rpc" "$relay/ready"
  rmdir "$relay"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
for i in {1..100}; do if [[ -e "$relay/ready" ]]; then break; fi; sleep .1; done
[[ -S "$relay/rpc" ]]
# Do not tee, save or log the private pipe between the two sandboxes.
bash diag/box.sh open | bash diag/box.sh full "$relay" | node diag/filter.mjs
