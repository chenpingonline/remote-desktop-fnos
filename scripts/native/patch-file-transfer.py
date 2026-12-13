"""Bound the session drive and carry file sizes through the native RDP streams."""
from pathlib import Path

root = Path("src/protocols/rdp")


def replace(name, old, new, count=1):
    path = root / name
    source = path.read_text()
    if source.count(old) != count:
        raise SystemExit(f"{name}: expected {count} file transfer patch anchors")
    path.write_text(source.replace(old, new))


# Both fs.c and upload.c include fs.h. Keep a single limit for redirected
# drive writes, truncation and legacy Guacamole uploads.
replace("fs.h", "    uint64_t bytes_written;", """    uint64_t bytes_written;
    int created;""")
replace("fs.h", "#define GUAC_RDP_FS_H", """#define GUAC_RDP_FS_H

#define FNOS_TRANSFER_FILE_LIMIT (2ULL << 30)""")
replace("fs.h", "    char* drive_path;", """    char* drive_path;
    uint64_t transfer_bytes;
    unsigned int transfer_entries;""")
replace("fs.c", "    fs->open_files = 0;", """    fs->open_files = 0;
    fs->transfer_bytes = 0;
    fs->transfer_entries = 0;""")
replace("fs.c", "    /* Create directory first, if necessary */", """    int creating = (flags & O_CREAT) && lstat(real_path, &file_stat) != 0;
    if (creating && __atomic_fetch_add(&fs->transfer_entries, 1, __ATOMIC_RELAXED) >= 512)
        return GUAC_RDP_FS_ENOSPC;

    /* Create directory first, if necessary */""")
replace("fs.c", "    file->bytes_written = 0;", """    file->bytes_written = 0;
    file->created = creating;""")
replace("fs.c", "int guac_rdp_fs_write(", """/* Account for all writes and file growth, including through the redirected
 * drive. This lifetime limit also bounds allocations across upload retries. */
#define FNOS_TRANSFER_SESSION_LIMIT (2 * FNOS_TRANSFER_FILE_LIMIT)

static int reserve_transfer_space(guac_rdp_fs* fs, uint64_t bytes) {
    uint64_t used = __atomic_load_n(&fs->transfer_bytes, __ATOMIC_RELAXED);
    do {
        if (bytes > FNOS_TRANSFER_SESSION_LIMIT - used)
            return 0;
    } while (!__atomic_compare_exchange_n(&fs->transfer_bytes, &used, used + bytes,
                0, __ATOMIC_RELAXED, __ATOMIC_RELAXED));
    return 1;
}

int guac_rdp_fs_write(""")
replace("fs.c", """    /* Attempt write */
    lseek(file->fd, offset, SEEK_SET);""", """    struct stat st;
    if (fstat(file->fd, &st) < 0)
        return guac_rdp_fs_get_errorcode(errno);
    if (length < 0 || offset > FNOS_TRANSFER_FILE_LIMIT
            || (uint64_t) length > FNOS_TRANSFER_FILE_LIMIT - offset
            || !reserve_transfer_space(fs,
                offset > (uint64_t) st.st_size ? offset - st.st_size + length : (uint64_t) length))
        return GUAC_RDP_FS_ENOSPC;

    /* Attempt write */
    if (lseek(file->fd, offset, SEEK_SET) < 0)
        return guac_rdp_fs_get_errorcode(errno);""")
# RDP sends a 64-bit EndOfFile. A signed int wraps at exactly 2 GiB.
for source in ("fs.h", "fs.c"):
    replace(source, "guac_rdp_fs_truncate(guac_rdp_fs* fs, int file_id, int length)",
            "guac_rdp_fs_truncate(guac_rdp_fs* fs, int file_id, int64_t length)")
replace("fs.c", "    /* Attempt truncate */", """    struct stat st;
    if (fstat(file->fd, &st) < 0)
        return guac_rdp_fs_get_errorcode(errno);
    if (length < 0 || (uint64_t) length > FNOS_TRANSFER_FILE_LIMIT
            || (length > st.st_size
                && !reserve_transfer_space(fs, length - st.st_size)))
        return GUAC_RDP_FS_ENOSPC;

    /* Attempt truncate */""")
replace("channels/rdpdr/rdpdr-fs-messages.c",
        """        /* Create \\Download if it doesn't exist */
        file = guac_rdp_fs_get_file((guac_rdp_fs*) device->data, file_id);""",
        """        /* Publish the directory marker on creation. RDP servers may
         * hold a directory handle open while creating its children. */
        file = guac_rdp_fs_get_file((guac_rdp_fs*) device->data, file_id);
        if (file != NULL && file->created && (file->attributes & FILE_ATTRIBUTE_DIRECTORY)
                && strncmp(file->absolute_path, "\\\\Download\\\\", 10) == 0
                && !((guac_rdp_fs*) device->data)->disable_download)
            guac_client_for_owner(svc->client, guac_rdp_download_to_user, file->absolute_path);

        /* Create \\Download if it doesn't exist */""")
replace("channels/rdpdr/rdpdr-fs-messages.c", "if (file->bytes_written > 0", """if ((file->bytes_written > 0 || file->created)
            && !(file->attributes & FILE_ATTRIBUTE_DIRECTORY)""")

replace("upload.c", "    int file_id;\n    char file_path", """    int file_id;
    unsigned long long expected;
    char size_end;
    char file_path""")
replace("upload.c", "    /* Translate name */", """    if (sscanf(mimetype, "application/octet-stream;size=%llu%c",
                &expected, &size_end) != 1 || expected > FNOS_TRANSFER_FILE_LIMIT) {
        guac_protocol_send_ack(user->socket, stream, "Invalid upload size",
                GUAC_PROTOCOL_STATUS_CLIENT_BAD_REQUEST);
        guac_socket_flush(user->socket);
        return 0;
    }

    /* Translate name */""")
replace("upload.c", "#include <guacamole/client.h>", "#include <stdio.h>\n#include <guacamole/client.h>")
replace("upload.c", """    file_id = guac_rdp_fs_open(fs, file_path, GENERIC_WRITE, 0,
            FILE_OVERWRITE_IF, 0);""", """    file_id = guac_rdp_fs_open(fs, file_path, GENERIC_WRITE, 0,
            FILE_CREATE, 0);""")
replace("upload.h", "    int file_id;", """    int file_id;
    int64_t expected_size;""")
replace("upload.c", "    upload_status->file_id = file_id;", """    upload_status->file_id = file_id;
    upload_status->expected_size = expected;""", 2)
path = root / "upload.c"
main, object_upload = path.read_text().split("int guac_rdp_upload_put_handler(", 1)
path.write_text(main + "int guac_rdp_upload_put_handler(" +
                object_upload.replace("expected_size = expected;", "expected_size = -1;"))
replace("upload.c", "        if (bytes_written < 0) {", "        if (bytes_written <= 0) {")
replace("upload.c", """    guac_protocol_send_ack(user->socket, stream, "OK (STREAM END)",
            GUAC_PROTOCOL_STATUS_SUCCESS);
    guac_socket_flush(user->socket);""", """    if (upload_status->expected_size < 0) {
        guac_protocol_send_ack(user->socket, stream, "OK (STREAM END)",
                GUAC_PROTOCOL_STATUS_SUCCESS);
        guac_socket_flush(user->socket);
    }""")
replace("upload.c", "    /* Close file */", """    if (upload_status->expected_size >= 0
            && upload_status->offset != (uint64_t) upload_status->expected_size)
        guac_rdp_fs_delete(fs, upload_status->file_id);

    /* Close file */""")

replace("download.c", """            guac_user_free_stream(user, stream);
            guac_mem_free(download_status);""", """            guac_rdp_fs_close(fs, download_status->file_id);
            guac_user_free_stream(user, stream);
            guac_mem_free(download_status);""", 2)
replace("download.c", """    else
        guac_user_free_stream(user, stream);""", """    else {
        guac_rdp_fs_close(fs, download_status->file_id);
        guac_user_free_stream(user, stream);
        guac_mem_free(download_status);
    }""")
replace("download.c", """        guac_protocol_send_file(user->socket, stream,
                "application/octet-stream", guac_rdp_fs_basename(path));""", """        guac_rdp_fs_file* file = guac_rdp_fs_get_file(filesystem, file_id);
        char mimetype[80];
        if (file->attributes & FILE_ATTRIBUTE_DIRECTORY)
            snprintf(mimetype, sizeof(mimetype), "application/x-fnos-directory;size=0");
        else
            snprintf(mimetype, sizeof(mimetype), "application/octet-stream;size=%llu",
                    (unsigned long long) file->size);
        const char* name = strncmp(path, "\\\\Download\\\\", 10) == 0 ? path + 10
                : guac_rdp_fs_basename(path);
        guac_protocol_send_file(user->socket, stream, mimetype, name);""")
replace("download.c", "#include <guacamole/client.h>", "#include <stdio.h>\n#include <string.h>\n#include <guacamole/client.h>")
replace("download.c", """        int bytes_read = guac_rdp_fs_read(fs,
                download_status->file_id,
                download_status->offset, buffer, sizeof(buffer));""", """        guac_rdp_fs_file* file = guac_rdp_fs_get_file(fs, download_status->file_id);
        int bytes_read = file && (file->attributes & FILE_ATTRIBUTE_DIRECTORY)
                ? 0 : guac_rdp_fs_read(fs, download_status->file_id,
                        download_status->offset, buffer, sizeof(buffer));""")
