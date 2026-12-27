#!/bin/sh
# Exercise the OpenWrt installer in a disposable WSL/Linux environment with
# --no-start. Does not touch a real router. Run only in a test VM/container.

set -eu

SRC_ROOT=${1:-/mnt/d/workspace/lanShare}
BIN=${2:-$SRC_ROOT/tools/lanshare-linux-amd64}

[ "$(id -u)" = "0" ] || { echo "run as root in WSL/Linux" >&2; exit 1; }
[ -f "$SRC_ROOT/files/install.sh" ]

STAGE=$(mktemp -d /tmp/lanshare-install-test.XXXXXX)
cleanup() {
	rm -rf "$STAGE"
	rm -f /etc/rc.common
}
trap cleanup EXIT INT TERM

# Mock OpenWrt's existence check. --no-start means this file is never executed.
printf '#!/bin/sh\nexit 1\n' >/etc/rc.common
chmod 755 /etc/rc.common

if [ -f /etc/lanshare.conf ] || [ -e /usr/sbin/lanshare ] || [ -e /etc/init.d/lanshare ]; then
	echo "refusing to run: an existing LanShare install was found in this test environment" >&2
	exit 1
fi

cp "$SRC_ROOT/files/install.sh" "$SRC_ROOT/files/uninstall.sh" "$SRC_ROOT/files/lans" "$STAGE/"
cp "$SRC_ROOT/files/etc/init.d/lanshare" "$STAGE/lanshare.init"
cp "$BIN" "$STAGE/lanshare"
chmod 755 "$STAGE/install.sh" "$STAGE/uninstall.sh" "$STAGE/lanshare.init" "$STAGE/lanshare" "$STAGE/lans"

echo '--- first install --no-start'
(cd "$STAGE" && sh install.sh --no-start --port 9443 --extra-args '-grace 8s -max-conns 48')
test -x /usr/sbin/lanshare
test -x /etc/init.d/lanshare
test -x /usr/bin/lans
test -f /etc/lanshare.conf
grep -q '^LANSHARE_LISTEN=0.0.0.0:9443$' /etc/lanshare.conf
grep -q '^LANSHARE_EXTRA_ARGS="-grace 8s -max-conns 48"$' /etc/lanshare.conf
grep -q '^LANSHARE_CERT_DIR=/etc/lanshare/tls$' /etc/lanshare.conf
[ "$(stat -c '%a' /etc/lanshare)" = "700" ]
busybox ash -n /etc/init.d/lanshare
dash -n /etc/init.d/lanshare

echo '--- reinstall preserves unmodified values, overrides explicit ones'
(cd "$STAGE" && sh install.sh --no-start --port 9444)
grep -q '^LANSHARE_LISTEN=0.0.0.0:9444$' /etc/lanshare.conf
grep -q '^LANSHARE_EXTRA_ARGS="-grace 8s -max-conns 48"$' /etc/lanshare.conf

echo '--- reset-config clears old extra args'
(cd "$STAGE" && sh install.sh --no-start --reset-config --port 9445)
grep -q '^LANSHARE_LISTEN=0.0.0.0:9445$' /etc/lanshare.conf
grep -q '^LANSHARE_EXTRA_ARGS=""$' /etc/lanshare.conf

echo '--- validation rejects bad input'
if (cd "$STAGE" && sh install.sh --no-start --port 0 >/dev/null 2>&1); then echo 'port 0 accepted' >&2; exit 1; fi
if (cd "$STAGE" && sh install.sh --no-start --port abc >/dev/null 2>&1); then echo 'non-numeric port accepted' >&2; exit 1; fi
if (cd "$STAGE" && sh install.sh --no-start --cert-dir relative/path >/dev/null 2>&1); then echo 'relative cert dir accepted' >&2; exit 1; fi
if (cd "$STAGE" && sh install.sh --no-start --extra-args 'bad;rm -rf /' >/dev/null 2>&1); then echo 'unsafe extra args accepted' >&2; exit 1; fi
if (cd "$STAGE" && sh install.sh --bogus >/dev/null 2>&1); then echo 'unknown option accepted' >&2; exit 1; fi

echo '--- installed binary runs'
/usr/sbin/lanshare -version | grep -q 'lanshare 2.1.0'
/usr/bin/lans help | grep -q 'lans status'
/usr/bin/lans version | grep -q 'lans 管理脚本 2.1.0'
/usr/bin/lans config | grep -q 'LANSHARE_LISTEN=0.0.0.0:9445'
/usr/bin/lans status | grep -q '未运行'

echo '--- uninstall removes service files and generated cert directory'
sh "$STAGE/uninstall.sh"
[ ! -e /usr/sbin/lanshare ] && [ ! -e /etc/init.d/lanshare ] && [ ! -e /usr/bin/lans ] && [ ! -e /etc/lanshare.conf ] && [ ! -e /etc/lanshare ]
echo 'INSTALLER TEST PASSED'
