package app

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

const (
	clipboardFileCount      = 64
	clipboardFileBytes      = fileTransferLimit
	clipboardDescriptorSize = 592
)

type clipboardUpload struct {
	id                       string
	offset, size, headerSize int64
}

type localClipboardFile struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	Directory bool   `json:"directory,omitempty"`
}

func (a *App) clipboardRoot(uid string) string {
	return filepath.Join(a.cfg.DataDir, "rdp-file-clipboard", fmt.Sprintf("%x", sha256.Sum256([]byte(uid))))
}

func readClipboardChunk(w http.ResponseWriter, r *http.Request) (int64, []byte) {
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		fail(w, 400, "INVALID_OFFSET", "文件分块位置无效")
		return 0, nil
	}
	chunk, err := io.ReadAll(http.MaxBytesReader(w, r.Body, transferChunkLimit))
	if err != nil || len(chunk) == 0 {
		fail(w, 400, "INVALID_CHUNK", "文件分块无效")
		return 0, nil
	}
	return offset, chunk
}

func (upload *clipboardUpload) writeChunk(w http.ResponseWriter, dir string, offset int64, chunk []byte) bool {
	if offset > upload.offset || offset > upload.size || int64(len(chunk)) > upload.size-offset {
		fail(w, 409, "INVALID_OFFSET", "文件分块位置无效")
		return false
	}
	if offset == upload.offset {
		if err := appendClipboardChunk(filepath.Join(dir, ".upload-"+upload.id), upload.headerSize+offset, chunk); err != nil {
			fail(w, 500, "CLIPBOARD_IO", "无法保存文件分块")
			return false
		}
		upload.offset += int64(len(chunk))
	}
	return true
}

func (a *App) uploadClipboardFiles(w http.ResponseWriter, r *http.Request, u User, id, uploadID string) {
	var header, chunk []byte
	var size, offset int64
	switch {
	case r.Method == http.MethodPost && uploadID == "":
		var request struct {
			Files []localClipboardFile `json:"files"`
		}
		if !decode(w, r, &request) {
			return
		}
		header, size = clipboardSnapshotHeader(request.Files)
		if header == nil {
			fail(w, 400, "CLIPBOARD_FILES", "只支持普通文件，最多 64 个，合计 2 GiB，文件名不能重名或包含 Windows 禁用字符")
			return
		}
	case r.Method == http.MethodPut && validCopyID(uploadID):
		offset, chunk = readClipboardChunk(w, r)
		if chunk == nil {
			return
		}
	default:
		fail(w, 404, "NOT_FOUND", "待粘贴文件不存在")
		return
	}
	origin, _ := browserOrigin(r)
	login := currentRemoteLogin(r)
	a.mu.Lock()
	defer a.mu.Unlock()
	session := a.sessions[id]
	if a.stopping || session == nil || session.Owner != u.UID || session.Origin != origin ||
		session.remoteLogin != login || session.State != "ACTIVE" || session.clipboardPath == "" ||
		(login != nil && !a.remote.valid(login, time.Now())) {
		fail(w, 404, "CLIPBOARD_UNAVAILABLE", "请开启 RDP 文件剪贴板并重新连接")
		return
	}
	dir := session.clipboardPath
	upload := session.clipboardUpload
	if header != nil {
		if upload != nil && upload.id != session.clipboardUploadToken {
			_ = os.Remove(filepath.Join(dir, ".upload-"+upload.id))
		}
		upload = &clipboardUpload{id: randomID()[:32], size: size, headerSize: int64(len(header))}
		if err := os.WriteFile(filepath.Join(dir, ".upload-"+upload.id), header, 0600); err != nil {
			_ = os.Remove(filepath.Join(dir, ".upload-"+upload.id))
			session.clipboardUpload = nil
			fail(w, 500, "CLIPBOARD_IO", "无法暂存待粘贴文件")
			return
		}
		session.clipboardUpload = upload
	} else {
		if upload == nil || upload.id != uploadID {
			fail(w, 404, "NOT_FOUND", "待粘贴文件已过期，请重新粘贴")
			return
		}
		if !upload.writeChunk(w, dir, offset, chunk) {
			return
		}
	}
	result := map[string]any{"id": upload.id, "offset": upload.offset}
	if upload.offset == upload.size {
		if upload.id != session.clipboardUploadToken {
			if err := os.Rename(filepath.Join(dir, ".upload-"+upload.id), filepath.Join(dir, upload.id)); err != nil {
				fail(w, 500, "CLIPBOARD_IO", "无法暂存待粘贴文件")
				return
			}
			if old := session.clipboardUploadToken; old != "" {
				// Guacamole retains its open descriptor while Windows is reading.
				_ = os.Remove(filepath.Join(dir, old))
			}
			session.clipboardUploadToken = upload.id
		}
		result["token"] = id + "/" + upload.id
	}
	w.Header().Set("Cache-Control", "private, no-store")
	respond(w, 200, result)
}

func appendClipboardChunk(name string, offset int64, chunk []byte) error {
	file, err := os.OpenFile(name, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err := file.WriteAt(chunk, offset); err != nil {
		_ = file.Truncate(offset)
		return err
	}
	return nil
}

// The native bridge reads a FILEGROUPDESCRIPTORW followed by the files'
// concatenated contents. The gateway builds the descriptors from validated, parent-first relative paths.
func clipboardSnapshotHeader(files []localClipboardFile) ([]byte, int64) {
	if len(files) < 1 || len(files) > transferEntries {
		return nil, 0
	}
	header := make([]byte, 4+len(files)*clipboardDescriptorSize)
	binary.LittleEndian.PutUint32(header, uint32(len(files)))
	var size int64
	parents := map[string]bool{}
	roots := 0
	for i, file := range files {
		parent, leaf := filepath.Split(file.Name)
		if parent == "" {
			roots++
		}
		if roots > clipboardFileCount || (parent != "" && !parents[strings.TrimSuffix(parent, "/")]) || !validUploadName(leaf) ||
			len(utf16.Encode([]rune(file.Name))) >= 260 || (file.Directory && file.Size != 0) || file.Size < 0 || file.Size > clipboardFileBytes-size {
			return nil, 0
		}
		for _, previous := range files[:i] {
			if strings.EqualFold(previous.Name, file.Name) {
				return nil, 0
			}
		}
		parents[file.Name] = file.Directory
		size += file.Size
		descriptor := header[4+i*clipboardDescriptorSize:]
		const fdAttributesAndFileSize = 0x44
		const fileAttributeNormal = 0x80
		binary.LittleEndian.PutUint32(descriptor, fdAttributesAndFileSize)
		if file.Directory {
			binary.LittleEndian.PutUint32(descriptor[36:], 0x10)
		} else {
			binary.LittleEndian.PutUint32(descriptor[36:], fileAttributeNormal)
		}
		binary.LittleEndian.PutUint32(descriptor[68:], uint32(file.Size))
		for index, code := range utf16.Encode([]rune(strings.ReplaceAll(file.Name, "/", "\\"))) {
			binary.LittleEndian.PutUint16(descriptor[72+index*2:], code)
		}
	}
	return header, size
}
