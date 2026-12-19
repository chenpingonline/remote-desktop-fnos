"""Wire the file clipboard into the pinned Guacamole 1.6.0 RDP adapter."""
from pathlib import Path

root = Path("src/protocols/rdp")
def replace(file, old, new):
    path = root / file
    src = path.read_text()
    assert src.count(old) == 1, (file, old)
    path.write_text(src.replace(old, new))

replace("settings.c", '    "disable-copy",', '    "file-clipboard-path",\n    "legacy-text-encoding",\n    "disable-copy",')
replace("settings.c", '    IDX_DISABLE_COPY,\n', '    IDX_FILE_CLIPBOARD_PATH,\n    IDX_LEGACY_TEXT_ENCODING,\n    IDX_DISABLE_COPY,\n')
replace("settings.c", "    /* Parse clipboard copy disable flag */", '''
    settings->file_clipboard_path = guac_user_parse_args_string(user, GUAC_RDP_CLIENT_ARGS,
            argv, IDX_FILE_CLIPBOARD_PATH, NULL);
    settings->legacy_text_encoding = guac_user_parse_args_string(user, GUAC_RDP_CLIENT_ARGS,
            argv, IDX_LEGACY_TEXT_ENCODING, NULL);
    /* Parse clipboard copy disable flag */''')
replace("settings.c", "    guac_mem_free(settings->drive_path);", "    guac_mem_free(settings->file_clipboard_path);\n    guac_mem_free(settings->legacy_text_encoding);\n    guac_mem_free(settings->drive_path);")
replace("settings.h", "    int disable_copy;", "    int disable_copy;\n    char* file_clipboard_path;\n    char* legacy_text_encoding;")
replace("rdp.c", "if (!(settings->disable_copy && settings->disable_paste))", "if (settings->file_clipboard_path || !(settings->disable_copy && settings->disable_paste))")
replace("user.c", "if (!settings->disable_paste)", "if (settings->file_clipboard_path || !settings->disable_paste)")
replace("channels/cliprdr.h", "    UINT requested_format;", "    UINT requested_format;\n    struct file_clipboard* files;")
c = "channels/cliprdr.c"
replace(c, "#include <assert.h>", '#include "file-clipboard.c"\n\n#include <assert.h>')
replace(c, ".generalFlags = CB_USE_LONG_FORMAT_NAMES", ".generalFlags = CB_USE_LONG_FORMAT_NAMES | (file_directory(clipboard) ? CB_STREAM_FILECLIP_ENABLED | CB_FILECLIP_NO_FILE_PATHS | CB_HUGE_FILE_SUPPORT_ENABLED : 0)")
# CLIPRDR data replies carry no format ID. Text-only sessions need the same
# one-outstanding-request rule as sessions which also redirect files.
path = root / c
src = path.read_text()
begin = src.index("    /* Prefer Unicode (in this case, UTF-16) */")
end = src.index("\n}", begin)
replace(c, src[begin:end], '''    file_clipboard* f = clipboard->files;
    if (file_directory(clipboard)) {
        target_cancel(clipboard);
        pthread_mutex_lock(&rdp_client->message_lock);
        int had_files = !f->local_owner && f->file_format;
        f->local_owner = 0;
        source_clear(f);
        f->file_format = 0;
        for (UINT32 i = 0; i < format_list->numFormats; i++) {
            const CLIPRDR_FORMAT* format = &format_list->formats[i];
            if (format->formatName && !strcmp(format->formatName, "FileGroupDescriptorW")
                    && format->formatId >= 0xc000) {
                f->file_format = format->formatId;
                break;
            }
        }
        if (f->file_format) file_event(clipboard, "pending");
        else if (had_files) file_event(clipboard, "clear");
        pthread_mutex_unlock(&rdp_client->message_lock);
    }

    UINT32 wanted = f->file_format;
    if (!wanted && !rdp_client->settings->disable_copy) {
        if (guac_rdp_cliprdr_format_supported(format_list, CF_UNICODETEXT)) wanted = CF_UNICODETEXT;
        else if (guac_rdp_cliprdr_format_supported(format_list, CF_TEXT)) wanted = CF_TEXT;
    }
    if (f->format_pending) {
        f->superseded = 1;
        f->queued_format = wanted;
        return CHANNEL_RC_OK;
    }
    if (!wanted) return CHANNEL_RC_OK;
    return guac_rdp_cliprdr_send_format_data_request(cliprdr, wanted);
''')
replace(c, "    clipboard->requested_format = format;", """    clipboard->requested_format = format;
    clipboard->files->format_pending = 1;""")
replace(c, "    clipboard->cliprdr = NULL;", """    pthread_mutex_lock(&rdp_client->message_lock);
    clipboard->files->ready = 0;
    clipboard->cliprdr = NULL;
    target_reset(clipboard);
    if (clipboard->files->file_format) file_event(clipboard, "clear");
    source_clear(clipboard->files);
    clipboard->files->file_format = 0;
    pthread_mutex_unlock(&rdp_client->message_lock);""")
replace(c, "    guac_iconv_write* remote_writer;", '''
    if (file_directory(clipboard) && format_data_request->requestedFormatId == FILE_FORMAT)
        return file_descriptors_requested(cliprdr);
    if (settings->disable_paste) {
        CLIPRDR_FORMAT_DATA_RESPONSE failed = { .common.msgFlags = CB_RESPONSE_FAIL };
        return cliprdr->ClientFormatDataResponse(cliprdr, &failed);
    }
    UINT32 requested = format_data_request->requestedFormatId;
    if (requested == CF_LOCALE || (requested == CF_TEXT && settings->legacy_text_encoding))
        return legacy_text_response(clipboard, cliprdr, requested);
    guac_iconv_write* remote_writer;''')
replace(c, "    /* Ignore received data if copy has been disabled */", '''
    file_clipboard* f = clipboard->files;
    if (!f->format_pending) return CHANNEL_RC_OK;
    f->format_pending = 0;
    if (f->superseded) {
        f->superseded = 0;
        if (!f->queued_format) return CHANNEL_RC_OK;
        return guac_rdp_cliprdr_send_format_data_request(cliprdr, f->queued_format);
    }
    if (f->file_format && clipboard->requested_format == f->file_format)
    {
        guac_rdp_client* owner = clipboard->client->data;
        pthread_mutex_lock(&owner->message_lock);
        UINT result = f->local_owner ? CHANNEL_RC_OK : source_descriptors(cliprdr, format_data_response);
        pthread_mutex_unlock(&owner->message_lock);
        return result;
    }
    if (!(format_data_response->common.msgFlags & CB_RESPONSE_OK))
        return CHANNEL_RC_OK;
    /* Ignore received data if copy has been disabled */''')
replace(c, "    cliprdr->MonitorReady =", '''    if (file_directory(clipboard)) {
        cliprdr->ServerFileContentsRequest = file_requested;
        cliprdr->ServerFileContentsResponse = file_received;
    }
    cliprdr->ServerFormatListResponse = clipboard_list_ack;
    cliprdr->MonitorReady =''')
replace(c, "    clipboard->client = client;", '''    clipboard->files = guac_mem_zalloc(sizeof(file_clipboard));
    clipboard->files->offered_text = guac_mem_alloc(GUAC_COMMON_CLIPBOARD_MAX_LENGTH);
    pthread_mutex_init(&clipboard->files->target_lock, NULL);
    clipboard->client = client;''')
replace(c, "    guac_common_clipboard_free(clipboard->clipboard);", '''    source_clear(clipboard->files);
    snapshot_close(&clipboard->files->target);
    pthread_mutex_destroy(&clipboard->files->target_lock);
    guac_mem_free(clipboard->files->legacy_bytes);
    guac_mem_free(clipboard->files->offered_text);
    guac_mem_free(clipboard->files);
    guac_common_clipboard_free(clipboard->clipboard);''')
replace(c, "    /* Handle any future \"blob\" and \"end\" instructions", '''    if (!strcmp(mimetype, FILE_MIME)) {
        if (file_directory(clipboard)) stream->blob_handler = file_token_blob;
        return 0;
    }
    if (rdp_client->settings->disable_paste) return 0;
    UINT32 text_id = 0;
    if (strcmp(mimetype, "text/plain")) {
        const char* prefix = "text/plain;fnos-id=";
        if (strncmp(mimetype, prefix, strlen(prefix))) return 0;
        const char* id = mimetype + strlen(prefix);
        if (strlen(id) != 8 || strspn(id, "0123456789abcdef") != 8) return 0;
        text_id = strtoul(id, NULL, 16);
        if (!text_id) return 0;
    }
    stream->data = (void*)(uintptr_t)text_id;

    /* Handle any future "blob" and "end" instructions''')

# The initial format list, legacy text, tagged text and files share one ordered
# CLIPRDR response sequence. Only tagged transfers report back to the browser.
replace(c, "send_format_list(CliprdrClientContext* cliprdr)", "send_format_list(CliprdrClientContext* cliprdr, UINT32 text_id, int initial)")
replace(c, "    /* Respond with capabilities ... */", """
    /* A restarted Windows clipboard service can initiate a fresh handshake
     * without disconnecting the desktop or replacing the channel context. */
    guac_rdp_client* rdp = clipboard->client->data;
    pthread_mutex_lock(&rdp->message_lock);
    clipboard->files->ready = 0;
    target_reset(clipboard);
    if (clipboard->files->file_format) file_event(clipboard, "clear");
    source_clear(clipboard->files);
    clipboard->files->file_format = 0;
    clipboard->files->format_pending = clipboard->files->superseded = 0;
    clipboard->files->queued_format = 0;
    pthread_mutex_unlock(&rdp->message_lock);

    /* Respond with capabilities ... */""")
replace(c, "send_format_list(cliprdr);", "send_format_list(cliprdr, 0, 1);")
replace(c, "    int retval = cliprdr->ClientFormatList(cliprdr, &format_list);", """
    file_clipboard* f = clipboard->files;
    if (!initial && !f->ready) {
        pthread_mutex_unlock(&rdp_client->message_lock);
        return CHANNEL_RC_NOT_CONNECTED;
    }
    snapshot_text(clipboard);
    if (f->legacy_bytes) format_list.numFormats = 3;
    else if (f->offered_ascii && !rdp_client->settings->legacy_text_encoding) format_list.numFormats = 2;
    else format_list.numFormats = 1;
    target_clear(f, text_id);
    int retval = cliprdr->ClientFormatList(cliprdr, &format_list);
    if (retval) list_send_failed(f);
    else if (initial) f->ready = 1;
    else take_clipboard_ownership(clipboard);""")
# CF_LOCALE accompanies CF_TEXT when using an explicitly configured code page.
replace(c, "{ .formatId = CF_TEXT },\n            { .formatId = CF_UNICODETEXT }",
        "{ .formatId = CF_UNICODETEXT },\n            { .formatId = CF_TEXT },\n            { .formatId = CF_LOCALE }")
replace(c, "    const char* input = clipboard->clipboard->buffer;", "")
replace(c, "    BYTE* start = (BYTE*) output;", """    pthread_mutex_lock(&rdp_client->message_lock);
    file_clipboard* f = clipboard->files;
    if (format_data_request->requestedFormatId == CF_TEXT && !f->offered_ascii) {
        CLIPRDR_FORMAT_DATA_RESPONSE failed = { .common.msgFlags = CB_RESPONSE_FAIL };
        UINT result = cliprdr->ClientFormatDataResponse(cliprdr, &failed);
        pthread_mutex_unlock(&rdp_client->message_lock);
        guac_mem_free(output);
        return result;
    }
    const char* input = f->offered_text;
    BYTE* start = (BYTE*) output;""")
replace(c, "local_reader, &input, clipboard->clipboard->length,", "local_reader, &input, f->offered_length,")
replace(c, "    pthread_mutex_lock(&(rdp_client->message_lock));\n    UINT result = cliprdr->ClientFormatDataResponse",
        "    UINT result = cliprdr->ClientFormatDataResponse")
replace(c, "guac_rdp_cliprdr_send_format_list(clipboard->cliprdr);", """
        UINT32 id = (UINT32)(uintptr_t)stream->data;
        if (guac_rdp_cliprdr_send_format_list(clipboard->cliprdr, id, 0) && id)
            text_list_event(clipboard, id, 0);""")
replace(c, "    else\n        guac_client_log(client, GUAC_LOG_DEBUG, \"Clipboard data has been \"", '''    else if (stream->data)
        text_list_event(clipboard, (UINT32)(uintptr_t)stream->data, 0);
    else
        guac_client_log(client, GUAC_LOG_DEBUG, "Clipboard data has been "''')
# Late inbound FormatDataResponse must never replace text offered to Windows.
replace(c, """        guac_common_clipboard_reset(clipboard->clipboard, "text/plain");
        guac_common_clipboard_append(clipboard->clipboard, received_data, length);
        guac_common_clipboard_send(clipboard->clipboard, client);""", """        guac_common_clipboard* incoming = guac_common_clipboard_alloc();
        guac_common_clipboard_reset(incoming, "text/plain");
        guac_common_clipboard_append(incoming, received_data, length);
        guac_common_clipboard_send(incoming, client);
        guac_common_clipboard_free(incoming);""")
