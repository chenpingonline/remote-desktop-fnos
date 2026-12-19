/* Included by the Guacamole RDP filesystem. Only the gateway can resolve
 * virtual names to NAS paths. The returned fd has the authorized access mode. */
#include <sys/socket.h>
#include <sys/un.h>
#include <stddef.h>

static int mapped_request(guac_rdp_fs* fs, char op, unsigned char flags,
        const char* from, const char* to) {
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    if (strlen(fs->drive_path) >= sizeof(address.sun_path)) {
        errno = ENAMETOOLONG;
        return -1;
    }
    strcpy(address.sun_path, fs->drive_path);
    int sock = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
    if (sock < 0) return -1;
    struct timeval timeout = { .tv_sec = 10 };
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    unsigned char header[] = {op, flags};
    struct iovec args[] = {{header, 2}, {(void*)from, strlen(from)+1}, {(void*)to, strlen(to)+1}};
    struct msghdr request = { .msg_iov = args, .msg_iovlen = 3 };
    unsigned char code = EACCES;
    struct iovec result = {&code, 1};
    union { struct cmsghdr align; char data[CMSG_SPACE(sizeof(int))]; } control;
    struct msghdr reply = { .msg_iov = &result, .msg_iovlen = 1,
        .msg_control = control.data, .msg_controllen = sizeof(control.data) };
    int ok = !connect(sock, (struct sockaddr*)&address, sizeof(address))
        && sendmsg(sock, &request, MSG_NOSIGNAL) > 0
        && recvmsg(sock, &reply, MSG_CMSG_CLOEXEC) == 1;
    close(sock);
    if (!ok || code) { errno = ok ? code : EACCES; return -1; }
    if (op != 'O') return 0;
    struct cmsghdr* c = CMSG_FIRSTHDR(&reply);
    if (!c || c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS ||
            c->cmsg_len != CMSG_LEN(sizeof(int))) { errno = EACCES; return -1; }
    int fd;
    memcpy(&fd, CMSG_DATA(c), sizeof(fd));
    return fd;
}

static int mapped_open(guac_rdp_fs* fs, const char* path, int flags, int directory) {
    unsigned char mode = ((flags & O_WRONLY) ? 1 : 0) | ((flags & O_RDWR) ? 2 : 0)
        | ((flags & O_CREAT) ? 4 : 0) | ((flags & O_EXCL) ? 8 : 0)
        | ((flags & O_TRUNC) ? 16 : 0) | (directory ? 32 : 0);
    return mapped_request(fs, 'O', mode, path, "");
}
