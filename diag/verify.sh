#!/bin/bash
set -euo pipefail
node --test --test-reporter=dot diag/*.test.mjs test/acceptance/branches.test.mjs
bash diag/image.sh
relay=$(mktemp -d)
node diag/relay.mjs "$relay/rpc" "$relay/ready" fixture &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..100}; do if [[ -e "$relay/ready" ]]; then break; fi; sleep .1; done
[[ -S "$relay/rpc" ]]
bash diag/box.sh smoke "$relay" </dev/null
bash diag/box.sh mini-test </dev/null
for example in valid tamper injection stale; do
  result=$(node diag/fixture.mjs "$example" | bash diag/box.sh open | bash diag/box.sh worker "$relay" | node diag/filter.mjs)
  expected=UNAVAILABLE
  if [[ $example = valid ]]; then expected=RECEIPT_MATCH; fi
  [[ "$result" = '{"code":"'"$expected"'","matched":false,"anchored":false,"exact":false,"opposed":false}' ]]
done
