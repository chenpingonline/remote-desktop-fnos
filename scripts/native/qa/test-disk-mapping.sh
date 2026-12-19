#!/bin/sh
set -eu
cc -I. -Isrc/protocols/rdp -Isrc/libguac -Wno-deprecated-declarations \
    /qa/test-disk-mapping.c -L/out/lib -lguac-client-rdp -lguac \
    $(pkg-config --cflags --libs freerdp-client3 freerdp3 winpr3) -o /tmp/test-disk-mapping
LD_LIBRARY_PATH=/out/lib RD_MAPPED_DRIVE_CLIENT=/tmp/test-disk-mapping /app.test -test.run "^TestDiskMapping$" -test.v
