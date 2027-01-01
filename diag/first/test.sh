#!/bin/bash
set -euo pipefail
[[ -z ${AERO_CONFIG-} ]]
d=$(mktemp -d)
trap '[[ -z ${pid-} ]] || kill "$pid" 2>/dev/null || true; rm -rf -- "$d"' EXIT
for test in "${@:-clean}"; do
  env -i PATH="$PATH" node diag/relay.mjs "$d/rpc" "$d/ready" paired-fixture &
  pid=$!
  for i in {1..100}; do if [[ -e "$d/ready" ]]; then break; fi; sleep .1; done
  [[ -S "$d/rpc" ]]
  env -i PATH="$PATH" node diag/first/check.mjs "$d" "$test"
  kill "$pid"
  wait "$pid" || true
  rm -f -- "$d/rpc" "$d/ready"
done
