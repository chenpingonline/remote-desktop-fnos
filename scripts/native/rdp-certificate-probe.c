/* Included in Guacamole's RDP user join handler. A private probe uses the
 * same parsed security settings and FreeRDP library as a desktop session. */
#include <freerdp/settings.h>

typedef struct {
    rdpContext base;
    guac_socket* socket;
} rdp_probe_context;

static void rdp_probe_reply(rdp_probe_context* probe, const char* value, size_t length) {
    guac_socket* socket = probe->socket;
    if (!socket) return;
    probe->socket = NULL; /* Only one result per inspection. */
    guac_socket_instruction_begin(socket);
    guac_socket_write_string(socket, "9.rdp-probe,");
    guac_socket_write_int(socket, length);
    guac_socket_write_string(socket, ".");
    guac_socket_write(socket, value, length);
    guac_socket_write_string(socket, ";");
    guac_socket_instruction_end(socket);
    guac_socket_flush(socket);
}

static int rdp_probe_certificate(freerdp* instance, const BYTE* pem, size_t length,
        const char* hostname, UINT16 port, DWORD flags) {
    /* FreeRDP supplies an ASCII PEM chain. Refuse the handshake here,
     * before CredSSP or any other authentication can begin. */
    if (flags == VERIFY_CERT_FLAG_LEGACY && !pem && !length) {
        rdp_probe_reply((rdp_probe_context*) instance->context, "legacy-rdp", sizeof("legacy-rdp") - 1);
    } else if (pem && length > 0 && length <= 262144) {
        if (pem[length - 1] == '\0')
            length--;
        rdp_probe_reply((rdp_probe_context*) instance->context, (const char*) pem, length);
    }
    return 0;
}

static void rdp_probe_target(guac_user* user, guac_rdp_settings* settings) {
    freerdp* instance = freerdp_new();
    if (!instance)
        return;
    instance->ContextSize = sizeof(rdp_probe_context);
    instance->VerifyX509Certificate = rdp_probe_certificate;
    if (freerdp_context_new(instance)) {
        rdpContext* context = instance->context;
        ((rdp_probe_context*) context)->socket = user->socket;
        guac_rdp_push_settings(user->client, settings, instance);
        if (freerdp_settings_set_string(context->settings, FreeRDP_Username, NULL)
                && freerdp_settings_set_string(context->settings, FreeRDP_Password, NULL)
                && freerdp_settings_set_string(context->settings, FreeRDP_CertificateAcceptedFingerprints, "")
                && freerdp_settings_set_bool(context->settings, FreeRDP_ExternalCertificateManagement, TRUE)) {
            BOOL connected = freerdp_connect(instance);
            if (connected)
                freerdp_disconnect(instance);
        }
        rdp_probe_reply((rdp_probe_context*) context, "failed", sizeof("failed") - 1);
        freerdp_context_free(instance);
    }
    freerdp_free(instance);
}
