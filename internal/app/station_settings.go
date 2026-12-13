package app

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
)

const stationMiB = 1 << 20

type stationSettings struct {
	FileMiB   int64 `json:"fileMiB"`
	TotalMiB  int64 `json:"totalMiB"`
	MaxFiles  int   `json:"maxFiles"`
	KeepHours int   `json:"keepHours"`
}

func defaultStationSettings() stationSettings {
	return stationSettings{FileMiB: fileTransferLimit / stationMiB, TotalMiB: stationLimit / stationMiB, MaxFiles: clipboardFileCount, KeepHours: 24}
}

func (s stationSettings) valid() bool {
	return s.FileMiB >= 1 && s.FileMiB <= fileTransferLimit/stationMiB &&
		s.TotalMiB >= s.FileMiB && s.TotalMiB <= stationLimit/stationMiB &&
		s.MaxFiles >= 1 && s.MaxFiles <= clipboardFileCount &&
		s.KeepHours >= 1 && s.KeepHours <= 30*24
}

// Preferences survive restarts independently of the temporary station files.
func (a *App) loadStationSettings(uid string) (stationSettings, error) {
	var raw []byte
	err := a.db.QueryRow("SELECT value FROM app_settings WHERE key=?", "file-station:"+uid).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultStationSettings(), nil
	}
	var s stationSettings
	if err != nil || json.Unmarshal(raw, &s) != nil || !s.valid() {
		return s, errors.New("invalid station settings")
	}
	return s, nil
}

func (a *App) saveStationSettings(w http.ResponseWriter, r *http.Request, u User) {
	var s stationSettings
	if !decode(w, r, &s) {
		return
	}
	if !s.valid() {
		fail(w, 400, "INVALID_SETTINGS", "请检查文件大小、总容量、文件数量和保留时间")
		return
	}
	raw, _ := json.Marshal(s)
	if _, err := a.db.Exec("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", "file-station:"+u.UID, raw); err != nil {
		fail(w, 500, "STORE_ERROR", "保存中转站设置失败")
		return
	}
	respond(w, 200, s)
}
