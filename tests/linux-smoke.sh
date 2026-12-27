#!/bin/sh
# Smoke test the Linux build inside a POSIX environment (run from WSL/Linux).
# Usage: sh tests/linux-smoke.sh /path/to/lanshare-linux-amd64

set -eu

BIN=${1:-/mnt/d/workspace/lanShare/tools/lanshare-linux-amd64}
[ -x "$BIN" ] || { echo "binary not found or not executable: $BIN" >&2; exit 1; }

TMP=$(mktemp -d /tmp/lanshare-smoke.XXXXXX)
PID=""
cleanup() {
	if [ -n "$PID" ]; then
		kill "$PID" 2>/dev/null || true
		wait "$PID" 2>/dev/null || true
	fi
	rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

"$BIN" -listen 127.0.0.1:18445 -cert-dir "$TMP/tls" -grace 1s >"$TMP/out.log" 2>"$TMP/err.log" &
PID=$!

i=0
while [ "$i" -lt 30 ]; do
	if curl -fsSk --max-time 2 https://127.0.0.1:18445/healthz >"$TMP/health.json" 2>/dev/null; then
		break
	fi
	i=$((i + 1))
	sleep 0.2
done

if [ "$i" -ge 30 ]; then
	echo "server did not become healthy" >&2
	cat "$TMP/err.log" >&2
	exit 1
fi

grep -q '"service":"lanshare"' "$TMP/health.json"
grep -q '"version":"2.1.0"' "$TMP/health.json"
grep -q '"online":0' "$TMP/health.json"
curl -fsSk --max-time 3 https://127.0.0.1:18445/ -o "$TMP/index.html"
grep -q '局域网快传' "$TMP/index.html"
curl -fsSk --max-time 3 https://127.0.0.1:18445/app.js -o "$TMP/app.js"
curl -fsSk --max-time 3 https://127.0.0.1:18445/style.css -o "$TMP/style.css"
curl -fsSk -D "$TMP/headers.txt" -o /dev/null https://127.0.0.1:18445/
grep -qi '^content-security-policy:' "$TMP/headers.txt"
grep -qi '^x-content-type-options: nosniff' "$TMP/headers.txt"

[ -s "$TMP/tls/ca.pem" ] && [ -s "$TMP/tls/cert.pem" ] && [ -s "$TMP/tls/key.pem" ]
KEY_PERM=$(stat -c '%a' "$TMP/tls/key.pem")
[ "$KEY_PERM" = "600" ] || { echo "private key mode is $KEY_PERM, want 600" >&2; exit 1; }

if command -v openssl >/dev/null 2>&1; then
	openssl x509 -in "$TMP/tls/cert.pem" -noout -text >"$TMP/cert.txt"
	grep -q '127.0.0.1' "$TMP/cert.txt"
fi

RSS=$(ps -o rss= -p "$PID" | tr -d ' ')
echo "linux smoke test ok - TLS, embedded web UI, CSP headers, cert files; idle RSS ${RSS} KB"
echo "--- server log ---"
cat "$TMP/err.log"
