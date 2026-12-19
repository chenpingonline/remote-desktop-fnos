package app

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStationIsolationAndLifetime(t *testing.T) {
	a := testApp(t)
	const route = "/file-station"
	start := func(name string, size int64) *httptest.ResponseRecorder {
		return call(a, "alice", "POST", route, map[string]any{"files": []localClipboardFile{{Name: name, Size: size}}})
	}
	list := func(user string) []any { return object(t, call(a, user, "GET", route, nil))["items"].([]any) }
	if start("../bad", 1).Code != 400 || start("large", (2<<30)+1).Code != 400 {
		t.Fatal("invalid station item accepted")
	}
	id := object(t, start("微信.deb", 6))["id"].(string)
	path := route + "/" + id
	put := func(user string, offset, content string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("PUT", Prefix+"/api/v1"+path+"?offset="+offset, strings.NewReader(content))
		r.Header.Set("Origin", a.cfg.Origin)
		r.Header.Set("X-Trim-Userid", user)
		r.Header.Set("X-CSRF-Token", a.csrfForOrigin(user, a.cfg.Origin))
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w
	}
	if put("bob", "0", "abc").Code != 404 || put("alice", "4", "de").Code != 409 {
		t.Fatal("invalid write allowed")
	}
	for range 2 {
		if object(t, put("alice", "0", "abc"))["offset"] != float64(3) || len(list("alice")) != 0 {
			t.Fatal("incomplete item listed or duplicate chunk appended")
		}
	}
	token := object(t, put("alice", "3", "def"))["token"].(string)
	if len(token) != 97 || !strings.HasSuffix(token, "/"+id) || object(t, put("alice", "3", "def"))["token"] != token {
		t.Fatal("invalid snapshot capability")
	}
	if len(list("bob")) != 0 || call(a, "bob", "DELETE", path, nil).Code != 404 {
		t.Fatal("other user had access")
	}
	file := filepath.Join(a.clipboardRoot("alice"), token)
	for range 2 {
		items := list("alice")
		if len(items) != 1 || items[0].(map[string]any)["token"] != token {
			t.Fatalf("missing reusable file: %v", items)
		}
		data, err := os.ReadFile(file)
		if err != nil || len(data) != 4+clipboardDescriptorSize+6 || string(data[4+clipboardDescriptorSize:]) != "abcdef" {
			t.Fatal("snapshot contents changed", err)
		}
	}
	object(t, call(a, "alice", "DELETE", path, nil))
	if _, err := os.Stat(file); !os.IsNotExist(err) || len(list("alice")) != 0 {
		t.Fatal("did not delete")
	}
	object(t, start("empty", 0))
	// Two 2 GiB reservations fill the 4 GiB station.
	for range 2 {
		object(t, start("pending", 2<<30))
	}
	if start("extra", 1).Code != 409 {
		t.Fatal("uncommitted uploads must reserve space")
	}
	a.sweepStations(time.Now().Add(time.Hour))
	if len(list("alice")) != 1 {
		t.Fatal("zero length file should remain")
	}
	object(t, start("new", 1))
	a.sweepStations(time.Now().Add(25 * time.Hour))
	if len(list("alice")) != 0 {
		t.Fatal("expired files retained")
	}
	if entries, err := os.ReadDir(a.clipboardRoot("alice")); err != nil || len(entries) != 0 {
		t.Fatal("stale station on disk", err)
	}
}

func TestStationPreferencesPersistPerAccount(t *testing.T) {
	a := testApp(t)
	const route = "/file-station"
	settings := stationSettings{FileMiB: 1, TotalMiB: 2, MaxFiles: 3, KeepHours: 2}
	for _, bad := range []stationSettings{
		{0, 1, 1, 1}, {2049, 4096, 1, 1}, {2, 1, 1, 1}, {1, 4097, 1, 1},
		{1, 1, 0, 1}, {1, 1, 65, 1}, {1, 1, 1, 0}, {1, 1, 1, 721},
	} {
		if w := call(a, "alice", "PUT", route+"/settings", bad); w.Code != 400 {
			t.Fatalf("accepted invalid settings %+v: %d", bad, w.Code)
		}
	}
	start := func(n int64) *httptest.ResponseRecorder {
		return call(a, "alice", "POST", route, map[string]any{"files": []localClipboardFile{{Name: "item", Size: n}}})
	}
	old := object(t, start(0))["id"]
	object(t, call(a, "alice", "PUT", route+"/settings", settings))
	if start(stationMiB+1).Code != 400 {
		t.Fatal("file size was not enforced")
	}
	object(t, start(stationMiB))
	object(t, start(0))
	if start(0).Code != 409 {
		t.Fatal("file count was not enforced")
	}
	a.sweepStations(time.Now().Add(3 * time.Hour))
	items := object(t, call(a, "alice", "GET", route, nil))["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != old {
		t.Fatal("new expiry did not apply only to new files")
	}
	a.Close()
	reopened, err := New(a.cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	a = reopened
	for uid, want := range map[string]stationSettings{"alice": settings, "bob": defaultStationSettings()} {
		got, err := a.loadStationSettings(uid)
		if err != nil || got != want {
			t.Fatalf("settings mismatch %s: %+v %v", uid, got, err)
		}
	}
	object(t, start(stationMiB))
	object(t, start(stationMiB))
	if start(1).Code != 409 {
		t.Fatal("in-progress reservations exceeded saved capacity")
	}
}

func TestStationBatchLimitsAndDigest(t *testing.T) {
	a := testApp(t)
	const route = "/file-station"
	object(t, call(a, "alice", "PUT", route+"/settings", stationSettings{1, 3, 2, 1}))
	start := func(files ...localClipboardFile) *httptest.ResponseRecorder {
		return call(a, "alice", "POST", route, map[string]any{"files": files})
	}
	if start(localClipboardFile{Name: "a", Size: 1}, localClipboardFile{Name: "b", Size: stationMiB + 1}).Code != 400 ||
		start(localClipboardFile{Name: "a", Size: 1}, localClipboardFile{Name: "A", Size: 2}).Code != 400 {
		t.Fatal("accepted invalid batch")
	}
	large := object(t, start(localClipboardFile{Name: "a", Size: stationMiB}, localClipboardFile{Name: "b", Size: stationMiB}))
	if start(localClipboardFile{Name: "third", Size: 0}).Code != 409 {
		t.Fatal("a batch must reserve one slot per file")
	}
	object(t, call(a, "alice", "DELETE", route+"/"+large["id"].(string), nil))
	id := object(t, start(localClipboardFile{Name: "a", Size: 1}, localClipboardFile{Name: "b", Size: 2}))["id"].(string)
	for range 2 {
		r := httptest.NewRequest("PUT", Prefix+"/api/v1"+route+"/"+id+"?offset=0", strings.NewReader("abc"))
		r.Header.Set("Origin", a.cfg.Origin)
		r.Header.Set("X-Trim-Userid", "alice")
		r.Header.Set("X-CSRF-Token", a.csrfForOrigin("alice", a.cfg.Origin))
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if object(t, w)["offset"] != float64(3) {
			t.Fatal("incorrect committed length")
		}
	}
	items := object(t, call(a, "alice", "GET", route, nil))["items"].([]any)
	item := items[0].(map[string]any)
	if len(items) != 1 || len(item["files"].([]any)) != 2 || item["digest"] != fmt.Sprintf("%x", sha256.Sum256([]byte("abc"))) {
		t.Fatalf("bad manifest or digest: %v", items)
	}
}

func TestStationRetainsRemoteBatchAfterDisconnect(t *testing.T) {
	a := testApp(t)
	id := createSession(t, a, fixture(t, a))
	dir := filepath.Join(a.clipboardRoot("alice"), id)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.sessions[id].State = "ACTIVE"
	a.sessions[id].clipboardPath = dir
	a.mu.Unlock()
	const route = "/file-station"
	source := randomID()[:32]
	path := filepath.Join(dir, source)
	save := func(user, file string) *httptest.ResponseRecorder {
		return call(a, user, "POST", route, map[string]string{"source": id + "/" + file})
	}
	header, _ := clipboardSnapshotHeader([]localClipboardFile{{Name: "报告.pdf", Size: 1}, {Name: "示例.txt", Size: 2}})
	if err := os.WriteFile(path, header, 0600); err != nil {
		t.Fatal(err)
	}
	if save("alice", source).Code != 404 {
		t.Fatal("imported incomplete snapshot")
	}
	if err := os.WriteFile(path, append(header, []byte("abc")...), 0600); err != nil {
		t.Fatal(err)
	}
	link := randomID()[:32]
	if err := os.Symlink(path, filepath.Join(dir, link)); err != nil {
		t.Fatal(err)
	}
	if save("bob", source).Code != 404 || save("alice", "../"+source).Code != 404 || save("alice", link).Code != 404 {
		t.Fatal("invalid source accepted")
	}
	object(t, call(a, "alice", "PUT", route+"/settings", stationSettings{1, 2, 1, 1}))
	if save("alice", source).Code != 409 {
		t.Fatal("import bypassed account quota")
	}
	object(t, call(a, "alice", "PUT", route+"/settings", stationSettings{1, 2, 2, 1}))
	token := object(t, save("alice", source))["token"].(string)
	if token == id+"/"+source || object(t, save("alice", source))["token"] != token {
		t.Fatal("snapshot not retained or duplicated")
	}
	a.mu.Lock()
	a.sessions[id].State = "CLOSED"
	a.mu.Unlock()
	if save("alice", source).Code != 404 {
		t.Fatal("closed session accepted")
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(a.clipboardRoot("alice"), token))
	if err != nil || !bytes.Equal(data, append(header, []byte("abc")...)) {
		t.Fatal("batch lost after disconnect", err)
	}
}
