package app

import (
	"encoding/binary"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"

	"golang.org/x/sys/unix"
)

// A cross-desktop paste already has a completed native snapshot. Only link
// snapshots owned by the current login, never paths or metadata from the UI.
func (a *App) stationSource(r *http.Request, u User, token string) (string, []localClipboardFile) {
	sessionID, id, ok := strings.Cut(token, "/")
	if !ok || !validCopyID(id) {
		return "", nil
	}
	origin, _ := browserOrigin(r)
	login := currentRemoteLogin(r)
	a.mu.Lock()
	s := a.sessions[sessionID]
	if a.stopping || s == nil || s.State != "ACTIVE" || s.Owner != u.UID || s.Origin != origin ||
		s.clipboardPath == "" || s.remoteLogin != login || (login != nil && !a.remote.valid(login, time.Now())) {
		a.mu.Unlock()
		return "", nil
	}
	path := filepath.Join(s.clipboardPath, id)
	a.mu.Unlock()

	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return "", nil
	}
	defer f.Close()
	files, _, ok := readSnapshot(f)
	if !ok {
		return "", nil
	}
	return path, files
}

func readSnapshot(f *os.File) ([]localClipboardFile, int64, bool) {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, 0, false
	}
	var count uint32
	if binary.Read(f, binary.LittleEndian, &count) != nil || count == 0 || count > transferEntries {
		return nil, 0, false
	}
	files := make([]localClipboardFile, count)
	var d [clipboardDescriptorSize]byte
	for i := range files {
		if _, err := io.ReadFull(f, d[:]); err != nil ||
			binary.LittleEndian.Uint32(d[36:])&0x400 != 0 || binary.LittleEndian.Uint32(d[64:]) != 0 {
			return nil, 0, false
		}
		directory := binary.LittleEndian.Uint32(d[36:])&0x10 != 0
		if !directory && binary.LittleEndian.Uint32(d[:])&0x40 == 0 {
			return nil, 0, false
		}
		var name []uint16
		for j := 72; j < len(d); j += 2 {
			ch := binary.LittleEndian.Uint16(d[j:])
			if ch == 0 {
				break
			}
			name = append(name, ch)
		}
		files[i] = localClipboardFile{Directory: directory, Name: strings.ReplaceAll(string(utf16.Decode(name)), "\\", "/"), Size: int64(binary.LittleEndian.Uint32(d[68:]))}
	}
	header, size := clipboardSnapshotHeader(files)
	if header == nil || info.Size() != int64(len(header))+size {
		return nil, 0, false
	}
	return files, int64(len(header)), true
}
