#!/bin/bash
set -euo pipefail
# Locally assembled scratch image, no external base image or registry.
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
dest=$(mktemp -d)
mkdir -p "$dest"/{app,work,relay}
cp -L "$(command -v node)" "$dest/node"
ldd "$dest/node" | awk '{for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i}' |
while read -r so; do cp --parents -L "$so" "$dest"; done
cp diag/{open,record,classify}.mjs "$dest/app/"
tar -C "$dest" -cf - . | docker import - aero-error-52933615063:once >/dev/null
