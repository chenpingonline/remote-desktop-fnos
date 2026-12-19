package app

import "golang.org/x/sys/unix"

// fnOS can grant traversal without directory listing on a share's parents.
const diskParentAccess = unix.O_PATH
