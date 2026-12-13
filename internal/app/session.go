package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/coder/websocket"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"remote-desktop/internal/guac"
	"remote-desktop/internal/rdpcert"
	"strconv"
	"strings"
	"sync"
	"time"
)

func (a *App) sessionAPI(w http.ResponseWriter, r *http.Request, u User, id string, seg []string) {
	if r.Method == "GET" {
		if id == "" {
			a.sessionPage(w, r, u)
			return
		}
		var s Session
		if a.get("sessions", id, u.UID, &s) != nil {
			fail(w, 404, "NOT_FOUND", "会话不存在")
			return
		}
		respond(w, 200, s)
		return
	}
	if r.Method == "DELETE" && id != "" {
		s := a.sessions[id]
		if s == nil || s.Owner != u.UID {
			var old Session
			if a.get("sessions", id, u.UID, &old) != nil {
				fail(w, 404, "NOT_FOUND", "会话不存在")
				return
			}
			respond(w, 200, old)
			return
		}
		reason := "USER_CLOSED"
		if s.State != "ACTIVE" {
			reason = "CANCELLED"
		}
		a.closeLocked(s, reason, false)
		respond(w, 200, s)
		return
	}
	if r.Method == "POST" && len(seg) == 3 && seg[2] == "ticket" {
		s := a.sessions[id]
		if s == nil || s.Owner != u.UID {
			fail(w, 404, "NOT_FOUND", "会话不存在")
			return
		}
		if s.State != "CREATED" || time.Now().After(s.ExpiresAt) {
			fail(w, 409, "TICKET_EXPIRED", "会话已失效，请重新连接")
			return
		}
		origin, _ := browserOrigin(r)
		if s.Origin != origin || s.remoteLogin != currentRemoteLogin(r) {
			fail(w, 403, "ORIGIN_REJECTED", "请从创建会话的页面重新连接")
			return
		}
		ticket := randomID()
		s.Ticket = sha256.Sum256([]byte(ticket))
		s.TicketExpiry = time.Now().UTC().Add(45 * time.Second)
		if s.TicketExpiry.After(s.ExpiresAt) {
			s.TicketExpiry = s.ExpiresAt
		}
		respond(w, 200, map[string]any{"ticket": ticket, "expiresAt": s.TicketExpiry, "webSocketPath": Prefix + "/api/v1/tunnel", "subprotocol": "guacamole", "resumableFileTransfer": s.Config.Protocol == "rdp" && s.Config.Settings.FileTransfer})
		return
	}
	if r.Method != "POST" || id != "" {
		fail(w, 405, "METHOD_NOT_ALLOWED", "不支持该操作")
		return
	}
	var in sessionRequest
	if !decode(w, r, &in) {
		return
	}
	if in.RenderMode == "" {
		in.RenderMode = "balanced"
	}
	if !validRenderMode(in.RenderMode) {
		fail(w, 400, "INVALID_RENDER_MODE", "画质模式无效")
		return
	}
	var c Connection
	if a.get("connections", in.ConnectionID, u.UID, &c) != nil {
		fail(w, 404, "NOT_FOUND", "连接不存在")
		return
	}
	if in.Display.Width < 320 || in.Display.Width > 4096 || in.Display.Height < 200 || in.Display.Height > 2160 || in.Display.DPI < 72 || in.Display.DPI > 192 {
		fail(w, 400, "INVALID_DISPLAY", "显示尺寸不合法")
		return
	}
	if len(in.Timezone) > 80 {
		fail(w, 400, "INVALID_TIMEZONE", "时区无效")
		return
	}
	if in.Timezone == "" {
		in.Timezone = "UTC"
	}
	if _, e := time.LoadLocation(in.Timezone); e != nil {
		fail(w, 400, "INVALID_TIMEZONE", "时区无效")
		return
	}
	if limit := a.reachedSessionLimit(u.UID); limit != "" {
		fail(w, 429, "SESSION_LIMIT", "已达到"+limit+"会话上限，请先断开其他会话")
		return
	}
	var certificate rdpcert.Info
	if c.Protocol == "rdp" {
		var err error
		certificate, err = a.consumeCertificateCheck(in.CertificateCheck, c, u, r)
		if err != nil {
			fail(w, 409, "CERTIFICATE_CONFIRMATION_REQUIRED", err.Error())
			return
		}
	}
	origin, _ := browserOrigin(r)
	if in.Wallpaper == nil {
		in.Wallpaper = c.Settings.Wallpaper
	}
	s := &Session{remoteLogin: currentRemoteLogin(r), CertificateFingerprint: certificate.Fingerprint, LegacyRDPConfirmed: certificate.Verification == rdpcert.LegacyRDP, Origin: origin, ID: randomID(), Owner: u.UID, ConnectionID: c.ID, Config: c, Wallpaper: in.Wallpaper, RenderMode: in.RenderMode, Display: in.Display, Timezone: in.Timezone, State: "CREATED", CreatedAt: time.Now().UTC()}
	s.ExpiresAt = s.CreatedAt.Add(90 * time.Second)
	if in.Ref != "" {
		if c.passwordlessVNC() {
			fail(w, 400, "INVALID_CREDENTIAL", "无密码连接无需提供凭据")
			return
		}
		key := sha256.Sum256([]byte(in.Ref))
		e, ok := a.ephemerals[key]
		if !ok || e.Owner != u.UID || e.ConnectionID != c.ID {
			fail(w, 409, "EPHEMERAL_CREDENTIAL_CONSUMED", "临时凭据无效或已使用，请重新输入")
			return
		}
		delete(a.ephemerals, key)
		if time.Now().After(e.Expires) {
			fail(w, 410, "EPHEMERAL_CREDENTIAL_EXPIRED", "临时凭据已过期")
			return
		}
		s.Login = e.Login
		s.rememberLogin = e.Remember
		if e.Expires.Before(s.ExpiresAt) {
			s.ExpiresAt = e.Expires
		}
	} else if c.CredentialID != "" {
		login, e := a.login(c, u.UID)
		if e != nil {
			fail(w, 500, "SECRET_ERROR", "凭据无法解密，请检查密钥备份或重新保存凭据")
			return
		}
		s.Login = login
	} else if !c.passwordlessVNC() {
		fail(w, 400, "CREDENTIAL_REQUIRED", "请先输入本次连接凭据")
		return
	}
	data, _ := json.Marshal(s)
	_, e := a.db.Exec("INSERT INTO objects VALUES('sessions',?,?,1,?)", s.ID, u.UID, data)
	if e != nil {
		s.Login = Credential{}
		fail(w, 500, "STORE_ERROR", "会话保存失败")
		return
	}
	a.sessions[s.ID] = s
	a.audit(u.UID, "SESSION_CREATED", s.ID)
	respond(w, 201, s)
}

// The engine handshake can succeed before the remote host checks the password.
// Only the first display sync promotes a requested login to a saved credential.
func (a *App) activateLocked(s *Session) {
	if s.State != "CONNECTING" {
		return
	}
	s.State = "ACTIVE"
	s.LastInput = time.Now()
	s.Timer.Stop()
	if s.rememberLogin {
		login := inlineCredential{Username: s.Login.Username, Password: s.Login.Password, Domain: s.Login.Domain}
		s.Login = Credential{}
		s.rememberLogin = false
		c := s.Config
		c.Version++
		// A concurrent edit must neither be overwritten nor leave an orphan.
		if _, err := a.saveConnectionWithCredential(c, login, s.Owner, s.Config.Version, false); err == nil {
			s.CredentialSaved = true
			a.invalidate(s.Owner, c.ID, false)
			a.audit(s.Owner, "SAVE_connections", c.ID)
		}
	}
	a.persist(s)
}

// The caller holds a.mu through session creation so concurrent requests cannot
// claim the same remaining slot.
func (a *App) reachedSessionLimit(owner string) string {
	if a.limits.DisablePerUserLimit && a.limits.DisableTotalLimit {
		return ""
	}
	total, own := 0, 0
	for _, s := range a.sessions {
		if terminal(s.State) {
			continue
		}
		total++
		if s.Owner == owner {
			own++
		}
	}
	if !a.limits.DisableTotalLimit && total >= a.limits.Total {
		return "全局"
	}
	if !a.limits.DisablePerUserLimit && own >= a.limits.PerUser {
		return "每人"
	}
	return ""
}

// Dynamic resize uses the same framebuffer limits as session creation.
// Each RDP text offer carries a browser-generated ID so a late CLIPRDR
// response cannot authorize a newer paste after a timeout.
func validTextClipboard(protocol, mime string) bool {
	if mime == "text/plain" {
		return true
	}
	id, tagged := strings.CutPrefix(mime, "text/plain;fnos-id=")
	if protocol != "rdp" || !tagged || len(id) != 8 || id == "00000000" {
		return false
	}
	return strings.Trim(id, "0123456789abcdef") == ""
}

func validDisplayResize(parts []string) bool {
	if len(parts) != 3 {
		return false
	}
	width, widthErr := strconv.Atoi(parts[1])
	height, heightErr := strconv.Atoi(parts[2])
	return widthErr == nil && heightErr == nil && width >= 320 && width <= 4096 && height >= 200 && height <= 2160
}

func validRenderMode(mode string) bool {
	return mode == "balanced" || mode == "clear" || mode == "smooth"
}

func validFrameRateLimit(limit int) bool {
	switch limit {
	case 0, 15, 30, 60:
		return true
	default:
		return false
	}
}

func params(s *Session) map[string]string {
	p := map[string]string{"hostname": s.Config.Host, "port": strconv.Itoa(s.Config.Port), "username": s.Login.Username, "password": s.Login.Password, "domain": s.Login.Domain, "ignore-cert": "false", "disable-audio": "true", "enable-drive": "false", "enable-printing": "false", "enable-sftp": "false", "read-only": "false", "resize-method": "none", "disable-copy": "true", "disable-paste": "true"}
	if limit := s.Config.Settings.FrameRateLimit; limit != 0 && validFrameRateLimit(limit) {
		p["fnos-max-fps"] = strconv.Itoa(limit)
	}
	if s.Config.Protocol == "rdp" {
		p["resize-method"] = "display-update"
		p["enable-wallpaper"] = strconv.FormatBool(s.Wallpaper == nil || *s.Wallpaper)
		// Enable GFX and adaptive encoding by default; retain a text-focused fallback.
		p["force-lossless"] = "false"
		p["disable-gfx"] = "false"
		if s.RenderMode == "clear" {
			p["force-lossless"] = "true"
			p["disable-gfx"] = "true"
		}
		if depth := s.Config.Settings.RDPColorDepth; depth != "" {
			p["color-depth"] = depth
		}
		if s.Config.Settings.RDPGraphics == "off" || s.Config.Settings.RDPColorDepth == "16" {
			p["disable-gfx"] = "true"
		}
		p["enable-font-smoothing"] = "true"
		// Match negotiated pixels/DPI instead of letting guacd rescale size updates.
		p["width"] = strconv.Itoa(s.Display.Width)
		p["height"] = strconv.Itoa(s.Display.Height)
		p["dpi"] = strconv.Itoa(s.Display.DPI)
		if s.Config.Settings.RDPDualScreen {
			// A fixed RDP layout must never receive single-display size requests.
			p["resize-method"] = "none"
			p["width"], p["height"], p["dpi"] = "3840", "1080", "96"
			p["fnos-dual-screen"] = "true"
		}
		p["security"] = "any"
		if s.Config.Settings.RDPTLS10Compat {
			p["tls10-compat"] = "true"
		}
		if s.LegacyRDPConfirmed {
			p["cert-fingerprints"] = "allow-legacy-once"
		} else {
			p["cert-fingerprints"] = "sha256:" + s.CertificateFingerprint
		}
	}
	if s.Config.Protocol == "vnc" {
		p["clipboard-encoding"] = "UTF-8"
		if s.Config.Settings.VNCClipboardEncoding == "ISO8859-1" {
			p["clipboard-encoding"] = "ISO8859-1"
		}
		delete(p, "username")
		delete(p, "domain")
		p["force-lossless"] = "false"
		p["quality-level"] = "6"
		p["compress-level"] = "2"
		if s.RenderMode == "clear" {
			p["force-lossless"] = "true"
		}
		if s.RenderMode == "smooth" {
			p["quality-level"] = "4"
			p["compress-level"] = "1"
		}
		if s.RenderMode != "clear" && s.Config.Settings.VNCQuality != nil {
			p["quality-level"] = strconv.Itoa(*s.Config.Settings.VNCQuality)
		}
		if s.Config.Settings.VNCCompression != nil {
			p["compress-level"] = strconv.Itoa(*s.Config.Settings.VNCCompression)
		}
	}
	if s.Config.Settings.Clipboard == "text" {
		p["disable-copy"] = "false"
		p["disable-paste"] = "false"
		if s.Config.Protocol == "rdp" && s.Config.Settings.RDPLegacyTextEncoding != "" {
			p["legacy-text-encoding"] = s.Config.Settings.RDPLegacyTextEncoding
		}
	}
	return p
}
func (a *App) tunnel(w http.ResponseWriter, r *http.Request, u User) {
	if r.Method != "GET" {
		fail(w, 405, "METHOD_NOT_ALLOWED", "需要 WebSocket")
		return
	}
	offered := false
	for _, protocol := range strings.Split(r.Header.Get("Sec-WebSocket-Protocol"), ",") {
		if strings.TrimSpace(protocol) == "guacamole" {
			offered = true
		}
	}
	if !offered {
		fail(w, 400, "PROTOCOL_ERROR", "需要 guacamole 子协议")
		return
	}
	ticket := r.URL.Query().Get("ticket")
	if len(ticket) != 64 {
		fail(w, 401, "TICKET_EXPIRED", "连接票据无效")
		return
	}
	hash := sha256.Sum256([]byte(ticket))
	origin, _ := browserOrigin(r)
	a.mu.Lock()
	var s *Session
	for _, candidate := range a.sessions {
		if candidate.remoteLogin == currentRemoteLogin(r) && candidate.Ticket == hash && candidate.Owner == u.UID && candidate.Origin == origin && candidate.State == "CREATED" && time.Now().Before(candidate.TicketExpiry) && time.Now().Before(candidate.ExpiresAt) {
			s = candidate
			break
		}
	}
	if s == nil || a.stopping {
		a.mu.Unlock()
		fail(w, 401, "TICKET_EXPIRED", "连接票据失效，请重新连接")
		return
	}
	s.Ticket = [32]byte{}
	s.State = "CONNECTING"
	ctx, cancel := context.WithCancel(r.Context())
	s.Cancel = cancel
	s.Timer = time.AfterFunc(30*time.Second, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if s.State == "CONNECTING" {
			a.closeLocked(s, "CONNECT_TIMEOUT", true)
		}
	})
	a.persist(s)
	p := params(s)
	if s.Config.Protocol == "rdp" && r.URL.Query().Get("audio") == "pcm" {
		p["disable-audio"] = "false"
	}
	if !s.rememberLogin {
		s.Login = Credential{}
	}
	a.mu.Unlock()
	defer cancel()
	fileTransfer := s.Config.Protocol == "rdp" && s.Config.Settings.FileTransfer
	if fileTransfer {
		root, err := filepath.Abs(filepath.Join(a.cfg.DataDir, "rdp-transfer"))
		if err == nil {
			err = os.MkdirAll(root, 0700)
		}
		var dir string
		if err == nil {
			dir, err = os.MkdirTemp(root, "session-")
		}
		if err != nil {
			a.mu.Lock()
			a.closeLocked(s, "IO_ERROR", true)
			a.mu.Unlock()
			fail(w, 500, "IO_ERROR", "无法创建文件传输目录")
			return
		}
		defer os.RemoveAll(dir)
		a.mu.Lock()
		s.transferPath = dir
		a.mu.Unlock()
		p["enable-drive"] = "true"
		p["drive-path"] = dir
		p["drive-name"] = "fnOS Transfer"
	}
	fileClipboard := s.Config.Protocol == "rdp" && s.Config.Settings.FileClipboard != nil && *s.Config.Settings.FileClipboard
	if fileClipboard {
		dir, err := filepath.Abs(filepath.Join(a.clipboardRoot(s.Owner), s.ID))
		if err != nil || os.MkdirAll(dir, 0700) != nil {
			a.mu.Lock()
			a.closeLocked(s, "IO_ERROR", true)
			a.mu.Unlock()
			fail(w, 500, "IO_ERROR", "无法创建文件剪贴板临时目录")
			return
		}
		defer os.RemoveAll(dir)
		a.mu.Lock()
		s.clipboardPath = dir
		a.mu.Unlock()
		p["file-clipboard-path"] = dir
	}
	ws, e := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"guacamole"}, OriginPatterns: []string{webSocketOriginHost(r)}})
	if e != nil {
		a.mu.Lock()
		a.closeLocked(s, "IO_ERROR", true)
		a.mu.Unlock()
		return
	}
	ws.SetReadLimit(guac.MaxInstruction)
	a.mu.Lock()
	if terminal(s.State) {
		a.mu.Unlock()
		ws.CloseNow()
		return
	}
	var copies *copyExchange
	if s.Config.Protocol == "rdp" && s.Config.Settings.Clipboard == "text" {
		copies = &copyExchange{}
		s.copyExchange = copies
	}
	s.WS = ws
	a.mu.Unlock()
	finish := func(reason string) {
		a.mu.Lock()
		defer a.mu.Unlock()
		a.closeLocked(s, reason, reason != "USER_CLOSED")
	}
	up, e := guac.DialContext(ctx, a.cfg.Guacd)
	if e != nil {
		finish("ENGINE_UNAVAILABLE")
		return
	}
	a.mu.Lock()
	if terminal(s.State) {
		a.mu.Unlock()
		up.Close()
		return
	}
	s.Upstream = up
	a.mu.Unlock()
	up.SetDeadline(time.Now().Add(30 * time.Second))
	decoder, e := guac.Handshake(up, s.Config.Protocol, p, s.Display.Width, s.Display.Height, s.Display.DPI, s.Timezone)
	for k := range p {
		delete(p, k)
	}
	if e != nil {
		log.Printf("remote-desktop engine_handshake_failed session=%s", s.ID)
		finish("PROTOCOL_ERROR")
		return
	}
	writeWS := func(parts ...string) error {
		writeCtx, done := context.WithTimeout(ctx, 10*time.Second)
		defer done()
		return ws.Write(writeCtx, websocket.MessageText, []byte(guac.Encode(parts...)))
	}
	if e = writeWS("", s.ID); e != nil {
		finish("IO_ERROR")
		return
	}
	up.SetDeadline(time.Time{})
	var writeMu sync.Mutex
	writeUpstream := func(parts ...string) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		up.SetWriteDeadline(time.Now().Add(10 * time.Second))
		_, err := io.WriteString(up, guac.Encode(parts...))
		return err
	}
	captureDownloads := fileTransfer && r.URL.Query().Get("transfer") == "resumable"
	scope := transferScope(s.Owner, s.ConnectionID)
	errs := make(chan string, 2)
	go func() {
		captures := make(map[string]*capturedFile)
		defer func() {
			for _, capture := range captures {
				a.finishCapture(capture, false)
			}
		}()
		var incomingCopy copyStream
		seenDisplay := false
		for {
			up.SetReadDeadline(time.Now().Add(45 * time.Second))
			parts, e := decoder.Read()
			if e != nil {
				errs <- "UPSTREAM_DISCONNECTED"
				return
			}
			if captureDownloads && len(parts) >= 2 {
				index := parts[1]
				switch parts[0] {
				case "file":
					if len(parts) != 4 || len(captures) >= 32 || captures[index] != nil {
						_ = writeUpstream("ack", index, "Download unavailable", "256")
						continue
					}
					capture, err := a.beginCapture(scope, parts[2], parts[3])
					if err != nil {
						_ = writeUpstream("ack", index, "Download unavailable", "256")
						_ = writeWS("file-notice", "暂存不可用，请检查文件大小、名称和剩余空间")
						continue
					}
					captures[index] = capture
					if writeUpstream("ack", index, "OK", "0") != nil {
						errs <- "IO_ERROR"
						return
					}
					continue
				case "blob", "end":
					capture := captures[index]
					if capture == nil {
						break
					}
					if parts[0] == "end" {
						delete(captures, index)
						if a.finishCapture(capture, true) {
							_ = writeWS("file-ready", capture.id)
						} else {
							_ = writeWS("file-notice", "远端文件接收不完整，请重新发送")
						}
						continue
					}
					if len(parts) != 3 || capture.consume(parts[2]) != nil {
						delete(captures, index)
						a.finishCapture(capture, false)
						_ = writeUpstream("ack", index, "Download failed", "256")
						_ = writeWS("file-notice", "无法保存远端文件，请重新发送")
						continue
					}
					if writeUpstream("ack", index, "OK", "0") != nil {
						errs <- "IO_ERROR"
						return
					}
					continue
				}
			}
			if copies != nil {
				incomingCopy.observe(copies, parts)
			}
			if parts[0] == "size" && len(parts) == 4 && parts[1] == "0" {
				width, _ := strconv.Atoi(parts[2])
				height, _ := strconv.Atoi(parts[3])
				seenDisplay = width > 0 && height > 0
			}
			if parts[0] == "sync" && seenDisplay {
				a.mu.Lock()
				a.activateLocked(s)
				a.mu.Unlock()
			}
			if parts[0] == "error" {
				reason, status := remoteFailure(s.Config.Protocol, parts)
				log.Printf("remote-desktop remote_failure session=%s reason=%s guac_status=%s", s.ID, reason, status)
				writeWS("error", "远端连接失败，请查看会话详细状态", status)
				errs <- reason
				return
			}
			if e = writeWS(parts...); e != nil {
				errs <- "IO_ERROR"
				return
			}
		}
	}()
	go func() {
		remaining := map[string]int{}
		var upload fileUpload
		for {
			typ, b, e := ws.Read(ctx)
			if e != nil {
				errs <- "UPSTREAM_DISCONNECTED"
				return
			}
			if typ != websocket.MessageText {
				errs <- "PROTOCOL_ERROR"
				return
			}
			d := guac.NewDecoder(bytes.NewReader(b))
			for {
				parts, e := d.Read()
				if e == io.EOF {
					break
				}
				if e != nil {
					errs <- "PROTOCOL_ERROR"
					return
				}
				op := parts[0]
				if op == "" {
					if len(parts) == 3 && parts[1] == "ping" {
						if writeWS(parts...) != nil {
							errs <- "IO_ERROR"
							return
						}
					} else {
						errs <- "PROTOCOL_ERROR"
						return
					}
					continue
				}
				switch op {
				case "copy-selection":
					if copies == nil || len(parts) != 2 || !validCopyID(parts[1]) {
						errs <- "PROTOCOL_ERROR"
						return
					}
					copies.join(parts[1], true)
					continue
				case "size":
					if s.Config.Protocol != "rdp" || s.Config.Settings.RDPDualScreen || !validDisplayResize(parts) {
						errs <- "PROTOCOL_ERROR"
						return
					}
				case "sync", "nop":
				case "key", "mouse":
					a.mu.Lock()
					s.LastInput = time.Now()
					a.mu.Unlock()
				case "clipboard":
					if len(parts) != 3 || len(remaining) >= 4 || parts[1] == upload.index ||
						!((s.Config.Settings.Clipboard == "text" && validTextClipboard(s.Config.Protocol, parts[2])) ||
							(fileClipboard && parts[2] == "application/x-fnos-rdp-files")) {
						errs <- "PROTOCOL_ERROR"
						return
					}
					remaining[parts[1]] = 1 << 20
					if parts[2] == "application/x-fnos-rdp-files" {
						// A single 97-byte capability fits in 132 base64 characters.
						remaining[parts[1]] = 132
					}
				case "file":
					if !fileTransfer || captureDownloads || !upload.begin(parts, remaining) {
						errs <- "PROTOCOL_ERROR"
						return
					}
				case "blob":
					if len(parts) != 3 {
						errs <- "PROTOCOL_ERROR"
						return
					}
					if upload.index != "" && parts[1] == upload.index {
						if !upload.consume(parts[2]) {
							errs <- "PROTOCOL_ERROR"
							return
						}
						break
					}
					budget, ok := remaining[parts[1]]
					if !ok || len(parts[2]) > budget {
						errs <- "PROTOCOL_ERROR"
						return
					}
					remaining[parts[1]] = budget - len(parts[2])
				case "end":
					if len(parts) != 2 {
						errs <- "PROTOCOL_ERROR"
						return
					}
					delete(remaining, parts[1])
					if upload.index == parts[1] {
						upload.index = ""
					}
				case "ack":
				case "disconnect":
					errs <- "USER_CLOSED"
					return
				default:
					errs <- "PROTOCOL_ERROR"
					return
				}
				if e = writeUpstream(parts...); e != nil {
					errs <- "IO_ERROR"
					return
				}
			}
		}
	}()
	reason := <-errs
	finish(reason)
	<-errs
}

var _ = fmt.Sprint
