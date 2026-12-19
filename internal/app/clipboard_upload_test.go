package app

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestBrowserClipboardFilesCreateSessionSnapshot(t *testing.T) {
	a := testApp(t)
	id := createSession(t, a, fixture(t, a))
	dir := t.TempDir()
	a.mu.Lock()
	a.sessions[id].State = "ACTIVE"
	a.sessions[id].clipboardPath = dir
	a.mu.Unlock()

	request := func(user, method, path string, body []byte) *httptest.ResponseRecorder {
		t.Helper()
		url := Prefix + "/api/v1/sessions/" + id + "/clipboard-files" + path
		r := httptest.NewRequest(method, url, bytes.NewReader(body))
		r.Header.Set("Origin", a.cfg.Origin)
		r.Header.Set("X-Trim-Userid", user)
		r.Header.Set("X-CSRF-Token", a.csrfForOrigin(user, a.cfg.Origin))
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w
	}
	post := func(user string, files ...localClipboardFile) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(map[string]any{"files": files})
		if err != nil {
			t.Fatal(err)
		}
		return request(user, http.MethodPost, "", body)
	}
	name := "截图📁.png"
	file := localClipboardFile{Name: name, Size: int64(len(name))}
	if got := post("bob", file); got.Code != http.StatusNotFound {
		t.Fatalf("another user could upload: %d", got.Code)
	}
	if got := post("alice", localClipboardFile{Name: "oversized.txt", Size: clipboardFileBytes + 1}); got.Code != http.StatusBadRequest {
		t.Fatalf("oversized file accepted: %d", got.Code)
	}
	if got := post("alice", localClipboardFile{Name: "File.txt"}, localClipboardFile{Name: "file.txt"}); got.Code != http.StatusBadRequest {
		t.Fatalf("case-insensitive duplicate accepted: %d", got.Code)
	}

	start := object(t, post("alice", file, localClipboardFile{Name: "empty.txt"}))
	if start["token"] != nil {
		t.Fatal("incomplete file exposed to Windows")
	}
	chunk := func(offset int, data string) map[string]any {
		t.Helper()
		path := fmt.Sprintf("/%s?offset=%d", start["id"], offset)
		return object(t, request("alice", http.MethodPut, path, []byte(data)))
	}
	for range 2 {
		if first := chunk(0, name[:4]); first["offset"] != float64(4) || first["token"] != nil {
			t.Fatal("the partial chunk must be acknowledged once and remain private")
		}
	}
	token := chunk(4, name[4:])["token"].(string)
	if replay := chunk(4, name[4:]); replay["token"] != token {
		t.Fatal("retry of the last chunk did not return the same capability")
	}
	sessionID, fileID, _ := strings.Cut(token, "/")
	if sessionID != id || len(fileID) != 32 {
		t.Fatalf("unexpected capability: %s", token)
	}
	snapshot, err := os.ReadFile(filepath.Join(dir, fileID))
	if err != nil {
		t.Fatal(err)
	}
	headerLength := 4 + 2*clipboardDescriptorSize
	if len(snapshot) != headerLength+len(name) || binary.LittleEndian.Uint32(snapshot) != 2 || string(snapshot[headerLength:]) != name {
		t.Fatal("snapshot count, size, or file contents differ")
	}
	for i, expected := range []string{name, "empty.txt"} {
		descriptor := snapshot[4+i*clipboardDescriptorSize:]
		size := len(name)
		if i == 1 {
			size = 0
		}
		if binary.LittleEndian.Uint32(descriptor[68:]) != uint32(size) {
			t.Fatal("descriptor size differs")
		}
		for index, code := range utf16.Encode([]rune(expected)) {
			if binary.LittleEndian.Uint16(descriptor[72+index*2:]) != code {
				t.Fatal("UTF-16 filename differs")
			}
		}
	}
	object(t, post("alice", localClipboardFile{Name: "new.txt"}))
	if _, err := os.Stat(filepath.Join(dir, fileID)); !os.IsNotExist(err) {
		t.Fatalf("superseded clipboard snapshot was retained: %v", err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("unexpected temporary files: %v, %v", entries, err)
	}
}

func TestClipboardTwoGiBBoundary(t *testing.T) {
	const limit = 2 << 30
	files := []localClipboardFile{{Name: "large.bin", Size: limit}, {Name: "empty.txt", Size: 0}}
	header, size := clipboardSnapshotHeader(files)
	if size != limit || len(header) != 4+2*clipboardDescriptorSize ||
		binary.LittleEndian.Uint32(header[4+68:]) != limit {
		t.Fatal("2 GiB snapshot does not preserve the full unsigned size")
	}
	files[1].Size = 1
	if header, _ := clipboardSnapshotHeader(files); header != nil {
		t.Fatal("accepted a batch over 2 GiB")
	}
}
