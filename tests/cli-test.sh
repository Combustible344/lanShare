#!/bin/sh
# Integration test for the `lans` management command with a real Linux binary.
# Run as root in WSL/Linux. It uses a tiny SysV-style init stub in place of
# procd, so it never touches a real router.

set -eu

ROOT=${1:-/mnt/d/workspace/lanShare}
BIN=${2:-$ROOT/tools/lanshare-linux-amd64}

[ "$(id -u)" = "0" ] || { echo "run as root in WSL/Linux" >&2; exit 1; }
[ -x "$BIN" ] || { echo "Linux binary not executable: $BIN" >&2; exit 1; }
if [ -f /etc/lanshare.conf ] || [ -e /usr/sbin/lanshare ] || [ -e /usr/bin/lans ] || [ -e /etc/init.d/lanshare ]; then
	echo "refusing to run: an existing LanShare install was found" >&2
	exit 1
fi

TMP=$(mktemp -d /tmp/lanshare-cli-test.XXXXXX)
BUNDLE=$TMP/lanshare-test
PROBE_PID=""
cleanup() {
	[ -n "$PROBE_PID" ] && kill "$PROBE_PID" 2>/dev/null || true
	[ -f /tmp/lans-cli-test.pid ] && kill "$(cat /tmp/lans-cli-test.pid)" 2>/dev/null || true
	if [ -d "$BUNDLE" ]; then
		(cd "$BUNDLE" && sh uninstall.sh >/dev/null 2>&1) || true
	fi
	rm -rf "$TMP" /tmp/lans-cli-test.pid /tmp/lans-cli-test.log /tmp/lans-probe.out /tmp/lans-probe.pid
	rm -f /etc/rc.common
}
trap cleanup EXIT INT TERM

mkdir -p "$BUNDLE"
cp "$ROOT/files/install.sh" "$ROOT/files/uninstall.sh" "$ROOT/files/lans" "$BUNDLE/"
cp "$ROOT/files/etc/init.d/lanshare" "$BUNDLE/lanshare.init"
cp "$BIN" "$BUNDLE/lanshare"
chmod 755 "$BUNDLE/install.sh" "$BUNDLE/uninstall.sh" "$BUNDLE/lans" "$BUNDLE/lanshare.init" "$BUNDLE/lanshare"

printf '#!/bin/sh\nexit 1\n' >/etc/rc.common
chmod 755 /etc/rc.common

(cd "$BUNDLE" && sh install.sh --no-start --port 19443 >/dev/null)
test -x /usr/bin/lans

echo '--- install a test init stub in place of procd'
cat >/etc/init.d/lanshare <<'EOF'
#!/bin/sh
BIN=/usr/sbin/lanshare
PIDFILE=/tmp/lans-cli-test.pid
CONF=/etc/lanshare.conf
do_start() {
	if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
		return 0
	fi
	LANSHARE_LISTEN=0.0.0.0:19443
	LANSHARE_CERT_DIR=/etc/lanshare/tls
	LANSHARE_EXTRA_ARGS=
	. "$CONF"
	nohup "$BIN" -listen "$LANSHARE_LISTEN" -cert-dir "$LANSHARE_CERT_DIR" $LANSHARE_EXTRA_ARGS >/tmp/lans-cli-test.log 2>&1 &
	echo $! >"$PIDFILE"
}
do_stop() {
	if [ -f "$PIDFILE" ]; then
		kill "$(cat "$PIDFILE")" 2>/dev/null || true
		rm -f "$PIDFILE"
	fi
	sleep 0.4
}
case "${1:-}" in
	start) do_start ;;
	stop) do_stop ;;
	restart) do_stop; do_start ;;
	enable) mkdir -p /etc/rc.d; ln -sf /etc/init.d/lanshare /etc/rc.d/S99lanshare ;;
	disable) rm -f /etc/rc.d/S99lanshare ;;
esac
exit 0
EOF
chmod 755 /etc/init.d/lanshare
rm -f /etc/rc.d/S99lanshare

echo '--- static commands'
/usr/bin/lans help | grep -q 'lans status'
/usr/bin/lans version | grep -q 'lans 管理脚本 2.1.0'
/usr/bin/lans version | grep -q 'lanshare 2.1.0'
/usr/bin/lans config | grep -q '^LANSHARE_LISTEN=0.0.0.0:19443$'
/usr/bin/lans cert | grep -q '证书尚未生成'
/usr/bin/lans status | grep -q '未运行'
/usr/bin/lans url | grep -q 'https://'

echo '--- start, live stats, and log'
/usr/bin/lans enable | grep -q '已启用开机自启'
/usr/bin/lans start | grep -q '服务已启动'
sleep 1
/usr/bin/lans status | grep -q '运行中'
/usr/bin/lans status | grep -q '在线设备 : 0 台'
/usr/bin/lans cert | grep -q '服务器证书'
test -s /etc/lanshare/tls/cert.pem

python3 "$ROOT/tests/ws_probe.py" --port 19443 --hold 25 >/tmp/lans-probe.out 2>&1 &
PROBE_PID=$!
i=0
while [ "$i" -lt 30 ]; do
	if grep -q 'probe ready' /tmp/lans-probe.out 2>/dev/null; then
		break
	fi
	i=$((i + 1))
	sleep 0.2
done
grep -q 'probe ready' /tmp/lans-probe.out
/usr/bin/lans status >"$TMP/status-online.txt"
grep -q '在线设备 : 1 台' "$TMP/status-online.txt"
grep -q '信令连接 : 1' "$TMP/status-online.txt"
echo 'live stats with one TLS WebSocket device: OK'

echo '--- interactive menu (piped input)'
printf '1\n\n0\n' | /usr/bin/lans menu >"$TMP/menu.txt"
grep -q 'LanShare P2P 管理台' "$TMP/menu.txt"
grep -q 'LanShare P2P 状态' "$TMP/menu.txt"
grep -q '已退出。' "$TMP/menu.txt"

echo '--- change port and restart'
/usr/bin/lans port 19555 | grep -q '监听地址已更新为 0.0.0.0:19555'
sleep 1
grep -q '^LANSHARE_LISTEN=0.0.0.0:19555$' /etc/lanshare.conf
/usr/bin/lans status >"$TMP/status-port.txt"
grep -q '运行中' "$TMP/status-port.txt"
grep -q 'https://.*:19555/' "$TMP/status-port.txt"
if /usr/bin/lans port 70000 >/dev/null 2>&1; then
	echo 'invalid port accepted' >&2
	exit 1
fi

echo '--- logs and disable/enable'
/usr/bin/lans log 10 >/dev/null
/usr/bin/lans disable | grep -q '已禁用开机自启'
/usr/bin/lans status | grep -q '未启用'
/usr/bin/lans enable | grep -q '已启用开机自启'
/usr/bin/lans stop | grep -q '服务已停止'
/usr/bin/lans status | grep -q '未运行'

echo '--- unknown command fails cleanly'
if /usr/bin/lans no-such-command >/dev/null 2>&1; then
	echo 'unknown command accepted' >&2
	exit 1
fi

echo '--- uninstall'
(cd "$BUNDLE" && sh uninstall.sh >/dev/null)
[ ! -e /usr/bin/lans ] && [ ! -e /usr/sbin/lanshare ] && [ ! -e /etc/lanshare ]
echo 'CLI TEST PASSED'
