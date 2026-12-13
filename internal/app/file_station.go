package app

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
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
	var request struct {
		Files []localClipboardFile `json:"files"`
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
		if !decode(w, r, &request) {
			return
		}
		header, size = clipboardSnapshotHeader(request.Files)
		if header == nil || len(request.Files) != 1 {
			fail(w, 400, "INVALID_FILE", "请选择单个不超过 2 GiB、文件名符合 Windows 规则的普通文件")
			return
		}
	case r.Method == http.MethodPut && validCopyID(id):
		offset, chunk = readClipboardChunk(w, r)
		if chunk == nil {
			return
		}
	default:
		fail(w, 404, "NOT_FOUND", "中转文件不存在")
		return
	}

	// Read once at reservation time, never for individual chunks.
	var settings stationSettings
	if id == "" {
		var err error
		settings, err = a.loadStationSettings(u.UID)
		if err != nil {
			fail(w, 500, "STORE_ERROR", "读取中转站设置失败")
			return
		}
		if size > settings.FileMiB*stationMiB {
			fail(w, 400, "STATION_FILE_SIZE", fmt.Sprintf("单个文件不能超过 %d MiB", settings.FileMiB))
			return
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
		if station != nil {
			for _, item := range station.items {
				if item.Token != "" && item.Expires.After(now) {
					items = append(items, item)
				}
			}
		}
		sort.Slice(items, func(i, j int) bool { return items[i].Expires.After(items[j].Expires) })
		respond(w, 200, map[string]any{"items": items, "settings": settings})
		return
	}
	if station == nil || (id != "" && station.items[id] == nil) {
		fail(w, 404, "NOT_FOUND", "中转文件已移除或过期")
		return
	}
	if r.Method == http.MethodDelete {
		if err := station.remove(dir, id); err != nil {
			fail(w, 500, "STATION_IO", "无法移除中转文件")
			return
		}
		respond(w, 200, map[string]bool{"ok": true})
		return
	}
	if header != nil {
		total := size
		for _, item := range station.items {
			total += item.Size
		}
		if total > settings.TotalMiB*stationMiB || len(station.items) >= settings.MaxFiles {
			fail(w, 409, "STATION_FULL", fmt.Sprintf("中转站最多存放 %d 个文件，合计 %d MiB，请先移除部分文件", settings.MaxFiles, settings.TotalMiB))
			return
		}
		id = randomID()[:32]
		temp := filepath.Join(dir, ".upload-"+id)
		if os.MkdirAll(dir, 0700) != nil || os.WriteFile(temp, header, 0600) != nil {
			_ = os.Remove(temp)
			fail(w, 500, "STATION_IO", "无法暂存中转文件")
			return
		}
		station.items[id] = &stationItem{
			retention:       time.Duration(settings.KeepHours) * time.Hour,
			clipboardUpload: clipboardUpload{id: id, size: size, headerSize: int64(len(header))},
			ID:              id, Name: request.Files[0].Name, Size: size, Expires: now.Add(unfinishedLifetime),
		}
	}
	item := station.items[id]
	if chunk != nil && !item.writeChunk(w, dir, offset, chunk) {
		return
	}
	if item.Token == "" {
		item.Expires = now.Add(unfinishedLifetime)
		if item.offset == item.size {
			if err := os.Rename(filepath.Join(dir, ".upload-"+id), filepath.Join(dir, id)); err != nil {
				_ = station.remove(dir, id)
				fail(w, 500, "STATION_IO", "无法保存中转文件")
				return
			}
			item.Token = station.id + "/" + id
			item.Expires = now.Add(item.retention)
		}
	}
	respond(w, 200, map[string]any{"id": id, "offset": item.offset, "token": item.Token})
}
