package app

import (
	"bufio"
	"context"
	"crypto/tls"
	"net"
	"time"
)

// remoteListener hands net/http either a plain connection or a real *tls.Conn,
// so HTTPS requests retain their normal TLS state and handshake handling.
type remoteListener struct {
	net.Listener
	cancel  context.CancelFunc
	ready   chan net.Conn
	stopped chan struct{}
	err     error
}

type bufferedRemoteConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c *bufferedRemoteConn) Read(p []byte) (int, error) { return c.reader.Read(p) }

func newRemoteListener(raw net.Listener, config *tls.Config) *remoteListener {
	ctx, cancel := context.WithCancel(context.Background())
	l := &remoteListener{Listener: raw, cancel: cancel, ready: make(chan net.Conn), stopped: make(chan struct{})}
	go func() {
		defer close(l.stopped)
		defer cancel()
		for {
			conn, err := raw.Accept()
			if err != nil {
				l.err = err
				return
			}
			go l.detect(ctx, conn, config)
		}
	}()
	return l
}

func (l *remoteListener) detect(ctx context.Context, conn net.Conn, config *tls.Config) {
	// An idle client must not hold up Accept for other clients.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	reader := bufio.NewReader(conn)
	first, err := reader.Peek(1)
	if !stop() || err != nil {
		conn.Close()
		return
	}
	conn.SetReadDeadline(time.Time{})
	var next net.Conn = &bufferedRemoteConn{conn, reader}
	if first[0] == 0x16 { // TLS handshake record (ClientHello)
		next = tls.Server(next, config)
	}
	select {
	case l.ready <- next:
	case <-ctx.Done():
		conn.Close()
	}
}

func (l *remoteListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ready:
		return c, nil
	case <-l.stopped:
		return nil, l.err
	}
}

func (l *remoteListener) Close() error {
	l.cancel()
	return l.Listener.Close()
}
