#!/bin/sh
set -eu
# TestDiskMapping invokes the client for both modes. The XRDP fixture writes files.
[ "$2" = rw ] || exit 0
export QA_DISK_SOCKET="$1"
exec python3 -u /tmp/test-full-rdp.py
