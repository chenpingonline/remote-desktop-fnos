package app

import (
	"context"
	_ "embed"
	"html/template"
	"net"
	"net/http"
	"strings"
	"time"
)

const remoteLoginPath = Prefix + "/remote-login"
const remoteCookie = "__Secure-rd-remote"

//go:embed remote_login.html
var loginHTML string
var loginPage = template.Must(template.New("login").Parse(loginHTML))

type loginAttempts struct {
	count int
	until time.Time
}
type remoteLogin struct {
	token, host string
	secure      bool
	user        User
	expires     time.Time
}
type remoteLoginKey struct{}

func currentRemoteLogin(r *http.Request) *remoteLogin {
	v, _ := r.Context().Value(remoteLoginKey{}).(*remoteLogin)
	return v
}
func (a *remoteAccess) valid(login *remoteLogin, now time.Time) bool {
	return login != nil && a.logins[login.token] == login && now.Before(login.expires)
}

// A TLS-terminating proxy preserves Host and sets X-Forwarded-Proto itself.
func remoteHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func remoteSessionCookie(r *http.Request) *http.Cookie {
	c := &http.Cookie{Name: "rd-remote-http", Path: Prefix + "/", HttpOnly: true, SameSite: http.SameSiteStrictMode}
	if remoteHTTPS(r) {
		c.Name, c.Secure = remoteCookie, true
	}
	return c
}

func remoteOriginMatches(r *http.Request, origin string) bool {
	scheme := "http://"
	if remoteHTTPS(r) {
		scheme = "https://"
	}
	expected, ok := normalizeOrigin(scheme + r.Host)
	return ok && expected == origin
}

func (a *App) expireRemoteLogins(now time.Time) {
	for key, login := range a.remote.logins {
		if !now.Before(login.expires) {
			a.endRemoteLogin(key)
		}
	}
	for key, bucket := range a.remote.attempts {
		if !now.Before(bucket.until) {
			delete(a.remote.attempts, key)
		}
	}
}
func (a *App) endRemoteLogin(key string) {
	login := a.remote.logins[key]
	delete(a.remote.logins, key)
	if login != nil {
		for _, s := range a.sessions {
			if s.remoteLogin == login {
				a.closeLocked(s, "PERMISSION_REVOKED", false)
			}
		}
	}
}

func showRemoteLogin(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_ = loginPage.Execute(w, message)
}
func (a *App) serveRemote(server *http.Server, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	a.mu.Lock()
	if a.stopping || a.remote.server != server || !a.remote.config.Enabled {
		a.mu.Unlock()
		http.Error(w, "远程登录已关闭", 403)
		return
	}
	var login *remoteLogin
	if c, err := r.Cookie(remoteSessionCookie(r).Name); err == nil {
		candidate := a.remote.logins[c.Value]
		if a.remote.valid(candidate, time.Now()) && candidate.host == r.Host && candidate.secure == remoteHTTPS(r) {
			login = candidate
		}
	}
	a.mu.Unlock()
	if r.URL.Path == remoteLoginPath && r.Method == "POST" {
		a.signInRemote(server, w, r)
		return
	}
	if login == nil {
		switch r.URL.Path {
		case remoteLoginPath:
			if r.Method == "GET" {
				showRemoteLogin(w, 200, "")
				return
			}
		case "/", Prefix, Prefix + "/", Prefix + "/index.html":
			if r.Method == "GET" || r.Method == "HEAD" {
				http.Redirect(w, r, remoteLoginPath, 303)
				return
			}
		}
		fail(w, 401, "REMOTE_LOGIN_REQUIRED", "请重新登录远程桌面")
		return
	}
	if r.URL.Path == "/" || r.URL.Path == remoteLoginPath {
		http.Redirect(w, r, Prefix+"/", 303)
		return
	}
	if r.URL.Path == remoteLoginPath+"/logout" {
		origin, ok := browserOrigin(r)
		if r.Method != "POST" || !ok || !remoteOriginMatches(r, origin) {
			http.Error(w, "来源无效", 403)
			return
		}
		a.mu.Lock()
		a.endRemoteLogin(login.token)
		a.mu.Unlock()
		cookie := remoteSessionCookie(r)
		cookie.MaxAge = -1
		http.SetCookie(w, cookie)
		http.Redirect(w, r, remoteLoginPath, 303)
		return
	}
	a.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), remoteLoginKey{}, login)))
}

func (a *App) signInRemote(server *http.Server, w http.ResponseWriter, r *http.Request) {
	origin, ok := browserOrigin(r)
	if !ok || !remoteOriginMatches(r, origin) {
		http.Error(w, "来源无效", 403)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	if err := r.ParseForm(); err != nil {
		showRemoteLogin(w, 400, "请重新填写账号和密码")
		return
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	now := time.Now()
	a.mu.Lock()
	config := a.remote.config
	bucket := a.remote.attempts[host]
	if now.After(bucket.until) {
		bucket = loginAttempts{until: now.Add(time.Minute)}
	}
	if bucket.count >= 10 || len(a.remote.attempts) >= 4096 && bucket.count == 0 {
		a.mu.Unlock()
		showRemoteLogin(w, 429, "登录尝试过多，请稍后再试")
		return
	}
	select {
	case a.remote.hashing <- struct{}{}:
	default:
		a.mu.Unlock()
		showRemoteLogin(w, 429, "请稍后再试")
		return
	}
	bucket.count++
	a.remote.attempts[host] = bucket
	a.mu.Unlock()
	valid := config.accepts(r.PostForm.Get("username"), r.PostForm.Get("password"))
	<-a.remote.hashing
	a.mu.Lock()
	defer a.mu.Unlock()
	if !valid || a.stopping || a.remote.server != server || !config.Enabled || a.remote.config.Version != config.Version {
		showRemoteLogin(w, 401, "账号或密码不正确，请重新登录")
		return
	}
	delete(a.remote.attempts, host)
	if len(a.remote.logins) >= 256 {
		showRemoteLogin(w, 429, "已达到登录数量上限，请稍后再试")
		return
	}
	login := &remoteLogin{token: randomID(), host: r.Host, secure: remoteHTTPS(r), user: User{UID: config.Owner, Name: config.Username, Remote: true}, expires: time.Now().Add(8 * time.Hour)}
	a.remote.logins[login.token] = login
	cookie := remoteSessionCookie(r)
	cookie.Value, cookie.MaxAge = login.token, 8*60*60
	http.SetCookie(w, cookie)
	http.Redirect(w, r, Prefix+"/", 303)
}
