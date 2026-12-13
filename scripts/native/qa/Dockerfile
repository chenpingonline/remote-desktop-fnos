ARG NATIVE_IMAGE
ARG QA_BASE=native
FROM ${NATIVE_IMAGE} AS native
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS unicode
COPY --from=native /out /out
COPY --from=native /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
ENV QA_UNICODE_XRDP=1
FROM ${QA_BASE}
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xrdp xorgxrdp xserver-xorg-core openssl xterm xauth xclip dbus-x11 xfonts-base python3-pil fuse3 && rm -rf /var/lib/apt/lists/* && \
    if ! command -v fusermount >/dev/null; then ln -s /usr/bin/fusermount3 /usr/local/bin/fusermount; fi
RUN useradd --create-home --shell /bin/bash rdpqa && echo 'rdpqa:synthetic-rdp-qa-only' | chpasswd && \
    printf '#!/bin/sh\nexec xterm -geometry 80x24+20+20\n' > /home/rdpqa/.xsession && chmod 755 /home/rdpqa/.xsession && chown rdpqa:rdpqa /home/rdpqa/.xsession && \
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj /CN=localhost -keyout /etc/xrdp/key.pem -out /etc/xrdp/cert.pem && \
    chmod 644 /etc/xrdp/key.pem && mkdir -p /run/xrdp /run/dbus
COPY test-full-rdp.py /tmp/test-full-rdp.py
CMD ["python3", "-u", "/tmp/test-full-rdp.py"]
