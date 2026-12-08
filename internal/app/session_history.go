package app

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const historyStatus = `CASE WHEN json_extract(s.data,'$.state') IN ('CREATED','CONNECTING','ACTIVE','CLOSING') THEN 'active'
 WHEN json_extract(s.data,'$.state')='CLOSED' AND json_extract(s.data,'$.endReason')='USER_CLOSED' THEN 'completed'
 ELSE 'interrupted' END`

func (a *App) sessionSummary(w http.ResponseWriter, u User) {
	rows, err := a.db.Query(`WITH history AS (
 SELECT json_extract(s.data,'$.connectionId') AS connectionId, json_extract(s.data,'$.createdAt') AS started,
 `+historyStatus+` AS status,
 MAX(0,ROUND((julianday(COALESCE(json_extract(s.data,'$.endedAt'),'now'))-julianday(json_extract(s.data,'$.createdAt')))*86400)) AS duration
 FROM objects s WHERE s.kind='sessions' AND s.owner=?)
 SELECT connectionId,MAX(started),COUNT(*),SUM(status='active'),SUM(status='completed'),SUM(duration),
 SUM(CASE WHEN status!='active' THEN duration ELSE 0 END),SUM(julianday(started)>=julianday('now','-7 days'))
 FROM history GROUP BY connectionId`, u.UID)
	if err != nil {
		fail(w, 500, "STORE_ERROR", "读取会话统计失败")
		return
	}
	defer rows.Close()
	type summary struct {
		ConnectionID string  `json:"connectionId"`
		Last         string  `json:"last"`
		Total        int     `json:"total"`
		Active       int     `json:"active"`
		Completed    int     `json:"completed"`
		Seconds      float64 `json:"seconds"`
		EndedSeconds float64 `json:"endedSeconds"`
		Week         int     `json:"week"`
	}
	items := []summary{}
	for rows.Next() {
		var s summary
		if err = rows.Scan(&s.ConnectionID, &s.Last, &s.Total, &s.Active, &s.Completed, &s.Seconds, &s.EndedSeconds, &s.Week); err != nil {
			break
		}
		items = append(items, s)
	}
	if err != nil || rows.Err() != nil {
		fail(w, 500, "STORE_ERROR", "读取会话统计失败")
		return
	}
	respond(w, 200, map[string]any{"items": items})
}

func (a *App) sessionPage(w http.ResponseWriter, r *http.Request, u User) {
	limit, offset := page(r)
	q := r.URL.Query()
	from := " FROM objects s"
	where := " WHERE s.kind='sessions' AND s.owner=?"
	args := []any{u.UID}
	if status := q.Get("status"); status != "" && status != "all" {
		where += " AND (" + historyStatus + ")=?"
		args = append(args, status)
	}
	if days := q.Get("days"); days == "7" || days == "30" {
		where += " AND julianday(json_extract(s.data,'$.createdAt')) >= julianday(?, ?)"
		args = append(args, time.Now().UTC().Format(time.RFC3339Nano), "-"+days+" days")
	}
	if keyword := strings.TrimSpace(q.Get("q")); keyword != "" {
		from += " LEFT JOIN objects c ON c.kind='connections' AND c.owner=s.owner AND c.id=json_extract(s.data,'$.connectionId')"
		where += ` AND instr(lower(coalesce(json_extract(c.data,'$.name'),'已删除的连接') || ' ' ||
		 coalesce(json_extract(c.data,'$.host'),'') || ' ' || coalesce(json_extract(c.data,'$.protocol'),'') ||
		 ' ' || ? || ' ' || s.id),lower(?))>0`
		args = append(args, u.Name, keyword)
	}
	var total int
	if err := a.db.QueryRow("SELECT count(*)"+from+where, args...).Scan(&total); err != nil {
		fail(w, 500, "STORE_ERROR", "读取会话记录失败")
		return
	}
	if cursor := q.Get("before"); cursor != "" {
		before, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || before < 1 {
			fail(w, 400, "INVALID_CURSOR", "会话记录游标无效")
			return
		}
		where += " AND s.rowid < ?"
		args = append(args, before)
	}
	rows, err := a.db.Query("SELECT s.rowid,s.data"+from+where+" ORDER BY s.rowid DESC LIMIT ? OFFSET ?", append(args, limit, offset)...)
	if err != nil {
		fail(w, 500, "STORE_ERROR", "读取会话记录失败")
		return
	}
	defer rows.Close()
	items := []json.RawMessage{}
	var last int64
	for rows.Next() {
		var data []byte
		if err = rows.Scan(&last, &data); err != nil {
			break
		}
		items = append(items, data)
	}
	if err != nil || rows.Err() != nil {
		fail(w, 500, "STORE_ERROR", "读取会话记录失败")
		return
	}
	respond(w, 200, map[string]any{"items": items, "total": total, "before": strconv.FormatInt(last, 10)})
}
