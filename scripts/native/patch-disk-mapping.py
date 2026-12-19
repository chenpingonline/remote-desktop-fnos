"""Drive operations must never fall back to a local path in guacd."""
from pathlib import Path

root = Path("src/protocols/rdp")
path = root / "fs.c"
source = path.read_text()

def section(start, end, replacement):
    global source
    i = source.index(start)
    j = source.index(end, i)
    source = source[:i] + replacement + source[j:]

def change(old, new):
    global source
    assert source.count(old) == 1, old
    source = source.replace(old, new)

section("    if (create_drive_path) {", "    guac_rdp_fs* fs =", "")
change("    fs->disable_download = disable_download;", "    fs->disable_download = 1;")
change("    fs->disable_upload = disable_upload;", "    fs->disable_upload = 1;")
change("int guac_rdp_fs_open(", '#include "mapped-drive.c"\n\nint guac_rdp_fs_open(')
change("            unlink(real_path);", "            /* Truncate through the checked handle. */")
section("    /* Create directory first", "    if (fd == -1) {", """    fd = mapped_open(fs, normalized_path, flags, create_options & FILE_DIRECTORY_FILE);
    if (fd == -1 && errno == EISDIR && !(flags & (O_EXCL | O_TRUNC)))
        fd = mapped_open(fs, normalized_path, O_RDONLY, 1);

""")
change("if (rename(file->real_path, real_path))", """if (mapped_request(fs, 'R', 0, file->absolute_path, normalized_path))""")
section('    /* If directory, attempt removal */', '    return 0;', """    if (mapped_request(fs, 'D', (file->attributes & FILE_ATTRIBUTE_DIRECTORY) ? 32 : 0,
                file->absolute_path, ""))
        return guac_rdp_fs_get_errorcode(errno);

""")
change("fdopendir(file->fd)", "fdopendir(dup(file->fd))")
change("if (statvfs(fs->drive_path, &fs_stat))", r'''int root = mapped_open(fs, "\\", O_RDONLY, 1);
    if (root < 0) return guac_rdp_fs_get_errorcode(errno);
    int result = fstatvfs(root, &fs_stat);
    close(root);
    if (result)''')
path.write_text(source)
for filename in ("fs.h", "fs.c"):
    path = root / filename
    source = path.read_text()
    change("guac_rdp_fs_truncate(guac_rdp_fs* fs, int file_id, int length)",
           "guac_rdp_fs_truncate(guac_rdp_fs* fs, int file_id, int64_t length)")
    path.write_text(source)
