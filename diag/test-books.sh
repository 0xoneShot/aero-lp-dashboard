#!/bin/bash
set -euo pipefail
[[ -z ${AERO_CONFIG-} ]]
d=$(mktemp -d)
trap 'if [[ -n ${pid-} ]]; then kill "$pid" 2>/dev/null || true; fi; rm -rf -- "$d"' EXIT
node diag/prepare.mjs "$d"
cp "$d/src/run.mjs" "$d/original"
sed '/^  full|full-test)/a\    [[ "$1" == full-test ]]; args+=(--mount "type=bind,source=$INJECT,target=/app/src/run.mjs,readonly")' diag/box.sh >"$d/box.sh"
for fault in fee attrib gas; do
  relay=$(mktemp -d "$d"/relay-XXXXXX)
  env -i PATH="$PATH" node diag/relay.mjs "$relay/rpc" "$relay/ready" paired-fixture &
  pid=$!
  for i in {1..100}; do if [[ -e "$relay/ready" ]]; then break; fi; sleep .1; done
  [[ -S "$relay/rpc" ]]
  cp "$d/original" "$d/src/run.mjs"
  if [[ "$fault" == fee ]]; then
    sed -i '/^\/\/ Cumulative figures/i walletData.a.fees.push({...walletData.a.fees[0]})' "$d/src/run.mjs"
  fi
  if [[ "$fault" == attrib ]]; then
    sed -i "/^writeJson(path.join(OUT, 'attribution.json')/i attribution.find(x=>x.scope==='total' \&\& x.step==='fees').usd+=999" "$d/src/run.mjs"
  fi
  if [[ "$fault" == gas ]]; then
    sed -i "/^writeJson(path.join(OUT, 'summary.json')/i summary.find(x=>x.scope==='total').gas_usd+=999" "$d/src/run.mjs"
  fi
  grep -qE '^walletData.a.fees.push|^attribution.find|^summary.find' "$d/src/run.mjs"
  result=$(bash diag/box.sh seed </dev/null | bash diag/box.sh open | INJECT="$d/src/run.mjs" bash "$d/box.sh" full-test "$relay" | node diag/filter.mjs)
  kill "$pid" 2>/dev/null || true
  unset pid
  rm -f "$relay/rpc" "$relay/ready"; rmdir "$relay"
  echo "$fault $result"
  [[ "$result" == BOOKS_FAILED ]]
done
