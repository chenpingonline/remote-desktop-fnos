package app

import (
	"strings"
	"testing"
)

func TestClipboardTreeBoundaries(t *testing.T) {
	root := localClipboardFile{Name: "资料", Directory: true}
	for _, name := range []string{"../outside", "/abs", "资料/../a", "资料/COM¹.txt", "资料/dir/a", "资料/a\\b", "资料//x", "资料/a:stream", "资料/" + strings.Repeat("a", 241)} {
		if h, _ := clipboardSnapshotHeader([]localClipboardFile{root, {Name: name}}); h != nil {
			t.Errorf("invalid path accepted: %s", name)
		}
	}
	for _, files := range [][]localClipboardFile{
		{root, {Name: "资料/a"}, {Name: "资料/A"}},
		{root, {Name: "资料/dir"}, {Name: "资料/dir/x"}},
		{root, {Name: "资料/dir", Directory: true, Size: 1}},
		{root, {Name: "资料/a", Size: fileTransferLimit}, {Name: "资料/b", Size: 1}},
	} {
		if h, _ := clipboardSnapshotHeader(files); h != nil {
			t.Errorf("invalid tree accepted: %v", files)
		}
	}
}
