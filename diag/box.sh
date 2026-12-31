#!/bin/bash
set -euo pipefail
[[ $(id -u) -gt 0 ]]
exec docker run --rm -i --pull=never --network none --cap-drop ALL --security-opt no-new-privileges \
  --read-only --log-driver none --pids-limit 48 --memory 2g --ulimit core=0 --user "$(id -u):$(id -g)" \
  aero-error-52933615063:once /node --no-addons /app/open.mjs
