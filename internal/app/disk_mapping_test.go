package app

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDiskMapping(t *testing.T) {
	ctx := t.Context()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	allowed := true
	api := func(_ context.Context, method string, data map[string]any, out any) error {
		switch method {
		case "trim.file.getSharedAccessibleFolders":
			if len(data) != 0 {
				t.Fatal("shared grant query must have empty data")
			}
			if allowed {
				out.(*diskGrants).Paths = []string{root}
			}
		case "trim.file.checkUserACL":
			if data["uid"] != 1000 {
				return os.ErrPermission
			}
			name := data["path"].(string)
			*out.(*[]diskACL) = []diskACL{{Path: name, Readable: filepath.Base(name) != "private", Writable: filepath.Base(name) != "locked", Deletable: filepath.Base(name) != "locked"}}
		default:
			t.Fatal("unexpected host call")
		}
		return nil
	}
	for _, owner := range []string{"1001", "local-developer", ""} {
		if _, err := openMappedDisk(ctx, api, owner, Settings{DiskPath: root}); err == nil {
			t.Fatal("other owner")
		}
	}
	if _, err := openMappedDisk(ctx, api, "1000", Settings{DiskPath: filepath.Dir(root)}); err == nil {
		t.Fatal("unapproved parent")
	}
	if err := os.Mkdir(filepath.Join(root, "private"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"sample", "private/hidden", "locked"} {
		if err = os.WriteFile(filepath.Join(root, name), []byte("example"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err = os.Symlink(t.TempDir(), filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	for _, write := range []bool{false, true} {
		disk, err := openMappedDisk(ctx, api, "1000", Settings{DiskPath: root, DiskWrite: write})
		if err != nil {
			t.Fatal(err)
		}
		defer disk.root.Close()
		denied := func(op, flags byte, path, to string) {
			t.Helper()
			if f, e := disk.operate(ctx, op, flags, path, to); e == nil {
				if f != nil {
					f.Close()
				}
				t.Fatalf("unexpected access %c %s -> %s", op, path, to)
			}
		}
		denied('O', 0, "/private", "")
		denied('O', 0, "/private/hidden", "")
		denied('O', diskCreate, "/private/new", "")
		denied('R', 0, "/sample", "/private/moved")
		denied('O', 0, "/../sample", "")
		denied('O', diskCreate|diskWrite, "/link/test", "")
		denied('O', diskTruncate, "/locked", "")
		denied('D', 0, "/locked", "")
		denied('R', 0, "/sample", "/locked")
		denied('D', diskDirectory, "/", "")
		f, err := disk.operate(ctx, 'O', 0, "/sample", "")
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(f)
		f.Close()
		if err != nil || string(data) != "example" {
			t.Fatalf("read %q %v", data, err)
		}
		if !write {
			denied('O', diskWrite, "/sample", "")
			denied('D', 0, "/sample", "")
			denied('O', diskCreate, "/new", "")
		}
		if client := os.Getenv("RD_MAPPED_DRIVE_CLIENT"); client != "" {
			path, stop, err := disk.listen(ctx)
			if err != nil {
				t.Fatal(err)
			}
			mode := "ro"
			if write {
				mode = "rw"
			}
			output, err := exec.Command(client, path, mode).CombinedOutput()
			stop()
			if err != nil {
				t.Fatalf("%s: %s %v", mode, output, err)
			}
		}
		allowed = false
		denied('O', 0, "/sample", "")
		allowed = true
	}
}

func TestDiskMappingVersion(t *testing.T) {
	for _, key := range []string{"MAJOR", "MINOR", "BUILD"} {
		t.Setenv("TRIM_SYS_VERSION_"+key, "")
	}
	for version, supported := range map[string]bool{
		"1.1.3100": false, "1.2.0400": false, "1.2.0401": true, "1.2.401": true,
		"1.2.1010": true, "1.10.0001": true, "2.0.0000": true, "": false, "invalid": false,
	} {
		t.Setenv("TRIM_SYS_VERSION", version)
		if (diskMappingNotice() == "") != supported {
			t.Errorf("unexpected mapping support for %q", version)
		}
	}
	t.Setenv("TRIM_SYS_VERSION", "")
	t.Setenv("TRIM_SYS_VERSION_MAJOR", "1")
	t.Setenv("TRIM_SYS_VERSION_MINOR", "2")
	t.Setenv("TRIM_SYS_VERSION_BUILD", "0401")
	if diskMappingNotice() != "" {
		t.Fatal("split version fields ignored")
	}
}

func TestLegacySystemSkipsSavedMapping(t *testing.T) {
	t.Setenv("TRIM_SYS_VERSION", "1.1.3100")
	a := testApp(t)
	id := fixture(t, a)
	if _, err := a.db.Exec(`UPDATE objects SET data=json_set(CAST(data AS TEXT),
		'$.settings.diskPath','/vol1/docs','$.settings.diskWrite',json('true'),
		'$.settings.fileClipboard',json('true')) WHERE kind='connections' AND id=?`, id); err != nil {
		t.Fatal(err)
	}
	sid := createSession(t, a, id)
	a.mu.Lock()
	settings := a.sessions[sid].Config.Settings
	a.mu.Unlock()
	if settings.DiskPath != "" || settings.DiskWrite || settings.FileClipboard == nil || !*settings.FileClipboard {
		t.Fatal("session should keep file transfer without mounting a drive")
	}
	var saved Connection
	if a.get("connections", id, "alice", &saved) != nil || saved.Settings.DiskPath != "/vol1/docs" || !saved.Settings.DiskWrite {
		t.Fatal("saved mapping changed")
	}
}

func TestMappingConnectionSettings(t *testing.T) {
	t.Setenv("TRIM_SYS_VERSION", "1.2.0401")
	a := testApp(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRIM_API_TOKEN", "fixture")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Req, AppName string
			Data         map[string]any
		}
		if r.Header.Get("Authorization") != "Bearer fixture" || r.Method != "POST" || r.URL.Path != "/api/v1/trimapp" ||
			json.NewDecoder(r.Body).Decode(&request) != nil || request.AppName != "remote-desktop" || request.Data == nil {
			w.WriteHeader(403)
			return
		}
		var data any
		switch request.Req {
		case "trim.file.getSharedAccessibleFolders":
			if len(request.Data) != 0 {
				t.Error("expected empty data")
			}
			data = diskGrants{Paths: []string{root, "/other", "/", "../invalid"}}
		case "trim.file.checkUserACL":
			user := request.Data["uid"] == float64(1000)
			if path, ok := request.Data["path"].(string); ok {
				data = []diskACL{{Path: path, Readable: user && path == root}}
			} else {
				data = []diskACL{{Path: "/ungranted", Readable: true}, {Path: "/other", Readable: !user, Writable: !user}, {Path: root, Readable: user}}
			}
		default:
			w.WriteHeader(400)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": data})
	}))
	defer api.Close()
	original := hostAPI
	defer func() { hostAPI = original }()
	transport := &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, api.Listener.Addr().String())
	}}
	defer transport.CloseIdleConnections()
	hostAPI = &http.Client{Transport: transport}
	for user, want := range map[string]string{"1000": root, "1001": "/other"} {
		result := object(t, call(a, user, "GET", "/disk-folders", nil))
		paths, writable := result["paths"].([]any), result["writable"].([]any)
		if len(paths) != 1 || paths[0] != want || (user == "1000" && len(writable) != 0) ||
			(user == "1001" && (len(writable) != 1 || writable[0] != want)) {
			t.Fatalf("grant list not isolated for %s: %v", user, result)
		}
	}
	create := Connection{Name: "test", Host: "localhost", Protocol: "rdp", Port: 3389, Settings: Settings{FileTransfer: true, DiskWrite: true}}
	saved := object(t, call(a, "1000", "POST", "/connections", create))
	id := saved["id"].(string)
	get := func() Connection {
		var c Connection
		if err := a.get("connections", id, "1000", &c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	c := get()
	if c.Settings.DiskPath != "" || c.Settings.DiskWrite || c.Settings.FileTransfer {
		t.Fatal("legacy connection enabled mapping")
	}
	c.Settings.DiskPath = filepath.Dir(root)
	if call(a, "1000", "PATCH", "/connections/"+id, c).Code != 403 {
		t.Fatal("accepted parent")
	}
	c.Settings.DiskPath = "/other"
	if call(a, "1000", "PATCH", "/connections/"+id, c).Code != 403 {
		t.Fatal("accepted shared root without read permission")
	}
	c.Settings.DiskPath = root
	c.Settings.DiskWrite = true
	if call(a, "1000", "PATCH", "/connections/"+id, c).Code != 403 {
		t.Fatal("accepted writable mapping without permission")
	}
	c.Settings.DiskWrite = false
	object(t, call(a, "1000", "PATCH", "/connections/"+id, c))
	c = get()
	if c.Settings.DiskPath != root || c.Settings.DiskWrite {
		t.Fatal("read-only mapping not saved")
	}
	t.Setenv("TRIM_SYS_VERSION", "1.2.0400")
	caps := object(t, call(a, "1000", "GET", "/capabilities", nil))
	if caps["diskMappingNotice"] != diskUpgrade || caps["fileTransfer"] != true {
		t.Fatal("unexpected capabilities on old system")
	}
	if call(a, "1000", "GET", "/disk-folders", nil).Code != 403 {
		t.Fatal("old system exposed folders")
	}
	c.Name = "renamed"
	object(t, call(a, "1000", "PATCH", "/connections/"+id, c))
	c = get()
	if c.Settings.DiskPath != root {
		t.Fatal("unrelated change cleared the mapping")
	}
	create.Settings.DiskPath = root
	create.Settings.DiskWrite = false
	if call(a, "1000", "POST", "/connections", create).Code != 403 {
		t.Fatal("old system accepted new mapping")
	}
	c.Settings.DiskWrite = true
	if call(a, "1000", "PATCH", "/connections/"+id, c).Code != 403 {
		t.Fatal("old system accepted mapping change")
	}
	c = get()
	c.Host = "other.example"
	object(t, call(a, "1000", "PATCH", "/connections/"+id, c))
	if get().Settings.DiskPath != "" {
		t.Fatal("mapping followed host change")
	}
}
