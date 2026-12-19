"""Apply a per-connection cap to the shared Guacamole display render thread."""
from pathlib import Path

root = Path("src")


def replace(file, old, new):
    path = root / file
    source = path.read_text()
    if source.count(old) != 1:
        raise SystemExit(f"{path}: missing or ambiguous frame rate patch anchor")
    path.write_text(source.replace(old, new))


replace("libguac/display-priv.h",
        "    guac_display_render_thread_cursor_state cursor_state;",
        """    guac_display_render_thread_cursor_state cursor_state;

    /* Zero keeps adaptive pacing, -1 removes the fixed minimum delay. */
    int max_fps;""")
replace("libguac/guacamole/display.h",
        "guac_display_render_thread* guac_display_render_thread_create(guac_display* display);",
        """guac_display_render_thread* guac_display_render_thread_create(guac_display* display);

/**
 * Creates a display render thread with an optional maximum update frequency.
 * Zero preserves adaptive rendering. -1 removes the fixed frame delay
 * without disabling compensation for client processing lag.
 */
guac_display_render_thread* guac_display_render_thread_create_with_limit(
        guac_display* display, int max_fps);""")
replace("libguac/display-render-thread.c",
        '#include "guacamole/timestamp.h"',
        """#include "guacamole/timestamp.h"

#include <errno.h>
#include <stdint.h>
#include <time.h>

static int64_t frame_time_ns(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t) now.tv_sec * 1000000000 + now.tv_nsec;
}""")
replace("libguac/display-render-thread.c",
        "    guac_client* client = display->client;",
        """    guac_client* client = display->client;
    const int fps = render_thread->max_fps;
    /* Rounding 120 FPS up to whole milliseconds would cap it at 111. */
    const int interval_ns = fps > 0 ? (1000000000 + fps - 1) / fps : 0;
    int64_t next_flush_ns = 0;""")
replace("libguac/display-render-thread.c",
        """        /* Bail out immediately upon upcoming disconnect */
        if (render_thread->state.value & GUAC_DISPLAY_RENDER_THREAD_STATE_STOPPING) {
            guac_flag_unlock(&render_thread->state);
            return NULL;
        }

        int rendered_frames = 0;""",
        """        /* Bail out immediately upon upcoming disconnect */
        if (render_thread->state.value & GUAC_DISPLAY_RENDER_THREAD_STATE_STOPPING) {
            guac_flag_unlock(&render_thread->state);
            return NULL;
        }

        guac_timestamp frame_start = guac_timestamp_current();
        int64_t wait_ns = interval_ns ? next_flush_ns - frame_time_ns() : 0;
        if (wait_ns > 0) {
            /* Leave dirty state pending while waiting. Updates from the
             * remote endpoint continue to arrive and are merged into the
             * next outgoing frame, including the final update of a burst. */
            guac_flag_unlock(&render_thread->state);
            struct timespec delay = { .tv_nsec = wait_ns };
            while (nanosleep(&delay, &delay) == -1 && errno == EINTR) {}
            guac_flag_wait_and_lock(&render_thread->state,
                      GUAC_DISPLAY_RENDER_THREAD_STATE_STOPPING
                    | GUAC_DISPLAY_RENDER_THREAD_STATE_FRAME_READY
                    | GUAC_DISPLAY_RENDER_THREAD_STATE_FRAME_MODIFIED);
            if (render_thread->state.value & GUAC_DISPLAY_RENDER_THREAD_STATE_STOPPING) {
                guac_flag_unlock(&render_thread->state);
                return NULL;
            }
        }

        int rendered_frames = 0;""")
replace("libguac/display-render-thread.c",
        "        guac_timestamp frame_start = guac_timestamp_current();\n        do {",
        "        do {")
replace("libguac/display-render-thread.c",
        "int minimum_wait = GUAC_DISPLAY_RENDER_THREAD_MIN_FRAME_DURATION - frame_duration;",
        """int minimum_wait = (fps == -1 || fps == 120) ? 0
                    : GUAC_DISPLAY_RENDER_THREAD_MIN_FRAME_DURATION - frame_duration;""")
replace("libguac/display-render-thread.c",
        "        guac_display_end_multiple_frames(display, rendered_frames);",
        """        if (interval_ns)
            next_flush_ns = frame_time_ns() + interval_ns;
        guac_display_end_multiple_frames(display, rendered_frames);""")
replace("libguac/display-render-thread.c",
        """guac_display_render_thread* guac_display_render_thread_create(guac_display* display) {

    guac_display_render_thread* render_thread""",
        """guac_display_render_thread* guac_display_render_thread_create(guac_display* display) {
    return guac_display_render_thread_create_with_limit(display, 0);
}

guac_display_render_thread* guac_display_render_thread_create_with_limit(
        guac_display* display, int max_fps) {

    guac_display_render_thread* render_thread""")
replace("libguac/display-render-thread.c",
        "    render_thread->frames = 0;\n    render_thread->cursor_state",
        """    render_thread->frames = 0;
    render_thread->max_fps = (max_fps == -1 || max_fps == 15 || max_fps == 30
            || max_fps == 60 || max_fps == 120) ? max_fps : 0;
    render_thread->cursor_state""")

for protocol, anchor, enum in [
    ("rdp", "disable-gfx", "DISABLE_GFX"),
    ("vnc", "quality-level", "QUALITY_LEVEL"),
]:
    base = f"protocols/{protocol}"
    settings = f"{base}/settings.c"
    replace(settings, f'    "{anchor}",', f'    "{anchor}",\n    "fnos-max-fps",')
    replace(settings, f"\n    IDX_{enum},", f"\n    IDX_{enum},\n    IDX_FNOS_MAX_FPS,")
    field = "enable_gfx" if protocol == "rdp" else "quality_level"
    replace(f"{base}/settings.h", f"    int {field};", f"    int {field};\n    int fnos_max_fps;")
    parse_anchor = "    /* Session color depth */" if protocol == "rdp" else "    /* Display quality */"
    replace(settings, parse_anchor, f"""    settings->fnos_max_fps = guac_user_parse_args_int(user,
            GUAC_{protocol.upper()}_CLIENT_ARGS, argv, IDX_FNOS_MAX_FPS, 0);

{parse_anchor}""")
    replace(f"{base}/{protocol}.c",
            f"guac_display_render_thread_create({protocol}_client->display);",
            f"""guac_display_render_thread_create_with_limit(
            {protocol}_client->display, settings->fnos_max_fps);""")
