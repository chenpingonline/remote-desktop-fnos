/* Exercise both CLIPRDR endpoints, with real FreeRDP file descriptors and
 * real snapshot files. Only the peer callbacks and the browser are simulated. */
#define guac_common_clipboard_send observe_message
#include "channels/cliprdr.c"
#undef guac_common_clipboard_send

#include <assert.h>
#include <sys/stat.h>

static char message[160];
static CLIPRDR_FILE_CONTENTS_REQUEST next_request;
static BYTE original[300001];
static const BYTE* expected;
static UINT32 expected_length;
static BYTE descriptors[4 + 2 * DESCRIPTOR_SIZE];

void observe_message(guac_common_clipboard* msg, guac_client* client) {
    assert(!strcmp(msg->mimetype, "text/plain") || !strcmp(msg->mimetype, FILE_MIME) ||
            !strcmp(msg->mimetype, "application/x-fnos-rdp-text-status"));
    assert((size_t)msg->length < sizeof(message));
    memcpy(message, msg->buffer, msg->length);
    message[msg->length] = 0;
}
static UINT ask_format(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_DATA_REQUEST* r) {
    assert(r->requestedFormatId == 0xc013);
    return 0;
}
static UINT ask_range(CliprdrClientContext* ctx, const CLIPRDR_FILE_CONTENTS_REQUEST* r) {
    next_request = *r;
    return 0;
}
static UINT accept_formats(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_LIST_RESPONSE* r) {
    return 0;
}
static UINT offer_files(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_LIST* r) {
    assert(r->numFormats == 1 && !strcmp(r->formats[0].formatName, "FileGroupDescriptorW"));
    return 0;
}
static UINT verify_descriptors(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_DATA_RESPONSE* r) {
    assert(r->common.msgFlags == CB_RESPONSE_OK && r->common.dataLen == sizeof(descriptors));
    assert(!memcmp(r->requestedFormatData, descriptors, sizeof(descriptors)));
    return 0;
}
static UINT verify_range(CliprdrClientContext* ctx, const CLIPRDR_FILE_CONTENTS_RESPONSE* r) {
    assert(r->streamId == 728);
    assert(r->common.msgFlags == (expected ? CB_RESPONSE_OK : CB_RESPONSE_FAIL));
    assert(r->cbRequested == expected_length);
    if (expected_length) assert(!memcmp(r->requestedData, expected, expected_length));
    return 0;
}
typedef struct {
    guac_rdp_settings settings;
    guac_rdp_client rdp;
    CliprdrClientContext ctx;
} endpoint;
static void setup(endpoint* ep, char* dir) {
    guac_client* client = guac_client_alloc();
    client->data = &ep->rdp;
    ep->rdp.settings = &ep->settings;
    ep->settings.file_clipboard_path = dir;
    ep->settings.disable_copy = ep->settings.disable_paste = 1; /* file-only mode */
    pthread_mutex_init(&ep->rdp.message_lock, NULL);
    ep->rdp.clipboard = guac_rdp_clipboard_alloc(client);
    ep->rdp.clipboard->files->ready = 1;
    ep->rdp.clipboard->cliprdr = &ep->ctx;
    ep->ctx.custom = ep->rdp.clipboard;
    ep->ctx.ClientFormatListResponse = accept_formats;
    ep->ctx.ClientFormatDataRequest = ask_format;
    ep->ctx.ClientFileContentsRequest = ask_range;
    ep->ctx.ClientFormatList = offer_files;
    ep->ctx.ClientFormatDataResponse = verify_descriptors;
    ep->ctx.ClientFileContentsResponse = verify_range;
}
static UINT32 requested_text_format;
static unsigned text_requests;
static UINT request_text(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_DATA_REQUEST* r) {
    requested_text_format = r->requestedFormatId;
    text_requests++;
    return CHANNEL_RC_OK;
}
static void test_remote_text(endpoint* ep) {
    CLIPRDR_FORMAT unicode = { .formatId = CF_UNICODETEXT }, ansi = { .formatId = CF_TEXT };
    CLIPRDR_FORMAT_LIST list = { .numFormats = 1, .formats = &unicode };
    BYTE utf16[] = { 0x2d, 0x4e, 0x87, 0x65, 0, 0 };
    BYTE ansi_text[] = "new text";
    CLIPRDR_FORMAT_DATA_RESPONSE data = {
        .common = { .msgFlags = CB_RESPONSE_OK, .dataLen = sizeof(utf16) },
        .requestedFormatData = utf16
    };
    ep->settings.disable_copy = 0;
    ep->ctx.ClientFormatDataRequest = request_text;
    text_requests = 0;
    message[0] = 0;
    assert(!guac_rdp_cliprdr_format_list(&ep->ctx, &list));
    assert(text_requests == 1 && requested_text_format == CF_UNICODETEXT);
    /* Leaving a previous file offer can also emit a file-clear event. */
    assert(!*message || !strcmp(message, "clear"));
    message[0] = 0;
    list.formats = &ansi;
    assert(!guac_rdp_cliprdr_format_list(&ep->ctx, &list));
    assert(!guac_rdp_cliprdr_format_data_response(&ep->ctx, &data));
    assert(!*message && text_requests == 2 && requested_text_format == CF_TEXT);
    data.common.dataLen = sizeof(ansi_text);
    data.requestedFormatData = ansi_text;
    assert(!guac_rdp_cliprdr_format_data_response(&ep->ctx, &data));
    assert(!strcmp(message, "new text"));
    list.formats = &unicode;
    assert(!guac_rdp_cliprdr_format_list(&ep->ctx, &list));
    data.common.dataLen = sizeof(utf16);
    data.requestedFormatData = utf16;
    assert(!guac_rdp_cliprdr_format_data_response(&ep->ctx, &data));
    assert(!strcmp(message, "中文"));
}

static UINT32 advertised[3], format_count;
static UINT record_formats(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_LIST* r) {
    format_count = r->numFormats;
    assert(format_count <= 3);
    for (UINT32 i = 0; i < format_count; i++) advertised[i] = r->formats[i].formatId;
    return CHANNEL_RC_OK;
}
static UINT accept_caps(CliprdrClientContext* ctx, const CLIPRDR_CAPABILITIES* caps) {
    return CHANNEL_RC_OK;
}
static void test_monitor_restart(endpoint* ep) {
    guac_rdp_clipboard* cb = ep->rdp.clipboard;
    file_clipboard* f = cb->files;
    ep->ctx.ClientFormatList = record_formats;
    ep->ctx.ClientCapabilities = accept_caps;
    f->ready = 0;
    assert(guac_rdp_cliprdr_send_format_list(&ep->ctx, 11, 0));
    UINT32 sent = f->sent_lists;
    assert(guac_rdp_cliprdr_send_format_list(&ep->ctx, 12, 0));
    assert(f->sent_lists == sent);
    target_clear(f, 13);
    f->format_pending = f->superseded = 1;
    assert(!guac_rdp_cliprdr_monitor_ready(&ep->ctx, NULL));
    assert(!strcmp(message, "0000000d:rejected"));
    assert(f->ready && !f->format_pending && !f->superseded);
    assert(!guac_rdp_cliprdr_send_format_list(&ep->ctx, 14, 0));
    CLIPRDR_FORMAT_LIST_RESPONSE ok = { .common.msgFlags = CB_RESPONSE_OK };
    clipboard_list_ack(&ep->ctx, &ok);
    assert(!strcmp(message, "0000000d:rejected"));
    clipboard_list_ack(&ep->ctx, &ok);
    assert(!strcmp(message, "0000000e:ok"));
}
static UINT response_flags, text_length;
static UINT record_text(CliprdrClientContext* ctx, const CLIPRDR_FORMAT_DATA_RESPONSE* r) {
    assert(r->common.dataLen < sizeof(message));
    response_flags = r->common.msgFlags;
    if (r->common.dataLen) memcpy(message, r->requestedFormatData, r->common.dataLen);
    text_length = r->common.dataLen;
    return CHANNEL_RC_OK;
}
static void test_local_text(endpoint* ep) {
    guac_rdp_clipboard* cb = ep->rdp.clipboard;
    guac_common_clipboard* input = cb->clipboard;
    ep->settings.disable_paste = 0;
    ep->ctx.ClientFormatList = record_formats;
    ep->ctx.ClientFormatDataResponse = record_text;
    CLIPRDR_FORMAT_DATA_REQUEST request = { .requestedFormatId = CF_TEXT };
    guac_common_clipboard_reset(input, "text/plain");
    guac_common_clipboard_append(input, "中文", sizeof("中文"));
    assert(!guac_rdp_cliprdr_send_format_list(&ep->ctx, 0, 0));
    BYTE unicode[] = { 0x2d, 0x4e, 0x87, 0x65, 0, 0 };
    assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
    assert(response_flags == CB_RESPONSE_FAIL && format_count == 1 && advertised[0] == CF_UNICODETEXT);

    /* A new browser stream is in progress while the remote app pastes. */
    guac_common_clipboard_reset(input, "text/plain");
    guac_common_clipboard_append(input, "next", 4);
    request.requestedFormatId = CF_UNICODETEXT;
    assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
    assert(response_flags == CB_RESPONSE_OK && text_length == sizeof(unicode));
    assert(!memcmp(message, unicode, sizeof(unicode)));
    guac_common_clipboard_append(input, "", 1);
    assert(!guac_rdp_cliprdr_send_format_list(&ep->ctx, 0, 0));
    assert(format_count == 2 && advertised[0] == CF_UNICODETEXT && advertised[1] == CF_TEXT);
    request.requestedFormatId = CF_TEXT;
    assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
    assert(response_flags == CB_RESPONSE_OK && text_length == 5 && !strcmp(message, "next"));
}

static void test_legacy_text(endpoint* ep) {
    const struct {
        char* encoding;
        const char* input;
        const char* expected;
        BYTE locale[4];
    } cases[] = {
        { "CP936", "你好\n", "\xc4\xe3\xba\xc3\r\n", { 4, 8, 0, 0 } },
        { "CP950", "中文\r\n", "\xa4\xa4\xa4\xe5\r\n", { 4, 4, 0, 0 } },
        { "CP1252", "é€", "\xe9\x80", { 9, 4, 0, 0 } },
        { "CP1252", "中文", NULL, {0} },
        { "CP936", "中文😀", NULL, {0} },
        { "CP950", "A\xef\xb8\x8f", NULL, {0} }, /* variation selector */
    };
    guac_common_clipboard* input = ep->rdp.clipboard->clipboard;
    ep->settings.clipboard_crlf = ep->settings.normalize_clipboard = 1;
    for (unsigned i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        ep->settings.legacy_text_encoding = cases[i].encoding;
        guac_common_clipboard_reset(input, "text/plain");
        guac_common_clipboard_append(input, cases[i].input, strlen(cases[i].input) + 1);
        assert(!guac_rdp_cliprdr_send_format_list(&ep->ctx, 0, 0));
        assert(advertised[0] == CF_UNICODETEXT);
        assert(format_count == (cases[i].expected ? 3 : 1));
        if (cases[i].expected) assert(advertised[1] == CF_TEXT && advertised[2] == CF_LOCALE);
        CLIPRDR_FORMAT_DATA_REQUEST request = { .requestedFormatId = CF_TEXT };
        assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
        if (cases[i].expected) {
            assert(response_flags == CB_RESPONSE_OK && text_length == strlen(cases[i].expected) + 1);
            assert(!memcmp(message, cases[i].expected, text_length));
        } else assert(response_flags == CB_RESPONSE_FAIL && !text_length);
        if (!strcmp(cases[i].input, "中文😀")) {
            const BYTE unicode[] = { 0x2d, 0x4e, 0x87, 0x65, 0x3d, 0xd8, 0x00, 0xde, 0, 0 };
            request.requestedFormatId = CF_UNICODETEXT;
            assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
            assert(response_flags == CB_RESPONSE_OK && text_length == sizeof(unicode));
            assert(!memcmp(message, unicode, sizeof(unicode)));
        }
        request.requestedFormatId = CF_LOCALE;
        assert(!guac_rdp_cliprdr_format_data_request(&ep->ctx, &request));
        if (cases[i].expected) {
            assert(response_flags == CB_RESPONSE_OK && text_length == 4 && !memcmp(message, cases[i].locale, 4));
        } else assert(response_flags == CB_RESPONSE_FAIL && !text_length);
    }
}

static UINT32 negotiated_flags;
static UINT capture_capabilities(CliprdrClientContext* ctx, const CLIPRDR_CAPABILITIES* caps) {
    CLIPRDR_GENERAL_CAPABILITY_SET cap;
    assert(caps->cCapabilitiesSets == 1);
    memcpy(&cap, caps->capabilitySets, sizeof(cap));
    negotiated_flags = cap.generalFlags;
    return CHANNEL_RC_OK;
}

/* At 2 GiB the payload length sets bit 31 and the descriptor precedes
 * the data. Read the last byte from a sparse snapshot without allocating it. */
static void test_large_snapshot(endpoint* ep) {
    ep->ctx.ClientCapabilities = capture_capabilities;
    assert(!guac_rdp_cliprdr_send_capabilities(&ep->ctx));
    assert(negotiated_flags & CB_HUGE_FILE_SUPPORT_ENABLED);
    FILEDESCRIPTORW file = { .dwFlags = FD_FILESIZE, .nFileSizeLow = 1U << 31 };
    file.cFileName[0] = 'x';
    file_snapshot* target = &ep->rdp.clipboard->files->target;
    BYTE* packed = NULL;
    UINT32 length = 0;
    assert(!cliprdr_serialize_file_list_ex(negotiated_flags, &file, 1, &packed, &length));
    assert(snapshot_descriptors(target, packed, length));
    free(packed);
    target->fp = tmpfile();
    assert(target->fp && !fseeko(target->fp, (off_t)length + file.nFileSizeLow - 1, SEEK_SET));
    assert(fputc(42, target->fp) == 42 && !fflush(target->fp));
    CLIPRDR_FILE_CONTENTS_REQUEST req = { .streamId = 728, .dwFlags = FILECONTENTS_SIZE };
    BYTE size[8] = {0, 0, 0, 128};
    expected = size;
    expected_length = sizeof(size);
    assert(!file_requested(&ep->ctx, &req));
    BYTE last = 42;
    expected = &last;
    expected_length = 1;
    req.dwFlags = FILECONTENTS_RANGE;
    req.nPositionLow = file.nFileSizeLow - 1;
    req.cbRequested = 2;
    assert(!file_requested(&ep->ctx, &req));
    snapshot_close(target);
    file.nFileSizeLow++;
    assert(!cliprdr_serialize_file_list_ex(negotiated_flags, &file, 1, &packed, &length));
    assert(!snapshot_descriptors(target, packed, length));
    free(packed);
    expected = NULL;
    expected_length = 0;
    puts("CLIPRDR verified 2 GiB size, final byte and rejection one byte above.");
}

static void test_folder(endpoint* ep) {
    FILEDESCRIPTORW entries[4] = {0};
    const char* names[] = {"root", "root\\empty", "other", "root\\file.txt"};
    for (int i = 0; i < 4; i++) {
        entries[i].dwFlags = FD_ATTRIBUTES;
        if (i < 2) entries[i].dwFileAttributes = FILE_ATTRIBUTE_DIRECTORY;
        else {
            entries[i].dwFlags |= FD_FILESIZE;
            entries[i].nFileSizeLow = i;
        }
        for (size_t j = 0; names[i][j]; j++) entries[i].cFileName[j] = names[i][j];
    }
    BYTE* raw = NULL;
    UINT32 length = 0;
    assert(!cliprdr_serialize_file_list(entries, 4, &raw, &length));
    CLIPRDR_FORMAT_DATA_RESPONSE response = {
        .common = {.msgFlags = CB_RESPONSE_OK, .dataLen = length}, .requestedFormatData = raw
    };
    file_clipboard* f = ep->rdp.clipboard->files;
    assert(!source_descriptors(&ep->ctx, &response));
    assert(strstr(message, "\n0:root/\n0:root\\empty/\n2:other\n3:root\\file.txt"));
    char command[40];
    snprintf(command,sizeof(command),"%s:0",f->offer);
    fetch_offer(ep->rdp.clipboard, command);
    assert(next_request.listIndex == 3 && next_request.cbRequested == 3);
    CLIPRDR_FILE_CONTENTS_RESPONSE data = {
        .common.msgFlags = CB_RESPONSE_OK, .streamId = next_request.streamId,
        .requestedData = (BYTE*)"abc", .cbRequested = 3
    };
    assert(!file_received(&ep->ctx, &data));
    FILE* fp = fopen(f->download_path, "rb");
    BYTE snapshot[4+3*DESCRIPTOR_SIZE+3];
    assert(fp && fread(snapshot,1,sizeof(snapshot),fp) == sizeof(snapshot) && fgetc(fp) == EOF);
    fclose(fp);
    file_snapshot selected = {0};
    assert(snapshot_descriptors(&selected, snapshot, sizeof(snapshot)-3));
    assert(selected.count == 3 && !memcmp(snapshot+sizeof(snapshot)-3,"abc",3));
    snapshot_close(&selected);
    /* Missing parent and traversal must never be offered. */
    raw[4+DESCRIPTOR_SIZE+72] = 'x';
    assert(!snapshot_descriptors(&selected,raw,length));
    raw[4+DESCRIPTOR_SIZE+72] = 'r';
    raw[4+DESCRIPTOR_SIZE+72+10] = '.';
    raw[4+DESCRIPTOR_SIZE+72+12] = '.';
    raw[4+DESCRIPTOR_SIZE+72+14] = '\\';
    assert(!snapshot_descriptors(&selected,raw,length));
    free(raw);
    source_clear(f);
    memset(&next_request,0,sizeof(next_request));
    puts("CLIPRDR directory, empty child, selected subtree, traversal rejection verified.");
}

int main(void) {
    char root[] = "/tmp/rdp-test-XXXXXX";
    assert(mkdtemp(root));
    char src[160], dst[160], other[160], token[100];
    char sid[65];
    memset(sid, 'a', 64); sid[64] = 0;
    snprintf(src, sizeof(src), "%s/%s", root, sid);
    snprintf(dst, sizeof(dst), "%s/target", root);
    snprintf(other, sizeof(other), "%s/other/target", root);
    assert(!mkdir(src, 0700) && !mkdir(dst, 0700));
    endpoint a = {0}, b = {0};
    setup(&a, src); setup(&b, dst);
    test_large_snapshot(&b);
    test_folder(&a);
    for (size_t i = 0; i < sizeof(original); i++) original[i] = i * 137U;
    FILEDESCRIPTORW files[2] = {0};
    files[0].dwFlags = files[1].dwFlags = FD_FILESIZE | FD_ATTRIBUTES;
    files[0].cFileName[0] = 0x6587;
    files[0].nFileSizeLow = sizeof(original);
    files[1].cFileName[0] = 'z'; /* zero-byte file */
    BYTE* packed = NULL;
    UINT32 length = 0;
    assert(!cliprdr_serialize_file_list(files, 2, &packed, &length) && length == sizeof(descriptors));
    memcpy(descriptors, packed, length);
    free(packed);
    CLIPRDR_FORMAT format = { .formatId = 0xc013, .formatName = "FileGroupDescriptorW" };
    CLIPRDR_FORMAT_LIST list = { .numFormats = 1, .formats = &format };
    assert(!guac_rdp_cliprdr_format_list(&a.ctx, &list) && !strcmp(message, "pending"));
    CLIPRDR_FORMAT_DATA_RESPONSE data = {
        .common = { .msgFlags = CB_RESPONSE_OK, .dataLen = length }, .requestedFormatData = descriptors
    };
    assert(!guac_rdp_cliprdr_format_data_response(&a.ctx, &data));
    file_clipboard* source = a.rdp.clipboard->files;
    assert(!strncmp(message, "offer:", 6) && strstr(message, "\n300001:文\n0:z"));
    assert(!next_request.cbRequested && !source->source_path && !source->download_path);
    char command[48];
    snprintf(command, sizeof(command), "%s:1", source->offer);
    fetch_offer(a.rdp.clipboard, command);
    assert(!strncmp(message, "download:", 9) && !next_request.cbRequested);
    struct stat st;
    assert(!stat(source->download_path, &st) && st.st_size == 4 + DESCRIPTOR_SIZE);

    /* New copy revokes the old offer. Select only the second of two
     * non-empty files, and prove the first is never requested. */
    assert(!guac_rdp_cliprdr_format_list(&a.ctx, &list));
    descriptors[4 + DESCRIPTOR_SIZE + 68] = 3;
    assert(!guac_rdp_cliprdr_format_data_response(&a.ctx, &data));
    fetch_offer(a.rdp.clipboard, command);
    assert(!strcmp(message, "unavailable") && !next_request.cbRequested);
    snprintf(command, sizeof(command), "fetch:%s:1", source->offer);
    guac_user user = { .client = a.rdp.clipboard->client };
    guac_stream stream = {0};
    file_token_blob(&user, &stream, command, strlen(command));
    assert(next_request.listIndex == 1 && next_request.cbRequested == 3);
    CLIPRDR_FILE_CONTENTS_RESPONSE selected = {
        .common.msgFlags = CB_RESPONSE_OK, .streamId = next_request.streamId,
        .requestedData = (BYTE*)"xyz", .cbRequested = 3
    };
    assert(!file_received(&a.ctx, &selected));
    assert(!strncmp(message, "download:", 9) && !source->source_path);
    assert(!stat(source->download_path, &st) && st.st_size == 4 + DESCRIPTOR_SIZE + 3);
    FILE* download = fopen(source->download_path, "rb");
    assert(download && !fseek(download, 4 + DESCRIPTOR_SIZE, SEEK_SET));
    char content[4] = {0};
    assert(fread(content, 1, 3, download) == 3 && !strcmp(content, "xyz"));
    fclose(download);

    /* Replacing the selection during a read cancels the partial snapshot.
     * Its late chunks cannot complete a new download or cross-session paste. */
    snprintf(command, sizeof(command), "%s:0", source->offer);
    fetch_offer(a.rdp.clipboard, command);
    assert(next_request.listIndex == 0 && next_request.cbRequested > 0);
    selected.streamId = next_request.streamId;
    assert(!guac_rdp_cliprdr_format_list(&a.ctx, &list));
    assert(!source->source.fp && !source->download_path);
    assert(!file_received(&a.ctx, &selected) && !strcmp(message, "pending"));
    descriptors[4 + DESCRIPTOR_SIZE + 68] = 0;
    assert(!guac_rdp_cliprdr_format_data_response(&a.ctx, &data));
    snprintf(command, sizeof(command), "%s:all", source->offer);
    fetch_offer(a.rdp.clipboard, command);
    assert(!file_received(&a.ctx, &selected)); /* stale response */
    puts("Copy fetched no bytes; selected download, stale offer and empty file verified.");
    for (UINT32 pos = 0; pos < sizeof(original);) {
        assert(next_request.listIndex == 0 && next_request.nPositionLow == pos);
        UINT32 n = next_request.cbRequested;
        assert(n > 0 && n <= sizeof(original) - pos);
        CLIPRDR_FILE_CONTENTS_RESPONSE block = {
            .common.msgFlags = CB_RESPONSE_OK, .streamId = next_request.streamId,
            .requestedData = original + pos, .cbRequested = n
        };
        assert(!file_received(&a.ctx, &block));
        pos += n;
    }
    assert(strlen(message) == 32);
    snprintf(token, sizeof(token), "%s/%.32s", sid, message);
    b.settings.file_clipboard_path = other;
    file_install(b.rdp.clipboard, token);
    assert(!strcmp(message, "rejected"));
    b.settings.file_clipboard_path = dst;
    file_install(b.rdp.clipboard, token);
    CLIPRDR_FORMAT_LIST_RESPONSE ack = { .common.msgFlags = CB_RESPONSE_OK };
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strncmp(message, "installed:", 10) && !strcmp(message + 10, token));
    CLIPRDR_FORMAT_DATA_REQUEST get = { .requestedFormatId = FILE_FORMAT };
    assert(!guac_rdp_cliprdr_format_data_request(&b.ctx, &get));
    source_clear(a.rdp.clipboard->files); /* Already-open target survives unlink. */
    CLIPRDR_FILE_CONTENTS_REQUEST req = { .streamId = 728, .dwFlags = FILECONTENTS_RANGE };
    for (UINT32 pos = 0; pos < sizeof(original); pos += expected_length) {
        req.nPositionLow = pos;
        req.cbRequested = 100000;
        expected_length = sizeof(original) - pos;
        if (expected_length > req.cbRequested) expected_length = req.cbRequested;
        expected = original + pos;
        assert(!file_requested(&b.ctx, &req));
    }
    req.listIndex = 1; req.dwFlags = FILECONTENTS_SIZE;
    BYTE zero[8] = {0};
    expected = zero; expected_length = 8;
    assert(!file_requested(&b.ctx, &req));
    req.listIndex = 2; expected = NULL; expected_length = 0;
    assert(!file_requested(&b.ctx, &req));
    /* Monitor-ready and abandoned text offers must not acknowledge a later
     * paste. This channel must also work with file redirection disabled. */
    b.settings.file_clipboard_path = NULL;
    file_clipboard* f = b.rdp.clipboard->files;
    message[0] = 0;
    target_clear(f, 0);
    target_clear(f, 1);
    target_clear(f, 2);
    clipboard_list_ack(&b.ctx, &ack);
    clipboard_list_ack(&b.ctx, &ack);
    assert(!*message);
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strcmp(message, "00000002:ok"));
    target_clear(f, 3);
    ack.common.msgFlags = CB_RESPONSE_FAIL;
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strcmp(message, "00000003:rejected"));

    /* A stray reply while no format list is pending must not steal a slot. */
    ack.common.msgFlags = CB_RESPONSE_OK;
    clipboard_list_ack(&b.ctx, &ack);
    target_clear(f, 4);
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strcmp(message, "00000004:ok"));

    b.settings.file_clipboard_path = dst;
    target_clear(f, 5);
    CLIPRDR_FORMAT empty_format = {0};
    CLIPRDR_FORMAT_LIST remote = { .numFormats = 1, .formats = &empty_format };
    assert(!guac_rdp_cliprdr_format_list(&b.ctx, &remote));
    assert(!strcmp(message, "00000005:rejected"));
    target_clear(f, 6);
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strcmp(message, "00000005:rejected"));
    clipboard_list_ack(&b.ctx, &ack);
    assert(!strcmp(message, "00000006:ok"));
    b.settings.file_clipboard_path = NULL;

    test_monitor_restart(&b);
    test_local_text(&b);
    test_legacy_text(&b);
    test_remote_text(&b); /* Text only */
    test_remote_text(&a); /* Files and text */
    guac_rdp_clipboard_free(a.rdp.clipboard);
    guac_rdp_clipboard_free(b.rdp.clipboard);
    assert(!rmdir(src) && !rmdir(dst) && !rmdir(root));
    puts("CLIPRDR copy/paste verified: superseded replies, Unicode and ASCII offers, CP936/950/1252 text and locale, lossless fallback, staged text, multi-file, empty file, multi-range bytes, expired source and owner isolation.");
}
