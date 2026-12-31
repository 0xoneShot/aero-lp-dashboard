#!/bin/bash
# No secrets, no remote transport. Only local synthetic inputs.
set -euo pipefail
[[ -z ${AERO_CONFIG-} ]]
bash diag/verify.sh
bash diag/image.sh full
relay=$(mktemp -d)
env -i PATH="$PATH" node diag/relay.mjs "$relay/rpc" "$relay/ready" paired-fixture &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$relay/rpc" "$relay/ready"; rmdir "$relay"' EXIT
for i in {1..100}; do if [[ -e "$relay/ready" ]]; then break; fi; sleep .1; done
[[ -S "$relay/rpc" ]]
for code in ISOLATED_FULL_OK SYNTHETIC_FULL_OK; do
  result=$(printf '{"code":"%s"}' "$code" | bash diag/box.sh full-test "$relay" | node diag/filter.mjs)
  [[ "$result" == INSUFFICIENT ]]
done
result=$(bash diag/box.sh seed </dev/null | bash diag/box.sh open | bash diag/box.sh full-test "$relay" | node diag/filter.mjs)
printf '%s\n' "$result"
[[ "$result" == SYNTHETIC_FULL_OK ]]
