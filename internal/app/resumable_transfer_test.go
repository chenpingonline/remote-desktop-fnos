package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func enabledTransferConnection(t *testing.T, a *App) string {
	t.Helper()
	id := fixture(t, a)
	var c Connection
	if err := a.get("connections", id, "alice", &c); err != nil {
		t.Fatal(err)
	}
	c.Settings.FileTransfer = true
	object(t, call(a, "alice", "PATCH", "/connections/"+id, c))
	return id
}

func TestFolderTransferResumesAndPublishesOnNewSession(t *testing.T) {
	a := testApp(t)
	connection := enabledTransferConnection(t, a)
	route := "/file-transfers/" + connection + "/uploads"
	bytesToUpload := []byte("part-one-part-two")
	job := transferJob{Name: "项目", Entries: []transferEntry{
		{Path: "项目/空目录", Directory: true},
		{Path: "项目/子目录/文件.txt", Size: int64(len(bytesToUpload)), SHA256: fmt.Sprintf("%x", sha256.Sum256(bytesToUpload))},
	}}
	sessionID := createSession(t, a, connection)
	start := object(t, call(a, "alice", "POST", route+"?session="+sessionID, job))
	jobPath := route + "/" + start["id"].(string)
	chunk := func(offset int, data []byte) float64 {
		t.Helper()
		r := httptest.NewRequest("PUT", Prefix+"/api/v1"+jobPath+fmt.Sprintf("/0?offset=%d", offset), bytes.NewReader(data))
		r.Header.Set("X-Trim-Userid", "alice")
		r.Header.Set("Origin", a.cfg.Origin)
		r.Header.Set("X-CSRF-Token", a.csrfForOrigin("alice", a.cfg.Origin))
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return object(t, w)["offset"].(float64)
	}
	if chunk(0, bytesToUpload[:8]) != 8 || chunk(0, bytesToUpload[:8]) != 8 {
		t.Fatal("chunk retry should report the committed offset")
	}
	object(t, call(a, "alice", "DELETE", "/sessions/"+sessionID, nil))
	newSession := createSession(t, a, connection)
	resume := object(t, call(a, "alice", "POST", route+"?session="+newSession, job))
	if resume["id"] != start["id"] || resume["offsets"].([]any)[0] != float64(8) {
		t.Fatal("saved offset was lost on reconnect")
	}
	if chunk(8, bytesToUpload[8:]) != float64(len(bytesToUpload)) {
		t.Fatal("second chunk did not resume")
	}
	drive, err := os.MkdirTemp(a.cfg.DataDir, "drive-")
	if err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.sessions[newSession].State = "ACTIVE"
	a.sessions[newSession].transferPath = drive
	a.mu.Unlock()
	for i := 0; i < 2; i++ {
		object(t, call(a, "alice", "POST", jobPath+"/publish", map[string]string{"session": newSession}))
	}
	got, err := os.ReadFile(filepath.Join(drive, "项目", "子目录", "文件.txt"))
	if err != nil || !bytes.Equal(got, bytesToUpload) {
		t.Fatalf("published file differs: %q, %v", got, err)
	}
	if dir, err := os.Stat(filepath.Join(drive, "项目", "空目录")); err != nil || !dir.IsDir() {
		t.Fatal("empty directory missing", err)
	}
	if call(a, "bob", "POST", route, job).Code != 404 {
		t.Fatal("another NAS user can access upload job")
	}
	job.Entries = append(job.Entries, transferEntry{Path: "项目/../escape", Directory: true})
	if call(a, "alice", "POST", route, job).Code != 400 {
		t.Fatal("relative path components were accepted")
	}
}

func TestCapturedDownloadCanResumeWithHTTPRange(t *testing.T) {
	a := testApp(t)
	connection := enabledTransferConnection(t, a)
	scope := transferScope("alice", connection)
	capture, err := a.beginCapture(scope, uploadMIME+"8", `Folder\test.bin`)
	if err != nil {
		t.Fatal(err)
	}
	if err := capture.consume(base64.StdEncoding.EncodeToString([]byte("12345678"))); err != nil {
		t.Fatal(err)
	}
	if !a.finishCapture(capture, true) {
		t.Fatal("complete download not retained")
	}
	endpoint := "/file-transfers/" + connection + "/downloads/" + capture.id
	request := httptest.NewRequest("GET", Prefix+"/api/v1"+endpoint, nil)
	request.Header.Set("X-Trim-Userid", "alice")
	request.Header.Set("Range", "bytes=4-7")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, request)
	if w.Code != 206 || w.Body.String() != "5678" || w.Header().Get("Content-Range") != "bytes 4-7/8" ||
		!strings.Contains(w.Header().Get("Content-Disposition"), "test.bin") {
		t.Fatalf("invalid download continuation: %d %v %q", w.Code, w.Header(), w.Body.String())
	}
	if call(a, "bob", "GET", endpoint, nil).Code != 404 {
		t.Fatal("another NAS user can access the retained file")
	}
}

func TestTransferSizeBoundaries(t *testing.T) {
	const limit = 2 << 30
	hash := strings.Repeat("a", 64)
	for _, size := range []int64{231900000, limit - 1, limit, limit + 1} {
		want := size <= limit
		job := transferJob{Name: "WeChatLinux_x86_64.deb"}
		job.Entries = []transferEntry{{Path: job.Name, Size: size, SHA256: hash}}
		if _, ok := validateTransferJob(&job); ok != want {
			t.Errorf("resumable upload size %d accepted = %v", size, ok)
		}
		var stream fileUpload
		if stream.begin([]string{"file", "1", fmt.Sprintf("%s%d", uploadMIME, size), job.Name}, nil) != want {
			t.Errorf("stream upload size %d expected accepted = %v", size, want)
		}
		job = transferJob{Name: "folder", Entries: []transferEntry{
			{Path: "folder/a", Size: size - 1, SHA256: hash},
			{Path: "folder/b", Size: 1, SHA256: hash},
		}}
		if _, ok := validateTransferJob(&job); ok != want {
			t.Errorf("folder size %d accepted = %v", size, ok)
		}
	}
}
