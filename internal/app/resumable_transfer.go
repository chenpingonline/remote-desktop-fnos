package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	transferChunkLimit  = 1 << 20
	transferScopeLimit  = 2 * fileTransferLimit
	transferGlobalLimit = 2 * transferScopeLimit
	transferTTL         = 24 * time.Hour
	transferEntries     = 512
)

var errTransferCapacity = errors.New("暂存空间已满，请清除已保存的文件或未完成的上传")

type transferEntry struct {
	Path      string `json:"path"`
	Directory bool   `json:"directory,omitempty"`
	Folder    bool   `json:"folder,omitempty"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256,omitempty"`
}

type transferManifest struct {
	Size     int64            `json:"size"`
	Download *transferEntry   `json:"download,omitempty"`
	Members  []downloadMember `json:"members,omitempty"`
}

func validTransferHash(value string) bool {
	b, err := hex.DecodeString(value)
	return err == nil && len(b) == sha256.Size && hex.EncodeToString(b) == value
}

func transferScope(owner, connection string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+connection)))
}

func writeTransferManifest(dir, name string, manifest transferManifest) error {
	data, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, name+".tmp")
	if err = os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, name))
}

func readTransferManifest(dir, name string) (transferManifest, error) {
	var manifest transferManifest
	b, err := os.ReadFile(filepath.Join(dir, name))
	if err == nil {
		err = json.Unmarshal(b, &manifest)
	}
	return manifest, err
}

func (a *App) transferRoot() string { return filepath.Join(a.cfg.DataDir, "transfer-jobs") }

func (a *App) sweepTransferJobs(now time.Time) {
	a.transferMu.Lock()
	defer a.transferMu.Unlock()
	root := a.transferRoot()
	dirs, _ := os.ReadDir(root)
	for _, dir := range dirs {
		if !dir.IsDir() {
			continue
		}
		info, err := dir.Info()
		if err == nil && now.Sub(info.ModTime()) > transferTTL {
			_ = os.RemoveAll(filepath.Join(root, dir.Name()))
		}
	}
}

func (a *App) reserveTransfer(scope, dir, metadata string, manifest transferManifest) error {
	root := a.transferRoot()
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	var globalBytes, scopedBytes int64
	var globalJobs, scopedJobs int
	expired := time.Now().Add(-transferTTL)
	for _, item := range entries {
		if !item.IsDir() || item.Type()&os.ModeSymlink != 0 {
			continue
		}
		info, err := item.Info()
		if err != nil {
			continue
		}
		current := filepath.Join(root, item.Name())
		if info.ModTime().Before(expired) {
			if os.RemoveAll(current) == nil {
				continue
			}
		}
		record, err := readTransferManifest(current, "ready.json")
		if err != nil {
			record, _ = readTransferManifest(current, "pending.json")
		}
		globalBytes += record.Size
		globalJobs++
		if len(item.Name()) > 67 && item.Name()[2:66] == scope {
			scopedBytes += record.Size
			scopedJobs++
		}
	}
	if globalJobs >= 1024 || scopedJobs >= 128 ||
		globalBytes+manifest.Size > transferGlobalLimit || scopedBytes+manifest.Size > transferScopeLimit {
		return errTransferCapacity
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		return err
	}
	if err := writeTransferManifest(dir, metadata, manifest); err != nil {
		_ = os.RemoveAll(dir)
		return err
	}
	return nil
}

func (a *App) fileTransferAPI(w http.ResponseWriter, r *http.Request, u User, parts []string) {
	if len(parts) < 3 {
		fail(w, 404, "NOT_FOUND", "传输任务不存在")
		return
	}
	a.mu.Lock()
	var connection Connection
	err := a.get("connections", parts[1], u.UID, &connection)
	login := currentRemoteLogin(r)
	authorized := !a.stopping && err == nil && connection.Protocol == "rdp" && parts[2] == "downloads" &&
		connection.Settings.FileClipboard != nil && *connection.Settings.FileClipboard && (login == nil || a.remote.valid(login, time.Now()))
	a.mu.Unlock()
	if !authorized {
		fail(w, 404, "NOT_FOUND", "文件传输未启用或连接不存在")
		return
	}
	scope := transferScope(u.UID, connection.ID)
	w.Header().Set("Cache-Control", "private, no-store")
	a.downloadAPI(w, r, scope, parts[3:])
}

func (a *App) downloadAPI(w http.ResponseWriter, r *http.Request, scope string, args []string) {
	prefix := "d-" + scope + "-"
	if len(args) == 0 && r.Method == http.MethodGet {
		type item struct {
			transferEntry
			ID   string    `json:"id"`
			Time time.Time `json:"time"`
		}
		list := []item{}
		a.transferMu.Lock()
		dirs, _ := os.ReadDir(a.transferRoot())
		for _, dir := range dirs {
			if !strings.HasPrefix(dir.Name(), prefix) {
				continue
			}
			job := filepath.Join(a.transferRoot(), dir.Name())
			info, err := os.Stat(filepath.Join(job, "ready.json"))
			if err != nil || time.Since(info.ModTime()) > transferTTL {
				continue
			}
			if record, err := readTransferManifest(job, "ready.json"); err == nil && record.Download != nil {
				list = append(list, item{*record.Download, strings.TrimPrefix(dir.Name(), prefix), info.ModTime()})
			}
		}
		a.transferMu.Unlock()
		slices.SortFunc(list, func(a, b item) int { return b.Time.Compare(a.Time) })
		respond(w, 200, list)
		return
	}
	if len(args) != 1 || !validTransferHash(args[0]) {
		fail(w, 404, "NOT_FOUND", "下载任务不存在")
		return
	}
	dir := filepath.Join(a.transferRoot(), prefix+args[0])
	if r.Method == http.MethodDelete {
		a.transferMu.Lock()
		_, err := os.Stat(filepath.Join(dir, "ready.json"))
		if err == nil {
			err = os.RemoveAll(dir)
		}
		a.transferMu.Unlock()
		if err != nil {
			fail(w, 404, "NOT_FOUND", "下载任务不存在")
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		fail(w, 405, "METHOD_NOT_ALLOWED", "不支持该操作")
		return
	}
	a.transferMu.Lock()
	record, err := readTransferManifest(dir, "ready.json")
	if err != nil || record.Download == nil || record.Download.Directory {
		a.transferMu.Unlock()
		fail(w, 404, "NOT_FOUND", "下载任务不存在或已过期")
		return
	}
	file, err := os.Open(filepath.Join(dir, "content"))
	a.transferMu.Unlock()
	if err != nil {
		fail(w, 404, "NOT_FOUND", "下载文件不存在")
		return
	}
	defer file.Close()
	info, err := os.Stat(filepath.Join(dir, "ready.json"))
	if err != nil || time.Since(info.ModTime()) > transferTTL {
		fail(w, 404, "NOT_FOUND", "下载任务已过期")
		return
	}
	if r.URL.Query().Get("members") == "1" {
		respond(w, 200, record.Members)
		return
	}
	name := path.Base(record.Download.Path)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("ETag", `"`+args[0]+`"`)
	http.ServeContent(w, r, name, info.ModTime(), file)
}
