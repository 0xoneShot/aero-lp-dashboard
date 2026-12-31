#!/bin/bash
set -euo pipefail
[[ -z "${AERO_CONFIG-}" && ! -e cache.enc ]]
node diag/prepare.mjs
node --test --test-reporter=dot diag/safety.test.mjs test/acceptance/branches.test.mjs
bash diag/image.sh
good='{"constraint":"MIXED_GATES","role":"OTHER","family":"APPROVAL","multiple":true,"unknown":false,"funds":true}'
bad='{"constraint":"INSUFFICIENT"}'
for example in warm cold projected tamper stale injection pending invalid; do
  mode=fixture
  expected=$bad
  case "$example" in
    warm) mode=offline; expected=$good ;;
    cold|projected) expected=$good ;;
  esac
  result=$(node scratch/once/fixture.mjs "$example" | bash diag/run.sh "$mode" | node diag/filter.mjs)
  [[ "$result" == "$expected" ]]
done
