package app

import (
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type remoteConfig struct {
	Enabled               bool
	Port, Version         int
	Username, Owner, Salt string
	Hash                  []byte
}

func (c remoteConfig) hasCredentials() bool {
	return c.Owner != "" && strings.TrimSpace(c.Username) != "" && len(c.Salt) == 64 && len(c.Hash) == 32
}

type remoteAccess struct {
	config      remoteConfig
	server      *http.Server
	fingerprint string
	logins      map[string]*remoteLogin
	attempts    map[string]loginAttempts
	hashing     chan struct{}
}

func newRemoteAccess() remoteAccess {
	return remoteAccess{config: remoteConfig{Port: 18443, Version: 1}, logins: make(map[string]*remoteLogin), attempts: make(map[string]loginAttempts), hashing: make(chan struct{}, 2)}
}

// Called only for the serving process. Offline backup also opens the workspace.
func (a *App) StartRemoteAccess() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	var data []byte
	err := a.db.QueryRow("SELECT value FROM app_settings WHERE key='remote-login'").Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	var c remoteConfig
	if err != nil || json.Unmarshal(data, &c) != nil || c.Port < 1 || c.Port > 65535 || c.Version < 1 || (c.Enabled && !c.hasCredentials()) {
		return errors.New("invalid remote login configuration")
	}
	a.remote.config = c
	if !c.Enabled {
		return nil
	}
	return a.applyRemote(c, false)
}

func (a *App) remoteSettingsAPI(w http.ResponseWriter, r *http.Request, u User) {
	if !u.Admin || u.Remote {
		fail(w, 403, "FORBIDDEN", "请从飞牛管理员入口配置远程登录")
		return
	}
	c := a.remote.config
	result := func() {
		c := a.remote.config
		respond(w, 200, map[string]any{
			"enabled": c.Enabled, "listening": a.remote.server != nil,
			"port": c.Port, "version": c.Version, "username": c.Username,
			"hasPassword": c.hasCredentials() && c.Owner == u.UID,
			"fingerprint": a.remote.fingerprint,
		})
	}
	if r.Method == "GET" {
		result()
		return
	}
	if r.Method != "PATCH" {
		fail(w, 405, "METHOD_NOT_ALLOWED", "不支持该操作")
		return
	}
	var in struct {
		Enabled            bool
		Port, Version      int
		Username, Password string
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Version != c.Version {
		fail(w, 409, "VERSION_CONFLICT", "设置已更新，请重新打开远程登录设置")
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	if in.Port < 1 || in.Port > 65535 || len(in.Username) > 128 || (in.Enabled && in.Username == "") {
		fail(w, 400, "INVALID_SETTINGS", "请填写有效的监听端口与登录账号")
		return
	}
	if in.Password != "" {
		if utf8.RuneCountInString(in.Password) < 8 || len(in.Password) > 1024 {
			fail(w, 400, "INVALID_SETTINGS", "密码至少需要 8 个字符，最多 1024 字节")
			return
		}
		c.Owner = u.UID
		c.Salt = randomID()
		c.Hash = remotePasswordHash(in.Password, c.Salt)
	}
	if in.Enabled && (len(c.Hash) != 32 || c.Owner != u.UID) {
		fail(w, 400, "AUTH_REQUIRED", "启用远程登录前，请设置账号和密码")
		return
	}
	c.Enabled, c.Port, c.Username = in.Enabled, in.Port, in.Username
	c.Version++
	if err := a.applyRemote(c, true); err != nil {
		fail(w, 409, "REMOTE_SETTINGS_FAILED", err.Error())
		return
	}
	a.audit(u.UID, "UPDATE_REMOTE_LOGIN", "")
	result()
}

func remotePasswordHash(password, salt string) []byte {
	key, err := pbkdf2.Key(sha256.New, password, []byte(salt), 600000, 32)
	if err != nil {
		panic(err)
	}
	return key
}

// Reserve the replacement port before persisting or retiring the current one.
// The caller holds a.mu throughout the transition.
func (a *App) applyRemote(c remoteConfig, persist bool) error {
	old := a.remote.server
	var next *http.Server
	var listener net.Listener
	fingerprint := a.remote.fingerprint
	if c.Enabled && (old == nil || c.Port != a.remote.config.Port) {
		if !c.hasCredentials() {
			return errors.New("请先配置远程登录认证")
		}
		cert, fp, err := a.remoteCertificate()
		if err != nil {
			return errors.New("无法加载远程登录证书")
		}
		fingerprint = fp
		raw, err := net.Listen("tcp", net.JoinHostPort("", strconv.Itoa(c.Port)))
		if err != nil {
			return fmt.Errorf("无法监听端口 %d，请检查端口占用和权限", c.Port)
		}
		listener = newRemoteListener(raw, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
		next = &http.Server{ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
		next.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.serveRemote(next, w, r) })
	}
	if persist {
		data, _ := json.Marshal(c)
		if _, err := a.db.Exec("INSERT INTO app_settings VALUES('remote-login',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", data); err != nil {
			if listener != nil {
				listener.Close()
			}
			return errors.New("保存远程登录设置失败")
		}
	}
	if old != nil && (!c.Enabled || next != nil) {
		old.Close()
		a.remote.server = nil
	}
	a.remote.config = c
	a.remote.fingerprint = fingerprint
	clear(a.remote.logins)
	clear(a.remote.attempts)
	for _, s := range a.sessions {
		if s.remoteLogin != nil {
			a.closeLocked(s, "PERMISSION_REVOKED", false)
		}
	}
	if next != nil {
		a.remote.server = next
		go func() {
			defer listener.Close()
			if err := next.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("remote login listener: %v", err)
				a.mu.Lock()
				if a.remote.server == next {
					a.remote.server = nil
				}
				a.mu.Unlock()
			}
		}()
	}
	return nil
}

func (c remoteConfig) accepts(username, password string) bool {
	hash := remotePasswordHash(password, c.Salt)
	return hmac.Equal(c.Hash, hash) && c.Username == username
}
