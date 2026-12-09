"""Configure legacy TLS on a single Guacamole RDP connection when requested."""

from pathlib import Path


def replace(filename, old, new):
    path = Path("src/protocols/rdp") / filename
    source = path.read_text()
    assert source.count(old) == 1, (filename, old)
    path.write_text(source.replace(old, new))


replace("settings.h", "    int disable_copy;", "    int tls10_compat;\n    int disable_copy;")
replace("settings.c", '#include <freerdp/settings.h>',
        '#include <freerdp/settings.h>\n#include <openssl/ssl.h>')
replace("settings.c", '    "security",', '    "security",\n    "tls10-compat",')
replace("settings.c", "    IDX_SECURITY,", "    IDX_SECURITY,\n    IDX_TLS10_COMPAT,")
replace("settings.c", "    /* NLA security */", """    settings->tls10_compat = guac_user_parse_args_boolean(user,
            GUAC_RDP_CLIENT_ARGS, argv, IDX_TLS10_COMPAT, 0);

    /* NLA security */""")
replace("settings.c", "#ifdef HAVE_SETTERS_GETTERS\n    /* Authentication */", """#ifdef HAVE_SETTERS_GETTERS
    /* Both certificate inspection and the desktop session use these settings.
     * OpenSSL 3 needs security level 0 for the TLS 1.0 handshake signatures. */
    if (guac_settings->tls10_compat) {
        freerdp_settings_set_uint16(rdp_settings, FreeRDP_TLSMinVersion, TLS1_VERSION);
        freerdp_settings_set_uint32(rdp_settings, FreeRDP_TlsSecLevel, FREERDP_TLS_SECLEVEL_0);
    }

    /* Authentication */""")
