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
if [[ -n ${PAIR_DIR-} && ( "$1" == open || "$1" == full ) ]]; then
  args+=(--cidfile "$PAIR_DIR/$1.cid")
fi
case "$1" in
  full|full-test)
    args+=(--mount "type=bind,source=$2,target=/relay,readonly")
    if [[ "$1" == full ]]; then
      mode=()
    else mode=(synthetic); fi
    exec timeout --kill-after=10s 1040s docker run "${args[@]}" --pids-limit 256 \
      --tmpfs "/tmp:rw,noexec,nosuid,nodev,size=256m,uid=$uid,gid=$gid,mode=700" \
      --env HOME=/work aero-range-proof:full /node --no-addons /app/diag/full.mjs "${mode[@]}"
    ;;
  seed) exec docker run "${args[@]}" aero-range-proof:full /node --no-addons /app/diag/fixture.mjs full ;;
  open|mini-test) ;;
  worker|smoke) args+=(--mount "type=bind,source=$2,target=/relay,readonly") ;;
  *) exit 1 ;;
esac
exec docker run "${args[@]}" aero-range-proof:synthetic /node --no-addons "/app/diag/$1.mjs"
