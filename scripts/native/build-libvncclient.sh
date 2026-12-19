#!/bin/sh
# Use the same Debian source and fixes as the headers used for Guacamole.
set -eu
cd /tmp/vnc
test "$(dpkg-query -W -f='${Version}' libvncserver-dev)" = '0.9.14+dfsg-1+deb12u2'
sha256sum -c <<'SUMS'
917b1b2cdb7853fd2c5f016a5a2468f74f94970d00e5995397cfba5f4564424d  vnc.orig.tar.xz
ca60b388eb440585581985edc3e6b8487404345c292d41099b32fb277a3eea1e  vnc.debian.tar.xz
SUMS
tar xf vnc.orig.tar.xz --strip-components=1
tar xf vnc.debian.tar.xz
while read -r fix; do patch -p1 --fuzz=0 < "debian/patches/$fix"; done < debian/patches/series
patch -p1 --fuzz=0 < libvncclient-write.patch
export DEB_BUILD_MAINT_OPTIONS=hardening=+all
eval "$(dpkg-buildflags --export=sh)"
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DWITH_PNG=OFF -DWITH_OPENSSL=OFF -DWITH_EXAMPLES=OFF -DWITH_TESTS=OFF
cmp /usr/include/rfb/rfbconfig.h build/rfb/rfbconfig.h
cmake --build build --target vncclient -j4
strip --strip-unneeded build/libvncclient.so.1
install -m755 build/libvncclient.so.1 /out/lib/libvncclient.so.1
printf 'libvncclient-local-patch\tserialize-outbound-messages\n' >> /out/dependencies.tsv
install -m644 libvncclient-write.patch build-libvncclient.sh /out/licenses/
