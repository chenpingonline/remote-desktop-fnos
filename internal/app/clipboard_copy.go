package app

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"sync"
	"time"
	"unicode/utf8"
)

// The WebSocket marker is ordered with mouse selection and keyboard input.
// The paired HTTP request can arrive either before or after that marker.
const copyWait = 800 * time.Millisecond

type copyRequest struct {
	id       string
	armed    bool
	ready    chan struct{}
	complete bool
	text     string
	valid    bool
}

type copyExchange struct {
	mu      sync.Mutex
	pending *copyRequest
}

func validCopyID(id string) bool {
	if len(id) != 32 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (x *copyExchange) join(id string, arm bool) *copyRequest {
	x.mu.Lock()
	defer x.mu.Unlock()
	if p := x.pending; p != nil {
		if p.id != id {
			return nil
		}
		p.armed = p.armed || arm
		return p
	}
	p := &copyRequest{id: id, armed: arm, ready: make(chan struct{})}
	x.pending = p
	time.AfterFunc(copyWait, func() { x.discard(p) })
	return p
}

func (x *copyExchange) discard(p *copyRequest) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.pending != p {
		return
	}
	x.pending = nil
	if !p.complete {
		close(p.ready)
	}
}

func (x *copyExchange) result(p *copyRequest, text string, valid bool) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.pending != p || p.complete {
		return
	}
	p.text, p.valid, p.complete = text, valid, true
	close(p.ready)
}

// Only a new text stream, started after the marker, may fulfill a copy.
// Image, file and format-ack streams never contribute bytes to it.
type copyStream struct {
	request *copyRequest
	index   string
	body    []byte
}

func (c *copyStream) observe(x *copyExchange, parts []string) {
	if parts[0] == "clipboard" && len(parts) == 3 {
		x.mu.Lock()
		p := x.pending
		armed := p != nil && p.armed && !p.complete
		x.mu.Unlock()
		if armed {
			switch parts[2] {
			case "text/plain":
				*c = copyStream{request: p, index: parts[1]}
			case "application/x-fnos-rdp-files":
				x.result(p, "", false)
				*c = copyStream{}
			}
		}
		return
	}
	if c.request == nil || len(parts) < 2 || parts[1] != c.index {
		return
	}
	switch parts[0] {
	case "blob":
		if len(parts) == 3 && len(c.body)+base64.StdEncoding.DecodedLen(len(parts[2])) <= 1<<20 {
			b, err := base64.StdEncoding.DecodeString(parts[2])
			if err == nil {
				c.body = append(c.body, b...)
				return
			}
		}
		x.result(c.request, "", false)
	case "end":
		x.result(c.request, string(c.body), utf8.Valid(c.body))
	default:
		return
	}
	*c = copyStream{}
}

func (a *App) waitForCopiedText(w http.ResponseWriter, r *http.Request, u User, sessionID string) {
	id := r.Header.Get("X-Clipboard-Copy")
	if !validCopyID(id) {
		fail(w, 400, "INVALID_REQUEST", "复制请求无效")
		return
	}
	origin, _ := browserOrigin(r)
	a.mu.Lock()
	s := a.sessions[sessionID]
	var x *copyExchange
	if s != nil && s.Owner == u.UID && s.Origin == origin && s.remoteLogin == currentRemoteLogin(r) && s.State == "ACTIVE" {
		x = s.copyExchange
	}
	a.mu.Unlock()
	if x == nil {
		fail(w, 404, "NOT_FOUND", "文字剪贴板不可用")
		return
	}
	p := x.join(id, false)
	if p == nil {
		w.WriteHeader(http.StatusConflict)
		return
	}
	defer x.discard(p)
	ctx, cancel := context.WithTimeout(r.Context(), copyWait)
	defer cancel()
	select {
	case <-p.ready:
		if p.valid {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte(p.text))
			return
		}
	case <-ctx.Done():
	}
	w.WriteHeader(http.StatusNoContent)
}
