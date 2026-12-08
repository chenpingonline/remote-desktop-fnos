package app

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"github.com/coder/websocket"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func adminRemote(t *testing.T, a *App, config any) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	method := "PATCH"
	if config == nil {
		method = "GET"
	}
	r := httptest.NewRequest(method, Prefix+"/api/v1/settings/remote-login", bytes.NewReader(b))
	r.Header.Set("X-Trim-Userid", "alice")
	r.Header.Set("X-Trim-Isadmin", "true")
	r.Header.Set("Origin", a.cfg.Origin)
	r.Header.Set("X-CSRF-Token", a.csrfForOrigin("alice", a.cfg.Origin))
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}

func freeRemotePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func TestAuthenticatedRemoteListener(t *testing.T) {
	a := testApp(t)
	engine, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	a.cfg.Guacd = engine.Addr().String()
	a.cfg.WebDir = t.TempDir()
	if err := os.WriteFile(filepath.Join(a.cfg.WebDir, "index.html"), []byte("private-workspace"), 0600); err != nil {
		t.Fatal(err)
	}
	port := freeRemotePort(t)
	host := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	base := "https://" + host
	assertClosed := func() {
		t.Helper()
		conn, err := net.Dial("tcp", host)
		if err == nil {
			conn.Close()
			t.Fatal("remote port unexpectedly open")
		}
	}
	if err := a.StartRemoteAccess(); err != nil {
		t.Fatal(err)
	}
	settings := object(t, adminRemote(t, a, nil))
	if settings["enabled"] != false || settings["listening"] != false {
		t.Fatal(settings)
	}
	config := map[string]any{"enabled": true, "port": port, "version": 1, "username": "desktop"}
	if adminRemote(t, a, config).Code != 400 {
		t.Fatal("enabled without credentials")
	}
	assertClosed()
	if call(a, "alice", "PATCH", "/settings/remote-login", config).Code != 403 {
		t.Fatal("non-admin configured a listener")
	}
	config["password"] = "test-login-only"
	settings = object(t, adminRemote(t, a, config))
	if settings["listening"] != true || settings["fingerprint"] == "" {
		t.Fatal(settings)
	}
	if adminRemote(t, a, config).Code != 409 {
		t.Fatal("accepted stale settings")
	}
	cert, _, err := a.remoteCertificate()
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	var cookie *http.Cookie
	request := func(method, path, origin string, form url.Values, status int) string {
		t.Helper()
		r, err := http.NewRequest(method, base+path, strings.NewReader(form.Encode()))
		if err != nil {
			t.Fatal(err)
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		r.Header.Set("X-Trim-Userid", "other")
		r.Header.Set("X-Trim-Isadmin", "true")
		r.Header.Set("Origin", origin)
		r.Header.Set("X-Remote-Desktop-Origin", origin)
		if form != nil {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != status {
			t.Fatalf("%s: got %d, want %d: %s", path, resp.StatusCode, status, b)
		}
		for _, c := range resp.Cookies() {
			if c.Name == remoteCookie {
				cookie = c
			}
		}
		return string(b)
	}
	request("GET", "/", base, nil, 303)
	for _, path := range []string{Prefix + "/assets/private.js", Prefix + "/api/v1/health", Prefix + "/api/v1/me", Prefix + "/api/v1/tunnel"} {
		request("GET", path, base, nil, 401)
	}
	form := url.Values{"username": {"desktop"}, "password": {"bad-password"}}
	request("POST", remoteLoginPath, base, form, 401)
	form.Set("password", "test-login-only")
	request("POST", remoteLoginPath, "https://example.test", form, 403)
	request("POST", remoteLoginPath, base, form, 303)
	if cookie == nil || !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatal("missing protected login cookie")
	}
	if request("GET", Prefix+"/", base, nil, 200) != "private-workspace" {
		t.Fatal("logged-in page unavailable")
	}
	me := request("GET", Prefix+"/api/v1/me", base, nil, 200)
	if !strings.Contains(me, `"uid":"alice"`) || !strings.Contains(me, `"admin":false`) {
		t.Fatal("incorrect remote identity")
	}
	request("GET", Prefix+"/api/v1/me", "https://example.test", nil, 403)
	request("GET", Prefix+"/api/v1/settings/remote-login", base, nil, 403)
	occupied, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	config["version"] = 2
	config["port"] = occupied.Addr().(*net.TCPAddr).Port
	config["password"] = ""
	if adminRemote(t, a, config).Code != 409 {
		t.Fatal("saved occupied port")
	}
	request("GET", Prefix+"/api/v1/me", base, nil, 200)
	var user User
	if err = json.Unmarshal([]byte(me), &user); err != nil {
		t.Fatal(err)
	}
	ws := openRemoteTestTunnel(t, client, base, cookie, user.CSRF)
	defer ws.CloseNow()
	config["port"] = port
	config["password"] = "changed-login-only"
	object(t, adminRemote(t, a, config))
	request("GET", Prefix+"/api/v1/me", base, nil, 401)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("password rotation did not close the current desktop tunnel")
	}
	request("POST", remoteLoginPath, base, form, 401)
	form.Set("password", "changed-login-only")
	request("POST", remoteLoginPath, base, form, 303)
	original := a.cfg
	a.Close()
	a, err = New(original)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	assertClosed() // Opening the database alone (e.g. for backup) must stay offline.
	if err = a.StartRemoteAccess(); err != nil {
		t.Fatal(err)
	}
	request("GET", Prefix+"/api/v1/me", base, nil, 401)
	request("POST", remoteLoginPath, base, form, 303)
	savedCookie := cookie
	request("POST", remoteLoginPath+"/logout", base, nil, 303)
	cookie = savedCookie
	request("GET", Prefix+"/api/v1/me", base, nil, 401)
	newPort := freeRemotePort(t)
	config["version"] = 3
	config["port"] = newPort
	config["password"] = ""
	settings = object(t, adminRemote(t, a, config))
	if settings["fingerprint"] != certificateFingerprint(cert) {
		t.Fatal("certificate changed after restart")
	}
	assertClosed()
	host = net.JoinHostPort("127.0.0.1", strconv.Itoa(newPort))
	base = "https://" + host
	request("POST", remoteLoginPath, base, form, 303)
	config["version"] = 4
	config["enabled"] = false
	object(t, adminRemote(t, a, config))
	assertClosed()
}

func TestRemoteHTTPAndTLSProxy(t *testing.T) {
	a := testApp(t)
	port := freeRemotePort(t)
	object(t, adminRemote(t, a, map[string]any{"enabled": true, "port": port, "version": 1, "username": "test", "password": "remote-test-password"}))
	upstream, err := url.Parse("http://127.0.0.1:" + strconv.Itoa(port))
	if err != nil {
		t.Fatal(err)
	}
	proxy := httptest.NewTLSServer(&httputil.ReverseProxy{Rewrite: func(req *httputil.ProxyRequest) {
		req.SetURL(upstream)
		req.Out.Host = req.In.Host
		req.SetXForwarded()
	}})
	defer proxy.Close()
	for _, base := range []string{upstream.String(), proxy.URL} {
		t.Run(base, func(t *testing.T) {
			client := &http.Client{Transport: proxy.Client().Transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
			form := url.Values{"username": {"test"}, "password": {"remote-test-password"}}
			req, err := http.NewRequest("POST", base+remoteLoginPath, strings.NewReader(form.Encode()))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			req.Header.Set("Origin", base)
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			secure := base == proxy.URL
			cookies := res.Cookies()
			if res.StatusCode != 303 || len(cookies) != 1 || cookies[0].Secure != secure || (cookies[0].Name == remoteCookie) != secure {
				t.Fatalf("unexpected sign-in result: %d", res.StatusCode)
			}
			req, err = http.NewRequest("GET", base+Prefix+"/api/v1/me", nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("X-Remote-Desktop-Origin", base)
			req.AddCookie(cookies[0])
			res, err = client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var user User
			if err = json.NewDecoder(res.Body).Decode(&user); err != nil || user.CSRF == "" || res.StatusCode != 200 {
				t.Fatalf("invalid workspace response %d: %v", res.StatusCode, err)
			}
			ws := openRemoteTestTunnel(t, client, base, cookies[0], user.CSRF)
			ws.CloseNow()
		})
	}
}

// Exercise the same cookie, origin, CSRF and ticket sequence as the web client.
func openRemoteTestTunnel(t *testing.T, client *http.Client, base string, cookie *http.Cookie, csrf string) *websocket.Conn {
	t.Helper()
	post := func(path string, body any) map[string]any {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest("POST", base+Prefix+"/api/v1"+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		req.AddCookie(cookie)
		req.Header.Set("Origin", base)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-CSRF-Token", csrf)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		if err = json.NewDecoder(res.Body).Decode(&out); err != nil || res.StatusCode >= 300 {
			t.Fatalf("%s: %d %v %v", path, res.StatusCode, out, err)
		}
		return out
	}
	c := post("/connections", Connection{Name: "test desktop", Protocol: "vnc", Host: "localhost", Port: 5900, Settings: Settings{AuthMode: "none"}})
	s := post("/sessions", sessionRequest{ConnectionID: c["id"].(string), Display: Display{800, 600, 96}})
	ticket := post("/sessions/"+s["id"].(string)+"/ticket", nil)
	headers := http.Header{"Origin": {base}, "Cookie": {cookie.Name + "=" + cookie.Value}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(base, "http")+ticket["webSocketPath"].(string)+"?ticket="+ticket["ticket"].(string), &websocket.DialOptions{HTTPClient: client, HTTPHeader: headers, Subprotocols: []string{"guacamole"}})
	if err != nil {
		t.Fatal(err)
	}
	return ws
}
