/* Run against the packaged RDP library. Sparse files keep this test small. */
#include "fs.h"
#include <winpr/nt.h>
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(void) {
    char dir[] = "/tmp/transfer-XXXXXX";
    assert(mkdtemp(dir));
    guac_client* client = guac_client_alloc();
    guac_rdp_fs* fs = guac_rdp_fs_alloc(client, dir, 0, 0, 0);
    const int64_t limit = INT64_C(2) << 30;
    char byte = 'x';
    int first = guac_rdp_fs_open(fs, "\\first", GENERIC_WRITE, 0, FILE_CREATE, 0);
    int second = guac_rdp_fs_open(fs, "\\second", GENERIC_WRITE, 0, FILE_CREATE, 0);
    assert(first >= 0 && second >= 0);
    assert(guac_rdp_fs_write(fs, first, limit - 1, &byte, 1) == 1);
    assert(guac_rdp_fs_write(fs, first, limit, &byte, 1) == GUAC_RDP_FS_ENOSPC);
    assert(guac_rdp_fs_truncate(fs, second, limit + 1) == GUAC_RDP_FS_ENOSPC);
    assert(guac_rdp_fs_truncate(fs, second, limit) == 0);
    /* Both files together have reached the lifetime write budget. */
    assert(guac_rdp_fs_write(fs, second, 0, &byte, 1) == GUAC_RDP_FS_ENOSPC);
    guac_rdp_fs_close(fs, first);
    guac_rdp_fs_close(fs, second);
    guac_rdp_fs_free(fs);
    guac_client_free(client);
    assert(chdir(dir) == 0);
    assert(unlink("first") == 0 && unlink("second") == 0);
    assert(chdir("/") == 0 && rmdir(dir) == 0);
    puts("RDP drive limits verified: 2 GiB per file, 4 GiB per session.");
}
