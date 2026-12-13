package app

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"remote-desktop/internal/guac"
	"remote-desktop/internal/rdpcert"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func testApp(t *testing.T) *App {
	t.Helper()
	d := t.TempDir()
	a, e := New(Config{DataDir: d, KeyPath: filepath.Join(d, "key"), Origin: "https://localhost", Gateway: true, Guacd: "127.0.0.1:1"})
	if e != nil {
		t.Fatal(e)
	}
	a.cfg.CertificateProbe = func(context.Context, Connection) (rdpcert.Info, error) { return testCertificate(true, "a"), nil }
	t.Cleanup(a.Close)
	return a
}
func call(a *App, owner, method, path string, body any) *httptest.ResponseRecorder {
	b, _ := json.Marshal(body)
	r := httptest.NewRequest(method, Prefix+"/api/v1"+path, bytes.NewReader(b))
	r.Header.Set("X-Trim-Userid", owner)
	r.Header.Set("Origin", a.cfg.Origin)
	r.Header.Set("X-CSRF-Token", a.csrfForOrigin(owner, a.cfg.Origin))
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func object(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if w.Code >= 300 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var b map[string]any
	json.Unmarshal(w.Body.Bytes(), &b)
	return b
}
func fixture(t *testing.T, a *App) string {
	cr := object(t, call(a, "alice", "POST", "/credentials", map[string]any{"name": "login", "type": "rdp", "username": "alice", "password": "sensitive-password"}))
	c := object(t, call(a, "alice", "POST", "/connections", map[string]any{"name": "PC", "protocol": "rdp", "targetOs": "windows", "host": "localhost", "port": 3389, "credentialId": cr["id"]}))
	return c["id"].(string)
}
func testCertificate(verified bool, hex string) rdpcert.Info {
	return rdpcert.Info{Fingerprint: strings.Repeat(hex, 64), Subject: "CN=test", Issuer: "CN=test", Verified: verified, CanTrust: true, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
}
func certificateToken(t *testing.T, a *App, id, owner string) string {
	t.Helper()
	a.certificateProbes[owner] = time.Time{}
	return object(t, call(a, owner, "POST", "/connections/"+id+"/certificate", nil))["check"].(string)
}
func createSession(t *testing.T, a *App, id string) string {
	s := object(t, call(a, "alice", "POST", "/sessions", map[string]any{"connectionId": id, "display": Display{800, 600, 96}, "timezone": "UTC", "certificateCheck": certificateToken(t, a, id, "alice")}))
	return s["id"].(string)
}
func TestIsolationValidationEncryption(t *testing.T) {
	a := testApp(t)
	id := fixture(t, a)
	if call(a, "bob", "GET", "/connections/"+id, nil).Code != 404 {
		t.Fatal("cross owner access")
	}
	b := object(t, call(a, "bob", "GET", "/connections", nil))
	if len(b["items"].([]any)) != 0 {
		t.Fatal("leaked list")
	}
	if strings.Contains(call(a, "alice", "GET", "/credentials", nil).Body.String(), "sensitive-password") {
		t.Fatal("password in metadata")
	}
	rows, _ := a.db.Query("SELECT data FROM objects")
	defer rows.Close()
	for rows.Next() {
		var data []byte
		rows.Scan(&data)
		if bytes.Contains(data, []byte("sensitive-password")) {
			t.Fatal("plaintext in database")
		}
	}
	rows.Close()
	if call(a, "alice", "POST", "/connections", map[string]any{"ownerUid": "bob"}).Code != 400 {
		t.Fatal("unknown field accepted")
	}
	r := httptest.NewRequest("POST", Prefix+"/api/v1/groups", strings.NewReader(`{"name":"x"}`))
	r.Header.Set("X-Trim-Userid", "alice")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("missing csrf accepted")
	}
}
func TestVersionsAndRevocation(t *testing.T) {
	a := testApp(t)
	id := fixture(t, a)
	sid := createSession(t, a, id)
	object(t, call(a, "alice", "POST", "/sessions/"+sid+"/ticket", nil))
	var c Connection
	a.get("connections", id, "alice", &c)
	c.Name = "new"
	object(t, call(a, "alice", "PATCH", "/connections/"+id, c))
	if call(a, "alice", "PATCH", "/connections/"+id, c).Code != 409 {
		t.Fatal("stale version accepted")
	}
	if a.sessions[sid].State != "CLOSED" {
		t.Fatal("pending session not invalidated")
	}
	if call(a, "alice", "POST", "/sessions/"+sid+"/ticket", nil).Code != 409 {
		t.Fatal("terminal ticket issued")
	}
}
func TestEphemeralSingleClaimAndQuota(t *testing.T) {
	a := testApp(t)
	id := fixture(t, a)
	ref := object(t, call(a, "alice", "POST", "/ephemeral-credentials", map[string]any{"connectionId": id, "username": "alice", "password": ""}))["ref"]
	tokens := make([]string, 10)
	for i := range tokens {
		tokens[i] = certificateToken(t, a, id, "alice")
	}
	var success atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(token string) {
			defer wg.Done()
			body := map[string]any{"connectionId": id, "display": Display{800, 600, 96}, "ephemeralCredentialRef": ref, "certificateCheck": token}
			if call(a, "alice", "POST", "/sessions", body).Code == 201 {
				success.Add(1)
			}
		}(tokens[i])
	}
	wg.Wait()
	if success.Load() != 1 {
		t.Fatal("claims", success.Load())
	}
	for i := 1; i < 8; i++ {
		createSession(t, a, id)
	}
	if call(a, "alice", "POST", "/sessions", map[string]any{"connectionId": id, "display": Display{800, 600, 96}}).Code != 429 {
		t.Fatal("quota not enforced")
	}
	for _, s := range a.sessions {
		object(t, call(a, "alice", "DELETE", "/sessions/"+s.ID, nil))
	}
	createSession(t, a, id)
}
func TestTicketCompetitionAndDisplayReadiness(t *testing.T) {
	a := testApp(t)
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer listener.Close()
	a.cfg.Guacd = listener.Addr().String()
	audioHandshake := make(chan bool, 1)
	display := make(chan struct{})
	resized := make(chan []string, 1)
	driveDirectory := make(chan string, 1)
	forwardedFiles := make(chan []string, 3)
	go func() {
		c, e := listener.Accept()
		if e != nil {
			return
		}
		defer c.Close()
		d := guac.NewDecoder(c)
		d.Read()
		c.Write([]byte(guac.Encode("args", "VERSION_1_5_0", "hostname", "disable-audio", "enable-drive", "drive-path")))
		var pcm, playback bool
		for i := 0; i < 6; i++ {
			parts, err := d.Read()
			if err != nil {
				return
			}
			switch parts[0] {
			case "audio":
				pcm = strings.Join(parts, ",") == "audio,audio/L16,audio/L8"
			case "connect":
				playback = len(parts) == 6 && parts[3] == "false"
				if playback && parts[4] == "true" {
					driveDirectory <- parts[5]
				}
			}
		}
		audioHandshake <- pcm && playback
		c.Write([]byte(guac.Encode("ready", "uuid")))
		<-display
		c.Write([]byte(guac.Encode("size", "0", "800", "600") + guac.Encode("sync", "123")))
		for {
			parts, err := d.Read()
			if err != nil {
				return
			}
			switch parts[0] {
			case "size":
				resized <- parts
			case "file", "blob", "end":
				forwardedFiles <- parts
			}
		}
	}()
	srv := httptest.NewTLSServer(a)
	defer srv.Close()
	a.cfg.Origin = srv.URL
	id := fixture(t, a)
	var connection Connection
	if err := a.get("connections", id, "alice", &connection); err != nil {
		t.Fatal(err)
	}
	connection.Settings.FileTransfer = true
	object(t, call(a, "alice", "PATCH", "/connections/"+id, connection))
	sid := createSession(t, a, id)
	ticket := object(t, call(a, "alice", "POST", "/sessions/"+sid+"/ticket", nil))["ticket"].(string)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wrong, _, wrongErr := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+Prefix+"/api/v1/tunnel?audio=pcm&ticket="+ticket, &websocket.DialOptions{Subprotocols: []string{"guacamole"}, HTTPClient: srv.Client(), HTTPHeader: http.Header{"Origin": {"https://other-nas.example"}, "X-Trim-Userid": {"alice"}}})
	if wrongErr == nil {
		wrong.CloseNow()
		t.Fatal("cross-origin ticket accepted")
	}
	var successes atomic.Int32
	var connsMu sync.Mutex
	var conns []*websocket.Conn
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ws, _, e := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+Prefix+"/api/v1/tunnel?audio=pcm&ticket="+ticket, &websocket.DialOptions{Subprotocols: []string{"guacamole"}, HTTPClient: srv.Client(), HTTPHeader: http.Header{"Origin": {srv.URL}, "X-Trim-Userid": {"alice"}}})
			if e == nil {
				successes.Add(1)
				connsMu.Lock()
				conns = append(conns, ws)
				connsMu.Unlock()
			}
		}()
	}
	wg.Wait()
	if successes.Load() != 1 {
		t.Fatalf("successful tunnels %d", successes.Load())
	}
	a.mu.Lock()
	if a.sessions[sid].State != "CONNECTING" {
		t.Error("ready marked active")
	}
	a.mu.Unlock()
	close(display)
	select {
	case negotiated := <-audioHandshake:
		if !negotiated {
			t.Fatal("RDP browser audio was not negotiated")
		}
	case <-ctx.Done():
		t.Fatal("engine handshake timed out")
	}
	ws := conns[0]
	for i := 0; i < 3; i++ {
		if _, _, e = ws.Read(ctx); e != nil {
			t.Fatal(e)
		}
	}
	a.mu.Lock()
	if a.sessions[sid].State != "ACTIVE" {
		t.Error("display not marked active")
	}
	a.mu.Unlock()
	if err := ws.Write(ctx, websocket.MessageText, []byte(guac.Encode("size", "1920", "1080"))); err != nil {
		t.Fatal(err)
	}
	select {
	case parts := <-resized:
		if strings.Join(parts, ",") != "size,1920,1080" {
			t.Fatalf("unexpected forwarded resize: %v", parts)
		}
	case <-ctx.Done():
		t.Fatal("resize not forwarded to guacd")
	}
	var drive string
	select {
	case drive = <-driveDirectory:
		info, err := os.Stat(drive)
		if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
			t.Fatalf("expected private transfer directory, got %v (%v)", info, err)
		}
	case <-ctx.Done():
		t.Fatal("RDP drive was not negotiated")
	}
	for _, want := range [][]string{{"file", "10", uploadMIME + "3", "test.txt"}, {"blob", "10", "YWJj"}, {"end", "10"}} {
		if err := ws.Write(ctx, websocket.MessageText, []byte(guac.Encode(want...))); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-forwardedFiles:
			if guac.Encode(got...) != guac.Encode(want...) {
				t.Fatalf("unexpected file instruction: %v", got)
			}
		case <-ctx.Done():
			t.Fatalf("missing forwarded file instruction: %v", want)
		}
	}
	ws.Write(ctx, websocket.MessageText, []byte(guac.Encode("disconnect")))
	deadline := time.Now().Add(time.Second)
	closed := false
	for time.Now().Before(deadline) {
		a.mu.Lock()
		closed = a.sessions[sid].State == "CLOSED"
		_, driveErr := os.Stat(drive)
		closed = closed && os.IsNotExist(driveErr)
		a.mu.Unlock()
		if closed {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if !closed {
		t.Fatal("explicit disconnect did not close the session and remove its transfer drive")
	}
	object(t, call(a, "alice", "DELETE", "/sessions/"+sid, nil))
	ws.CloseNow()
	a.mu.Lock()
	if a.sessions[sid].Login.Password != "" {
		t.Error("login retained")
	}
	a.mu.Unlock()
}
func TestDevelopmentIgnoresGatewayHeaders(t *testing.T) {
	a := testApp(t)
	a.cfg.Gateway = false
	a.cfg.DevToken = "long-local-test-development-token"
	if call(a, "alice", "GET", "/me", nil).Code != 401 {
		t.Fatal("forged gateway headers accepted")
	}
}
func TestBackupAndExclusiveDataLock(t *testing.T) {
	a := testApp(t)
	id := fixture(t, a)
	if _, e := New(a.cfg); e == nil {
		t.Fatal("duplicate data owner")
	}
	dest := filepath.Join(t.TempDir(), "backup")
	if e := a.Backup(dest); e != nil {
		t.Fatal(e)
	}
	backup, e := New(Config{DataDir: dest, KeyPath: filepath.Join(dest, "master.key"), Origin: "https://localhost", Gateway: true})
	if e != nil {
		t.Fatal(e)
	}
	defer backup.Close()
	var c Connection
	if e = backup.get("connections", id, "alice", &c); e != nil {
		t.Fatal(e)
	}
	login, e := backup.login(c, "alice")
	if e != nil || login.Password != "sensitive-password" {
		t.Fatal("restored credential invalid", e)
	}
}
func patchLimits(a *App, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("PATCH", Prefix+"/api/v1/settings", strings.NewReader(body))
	r.Header.Set("X-Trim-Userid", "admin")
	r.Header.Set("X-Trim-Isadmin", "true")
	r.Header.Set("Origin", a.cfg.Origin)
	r.Header.Set("X-CSRF-Token", a.csrfForOrigin("admin", a.cfg.Origin))
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}

func TestSessionQuotaSettings(t *testing.T) {
	a := testApp(t)
	if a.limits.PerUser != 8 || a.limits.Total != 16 || a.limits.DisablePerUserLimit || a.limits.DisableTotalLimit {
		t.Fatalf("defaults: %+v", a.limits)
	}
	save := func(perUser, total int, disablePerUser, disableTotal bool, want int) {
		t.Helper()
		v := a.limits
		v.PerUser, v.Total = perUser, total
		v.DisablePerUserLimit, v.DisableTotalLimit = disablePerUser, disableTotal
		body, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if w := patchLimits(a, string(body)); w.Code != want {
			t.Fatalf("settings %+v: got %d, want %d (%s)", v, w.Code, want, w.Body.String())
		}
	}
	save(33, 64, false, false, 400)
	save(32, 65, false, false, 400)
	save(0, 16, false, false, 400)
	save(8, 0, true, false, 400)
	save(32, 16, false, false, 400)

	desktop := func(owner string) sessionRequest {
		c := Connection{Name: "Desktop", Host: "localhost", Port: 5900, Protocol: "vnc", Settings: Settings{AuthMode: "none"}}
		id := object(t, call(a, owner, "POST", "/connections", c))["id"].(string)
		return sessionRequest{ConnectionID: id, Display: Display{800, 600, 96}}
	}
	alice, bob := desktop("alice"), desktop("bob")
	open := func(owner string, req sessionRequest, want int) {
		t.Helper()
		w := call(a, owner, "POST", "/sessions", req)
		if w.Code != want {
			t.Fatalf("%s got %d, want %d: %s", owner, w.Code, want, w.Body.String())
		}
	}
	save(32, 64, false, false, 200)
	for range 32 {
		open("alice", alice, 201)
	}
	open("alice", alice, 429)
	save(32, 64, true, false, 200)
	open("alice", alice, 201)
	for range 31 {
		open("bob", bob, 201)
	}
	open("alice", alice, 429)
	save(32, 16, false, true, 200)
	open("bob", bob, 201)
	open("bob", bob, 429)
	save(32, 16, true, true, 200)
	open("alice", alice, 201)
	open("bob", bob, 201)
	save(32, 16, true, false, 200)
	open("bob", bob, 429)
}

func TestSettingsAdministratorAndPersistence(t *testing.T) {
	a := testApp(t)
	if call(a, "alice", "PATCH", "/settings", Limits{PerUser: 1, Total: 2, IdleMinutes: 5, MaxHours: 1, Version: 1, DisableIdleTimeout: true}).Code != 403 {
		t.Fatal("unprivileged settings accepted")
	}
	object(t, patchLimits(a, `{"perUserLimit":1,"totalLimit":2,"idleTimeoutMinutes":5,"maxDurationHours":1,"version":1}`))
	if a.limits.PerUser != 1 || a.limits.DisableIdleTimeout || a.limits.DisableMaxDuration || a.limits.DisablePerUserLimit || a.limits.DisableTotalLimit {
		t.Fatalf("legacy settings: %+v", a.limits)
	}
	object(t, patchLimits(a, `{"perUserLimit":32,"totalLimit":64,"disablePerUserLimit":true,"disableTotalLimit":true,"idleTimeoutMinutes":5,"maxDurationHours":1,"disableIdleTimeout":true,"disableMaxDuration":true,"version":2}`))
	cfg := a.cfg
	a.Close()
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	caps := object(t, call(reopened, "alice", "GET", "/capabilities", nil))
	if caps["disablePerUserLimit"] != true || caps["disableTotalLimit"] != true ||
		caps["perUserLimit"] != float64(32) || caps["totalLimit"] != float64(64) ||
		caps["disableIdleTimeout"] != true || caps["disableMaxDuration"] != true ||
		caps["idleTimeoutMinutes"] != float64(5) || caps["maxDurationHours"] != float64(1) {
		t.Fatalf("persisted limits: %+v", caps)
	}
}

func TestIndependentSessionTimeouts(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name                    string
		disableIdle, disableMax bool
		age, idle               time.Duration
		want                    string
	}{
		{"idle only", false, true, 48 * time.Hour, time.Hour, "IDLE_TIMEOUT"},
		{"active past max", false, true, 48 * time.Hour, time.Minute, ""},
		{"max only", true, false, 48 * time.Hour, time.Hour, "MAX_DURATION"},
		{"idle below max", true, false, 2 * time.Hour, time.Hour, ""},
		{"both disabled", true, true, 48 * time.Hour, 48 * time.Hour, ""},
		{"both enabled idle", false, false, 2 * time.Hour, time.Hour, "IDLE_TIMEOUT"},
		{"both enabled active", false, false, 9 * time.Hour, time.Minute, "MAX_DURATION"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := Limits{IdleMinutes: 30, MaxHours: 8, DisableIdleTimeout: tc.disableIdle, DisableMaxDuration: tc.disableMax}
			s := &Session{State: "ACTIVE", CreatedAt: now.Add(-tc.age), LastInput: now.Add(-tc.idle)}
			if got := l.expirationReason(s, now); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
			s.State, s.ExpiresAt = "CREATED", now.Add(-time.Second)
			if got := l.expirationReason(s, now); got != "TICKET_EXPIRED" {
				t.Fatalf("expired ticket: %q", got)
			}
		})
	}
}

func TestRecentIssuesExcludeRoutineAndOtherOwners(t *testing.T) {
	a := testApp(t)
	a.audit("alice", "SESSION_REMOTE_ACCESS_DENIED", "desktop")
	for _, action := range []string{"SESSION_IDLE_TIMEOUT", "SESSION_USER_CLOSED", "UPDATE_LIMITS", "SESSION_CREATED", "SESSION_MAX_DURATION"} {
		a.audit("alice", action, "routine")
	}
	a.audit("alice", "WAKE_FAILED", "wake")
	a.audit("bob", "SESSION_IO_ERROR", "private")
	result := object(t, call(a, "alice", "GET", "/audit-events?filter=issues&limit=2", nil))
	items := result["items"].([]any)
	if len(items) != 2 || items[0].(map[string]any)["objectId"] != "wake" || items[1].(map[string]any)["objectId"] != "desktop" {
		t.Fatal(items)
	}
}
