package app

import (
	"net/url"
	"strconv"
	"testing"
	"time"
)

func TestSessionHistoryPagination(t *testing.T) {
	a := testApp(t)
	now := time.Now().UTC()
	if err := a.save("connections", "c", "alice", 1, Connection{ID: "c", Name: "测试电脑", Host: "nas.example", Protocol: "rdp"}, true); err != nil {
		t.Fatal(err)
	}
	add := func(id, owner, conn, state string, age time.Duration) {
		t.Helper()
		start := now.Add(-age)
		end := start.Add(time.Minute)
		s := Session{ID: id, ConnectionID: conn, State: state, CreatedAt: start, EndedAt: &end, Reason: "USER_CLOSED"}
		if err := a.save("sessions", id, owner, 1, s, true); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 23; i++ {
		add(strconv.Itoa(i), "alice", "c", "CLOSED", time.Hour)
	}
	add("deleted", "alice", "gone", "FAILED", 8*24*time.Hour)
	add("foreign", "bob", "c", "CLOSED", time.Minute)
	get := func(path string) map[string]any { return object(t, call(a, "alice", "GET", path, nil)) }
	first := get("/sessions?limit=20")
	if first["total"] != float64(24) || len(first["items"].([]any)) != 20 {
		t.Fatal(first)
	}
	add("new", "alice", "c", "CLOSED", time.Second)
	next := get("/sessions?limit=20&before=" + first["before"].(string))
	if len(next["items"].([]any)) != 4 {
		t.Fatal(next)
	}
	match := get("/sessions?limit=20&offset=20&status=completed&days=7&q=" + url.QueryEscape("测试电脑"))
	if match["total"] != float64(24) || len(match["items"].([]any)) != 4 {
		t.Fatal(match)
	}
	deleted := get("/sessions?status=interrupted&q=" + url.QueryEscape("已删除的连接"))
	if deleted["total"] != float64(1) {
		t.Fatal(deleted)
	}
	if get("/sessions?q=NAS.EXAMPLE&status=interrupted")["total"] != float64(0) {
		t.Fatal("mismatched status")
	}
	if get("/sessions?days=7&status=interrupted")["total"] != float64(0) {
		t.Fatal("out-of-range record")
	}
	summary := get("/session-summary")["items"].([]any)
	if len(summary) != 2 {
		t.Fatal(summary)
	}
	for _, row := range summary {
		item := row.(map[string]any)
		if item["connectionId"] == "c" && (item["total"] != float64(24) || item["completed"] != float64(24) || item["seconds"] != float64(24*60)) {
			t.Fatal(item)
		}
	}
}
