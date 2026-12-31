#!/bin/bash
set -euo pipefail
uid=$(id -u)
[[ $uid -gt 0 ]]
args=(--rm -i --pull=never --network none --cap-drop ALL --security-opt no-new-privileges
  --user "$uid:$(id -g)" --log-driver none --read-only --pids-limit 48 --memory 3g --ulimit core=0)
case "$1" in
  open) [[ "$#" == 1 ]] ;;
  worker) if [[ "$#" == 2 ]]; then
    args+=(--mount "type=bind,source=$2,target=/relay,readonly")
  fi ;;
  *) exit 1 ;;
esac
exec docker run "${args[@]}" aero-events-52943506690:once /node --no-addons "/app/$1.mjs"
