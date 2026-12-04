#!/usr/bin/env python3
"""Negotiate the configured VNC login without interactive credential requests."""
from pathlib import Path

source = Path('src/protocols/vnc/vnc.c')
text = source.read_text()
marker = '    rfb_client->GetCredential = guac_vnc_get_credentials;'
assert text.count(marker) == 1, 'Guacamole VNC credential hook changed'
text = text.replace(marker, '''    /* Skip account security types, including Apple Remote Desktop. */
    rfb_client->GetCredential = NULL;''')
password_hook = '    rfb_client->GetPassword = guac_vnc_get_password;'
assert text.count(password_hook) == 1, 'Guacamole VNC password hook changed'
text = text.replace(password_hook, '''    if (vnc_settings->password != NULL)
        rfb_client->GetPassword = guac_vnc_get_password;
    else {
        /* The app supplies no password only for an explicit None connection.
         * RFB 3.3 servers choose the scheme, so also disable the callback. */
        const uint32_t scheme = rfbNoAuth;
        SetClientAuthSchemes(rfb_client, &scheme, 1);
        rfb_client->GetPassword = NULL;
    }''')
source.write_text(text)
