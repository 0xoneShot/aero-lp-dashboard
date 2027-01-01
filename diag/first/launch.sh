#!/bin/bash
# Only in the reviewed first-created branch job, no credentials in the parent.
set +x
exec 2>/dev/null
set -euo pipefail
ulimit -c 0
[[ -z ${AERO_CONFIG-} && $# == 5 && "$PAIR_DIR" == "$HOME/paired" && -d "$PAIR_DIR" && ! -L "$PAIR_DIR" ]]
( set -C; : >"$PAIR_DIR/consumed" )
relay=$(mktemp -d)
node diag/relay.mjs "$relay/rpc" "$relay/ready" paired </dev/null >/dev/null 2>&1 &
pid=$!
cleanup(){
  kill "$pid" 2>/dev/null || true
  for file in "$PAIR_DIR"/{open,record}.cid; do
    if [[ -f "$file" ]];then
      id=$(cat "$file")
      if [[ "$id" =~ ^[a-f0-9]{64}$ ]];then docker rm -f "$id" >/dev/null || true;fi
    fi
  done
  rm -f "$relay/rpc" "$relay/ready"
  rmdir "$relay"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
for i in {1..100};do if [[ -e "$relay/ready" ]];then break;fi;sleep .1;done
[[ -S "$relay/rpc" ]]
# The host sees the encrypted stream only. Never tee the plaintext pipe.
bash diag/first/box.sh open | bash diag/first/box.sh record "$relay" none "$@" >"$PAIR_DIR/cipher"
[[ $(stat -c %s "$PAIR_DIR/cipher") == 33554432 ]]
mv "$PAIR_DIR/cipher" "$PAIR_DIR/proof.bin"
