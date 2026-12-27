#!/bin/sh
set -eu
ROOT=${1:-/mnt/d/workspace/lanShare}
for f in "$ROOT/files/install.sh" "$ROOT/files/uninstall.sh" "$ROOT/files/etc/init.d/lanshare" "$ROOT/files/lans"; do
	busybox ash -n "$f"
	dash -n "$f"
	echo "syntax ok: $f"
done
