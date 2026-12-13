package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	transferChunkLimit  = 1 << 20
	transferTreeLimit   = fileTransferLimit
	transferScopeLimit  = 2 * fileTransferLimit
	transferGlobalLimit = 2 * transferScopeLimit
	transferTTL         = 24 * time.Hour
	transferEntries     = 512
)

var errTransferCapacity = errors.New("暂存空间已满，请清除已保存的文件或未完成的上传")

type transferEntry struct {
	Path      string `json:"path"`
	Directory bool   `json:"directory,omitempty"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256,omitempty"`
}

type transferJob struct {
	Name    string          `json:"name"`
	Entries []transferEntry `json:"entries"`
}

type transferManifest struct {
	Size      int64          `json:"size"`
	Upload    *transferJob   `json:"upload,omitempty"`
	Download  *transferEntry `json:"download,omitempty"`
	Published string         `json:"published,omitempty"`
}

func validTransferHash(value string) bool {
	b, err := hex.DecodeString(value)
	return err == nil && len(b) == sha256.Size && hex.EncodeToString(b) == value
}

func transferScope(owner, connection string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(owner+"\x00"+connection)))
}

func validTransferPath(name string) bool {
	if len(name) > 512 || name == "" || path.Clean(name) != name {
		return false
	}
	for _, component := range strings.Split(name, "/") {
		if !validUploadName(component) {
			return false
		}
	}
	return true
}

func validateTransferJob(job *transferJob) (int64, bool) {
	if !validUploadName(job.Name) || strings.EqualFold(job.Name, "Download") ||
		len(job.Entries) == 0 || len(job.Entries) > transferEntries {
		return 0, false
	}
	slices.SortFunc(job.Entries, func(a, b transferEntry) int { return strings.Compare(a.Path, b.Path) })
	var size int64
	seen := map[string]transferEntry{}
	spelling := map[string]string{}
	for _, entry := range job.Entries {
		if !validTransferPath(entry.Path) || (entry.Path != job.Name && !strings.HasPrefix(entry.Path, job.Name+"/")) {
			return 0, false
		}
		if _, ok := seen[entry.Path]; ok {
			return 0, false
		}
		if entry.Directory {
			if entry.Size != 0 || entry.SHA256 != "" {
				return 0, false
			}
		} else if entry.Size < 0 || entry.Size > fileTransferLimit || !validTransferHash(entry.SHA256) {
			return 0, false
		}
		for current := entry.Path; current != "."; current = path.Dir(current) {
			folded := strings.ToUpper(current)
			if original, exists := spelling[folded]; exists && original != current {
				return 0, false
			}
			spelling[folded] = current
			if len(spelling) > transferEntries {
				return 0, false
			}
			if parent, exists := seen[current]; exists && !parent.Directory {
				return 0, false
			}
		}
		seen[entry.Path] = entry
		size += entry.Size
		if size > transferTreeLimit {
			return 0, false
		}
	}
	return size, true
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
	authorized := !a.stopping && err == nil && connection.Protocol == "rdp" && connection.Settings.FileTransfer &&
		(login == nil || a.remote.valid(login, time.Now()))
	a.mu.Unlock()
	if !authorized {
		fail(w, 404, "NOT_FOUND", "文件传输未启用或连接不存在")
		return
	}
	scope := transferScope(u.UID, connection.ID)
	w.Header().Set("Cache-Control", "private, no-store")
	switch parts[2] {
	case "uploads":
		a.uploadAPI(w, r, u, connection.ID, scope, parts[3:])
	case "downloads":
		a.downloadAPI(w, r, scope, parts[3:])
	default:
		fail(w, 404, "NOT_FOUND", "传输任务不存在")
	}
}

func (a *App) uploadAPI(w http.ResponseWriter, r *http.Request, u User, connection, scope string, args []string) {
	if len(args) == 0 && r.Method == http.MethodPost {
		var job transferJob
		if !decode(w, r, &job) {
			return
		}
		size, valid := validateTransferJob(&job)
		if !valid {
			fail(w, 400, "INVALID_TRANSFER", "文件夹结构无效、重名或超过传输限制")
			return
		}
		data, _ := json.Marshal(job)
		id := fmt.Sprintf("%x", sha256.Sum256(data))
		dir := filepath.Join(a.transferRoot(), "u-"+scope+"-"+id)
		a.transferMu.Lock()
		defer a.transferMu.Unlock()
		current, err := readTransferManifest(dir, "ready.json")
		if err == nil && current.Published != "" {
			requestedSession := r.URL.Query().Get("session")
			source := filepath.Join(dir, "content", job.Name)
			_, sourceErr := os.Stat(source)
			if sourceErr == nil {
				// A receipt was staged but the atomic move never happened.
				current.Published = ""
				err = writeTransferManifest(dir, "ready.json", current)
			} else if requestedSession != current.Published && a.transferSession(r, u.UID, connection, requestedSession) != nil {
				if err = os.RemoveAll(dir); err == nil {
					current = transferManifest{}
					err = os.ErrNotExist
				}
			}
		}
		if errors.Is(err, os.ErrNotExist) {
			err = a.reserveTransfer(scope, dir, "ready.json", transferManifest{Size: size, Upload: &job})
		}
		if errors.Is(err, errTransferCapacity) {
			fail(w, 409, "TRANSFER_STORAGE", errTransferCapacity.Error())
			return
		}
		if err != nil {
			fail(w, 500, "TRANSFER_IO", "无法建立上传暂存")
			return
		}
		offsets := make([]int64, len(job.Entries))
		for i, entry := range job.Entries {
			if info, err := os.Stat(filepath.Join(dir, "content", filepath.FromSlash(entry.Path))); err == nil && info.Mode().IsRegular() {
				offsets[i] = info.Size()
			}
		}
		_ = os.Chtimes(dir, time.Now(), time.Now())
		respond(w, 200, map[string]any{"id": id, "offsets": offsets, "published": current.Published})
		return
	}
	if len(args) == 0 || !validTransferHash(args[0]) {
		fail(w, 404, "NOT_FOUND", "上传任务不存在")
		return
	}
	dir := filepath.Join(a.transferRoot(), "u-"+scope+"-"+args[0])
	if len(args) == 1 && r.Method == http.MethodDelete {
		a.transferMu.Lock()
		record, err := readTransferManifest(dir, "ready.json")
		if err == nil && record.Upload != nil && record.Published == "" {
			err = os.RemoveAll(dir)
		}
		a.transferMu.Unlock()
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			fail(w, 500, "TRANSFER_IO", "无法清理上传暂存")
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if len(args) != 2 {
		fail(w, 404, "NOT_FOUND", "上传任务不存在")
		return
	}
	if r.Method == http.MethodPost && args[1] == "publish" {
		a.publishTransfer(w, r, u, connection, dir)
		return
	}
	if r.Method != http.MethodPut {
		fail(w, 405, "METHOD_NOT_ALLOWED", "不支持该操作")
		return
	}
	index, indexErr := strconv.Atoi(args[1])
	offset, offsetErr := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if indexErr != nil || offsetErr != nil || index < 0 || offset < 0 {
		fail(w, 400, "INVALID_OFFSET", "上传位置无效")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, transferChunkLimit))
	if err != nil || len(data) == 0 {
		fail(w, 400, "INVALID_CHUNK", "上传分块无效")
		return
	}
	a.transferMu.Lock()
	defer a.transferMu.Unlock()
	record, err := readTransferManifest(dir, "ready.json")
	if err != nil || record.Upload == nil || index >= len(record.Upload.Entries) {
		fail(w, 404, "NOT_FOUND", "上传任务不存在或已过期")
		return
	}
	entry := record.Upload.Entries[index]
	if entry.Directory || offset > entry.Size || int64(len(data)) > entry.Size-offset || record.Published != "" {
		fail(w, 409, "INVALID_OFFSET", "该分块超出文件范围或文件已经发布")
		return
	}
	destination := filepath.Join(dir, "content", filepath.FromSlash(entry.Path))
	if err = os.MkdirAll(filepath.Dir(destination), 0700); err == nil {
		err = appendTransferChunk(w, destination, offset, data)
	}
	if err != nil {
		fail(w, 500, "TRANSFER_IO", "无法保存上传分块")
		return
	}
	_ = os.Chtimes(dir, time.Now(), time.Now())
}

func appendTransferChunk(w http.ResponseWriter, name string, offset int64, data []byte) error {
	file, err := os.OpenFile(name, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if offset != info.Size() {
		// The previous response may have been lost. The browser can resume
		// at the server's acknowledged offset after confirming the manifest.
		respond(w, 200, map[string]int64{"offset": info.Size()})
		return nil
	}
	if _, err = file.WriteAt(data, offset); err != nil {
		_ = file.Truncate(offset)
		return err
	}
	respond(w, 200, map[string]int64{"offset": offset + int64(len(data))})
	return nil
}

func (a *App) transferSession(r *http.Request, owner, connection, id string) *Session {
	origin, originOK := browserOrigin(r)
	a.mu.Lock()
	defer a.mu.Unlock()
	session := a.sessions[id]
	if session != nil && session.Owner == owner && session.ConnectionID == connection && session.State == "ACTIVE" &&
		session.remoteLogin == currentRemoteLogin(r) && originOK && session.Origin == origin && session.transferPath != "" {
		return session
	}
	return nil
}

func (a *App) publishTransfer(w http.ResponseWriter, r *http.Request, u User, connection, dir string) {
	var in struct {
		Session string `json:"session"`
	}
	if !decode(w, r, &in) {
		return
	}
	session := a.transferSession(r, u.UID, connection, in.Session)
	if session == nil {
		fail(w, 409, "TRANSFER_RECONNECT", "请重新连接桌面后继续传输")
		return
	}
	drive := session.transferPath
	a.transferMu.Lock()
	defer a.transferMu.Unlock()
	record, err := readTransferManifest(dir, "ready.json")
	if err != nil || record.Upload == nil {
		fail(w, 404, "NOT_FOUND", "上传任务不存在或已过期")
		return
	}
	if record.Published == in.Session {
		_, sourceErr := os.Stat(filepath.Join(dir, "content", record.Upload.Name))
		if errors.Is(sourceErr, os.ErrNotExist) {
			respond(w, 200, map[string]bool{"published": true})
			return
		}
		record.Published = ""
	}
	if record.Published != "" {
		fail(w, 409, "TRANSFER_FINISHED", "该任务已完成，请重新添加文件")
		return
	}
	content := filepath.Join(dir, "content")
	if err := verifyTransferContent(content, record.Upload); err != nil {
		fail(w, 409, "TRANSFER_INCOMPLETE", err.Error())
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if session.State != "ACTIVE" || session.transferPath != drive {
		fail(w, 409, "TRANSFER_RECONNECT", "请重新连接桌面后继续传输")
		return
	}
	if session.transferPublishedBytes+record.Size > transferScopeLimit ||
		session.transferPublishedEntries+len(record.Upload.Entries) > 1024 {
		fail(w, 409, "TRANSFER_CAPACITY", "当前会话传输盘已满，请保存文件后重连")
		return
	}
	record.Published = in.Session
	if err := writeTransferManifest(dir, "ready.json", record); err != nil {
		fail(w, 500, "TRANSFER_IO", "无法保存传输状态")
		return
	}
	source := filepath.Join(content, record.Upload.Name)
	target := filepath.Join(drive, record.Upload.Name)
	if err := publishWithoutReplace(source, target); err != nil {
		record.Published = ""
		_ = writeTransferManifest(dir, "ready.json", record)
		fail(w, 409, "TRANSFER_DESTINATION", "无法放入传输盘，请检查连接和同名文件")
		return
	}
	// The complete tree now belongs to the virtual drive. Retain only a small
	// receipt so retrying a lost response does not replace the destination.
	session.transferPublishedBytes += record.Size
	session.transferPublishedEntries += len(record.Upload.Entries)
	record.Size = 0
	_ = writeTransferManifest(dir, "ready.json", record)
	_ = os.Chtimes(dir, time.Now(), time.Now())
	respond(w, 200, map[string]bool{"published": true})
}

func verifyTransferContent(content string, job *transferJob) error {
	for _, entry := range job.Entries {
		name := filepath.Join(content, filepath.FromSlash(entry.Path))
		dir := filepath.Dir(name)
		if entry.Directory {
			dir = name
		}
		if err := os.MkdirAll(dir, 0700); err != nil {
			return errors.New("无法创建文件夹")
		}
		if entry.Directory {
			continue
		}
		if entry.Size == 0 {
			file, err := os.OpenFile(name, os.O_CREATE|os.O_RDONLY, 0600)
			if err != nil {
				return errors.New("无法创建空文件")
			}
			file.Close()
		}
		file, err := os.Open(name)
		if err != nil {
			return errors.New("还有文件未传完")
		}
		if info, err := file.Stat(); err != nil || info.Size() < entry.Size {
			file.Close()
			return errors.New("还有文件未传完")
		}
		hash := sha256.New()
		size, err := io.Copy(hash, io.LimitReader(file, entry.Size+1))
		file.Close()
		if err != nil || size != entry.Size || hex.EncodeToString(hash.Sum(nil)) != entry.SHA256 {
			// Restart only this file if the saved content fails integrity verification.
			_ = os.Remove(name)
			return errors.New("文件校验失败，请重新选择文件后续传")
		}
	}
	return nil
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
	name := path.Base(record.Download.Path)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("ETag", `"`+args[0]+`"`)
	http.ServeContent(w, r, name, info.ModTime(), file)
}
