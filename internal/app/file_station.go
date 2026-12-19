package app

import (
	"crypto/sha256"
	"fmt"
	"hash"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
)

// A station is a sibling of this owner's RDP sessions. Guacamole can open
// a completed snapshot directly, even after the uploading session closes.
type fileStation struct {
	id    string
	items map[string]*stationItem
}
type stationItem struct {
	retention time.Duration
	source    string
	hasher    hash.Hash
	Expected  string               `json:"expected,omitempty"`
	Received  int64                `json:"received,omitempty"`
	Files     []localClipboardFile `json:"files"`
	Digest    string               `json:"digest,omitempty"`
	clipboardUpload
	Name    string    `json:"name"`
	Size    int64     `json:"size"`
	ID      string    `json:"id"`
	Token   string    `json:"token"`
	Expires time.Time `json:"expires"`
}

const stationLimit = 2 * fileTransferLimit
const unfinishedLifetime = 30 * time.Minute

func (s *fileStation) remove(dir, id string) error {
	file := id
	if s.items[id].Token == "" {
		file = ".upload-" + id
	}
	if err := os.Remove(filepath.Join(dir, file)); err != nil && !os.IsNotExist(err) {
		return err
	}
	delete(s.items, id)
	return nil
}

func (s *fileStation) expire(dir string, now time.Time) {
	for id, item := range s.items {
		if !item.Expires.After(now) {
			_ = s.remove(dir, id)
		}
	}
}

func (a *App) sweepStations(now time.Time) {
	a.stationMu.Lock()
	defer a.stationMu.Unlock()
	for uid, s := range a.stations {
		dir := filepath.Join(a.clipboardRoot(uid), s.id)
		s.expire(dir, now)
		if len(s.items) == 0 {
			_ = os.Remove(dir)
			delete(a.stations, uid)
		}
	}
}

func (a *App) stationAPI(w http.ResponseWriter, r *http.Request, u User, id string) {
	w.Header().Set("Cache-Control", "private, no-store")
	var sourcePath string
	var request struct {
		Digest string               `json:"digest"`
		Source string               `json:"source"`
		Files  []localClipboardFile `json:"files"`
	}
	var header, chunk []byte
	var offset, size int64
	switch {
	case r.Method == http.MethodPut && id == "settings":
		a.saveStationSettings(w, r, u)
		return
	case r.Method == http.MethodGet && id == "":
	case r.Method == http.MethodDelete && validCopyID(id):
	case r.Method == http.MethodPost && id == "":
		if !decodeLimited(w, r, &request, 1<<20) {
			return
		}
		if request.Digest != "" && (!validTransferHash(request.Digest) || request.Source != "") {
			fail(w, 400, "INVALID_DIGEST", "文件校验信息无效")
			return
		}
		if request.Source != "" {
			sourcePath, request.Files = a.stationSource(r, u, request.Source)
			if sourcePath == "" {
				fail(w, 404, "CLIPBOARD_EXPIRED", "源文件已失效，请重新复制")
				return
			}
		}
		header, size = clipboardSnapshotHeader(request.Files)
		if header == nil {
			fail(w, 400, "INVALID_FILE", "每批最多 64 个顶层项目、共 512 项和 2 GiB，路径须符合 Windows 规则且不能重名")
			return
		}
	case r.Method == http.MethodPut && validCopyID(id):
		offset, chunk = readClipboardChunk(w, r)
		if chunk == nil {
			return
		}
	default:
		fail(w, 404, "NOT_FOUND", "文件不存在")
		return
	}

	// Read once at reservation time, never for individual chunks.
	var settings stationSettings
	if id == "" {
		var err error
		settings, err = a.loadStationSettings(u.UID)
		if err != nil {
			fail(w, 500, "STORE_ERROR", "读取上传设置失败")
			return
		}
		for _, file := range request.Files {
			if file.Size > settings.FileMiB*stationMiB {
				fail(w, 400, "STATION_FILE_SIZE", fmt.Sprintf("单个文件不能超过 %d MiB", settings.FileMiB))
				return
			}
		}
	}
	a.stationMu.Lock()
	defer a.stationMu.Unlock()
	now := time.Now()
	station := a.stations[u.UID]
	if station == nil && header != nil {
		if a.stations == nil {
			a.stations = make(map[string]*fileStation)
		}
		station = &fileStation{id: randomID(), items: make(map[string]*stationItem)}
		a.stations[u.UID] = station
	}
	var dir string
	if station != nil {
		dir = filepath.Join(a.clipboardRoot(u.UID), station.id)
		station.expire(dir, now)
	}
	if r.Method == http.MethodGet {
		items := []*stationItem{}
		pending := []*stationItem{}
		if station != nil {
			for _, item := range station.items {
				if item.Token != "" && item.Expires.After(now) {
					items = append(items, item)
				} else if item.Expected != "" {
					pending = append(pending, item)
				}
			}
		}
		sort.Slice(items, func(i, j int) bool { return items[i].Expires.After(items[j].Expires) })
		respond(w, 200, map[string]any{"items": items, "pending": pending, "settings": settings})
		return
	}
	if station == nil || (id != "" && station.items[id] == nil) {
		fail(w, 404, "NOT_FOUND", "文件已移除或过期")
		return
	}
	if r.Method == http.MethodDelete {
		if err := station.remove(dir, id); err != nil {
			fail(w, 500, "STATION_IO", "无法移除文件")
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if header != nil {
		roots := rootCount(request.Files)
		total, count := size, roots
		for _, item := range station.items {
			if request.Source != "" && request.Source == item.source && item.Expires.After(now) {
				respond(w, 200, item)
				return
			}
			if request.Digest != "" && (item.Expected == request.Digest || item.Digest == request.Digest) && slices.Equal(item.Files, request.Files) {
				respond(w, 200, map[string]any{"id": item.ID, "offset": item.offset, "token": item.Token})
				return
			}
			count += rootCount(item.Files)
			total += item.Size
		}
		if total > settings.TotalMiB*stationMiB || count > settings.MaxFiles {
			fail(w, 409, "STATION_FULL", fmt.Sprintf("上传列表最多存放 %d 个顶层项目，合计 %d MiB，请先移除部分文件", settings.MaxFiles, settings.TotalMiB))
			return
		}
		id = randomID()[:32]
		temp := filepath.Join(dir, ".upload-"+id)
		err := os.MkdirAll(dir, 0700)
		if err == nil {
			if sourcePath != "" {
				err = os.Link(sourcePath, temp)
			} else {
				err = os.WriteFile(temp, header, 0600)
			}
		}
		if err != nil {
			_ = os.Remove(temp)
			fail(w, 500, "STATION_IO", "无法暂存文件")
			return
		}
		name := request.Files[0].Name
		if roots > 1 {
			name = fmt.Sprintf("%s 等 %d 个文件", name, roots)
		}
		station.items[id] = &stationItem{
			Expected: request.Digest, Files: request.Files, source: request.Source,
			retention:       time.Duration(settings.KeepHours) * time.Hour,
			clipboardUpload: clipboardUpload{id: id, size: size, headerSize: int64(len(header))},
			ID:              id, Name: name, Size: size, Expires: now.Add(unfinishedLifetime),
		}
		if sourcePath != "" {
			station.items[id].offset = size
		} else {
			station.items[id].hasher = sha256.New()
		}
	}
	item := station.items[id]
	if chunk != nil {
		before := item.offset
		if !item.writeChunk(w, dir, offset, chunk) {
			return
		}
		if item.offset > before {
			item.hasher.Write(chunk)
			item.Received = item.offset
		}
	}
	if item.Token == "" {
		item.Expires = now.Add(unfinishedLifetime)
		if item.Expected != "" {
			item.Expires = now.Add(transferTTL)
		}
		if item.offset == item.size {
			if item.Expected != "" && fmt.Sprintf("%x", item.hasher.Sum(nil)) != item.Expected {
				_ = station.remove(dir, id)
				fail(w, 409, "CONTENT_CHANGED", "文件内容已改变，请重新上传")
				return
			}
			if err := os.Rename(filepath.Join(dir, ".upload-"+id), filepath.Join(dir, id)); err != nil {
				_ = station.remove(dir, id)
				fail(w, 500, "STATION_IO", "无法保存文件")
				return
			}
			if item.hasher != nil {
				item.Digest = fmt.Sprintf("%x", item.hasher.Sum(nil))
				item.hasher = nil
			}
			item.Token = station.id + "/" + id
			item.Expires = now.Add(item.retention)
		}
	}
	respond(w, 200, map[string]any{"id": id, "offset": item.offset, "token": item.Token})
}

func rootCount(files []localClipboardFile) int {
	count := 0
	for _, f := range files {
		if !strings.Contains(f.Name, "/") {
			count++
		}
	}
	return count
}
