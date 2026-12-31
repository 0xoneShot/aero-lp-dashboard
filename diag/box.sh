#!/bin/bash
set -euo pipefail
exec 2>/dev/null
# No container logs or persistent writable layers. The only writable data
# location is private RAM. Only the replay worker can talk to the relay.
uid=$(id -u)
gid=$(id -g)
[[ $uid -gt 0 ]]
args=(--rm -i --pull=never --network none --cap-drop ALL --security-opt no-new-privileges
  --user "$uid:$gid" --log-driver none --read-only --pids-limit 64 --memory 3g --memory-swap 3g --ulimit core=0
  --tmpfs "/work:rw,noexec,nosuid,nodev,size=768m,uid=$uid,gid=$gid,mode=700" --workdir /work --env TMPDIR=/work)
case "$1" in
  open|mini-test) ;;
  worker|smoke) args+=(--mount "type=bind,source=$2,target=/relay,readonly") ;;
  *) exit 1 ;;
esac
exec docker run "${args[@]}" aero-replay-52999682802:once /node --no-addons "/app/diag/$1.mjs"
