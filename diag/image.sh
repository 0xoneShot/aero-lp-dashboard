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
if [[ ${1-} == full ]]; then
  # Assemble from already installed local prerequisites only. No registry.
  browser=/usr/lib/chromium/chromium
  if [[ ! -x $browser ]]; then browser=/opt/google/chrome/chrome; fi
  test -x "$browser"
  root=${browser%/*}
  node --check "$dest/app/src/run.mjs"
  for pkg in playwright playwright-core; do
    p=$(node -p "require('path').dirname(require.resolve('$pkg/package.json'))")
    if [[ ! -d "$dest/app/node_modules/$pkg" ]]; then cp -rL "$p" "$dest/app/node_modules/$pkg"; fi
  done
  for d in site dashboard scripts test .github/workflows; do
    git ls-files -z -- "$d" | xargs -0 cp --parents -t "$dest/app/"
  done
  cp package*.json "$dest/app/"
  mkdir -p "$dest/tmp" "$dest/dev/shm" "$dest/usr/bin"
  cp -r --parents "$root" /usr/share/fonts /etc/fonts /usr/share/fontconfig "$dest"
  ln -s "$browser" "$dest/usr/bin/chromium"
  for bin in "$browser" "$root"/{chrome_crashpad_handler,lib*.so*}; do
    [[ "$bin" != *.TOC ]] || continue
    ldd "$bin" | awk '{for(i=1;i<=NF;i++) if ($i ~ /^\//) print $i}'
  done | sort -u | while read -r so; do cp --parents -L "$so" "$dest"; done
fi
tar -C "$dest" -cf - . | docker import - "aero-range-proof:${1:-synthetic}" >/dev/null
