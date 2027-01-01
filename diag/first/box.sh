#!/bin/bash
set -euo pipefail
uid=$(id -u)
gid=$(id -g)
[[ $uid -gt 0 ]]
opts=(--rm -i --pull=never --network none --cap-drop ALL --security-opt no-new-privileges
 --user "$uid:$gid" --log-driver none --read-only --pids-limit 64 --memory 3g --memory-swap 3g --ulimit core=0
 --tmpfs "/work:rw,noexec,nosuid,nodev,size=768m,uid=$uid,gid=$gid,mode=700" --workdir /work --env TMPDIR=/work)
case "$1" in
  seed) cmd=(/app/diag/fixture.mjs full) ;;
  open) cmd=(/app/diag/open.mjs) ;;
  play) cmd=(/app/diag/first/controller.mjs play none) ;;
  record|fixture)
    opts+=(--mount "type=bind,source=$2,target=/relay,readonly")
    cmd=(/app/diag/first/controller.mjs "$1" "${@:3}") ;;
  *) exit 1 ;;
esac
if [[ -n ${PAIR_DIR-} ]]; then
  [[ "$1" == open || "$1" == record ]]
  opts+=(--cidfile "$PAIR_DIR/$1.cid")
fi
exec docker run "${opts[@]}" aero-first:local /node --no-addons "${cmd[@]}"
