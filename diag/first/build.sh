#!/bin/bash
set -euo pipefail
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]]
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{work,relay,app/config,app/test/acceptance/full}
cp -L "$(command -v node)" "$d/node"
ldd "$d/node" | awk '{for(i=1;i<=NF;i++) if($i ~ /^\//) print $i}' |
while read -r so; do cp --parents -L "$so" "$d"; done
node diag/prepare.mjs "$d/app"
cp -R node_modules diag "$d/app/"
cp config/overrides.json "$d/app/config/"
cp test/acceptance/{chain,replay}.mjs "$d/app/test/acceptance/"
cp test/acceptance/full/{wire,tape}.mjs "$d/app/test/acceptance/full/"
node diag/first/instrument.mjs "$d/app"
node --check "$d/app/src/run.mjs"
tar -C "$d" -cf - . | docker import - aero-first:local >/dev/null
