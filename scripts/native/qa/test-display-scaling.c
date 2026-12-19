/* Drive the actual Guacamole DISP handlers with a deterministic clock and
 * inspect the layout handed to FreeRDP. No server or credentials needed. */
#define guac_timestamp_current test_clock
#include "channels/disp.c"
#undef guac_timestamp_current

#include <assert.h>
#include <stdio.h>

static guac_timestamp now = 1000;
static int width = 3024, height = 1558;
static unsigned sends;
static DISPLAY_CONTROL_MONITOR_LAYOUT last;

guac_timestamp test_clock(void) { return now; }
int guac_rdp_get_width(freerdp* rdp) { return width; }
int guac_rdp_get_height(freerdp* rdp) { return height; }

static UINT capture(DispClientContext* channel, UINT32 count,
        DISPLAY_CONTROL_MONITOR_LAYOUT* monitors) {
    assert(count == 1 && monitors[0].Flags == 1);
    last = monitors[0];
    sends++;
    return CHANNEL_RC_OK;
}

static void ready(DispClientContext* channel) {
    if (channel->DisplayControlCaps)
        assert(channel->DisplayControlCaps(channel, 1, 8192, 8192) == CHANNEL_RC_OK);
}

int main(void) {
    guac_client* client = guac_client_alloc();
    guac_rdp_settings settings = {
        .resize_method = GUAC_RESIZE_DISPLAY_UPDATE, .resolution = 192
    };
    guac_rdp_disp* disp = guac_rdp_disp_alloc(client);
    guac_rdp_client rdp = { .disp = disp, .settings = &settings };
    pthread_mutex_init(&rdp.message_lock, NULL);
    client->data = &rdp;
    freerdp instance = { 0 };
    rdp_freerdp_context context = { .client = client };
    context._p.instance = &instance;
    DispClientContext channel = { .SendMonitorLayout = capture };
    ChannelConnectedEventArgs connected = {
        .name = DISP_DVC_CHANNEL_NAME, .pInterface = &channel
    };
    ChannelDisconnectedEventArgs disconnected = {
        .name = DISP_DVC_CHANNEL_NAME, .pInterface = &channel
    };

    /* Same pixel dimensions, but a resumed desktop may still be at 100%. */
    guac_rdp_disp_channel_connected(&context._p, &connected);
    now += 2000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(!sends);
    ready(&channel);
    now += 499;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(!sends);
    now += 2;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    fprintf(stderr, "3024x1558 @ 192 DPI: %u layout(s), desktop scale %u%%\n",
            sends, last.DesktopScaleFactor);
    assert(sends == 1 && last.Width == 3024 && last.Height == 1558);
    assert(last.DesktopScaleFactor == 200 && last.DeviceScaleFactor == 100);
    assert(last.PhysicalWidth == 400 && last.PhysicalHeight == 206);
    ready(&channel);
    now += 2000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 1);

    /* Closing and reopening the channel must re-arm once. */
    guac_rdp_disp_channel_disconnected(&context._p, &disconnected);
    guac_rdp_disp_channel_connected(&context._p, &connected);
    ready(&channel);
    now += 1000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 2 && last.DesktopScaleFactor == 200);

    /* A resize before channel connect must survive, with later sizes winning. */
    guac_rdp_disp_channel_disconnected(&context._p, &disconnected);
    settings.resolution = 144;
    guac_rdp_disp_set_size(disp, &settings, &instance, 2400, 1600);
    guac_rdp_disp_set_size(disp, &settings, &instance, 2305, 1440);
    guac_rdp_disp_channel_connected(&context._p, &connected);
    now += 2000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 2);
    ready(&channel);
    now += 1000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 3 && last.Width == 2304 && last.Height == 1440);
    assert(last.DesktopScaleFactor == 150);
    width = last.Width;
    height = last.Height;
    now += 1000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 3);

    /* 96 DPI does not trigger a same-size update. Normal resizing still works. */
    guac_rdp_disp_channel_disconnected(&context._p, &disconnected);
    settings.resolution = 96;
    guac_rdp_disp_channel_connected(&context._p, &connected);
    ready(&channel);
    now += 1000;
    guac_rdp_disp_update_size(disp, &settings, &instance);
    assert(sends == 3);
    guac_rdp_disp_set_size(disp, &settings, &instance, 1512, 779);
    assert(sends == 4 && last.Width == 1512 && last.Height == 779);
    assert(last.DesktopScaleFactor == 100 && last.DeviceScaleFactor == 100);
    settings.resize_method = GUAC_RESIZE_NONE;
    now += 1000;
    guac_rdp_disp_set_size(disp, &settings, &instance, 3840, 1080);
    assert(sends == 4);
    guac_rdp_disp_channel_disconnected(&context._p, &disconnected);
    pthread_mutex_destroy(&rdp.message_lock);
    guac_rdp_disp_free(disp);
    client->data = NULL;
    guac_client_free(client);
    puts("RDP display scaling tests passed");
}
