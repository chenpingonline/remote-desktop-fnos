package app

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestClipboardCopyRequiresNewMatchingStream(t *testing.T) {
	for _, armFirst := range []bool{true, false} {
		var x copyExchange
		var stream copyStream
		id := strings.Repeat("ab", 16)
		req := x.join(id, armFirst)
		if !armFirst {
			stream.observe(&x, []string{"clipboard", "4", "text/plain"})
		}
		if x.join(id, !armFirst) != req || x.join(strings.Repeat("ef", 16), false) != nil {
			t.Fatal("copy requests must pair by ID")
		}
		stream.observe(&x, []string{"end", "4"})
		stream.observe(&x, []string{"clipboard", "7", "application/x-fnos-rdp-text-status"})
		stream.observe(&x, []string{"end", "7"})
		select {
		case <-req.ready:
			t.Fatal("earlier text or status accepted as the new selection")
		default:
		}
		stream.observe(&x, []string{"clipboard", "4", "text/plain"})
		stream.observe(&x, []string{"blob", "6", "b2xk"})
		for _, chunk := range []string{"本次", "𠮷😀"} {
			stream.observe(&x, []string{"blob", "4", base64.StdEncoding.EncodeToString([]byte(chunk))})
		}
		stream.observe(&x, []string{"end", "4"})
		<-req.ready
		if !req.valid || req.text != "本次𠮷😀" {
			t.Fatal("incorrect remote selection")
		}
		x.discard(req)
	}
}

func TestClipboardCopyExpiredOrFileOffer(t *testing.T) {
	var x copyExchange
	var stream copyStream
	old := x.join(strings.Repeat("aa", 16), true)
	stream.observe(&x, []string{"clipboard", "3", "text/plain"})
	x.discard(old)
	req := x.join(strings.Repeat("bb", 16), true)
	stream.observe(&x, []string{"end", "3"})
	stream.observe(&x, []string{"clipboard", "4", "application/x-fnos-rdp-files"})
	<-req.ready
	if req.valid || old.valid {
		t.Fatal("file token or expired text accepted")
	}
	x.discard(req)
}
