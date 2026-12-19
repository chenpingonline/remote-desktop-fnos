package app

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestStationResumeAcrossSessions(t *testing.T) {
	a := testApp(t)
	conn := fixture(t, a)
	session := createSession(t, a, conn)
	files := []localClipboardFile{{Name: "资料", Directory: true}, {Name: "资料/空目录", Directory: true}, {Name: "资料/子", Directory: true}, {Name: "资料/子/a.txt", Size: 6}}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte("abcdef")))
	start := func() map[string]any {
		return object(t, call(a, "alice", "POST", "/file-station", map[string]any{"files": files, "digest": digest}))
	}
	id := start()["id"].(string)
	chunk := func(offset int, data string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("PUT", Prefix+"/api/v1/file-station/"+id+fmt.Sprintf("?offset=%d", offset), bytes.NewBufferString(data))
		r.Header.Set("Origin", a.cfg.Origin)
		r.Header.Set("X-Trim-Userid", "alice")
		r.Header.Set("X-CSRF-Token", a.csrfForOrigin("alice", a.cfg.Origin))
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w
	}
	for range 2 {
		if object(t, chunk(0, "abc"))["offset"] != float64(3) {
			t.Fatal("duplicate chunk")
		}
	}
	object(t, call(a, "alice", "DELETE", "/sessions/"+session, nil))
	createSession(t, a, conn)
	if resume := start(); resume["id"] != id || resume["offset"] != float64(3) {
		t.Fatal("offset lost")
	}
	for _, uid := range []string{"alice", "bob"} {
		pending := object(t, call(a, uid, "GET", "/file-station", nil))["pending"].([]any)
		if (len(pending) == 1) != (uid == "alice") {
			t.Fatal("pending items not isolated")
		}
	}
	if chunk(3, "bad").Code != 409 {
		t.Fatal("digest mismatch accepted")
	}
	id = start()["id"].(string)
	token := object(t, chunk(0, "abcdef"))["token"].(string)
	if start()["token"] != token {
		t.Fatal("duplicate upload")
	}
	f, err := os.Open(filepath.Join(a.clipboardRoot("alice"), token))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	got, _, ok := readSnapshot(f)
	if !ok || len(got) != 4 || got[1] != files[1] || got[3] != files[3] {
		t.Fatalf("damaged snapshot: %v", got)
	}
	if call(a, "alice", "POST", "/file-transfers/"+conn+"/uploads", nil).Code != 404 {
		t.Fatal("old drive upload endpoint enabled")
	}
}

func TestFolderDownloadRangeAfterDisconnect(t *testing.T) {
	a := testApp(t)
	conn := fixture(t, a)
	session := createSession(t, a, conn)
	dir := t.TempDir()
	a.mu.Lock()
	a.sessions[session].State = "ACTIVE"
	a.sessions[session].clipboardPath = dir
	a.mu.Unlock()
	files := []localClipboardFile{{Name: "资料", Directory: true}, {Name: "资料/空目录", Directory: true}, {Name: "资料/示例.txt", Size: 8}}
	header, _ := clipboardSnapshotHeader(files)
	token := randomID()[:32]
	if err := os.WriteFile(filepath.Join(dir, ".download-"+token), append(header, []byte("12345678")...), 0600); err != nil {
		t.Fatal(err)
	}
	route := "/sessions/" + session + "/clipboard-downloads/" + token
	if call(a, "bob", "POST", route, nil).Code != 404 {
		t.Fatal("wrong owner could stage")
	}
	job := object(t, call(a, "alice", "POST", route, nil))
	object(t, call(a, "alice", "DELETE", "/sessions/"+session, nil))
	endpoint := "/file-transfers/" + conn + "/downloads/" + job["id"].(string)
	if call(a, "bob", "GET", endpoint, nil).Code != 404 {
		t.Fatal("wrong owner could resume")
	}
	data := call(a, "alice", "GET", endpoint, nil).Body.Bytes()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(reader.File) != 3 || reader.File[1].Name != "资料/空目录/" {
		t.Fatalf("bad archive: %v", err)
	}
	f, err := reader.File[2].Open()
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(f)
	f.Close()
	if err != nil || string(got) != "12345678" {
		t.Fatal("damaged file")
	}
	var members []downloadMember
	if err = json.Unmarshal(call(a, "alice", "GET", endpoint+"?members=1", nil).Body.Bytes(), &members); err != nil || len(members) != 3 {
		t.Fatal("bad member list", err)
	}
	r := httptest.NewRequest("GET", Prefix+"/api/v1"+endpoint, nil)
	r.Header.Set("X-Trim-Userid", "alice")
	offset := members[2].Offset
	r.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset+4, offset+7))
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "5678" {
		t.Fatalf("bad range %d %s", w.Code, w.Body.String())
	}
	object(t, call(a, "alice", "DELETE", endpoint, nil))
	if call(a, "alice", "GET", endpoint, nil).Code != 404 {
		t.Fatal("download retained after removal")
	}
}
