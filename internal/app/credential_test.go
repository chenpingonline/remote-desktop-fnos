package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestRememberLoginRequiresFirstDisplayAndUnchangedConnection(t *testing.T) {
	a := testApp(t)
	id := object(t, call(a, "alice", "POST", "/connections", Connection{
		Name: "Desktop", Protocol: "vnc", Host: "localhost", Port: 5900,
	}))["id"].(string)
	begin := func(password string) *Session {
		t.Helper()
		ref := object(t, call(a, "alice", "POST", "/ephemeral-credentials", map[string]any{
			"connectionId": id, "connectionVersion": 1, "password": password, "remember": true,
		}))["ref"].(string)
		sid := object(t, call(a, "alice", "POST", "/sessions", sessionRequest{
			ConnectionID: id, Ref: ref, Display: Display{800, 600, 96},
		}))["id"].(string)
		s := a.sessions[sid]
		s.State = "CONNECTING"
		s.Timer = time.NewTimer(time.Minute)
		return s
	}
	checkCount := func(want int) {
		t.Helper()
		for _, kind := range []string{"credentials", "secrets"} {
			var n int
			if err := a.db.QueryRow("SELECT count(*) FROM objects WHERE kind=?", kind).Scan(&n); err != nil || n != want {
				t.Fatalf("%s count %d, want %d: %v", kind, n, want, err)
			}
		}
	}
	for _, reason := range []string{"REMOTE_AUTH_FAILED", "CONNECT_TIMEOUT", "CANCELLED"} {
		s := begin("rejected-password")
		a.mu.Lock()
		a.closeLocked(s, reason, reason != "CANCELLED")
		a.activateLocked(s) // A late sync cannot save a cancelled login.
		a.mu.Unlock()
		if s.Login != (Credential{}) || s.CredentialSaved {
			t.Fatal("unsuccessful session retained login")
		}
		checkCount(0)
	}
	first, other := begin("first-password"), begin("second-password")
	checkCount(0)
	a.mu.Lock()
	a.activateLocked(first)
	a.activateLocked(first)
	a.activateLocked(other)
	a.mu.Unlock()
	checkCount(1)
	if !first.CredentialSaved || other.CredentialSaved || other.State != "ACTIVE" ||
		first.Login != (Credential{}) || other.Login != (Credential{}) {
		t.Fatal("unexpected credential status after competing sessions")
	}
	var c Connection
	if err := a.get("connections", id, "alice", &c); err != nil || c.Version != 2 {
		t.Fatal("connection should be updated exactly once", err)
	}
	if login, err := a.login(c, "alice"); err != nil || login.Password != "first-password" {
		t.Fatal("wrong login persisted", err)
	}
	if w := call(a, "alice", "POST", "/ephemeral-credentials", map[string]any{
		"connectionId": id, "connectionVersion": 1, "password": "stale", "remember": true,
	}); w.Code != http.StatusConflict {
		t.Fatal("stale login accepted")
	}
}

func TestCreateBlankPasswordCredential(t *testing.T) {
	a := testApp(t)
	created := object(t, call(a, "alice", "POST", "/credentials", Credential{
		Name: "local desktop", Type: "rdp", Username: "desktop-user",
	}))
	login, err := a.login(Connection{CredentialID: created["id"].(string)}, "alice")
	if err != nil || login.Username != "desktop-user" || login.Password != "" {
		t.Fatal("saved RDP login did not retain the named account and empty password", err)
	}
	for _, invalid := range []Credential{
		{Name: "missing RDP user", Type: "rdp", Username: " "},
		{Name: "missing VNC password", Type: "vnc"},
	} {
		if w := call(a, "alice", "POST", "/credentials", invalid); w.Code != http.StatusBadRequest {
			t.Fatalf("%s returned %d", invalid.Name, w.Code)
		}
	}
}

func TestCredentialDisplayAndPasswordPreservation(t *testing.T) {
	a := testApp(t)
	created := object(t, call(a, "alice", "POST", "/credentials", map[string]any{"name": "work", "type": "rdp", "username": "alice", "domain": "WORK", "password": "original-secret"}))
	id := created["id"].(string)
	list := call(a, "alice", "GET", "/credentials", nil)
	if list.Code != 200 || strings.Contains(list.Body.String(), "original-secret") {
		t.Fatal("invalid credential listing")
	}
	var result struct {
		Items []Credential `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 1 || result.Items[0].Username != "alice" || result.Items[0].Domain != "WORK" || result.Items[0].Password != "" {
		t.Fatalf("account metadata missing or password exposed")
	}
	updated := object(t, call(a, "alice", "PATCH", "/credentials/"+id, map[string]any{"name": "renamed", "type": "rdp", "username": "bob", "domain": "", "password": "", "version": 1}))
	login, err := a.login(Connection{CredentialID: id}, "alice")
	if err != nil || login.Password != "original-secret" || login.Username != "bob" || login.Domain != "" {
		t.Fatal("blank password did not preserve password while updating account")
	}
	object(t, call(a, "alice", "PATCH", "/credentials/"+id, map[string]any{"name": "renamed", "type": "rdp", "username": "bob", "password": "replacement-secret", "version": updated["version"]}))
	if call(a, "alice", "PATCH", "/credentials/"+id, map[string]any{"name": "stale", "type": "rdp", "username": "stale", "password": "bad-secret", "version": 1}).Code != http.StatusConflict {
		t.Fatal("stale write accepted")
	}
	login, err = a.login(Connection{CredentialID: id}, "alice")
	if err != nil || login.Password != "replacement-secret" {
		t.Fatal("replacement lost on conflict")
	}
	other := object(t, call(a, "bob", "GET", "/credentials", nil))
	if len(other["items"].([]any)) != 0 {
		t.Fatal("cross owner list")
	}
	if call(a, "bob", "PATCH", "/credentials/"+id, map[string]any{"name": "intrusion", "type": "rdp", "username": "bob", "version": 3}).Code != http.StatusNotFound {
		t.Fatal("cross owner update")
	}
}
