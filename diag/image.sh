#!/bin/bash
set -euo pipefail
# Locally assembled scratch image, no external base image or registry.
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
dest=$(mktemp -d)
trap 'rm -rf -- "$dest"' EXIT
mkdir -p "$dest"/{app,work,relay}
cp -L "$(command -v node)" "$dest/node"
ldd "$dest/node" | awk '{for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i}' |
while read -r so; do cp --parents -L "$so" "$dest"; done
node diag/prepare.mjs "$dest/app"
cp -R node_modules diag "$dest/app/"
mkdir -p "$dest/app/config"
cp config/overrides.json "$dest/app/config/"
mkdir -p "$dest/app/test/acceptance"
cp test/acceptance/{chain,replay}.mjs "$dest/app/test/acceptance/"
node --check "$dest/app/src/probe.mjs"
node --check "$dest/app/lib/ledger.mjs"
node --check "$dest/app/lib/collect-history.mjs"
tar -C "$dest" -cf - . | docker import - aero-replay-52999682802:once >/dev/null
