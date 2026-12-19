#!/bin/sh
# Run inside the built native image, with this directory mounted at /qa.
set -eu
cc -I. -Isrc/protocols/rdp -Isrc/common -Isrc/libguac -ffunction-sections -fdata-sections \
    -Wno-deprecated-declarations /qa/test-display-scaling.c -Wl,--gc-sections \
    -L/opt/remote-desktop/lib -lguac -lpthread \
    $(pkg-config --cflags --libs freerdp-client3 freerdp3 winpr3) -o /tmp/test-display-scaling
/tmp/test-display-scaling
