#!/bin/bash
# Linux x64 only. Fetch public archives before any cache or configuration
# binding. Unpack into the full image only, after checking all three pins.
set -euo pipefail
[[ -z ${AERO_CONFIG-} && $(uname -sm) == 'Linux x86_64' ]]
unset NODE_PATH NODE_OPTIONS
cd "${1:?temporary archive directory}"
version=1.62.1
chrome=151.0.7922.34
if [[ $# == 1 ]]; then
  [[ -z "$(ls -A)" ]]
  fetch() {
    curl -q --proto '=https' --fail --silent --show-error --connect-timeout 10 --max-time 90 -o "$2" "$1"
  }
  for pkg in playwright playwright-core; do
    fetch "https://registry.npmjs.org/$pkg/-/$pkg-$version.tgz" "$pkg.tgz"
  done
  fetch "https://storage.googleapis.com/chrome-for-testing-public/$chrome/linux64/chrome-headless-shell-linux64.zip" shell.zip
fi
# npm dist.integrity (SHA-512), plus the exact Chrome for Testing archive
# for playwright-core/browsers.json's chromium-headless-shell version.
[[ $(openssl dgst -sha512 -binary playwright.tgz | openssl base64 -A) == '0M+L3LAD8/nm554LOla9Ayx0j0tmFZ0FBcoQ7F1VuVHpM/XpiC8RcDzBQB8W5+hA8L22THxELzeF+2WcUzvcLg==' ]]
[[ $(openssl dgst -sha512 -binary playwright-core.tgz | openssl base64 -A) == 'wPYSwEBJY9GHraISXqyqtx0na0LpO3XEX7jNDhntbex7tzUS7kLnZsOlFruFJB4Hi/rhDMjXGqHewDZ68nYZVw==' ]]
echo '3cfc2bd00d1bafcf8a68dc74c9c92bb7150ddc8d26ade948a776316e1cec4f14  shell.zip' | sha256sum --check --status
if [[ $# == 1 ]]; then exit 0; fi
dest=${2:?image root}
[[ $# == 2 && "$dest" == /* && -d "$dest/app/node_modules" ]]
for pkg in playwright playwright-core; do
  dir="$dest/app/node_modules/$pkg"
  mkdir "$dir"
  tar -xzf "$pkg.tgz" --no-same-owner --strip-components=1 -C "$dir"
done
node - "$dest/app/node_modules" "$version" "$chrome" <<'JS'
const [root, version, chrome] = process.argv.slice(2)
for (const pkg of ['playwright','playwright-core']) {
  const p = require(root+'/'+pkg+'/package.json')
  if (p.name !== pkg || p.version !== version) process.exit(1)
}
const {browsers} = require(root+'/playwright-core/browsers.json')
if (browsers.find(x=>x.name==='chromium-headless-shell')?.browserVersion !== chrome) process.exit(1)
JS
unzip -q shell.zip -d "$dest/opt"
