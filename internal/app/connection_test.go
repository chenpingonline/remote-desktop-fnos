package app

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestInlineCredentialIsEncryptedAndAssociated(t *testing.T) {
	a := testApp(t)
	request := map[string]any{"name": "inline PC", "protocol": "rdp", "targetOs": "windows", "host": "192.168.1.24", "port": 3389, "credential": map[string]string{"username": "inline-user", "password": "inline-secret", "domain": "WORK"}}
	w := call(a, "alice", "POST", "/connections", request)
	result := object(t, w)
	if bytes.Contains(w.Body.Bytes(), []byte("inline-secret")) || result["credential"] != nil {
		t.Fatal("credential material in response")
	}
	var c Connection
	if e := a.get("connections", result["id"].(string), "alice", &c); e != nil {
		t.Fatal(e)
	}
	if c.CredentialID == "" {
		t.Fatal("credential not associated")
	}
	login, e := a.login(c, "alice")
	if e != nil || login.Password != "inline-secret" || login.Username != "inline-user" || login.Domain != "WORK" {
		t.Fatal("saved login mismatch", e)
	}
	var meta Credential
	if e = a.get("credentials", c.CredentialID, "alice", &meta); e != nil || meta.Password != "" || meta.Username != "" {
		t.Fatal("metadata contains secret", e)
	}
	rows, e := a.db.Query("SELECT data FROM objects")
	if e != nil {
		t.Fatal(e)
	}
	defer rows.Close()
	for rows.Next() {
		var b []byte
		rows.Scan(&b)
		if bytes.Contains(b, []byte("inline-secret")) {
			t.Fatal("plaintext in SQLite")
		}
	}
}
func TestInlineCredentialRollbackOnConflict(t *testing.T) {
	a := testApp(t)
	id := fixture(t, a)
	var c Connection
	a.get("connections", id, "alice", &c)
	original := c.CredentialID
	c.CredentialID = ""
	c.Version = 0
	input := connectionInput{Connection: c, Credential: &inlineCredential{Username: "new-user", Password: "must-rollback"}}
	w := call(a, "alice", "PATCH", "/connections/"+id, input)
	if w.Code != 409 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, kind := range []string{"credentials", "secrets"} {
		var n int
		a.db.QueryRow("SELECT count(*) FROM objects WHERE kind=? AND owner='alice'", kind).Scan(&n)
		if n != 1 {
			t.Fatal("orphan after rollback", kind, n)
		}
	}
	a.get("connections", id, "alice", &c)
	if c.CredentialID != original {
		t.Fatal("original credential replaced on failure")
	}
	bad, _ := json.Marshal(map[string]any{"name": "bad", "protocol": "vnc", "targetOs": "macos", "host": "localhost", "port": 5900, "credential": map[string]string{"username": "not-ARD", "password": "vnc-secret"}})
	var request map[string]any
	json.Unmarshal(bad, &request)
	if call(a, "alice", "POST", "/connections", request).Code != 400 {
		t.Fatal("ARD credentials accepted as VNC password mode")
	}
}

func TestVNCTargetIsAutomaticAcrossPlatforms(t *testing.T) {
	a := testApp(t)
	for _, target := range []string{"", "auto", "windows", "macos", "linux"} {
		result := object(t, call(a, "alice", "POST", "/connections", map[string]any{"name": "VNC automatic", "protocol": "vnc", "targetOs": target, "host": "localhost", "port": 5900, "credential": map[string]string{"password": "vnc-test-secret"}}))
		if result["targetOs"] != "auto" {
			t.Fatalf("target %q incorrectly presented as detected: %#v", target, result)
		}
		var c Connection
		if err := a.get("connections", result["id"].(string), "alice", &c); err != nil {
			t.Fatal(err)
		}
		values := params(&Session{Config: c, Login: Credential{Password: "vnc-test-secret"}})
		if _, ok := values["username"]; ok {
			t.Fatal("VNC must not send RDP username")
		}
		if _, ok := values["domain"]; ok {
			t.Fatal("VNC must not send RDP domain")
		}
	}
	if w := call(a, "alice", "POST", "/connections", map[string]any{"name": "bad", "protocol": "vnc", "targetOs": "invented", "host": "localhost", "port": 5900}); w.Code != 400 {
		t.Fatalf("invalid target accepted: %d", w.Code)
	}
}

func TestPasswordlessVNCSession(t *testing.T) {
	a := testApp(t)
	c := Connection{Name: "VNC desktop", Host: "localhost", Port: 5900, Protocol: "vnc", Settings: Settings{AuthMode: "none"}}
	id := object(t, call(a, "alice", "POST", "/connections", c))["id"].(string)
	request := sessionRequest{ConnectionID: id, Display: Display{800, 600, 96}}
	created := object(t, call(a, "alice", "POST", "/sessions", request))
	s := a.sessions[created["id"].(string)]
	if !s.Config.passwordlessVNC() || s.Config.CredentialID != "" || s.Login != (Credential{}) {
		t.Fatal("passwordless session must have no credentials")
	}
	credentials := map[string]string{"connectionId": id, "password": "one-time"}
	if w := call(a, "alice", "POST", "/ephemeral-credentials", credentials); w.Code != 400 {
		t.Fatal("passwordless connection accepted temporary credentials")
	}
	request.Ref = "unexpected"
	if w := call(a, "alice", "POST", "/sessions", request); w.Code != 400 {
		t.Fatal("passwordless session accepted a credential reference")
	}
	if w := call(a, "alice", "POST", "/connections", connectionInput{Connection: c, Credential: &inlineCredential{Password: "unused"}}); w.Code != 400 {
		t.Fatal("passwordless connection accepted an inline credential")
	}
	c.CredentialID = object(t, call(a, "alice", "POST", "/credentials", map[string]string{"name": "saved", "type": "vnc", "password": "saved"}))["id"].(string)
	if w := call(a, "alice", "POST", "/connections", c); w.Code != 400 {
		t.Fatal("passwordless connection accepted a saved credential")
	}
	c.CredentialID = ""
	c.Protocol = "rdp"
	if w := call(a, "alice", "POST", "/connections", c); w.Code != 400 {
		t.Fatal("RDP accepted VNC-only authentication mode")
	}
}

func TestVNCMissingAuthModeStillRequiresPassword(t *testing.T) {
	a := testApp(t)
	c := Connection{Name: "VNC desktop", Host: "localhost", Port: 5900, Protocol: "vnc"}
	id := object(t, call(a, "alice", "POST", "/connections", c))["id"].(string)
	if w := call(a, "alice", "POST", "/sessions", sessionRequest{ConnectionID: id, Display: Display{800, 600, 96}}); w.Code != 400 {
		t.Fatal("missing mode implicitly enabled passwordless login")
	}
	if w := call(a, "alice", "POST", "/ephemeral-credentials", map[string]string{"connectionId": id}); w.Code != 400 {
		t.Fatal("password mode accepted an empty temporary password")
	}
}

func TestNewConnectionClipboardDefaults(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct {
		protocol  string
		settings  map[string]any
		wantText  string
		wantFiles bool
	}{
		{"rdp", nil, "text", true},
		{"rdp", map[string]any{"clipboard": "disabled", "fileClipboard": false}, "disabled", false},
		{"vnc", nil, "text", false},
	} {
		request := map[string]any{"name": "desktop", "host": "localhost", "port": 3389, "protocol": tc.protocol, "settings": tc.settings}
		result := object(t, call(a, "alice", "POST", "/connections", request))
		settings := result["settings"].(map[string]any)
		if settings["clipboard"] != tc.wantText || (settings["fileClipboard"] == true) != tc.wantFiles {
			t.Fatalf("%s clipboard settings: %v", tc.protocol, settings)
		}
	}
}

func TestClipboardEncodingByProtocol(t *testing.T) {
	for _, tc := range []struct{ protocol, encoding, want string }{
		{"vnc", "", "UTF-8"},
		{"vnc", "UTF-8", "UTF-8"},
		{"vnc", "ISO8859-1", "ISO8859-1"},
		{"rdp", "", ""},
	} {
		s := Session{Config: Connection{Protocol: tc.protocol, Settings: Settings{VNCClipboardEncoding: tc.encoding}}}
		if got := params(&s)["clipboard-encoding"]; got != tc.want {
			t.Errorf("%s with encoding %q: got %q, want %q", tc.protocol, tc.encoding, got, tc.want)
		}
	}
}

func TestRDPLegacyTextEncoding(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct{ protocol, clipboard, encoding, stored, forwarded string }{
		{"rdp", "text", "", "", ""},
		{"rdp", "text", "CP936", "CP936", "CP936"},
		{"rdp", "text", "CP950", "CP950", "CP950"},
		{"rdp", "text", "CP1252", "CP1252", "CP1252"},
		{"rdp", "disabled", "CP936", "CP936", ""},
		{"vnc", "text", "CP936", "", ""},
	} {
		c := Connection{Name: "desktop", Protocol: tc.protocol, Host: "localhost", Port: 3389,
			Settings: Settings{Clipboard: tc.clipboard, RDPLegacyTextEncoding: tc.encoding}}
		id := object(t, call(a, "alice", "POST", "/connections", c))["id"].(string)
		var saved Connection
		if err := a.get("connections", id, "alice", &saved); err != nil {
			t.Fatal(err)
		}
		if saved.Settings.RDPLegacyTextEncoding != tc.stored || params(&Session{Config: saved})["legacy-text-encoding"] != tc.forwarded {
			t.Errorf("unexpected stored or forwarded legacy encoding for %+v", tc)
		}
	}
	c := Connection{Name: "bad", Protocol: "rdp", Host: "localhost", Port: 3389,
		Settings: Settings{RDPLegacyTextEncoding: "invalid"}}
	if w := call(a, "alice", "POST", "/connections", c); w.Code != 400 {
		t.Fatalf("unsupported code page accepted: %d", w.Code)
	}
}

func TestRDPTLS10CompatibilityIsPerConnection(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct {
		protocol string
		enabled  bool
		expected bool
	}{
		{protocol: "rdp"},
		{protocol: "rdp", enabled: true, expected: true},
		{protocol: "vnc", enabled: true},
	} {
		c := Connection{Name: "desktop", Protocol: tc.protocol, Host: "localhost", Port: 3389,
			Settings: Settings{RDPTLS10Compat: tc.enabled}}
		id := object(t, call(a, "alice", "POST", "/connections", c))["id"].(string)
		var saved Connection
		if err := a.get("connections", id, "alice", &saved); err != nil {
			t.Fatal(err)
		}
		forwarded := params(&Session{Config: saved})["tls10-compat"] == "true"
		if saved.Settings.RDPTLS10Compat != tc.expected || forwarded != tc.expected {
			t.Errorf("%+v: stored compatibility %t, forwarded %t", tc, saved.Settings.RDPTLS10Compat, forwarded)
		}
	}
}
