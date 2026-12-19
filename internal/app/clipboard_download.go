package app

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

// The bridge issues a random ID only after closing a selected snapshot.
// Never serve a paste token or a client-provided path as a download.
func (a *App) downloadClipboardFile(w http.ResponseWriter, r *http.Request, u User, id, token string) {
	missing := func() { fail(w, 404, "CLIPBOARD_EXPIRED", "文件已失效，请在远程电脑上重新复制") }
	w.Header().Set("Cache-Control", "private, no-store")
	if !validCopyID(token) || (r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodPost) {
		missing()
		return
	}
	origin, valid := browserOrigin(r)
	login := currentRemoteLogin(r)
	a.mu.Lock()
	session := a.sessions[id]
	// Browser attachment links normally have no Origin. Require the same
	// authenticated login, a live source session and the per-download ID.
	if a.stopping || session == nil || session.State != "ACTIVE" || session.Owner != u.UID ||
		session.clipboardPath == "" || session.remoteLogin != login || (login != nil && !a.remote.valid(login, time.Now())) ||
		(len(r.Header.Values("Origin")) > 0 && (!valid || session.Origin != origin)) ||
		(r.Header.Get("Sec-Fetch-Site") != "" && r.Header.Get("Sec-Fetch-Site") != "same-origin") {
		a.mu.Unlock()
		missing()
		return
	}
	scope := transferScope(u.UID, session.ConnectionID)
	path := filepath.Join(session.clipboardPath, ".download-"+token)
	a.mu.Unlock()
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		missing()
		return
	}
	defer f.Close()
	files, offset, ok := readSnapshot(f)
	if !ok || rootCount(files) != 1 {
		missing()
		return
	}
	if r.Method == http.MethodPost {
		a.stageDownload(w, scope, f, files, offset)
		return
	}
	if len(files) != 1 || files[0].Directory {
		missing()
		return
	}
	info, err := f.Stat()
	if err != nil {
		missing()
		return
	}
	name, size := files[0].Name, files[0].Size
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), io.NewSectionReader(f, offset, size))
}

// ZIP Store allows a browser to resume the entire attachment or read one
// original file by byte range without extracting any remote path on the NAS.
type downloadMember struct {
	localClipboardFile
	Offset int64  `json:"offset"`
	SHA256 string `json:"sha256,omitempty"`
}

func (a *App) stageDownload(w http.ResponseWriter, scope string, src *os.File, files []localClipboardFile, offset int64) {
	id := randomID()
	dir := filepath.Join(a.transferRoot(), "d-"+scope+"-"+id)
	entry := transferEntry{Path: files[0].Name}
	for _, f := range files {
		entry.Size += f.Size
	}
	if files[0].Directory {
		entry.Folder = true
		entry.Path += ".zip"
		entry.Size += int64(len(files))*2048 + 128
	}
	record := transferManifest{Size: entry.Size, Download: &entry}
	a.transferMu.Lock()
	err := a.reserveTransfer(scope, dir, "pending.json", record)
	a.transferMu.Unlock()
	if err != nil {
		fail(w, 409, "DOWNLOAD_CAPACITY", "下载暂存空间不足，请清除旧任务后重试")
		return
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.RemoveAll(dir)
		}
	}()
	dst, err := os.OpenFile(filepath.Join(dir, "content"), os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if err == nil {
		if files[0].Directory {
			record.Members, err = writeFolderArchive(dst, src, files, offset)
		} else {
			_, err = io.CopyN(dst, io.NewSectionReader(src, offset, entry.Size), entry.Size)
		}
		info, statErr := dst.Stat()
		err = errors.Join(err, statErr, dst.Close())
		if err == nil {
			record.Size = info.Size()
			entry.Size = record.Size
			a.transferMu.Lock()
			err = writeTransferManifest(dir, "ready.json", record)
			if err == nil {
				_ = os.Remove(filepath.Join(dir, "pending.json"))
			}
			a.transferMu.Unlock()
		}
	}
	if err != nil {
		fail(w, 500, "DOWNLOAD_IO", "保存下载任务失败，请重试")
		return
	}
	complete = true
	respond(w, 200, map[string]any{"id": id, "path": entry.Path, "size": entry.Size, "folder": entry.Folder})
}

func writeFolderArchive(dst, src *os.File, files []localClipboardFile, offset int64) ([]downloadMember, error) {
	writer := zip.NewWriter(dst)
	members := make([]downloadMember, len(files))
	for i, f := range files {
		members[i].localClipboardFile = f
		name := f.Name
		if f.Directory {
			name += "/"
		}
		out, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return nil, err
		}
		if f.Directory {
			continue
		}
		h := sha256.New()
		if _, err = io.CopyN(io.MultiWriter(out, h), io.NewSectionReader(src, offset, f.Size), f.Size); err != nil {
			return nil, err
		}
		offset += f.Size
		members[i].SHA256 = hex.EncodeToString(h.Sum(nil))
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	end, err := dst.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	reader, err := zip.NewReader(dst, end)
	if err != nil {
		return nil, err
	}
	for i, file := range reader.File {
		members[i].Offset, err = file.DataOffset()
		if err != nil {
			return nil, err
		}
	}
	return members, nil
}
