/* Force a partial clipboard write, then request a frame on another thread.
 * Compile with the stock Guacamole build headers and load the packaged library. */
#include <assert.h>
#include <pthread.h>
#include <rfb/rfbclient.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static char text[1024 * 1024];
static char received[sizeof(text)];

static void* send_text(void* client) {
    assert(SendClientCutText(client, text, sizeof(text)));
    return NULL;
}

static void* request_update(void* client) {
    assert(SendFramebufferUpdateRequest(client, 0, 0, 64, 48, TRUE));
    return NULL;
}

static void read_exact(int fd, void* dest, size_t size) {
    assert(recv(fd, dest, size, MSG_WAITALL) == (ssize_t)size);
}

int main(void) {
    alarm(15);
    int sockets[2], limit = 4096;
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    assert(setsockopt(sockets[0], SOL_SOCKET, SO_SNDBUF, &limit, sizeof(limit)) == 0);
    rfbClient* client = rfbGetClient(8, 3, 4);
    assert(client);
    client->sock = sockets[0];
    memset(&client->supportedMessages, 0xff, sizeof(client->supportedMessages));
    memset(text, 'x', sizeof(text));

    pthread_t writer, updater;
    assert(!pthread_create(&writer, NULL, send_text, client));
    rfbClientCutTextMsg header;
    read_exact(sockets[1], &header, sz_rfbClientCutTextMsg);
    assert(header.type == rfbClientCutText && ntohl(header.length) == sizeof(text));
    assert(!pthread_create(&updater, NULL, request_update, client));
    read_exact(sockets[1], received, sizeof(received));
    assert(!memcmp(received, text, sizeof(text)));
    rfbFramebufferUpdateRequestMsg request;
    read_exact(sockets[1], &request, sz_rfbFramebufferUpdateRequestMsg);
    assert(request.type == rfbFramebufferUpdateRequest && request.incremental);
    assert(ntohs(request.w) == 64 && ntohs(request.h) == 48);
    assert(!pthread_join(writer, NULL));
    assert(!pthread_join(updater, NULL));
    close(sockets[1]);
    rfbClientCleanup(client);
    puts("VNC: clipboard payload intact under write backpressure");
}
