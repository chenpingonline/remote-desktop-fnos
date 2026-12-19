package app

import (
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDownloadOnlyCompletedSelectedClipboardFile(t *testing.T) {
	a := testApp(t)
	id := createSession(t, a, fixture(t, a))
	dir := t.TempDir()
	a.mu.Lock()
	a.sessions[id].State = "ACTIVE"
	a.sessions[id].clipboardPath = dir
	a.mu.Unlock()
	token := randomID()[:32]
	path := filepath.Join(dir, ".download-"+token)
	get := func(user, token, origin, byteRange string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", Prefix+"/api/v1/sessions/"+id+"/clipboard-downloads/"+token, nil)
		r.Header.Set("X-Trim-Userid", user)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if byteRange != "" {
			r.Header.Set("Range", byteRange)
		}
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w
	}
	put := func(path string, data []byte) {
		t.Helper()
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	name := "示例🌲.txt"
	header, _ := clipboardSnapshotHeader([]localClipboardFile{{Name: name, Size: 3}})
	put(filepath.Join(dir, token), append(header, []byte("abc")...))
	if get("alice", token, "", "").Code != 404 {
		t.Fatal("regular paste token exposed")
	}
	put(path, header)
	if get("alice", token, "", "").Code != 404 {
		t.Fatal("partial file exposed")
	}
	put(path, append(header, []byte("abc")...))
	if get("bob", token, "", "").Code != 404 || get("alice", token, "https://other.invalid", "").Code != 404 || get("alice", token+"/other", "", "").Code != 404 {
		t.Fatal("invalid access")
	}
	w := get("alice", token, "", "")
	_, params, _ := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
	if w.Code != http.StatusOK || w.Body.String() != "abc" || params["filename"] != name {
		t.Fatalf("wrong attachment %d %s %v", w.Code, w.Body.String(), params)
	}
	w = get("alice", token, a.cfg.Origin, "bytes=1-2")
	if w.Code != 206 || w.Body.String() != "bc" {
		t.Fatal("range included header")
	}
	header, _ = clipboardSnapshotHeader([]localClipboardFile{{Name: "empty.txt"}})
	put(path, header)
	if w = get("alice", token, "", ""); w.Code != 200 || w.Body.Len() != 0 {
		t.Fatal("empty file failed")
	}
	a.mu.Lock()
	a.sessions[id].State = "CLOSED"
	a.mu.Unlock()
	if get("alice", token, "", "").Code != 404 {
		t.Fatal("expired session")
	}
}
