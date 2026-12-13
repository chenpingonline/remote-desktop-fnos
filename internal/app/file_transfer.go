package app

import (
	"encoding/base64"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const fileTransferLimit = 2 << 30
const uploadMIME = "application/octet-stream;size="

type fileUpload struct {
	index     string
	remaining int
}

func (u *fileUpload) begin(parts []string, clipboard map[string]int) bool {
	if len(parts) != 4 || u.index != "" {
		return false
	}
	index, err := strconv.ParseUint(parts[1], 10, 8)
	if err != nil || strconv.FormatUint(index, 10) != parts[1] || index >= 64 {
		return false
	}
	if _, inUse := clipboard[parts[1]]; inUse {
		return false
	}
	length, ok := strings.CutPrefix(parts[2], uploadMIME)
	size, err := strconv.Atoi(length)
	if !ok || err != nil || size < 0 || size > fileTransferLimit ||
		strconv.Itoa(size) != length || !validUploadName(parts[3]) {
		return false
	}
	u.index = parts[1]
	u.remaining = size
	return true
}

func (u *fileUpload) consume(encoded string) bool {
	// Guacamole receives one bounded chunk per acknowledgment.
	if len(encoded) == 0 || len(encoded) > 8192 {
		return false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(data) == 0 || len(data) > u.remaining {
		return false
	}
	u.remaining -= len(data)
	return true
}

func validUploadName(name string) bool {
	if name == "" || len(name) > 240 || !utf8.ValidString(name) || strings.TrimRight(name, ". ") != name {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) || strings.ContainsRune(`<>:"/\|?*`, r) {
			return false
		}
	}
	stem, _, _ := strings.Cut(strings.ToUpper(name), ".")
	switch strings.TrimRight(stem, " ") {
	case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³":
		return false
	}
	return true
}
