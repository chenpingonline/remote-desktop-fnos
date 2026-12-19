/* Exercise the same RDP filesystem callbacks used by Windows through the
 * Go session broker. Only the fnOS directory authorization API is mocked. */
#include "fs.h"
#include <winpr/nt.h>
#include <assert.h>
#include <string.h>

int main(int argc, char** argv) {
    assert(argc == 3);
    guac_client* client = guac_client_alloc();
    guac_rdp_fs* fs = guac_rdp_fs_alloc(client, argv[1], 0, 1, 1);
    guac_rdp_fs_info info;
    assert(guac_rdp_fs_get_info(fs, &info) == 0);
    int sample = guac_rdp_fs_open(fs, "\\sample", GENERIC_READ, 0, FILE_OPEN, 0);
    char buffer[7];
    assert(sample >= 0 && guac_rdp_fs_read(fs, sample, 0, buffer, 7) == 7);
    assert(!memcmp(buffer, "example", 7));
    guac_rdp_fs_close(fs, sample);
    assert(guac_rdp_fs_open(fs, "\\private", GENERIC_READ, 0, FILE_OPEN, 0) < 0);
    assert(guac_rdp_fs_open(fs, "\\link\\outside", GENERIC_WRITE, 0, FILE_CREATE, 0) < 0);
    int id = guac_rdp_fs_open(fs, "\\new", GENERIC_WRITE, 0, FILE_CREATE, 0);
    if (!strcmp(argv[2], "rw")) {
        assert(id >= 0 && guac_rdp_fs_write(fs, id, 0, buffer, 7) == 7);
        assert(guac_rdp_fs_rename(fs, id, "\\renamed") == 0);
        guac_rdp_fs_close(fs, id);
        id = guac_rdp_fs_open(fs, "\\renamed", GENERIC_READ, 0, FILE_OPEN, 0);
        assert(id >= 0 && guac_rdp_fs_delete(fs,id) == 0);
        guac_rdp_fs_close(fs,id);
    }
    else assert(id < 0);
    guac_rdp_fs_free(fs);
    guac_client_free(client);
}
