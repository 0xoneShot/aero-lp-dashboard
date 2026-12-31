#!/bin/bash
set -euo pipefail
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
# Scratch filesystem, only the installed Node runtime and reviewed files.
dest=$(mktemp -d)
mkdir -p "$dest"/{app,relay}
cp -L "$(command -v node)" "$dest/node"
ldd "$dest/node" | awk '{for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i}' |
while read -r so; do cp --parents -L "$so" "$dest"; done
cp scratch/once/{open,worker,probe,allow,scope,observe,facts}.mjs "$dest/app/"
chmod -R a+rX "$dest"
tar -C "$dest" -cf - . | docker import - aero-events-52943506690:once >/dev/null
