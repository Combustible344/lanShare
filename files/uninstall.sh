#!/bin/sh
# Remove LanShare P2P from OpenWrt. Generated certificates under /etc/lanshare
# are removed; custom certificate directories outside that path are left alone.

set -eu

if [ "$(id -u)" != "0" ]; then
	printf '错误：请以 root 身份运行。\n' >&2
	exit 1
fi

if [ -x /etc/init.d/lanshare ]; then
	/etc/init.d/lanshare stop >/dev/null 2>&1 || true
	/etc/init.d/lanshare disable >/dev/null 2>&1 || true
fi

rm -f /etc/init.d/lanshare /usr/sbin/lanshare /usr/bin/lans /etc/lanshare.conf
rm -rf /etc/lanshare

printf 'LanShare 已卸载（服务、可执行文件、配置与 /etc/lanshare 已移除）。\n'
printf '如果你在 /etc/lanshare 之外使用过自定义证书目录，请自行清理。\n'
