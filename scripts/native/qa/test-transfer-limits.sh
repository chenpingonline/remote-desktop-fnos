#!/bin/sh
set -eu
cc -I. -Isrc/protocols/rdp -Isrc/libguac -Wno-deprecated-declarations \
    /qa/test-transfer-limits.c -L/out/lib -lguac-client-rdp -lguac \
    $(pkg-config --cflags --libs freerdp-client3 freerdp3 winpr3) -o /tmp/test-transfer-limits
LD_LIBRARY_PATH=/out/lib /tmp/test-transfer-limits
