#!/bin/sh
# 在 Ubuntu 26.04 amd64 本机从官方源码构建 GNOME !455。以普通用户运行。
# 运行前可查看本文件。仅最后替换系统服务程序时需要 sudo，不生成或安装自制 deb。
set -eu
fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || fail '请以普通用户运行。'
. /etc/os-release
[ "$ID/$VERSION_ID" = ubuntu/26.04 ] && [ "$(dpkg --print-architecture)" = amd64 ] ||
    fail '此版本只针对 Ubuntu 26.04 amd64。'

package=gnome-remote-desktop
base=50.2-0ubuntu0.1
mode=${1:---apply}
case "$mode" in --apply|--rollback|--build-only) ;; *) fail '可用选项：--apply、--rollback、--build-only';; esac
daemon=/usr/libexec/gnome-remote-desktop-daemon
backup=/var/backups/gnome-remote-desktop-mr455-50.2-amd64
official_hash=c117146f074f68f80b51b6a427e5dba211b02ca35e24a5e1cc5b76c0b9e123c6
hash() { sha256sum "$1" | cut -d' ' -f1; }
check_base() {
    [ "$(dpkg-query -W -f='${db:Status-Status} ${Version}' "$package" 2>/dev/null)" = "installed $base" ] ||
        fail "仅支持 Ubuntu 官方包 $package $base。"
}
# 针对同一文件系统内的临时副本操作，最后通过 rename 完成替换。
replace_daemon() {
    staging=$(sudo mktemp /usr/libexec/.grd-mr455.XXXXXX)
    if sudo install -o root -g root -m 0755 "$1" "$staging" &&
       [ "$(hash "$staging")" = "$2" ] && sudo mv -fT "$staging" "$daemon"; then
        printf '操作成功。保存工作后，请重新启动 Ubuntu 以加载服务程序。\n'
    else
        sudo rm -f "$staging"
        fail '服务程序替换失败。'
    fi
}
if [ "$mode" != --build-only ]; then
    check_base
    current=$(hash "$daemon")
    if [ "$mode" = --rollback ]; then
        [ "$current" != "$official_hash" ] || { echo '当前已经是官方原版。'; exit 0; }
        [ -f "$backup/applied.sha256" ] && [ "$current" = "$(cat "$backup/applied.sha256")" ] ||
            fail '当前程序与本脚本安装的版本不匹配，已停止。'
        [ "$(hash "$backup/original")" = "$official_hash" ] || fail '备份校验失败。'
        replace_daemon "$backup/original" "$official_hash"
        exit 0
    fi
    if [ -f "$backup/applied.sha256" ] && [ "$current" = "$(cat "$backup/applied.sha256")" ]; then
        echo '已应用 !455。'; exit 0
    fi
    [ "$current" = "$official_hash" ] || fail '当前程序与 Ubuntu 官方原版不匹配，已停止。'
fi
for tool in curl patch dpkg-source dpkg-checkbuilddeps; do
    command -v "$tool" >/dev/null || fail '请先安装基础工具：sudo apt install build-essential dpkg-dev curl ca-certificates patch'
done
work=$(mktemp -d "$PWD/grd-mr455.XXXXXX")
cd "$work"
printf '构建目录：%s\n' "$work"
archive=https://archive.ubuntu.com/ubuntu/pool/main/g/gnome-remote-desktop
mr=https://gitlab.gnome.org/GNOME/gnome-remote-desktop/-/merge_requests/455.patch
fetch() { curl --fail --show-error --silent --location --proto '=https' --proto-redir '=https' --retry 2 "$1" -o "$2"; }
for file in "${package}_${base}.dsc" "${package}_50.2.orig.tar.xz" "${package}_${base}.debian.tar.xz"; do
    fetch "$archive/$file" "$file"
done
fetch "$mr" 455.patch
# 源码哈希取自 Ubuntu 签名 APT 索引；补丁对应 GNOME 提交 4b69dfebb015af7d9467550a3644de1a815d308f。
sha256sum -c <<'HASHES'
5e94e8b3bfedc5cc3d3ac2fdaed1c750a28986ff8f0d18007c2bc714bb0c491f  gnome-remote-desktop_50.2-0ubuntu0.1.dsc
31df628f4113573f136ffc8dc001763aed633cd85bed21e58bc61f8a17df091f  gnome-remote-desktop_50.2.orig.tar.xz
52d6c81047face9cd39e9e67b79d676ed9e850216b2d997a2c73e946f5903e10  gnome-remote-desktop_50.2-0ubuntu0.1.debian.tar.xz
a19212e222e436d80cc9d8421041f615ae3e660d24d27016c04800bd1ce5ea14  455.patch
HASHES
dpkg-source -x "${package}_${base}.dsc" source
cd source
if ! dpkg-checkbuilddeps; then
    printf '请用 Ubuntu 的 apt 安装上述构建依赖，再重新运行脚本：\n  sudo apt build-dep "%s/source"\n' "$work"
    exit 1
fi
cat ../455.patch
patch --batch --forward --fuzz=0 -p1 < ../455.patch
# 按 Ubuntu 的硬化和功能选项配置，只编译 RDP 服务主程序。
export DEB_BUILD_OPTIONS=nocheck
debian/rules override_dh_auto_configure
builddir="obj-$(dpkg-architecture -qDEB_HOST_GNU_TYPE)"
ninja -C "$builddir" -j4 src/gnome-remote-desktop-daemon
built="$PWD/$builddir/src/gnome-remote-desktop-daemon"
[ -x "$built" ] || fail '找不到已编译的服务程序。'
strip --strip-unneeded "$built"
digest=$(hash "$built")
printf '本机编译完成：%s\nSHA-256：%s\n' "$built" "$digest"
[ "$mode" != --build-only ] || exit 0
check_base
[ "$(hash "$daemon")" = "$official_hash" ] || fail '构建期间系统程序发生变化，已停止。'
sudo install -d -o root -g root -m 0755 "$backup"
sudo install -o root -g root -m 0755 "$daemon" "$backup/original"
[ "$(hash "$backup/original")" = "$official_hash" ] || fail '备份校验失败。'
printf '%s\n' "$digest" > "$work/applied.sha256"
sudo install -o root -g root -m 0644 "$work/applied.sha256" "$backup/applied.sha256"
replace_daemon "$built" "$digest"
