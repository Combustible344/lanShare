#!/bin/sh
# Verify release archives: contents, line endings, ELF formats, Linux smoke test
# and a --no-start install/uninstall of the extracted amd64 bundle.
# Run as root in WSL/Linux: sh tests/package-check.sh [release-dir]

set -eu

REL=${1:-/mnt/d/workspace/lanShare/release}
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d /tmp/lanshare-packages.XXXXXX)
cleanup() {
	rm -rf "$TMP"
	rm -f /etc/rc.common
}
trap cleanup EXIT INT TERM

[ "$(id -u)" = "0" ] || { echo "run as root in WSL/Linux" >&2; exit 1; }
[ -f "$REL/SHA256SUMS" ]

check_binary() {
	arch=$1
	desc=$2
	dir="$TMP/x-$arch"
	mkdir -p "$dir"
	tar -xzf "$REL/lanshare-$arch.tar.gz" -C "$dir"
	bundle="$dir/lanshare-$arch"
	for f in ARCH README.md install.sh uninstall.sh lanshare.init lanshare lans; do
		[ -f "$bundle/$f" ] || { echo "missing $f in $arch bundle" >&2; exit 1; }
	done
	# Scripts/config in the archive must use LF line endings.
	for f in install.sh uninstall.sh lanshare.init lans; do
		if LC_ALL=C grep -q "$(printf '\r')" "$bundle/$f"; then
			echo "CRLF found in $arch/$f" >&2
			exit 1
		fi
	done
	file "$bundle/lanshare" | grep -q 'ELF .* executable'
	file "$bundle/lanshare" | grep -q "$desc"
	printf '%-8s %s\n' "$arch" "$(file -b "$bundle/lanshare" | cut -d, -f1-3)"
}

echo '--- archive contents and ELF formats'
check_binary amd64 'ELF 64-bit LSB executable, x86-64'
check_binary 386 'ELF 32-bit LSB executable, Intel 80386'
check_binary arm64 'ELF 64-bit LSB executable, ARM aarch64'
check_binary armv7 'ELF 32-bit LSB executable, ARM'
check_binary armv5 'ELF 32-bit LSB executable, ARM'
check_binary mipsel 'ELF 32-bit LSB executable, MIPS'
check_binary mips 'ELF 32-bit MSB executable, MIPS'
check_binary riscv64 'ELF 64-bit LSB executable, UCB RISC-V'

echo '--- Linux smoke test on the packaged amd64 binary'
chmod +x "$TMP/x-amd64/lanshare-amd64/lanshare"
sh "$ROOT/tests/linux-smoke.sh" "$TMP/x-amd64/lanshare-amd64/lanshare"

echo '--- install/uninstall from the extracted amd64 bundle'
if [ -f /etc/lanshare.conf ] || [ -e /usr/sbin/lanshare ] || [ -e /etc/init.d/lanshare ]; then
	echo 'refusing to run: an existing LanShare install was found' >&2
	exit 1
fi
printf '#!/bin/sh\nexit 1\n' >/etc/rc.common
chmod 755 /etc/rc.common
(cd "$TMP/x-amd64/lanshare-amd64" && sh install.sh --no-start --port 9555 >/dev/null)
[ -x /usr/sbin/lanshare ] && [ -x /etc/init.d/lanshare ]
[ -x /usr/bin/lans ]
grep -q '^LANSHARE_LISTEN=0.0.0.0:9555$' /etc/lanshare.conf
/usr/sbin/lanshare -version | grep -q 'lanshare 2.2.0'
/usr/bin/lans status | grep -q '未运行'
/usr/bin/lans cert | grep -q '证书尚未生成'
(cd "$TMP/x-amd64/lanshare-amd64" && sh uninstall.sh >/dev/null)
[ ! -e /etc/init.d/lanshare ] && [ ! -e /usr/sbin/lanshare ] && [ ! -e /usr/bin/lans ] && [ ! -e /etc/lanshare.conf ] && [ ! -e /etc/lanshare ]

echo 'PACKAGE CHECK PASSED'
