package app

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const directoryTransferMIME = "application/x-fnos-directory;size=0"

type capturedFile struct {
	dir       string
	id        string
	file      *os.File
	entry     transferEntry
	remaining int64
	hash      hash.Hash
	touched   time.Time
}

func (a *App) beginCapture(scope, mime, name string) (*capturedFile, error) {
	name = strings.ReplaceAll(name, "\\", "/")
	isDirectory := mime == directoryTransferMIME
	sizeText, ok := strings.CutPrefix(mime, uploadMIME)
	size, err := strconv.ParseInt(sizeText, 10, 64)
	if isDirectory {
		size, ok, err = 0, true, nil
	}
	if !ok || err != nil || size < 0 || size > fileTransferLimit || !validTransferPath(name) {
		return nil, os.ErrInvalid
	}
	id := randomID()
	dir := filepath.Join(a.transferRoot(), "d-"+scope+"-"+id)
	entry := transferEntry{Path: name, Directory: isDirectory, Size: size}
	a.transferMu.Lock()
	defer a.transferMu.Unlock()
	if err := a.reserveTransfer(scope, dir, "pending.json", transferManifest{Size: size, Download: &entry}); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(filepath.Join(dir, "content"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	return &capturedFile{dir: dir, id: id, file: file, entry: entry, remaining: size, hash: sha256.New()}, nil
}

func (capture *capturedFile) consume(part string) error {
	if len(part) > 8192 {
		return os.ErrInvalid
	}
	bytes, err := base64.StdEncoding.Strict().DecodeString(part)
	if err != nil || len(bytes) == 0 || int64(len(bytes)) > capture.remaining {
		return os.ErrInvalid
	}
	n, err := capture.file.Write(bytes)
	if err == nil && n != len(bytes) {
		err = io.ErrShortWrite
	}
	if err == nil {
		_, _ = capture.hash.Write(bytes)
		capture.remaining -= int64(n)
		now := time.Now()
		if now.Sub(capture.touched) > time.Minute {
			_ = os.Chtimes(capture.dir, now, now)
			capture.touched = now
		}
	}
	return err
}

func (a *App) finishCapture(capture *capturedFile, complete bool) bool {
	err := capture.file.Close()
	a.transferMu.Lock()
	defer a.transferMu.Unlock()
	if complete && capture.remaining == 0 && err == nil {
		if !capture.entry.Directory {
			capture.entry.SHA256 = hex.EncodeToString(capture.hash.Sum(nil))
		}
		if err = writeTransferManifest(capture.dir, "ready.json", transferManifest{
			Size: capture.entry.Size, Download: &capture.entry,
		}); err == nil {
			_ = os.Remove(filepath.Join(capture.dir, "pending.json"))
			return true
		}
	}
	_ = os.RemoveAll(capture.dir)
	return false
}
