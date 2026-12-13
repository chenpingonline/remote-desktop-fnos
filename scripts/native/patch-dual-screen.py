"""Request two adjacent logical monitors with the pinned FreeRDP 3 engine."""

from pathlib import Path


def replace(path, old, new):
    source = path.read_text()
    if source.count(old) != 1:
        raise SystemExit(f"{path}: missing or ambiguous dual-screen patch anchor")
    path.write_text(source.replace(old, new))


root = Path("src/protocols/rdp")
settings = root / "settings.c"
replace(settings, '    "disable-gfx",', '    "disable-gfx",\n    "fnos-dual-screen",')
replace(settings, "\n    IDX_DISABLE_GFX,", "\n    IDX_DISABLE_GFX,\n    IDX_FNOS_DUAL_SCREEN,")
replace(root / "settings.h", "    int enable_gfx;", "    int enable_gfx;\n    int fnos_dual_screen;")
replace(settings, "    /* Session color depth */", """    settings->fnos_dual_screen = guac_user_parse_args_boolean(user,
            GUAC_RDP_CLIENT_ARGS, argv, IDX_FNOS_DUAL_SCREEN, 0);

    /* Session color depth */""")
replace(settings, "    freerdp_settings_set_uint32(rdp_settings, FreeRDP_KeyboardLayout, guac_settings->server_layout->freerdp_keyboard_layout);", """    freerdp_settings_set_uint32(rdp_settings, FreeRDP_KeyboardLayout, guac_settings->server_layout->freerdp_keyboard_layout);

    if (guac_settings->fnos_dual_screen) {
        rdpMonitor monitors[2] = {
            { .x = 0, .width = 1920, .height = 1080, .is_primary = TRUE,
              .attributes = { .physicalWidth = 508, .physicalHeight = 286,
                  .desktopScaleFactor = 100, .deviceScaleFactor = 100 } },
            { .x = 1920, .width = 1920, .height = 1080,
              .attributes = { .physicalWidth = 508, .physicalHeight = 286,
                  .desktopScaleFactor = 100, .deviceScaleFactor = 100 } },
        };
        if (freerdp_settings_set_monitor_def_array_sorted(rdp_settings, monitors, 2))
            freerdp_settings_set_bool(rdp_settings, FreeRDP_UseMultimon, TRUE);
        else
            guac_client_log(client, GUAC_LOG_WARNING, "Unable to configure dual RDP monitors");
    }""")
