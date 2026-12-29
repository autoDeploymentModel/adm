package logging

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func closeLogger(t *testing.T, l *Logger) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
}

func readLogLines(t *testing.T, path string) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read log: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	out := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("invalid log line %q: %v", line, err)
		}
		out = append(out, entry)
	}
	return out
}

func TestLoggerRotatesWhileRunning(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "adm-desktop.jsonl")
	l, err := newLogger(path, 1024)
	if err != nil {
		t.Fatalf("newLogger: %v", err)
	}
	defer closeLogger(t, l)

	for i := range 40 {
		l.emit(Info, "ui", "ui.test", fmt.Sprintf("line-%03d %s", i, strings.Repeat("x", 32)), nil, nil)
	}

	if st, err := os.Stat(path); err != nil || st.Size() == 0 {
		t.Fatalf("active log file missing or empty after rotation: %v", err)
	}

	if st, err := os.Stat(path); err == nil && st.Size() > 1024+512 {
		t.Fatalf("active log file not rotated: size=%d", st.Size())
	}
	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatalf("expected rotated backup .1: %v", err)
	}
	if _, err := os.Stat(path + ".3"); err != nil {
		t.Fatalf("expected rotated backup .3: %v", err)
	}
	if _, err := os.Stat(fmt.Sprintf("%s.%d", path, logMaxBackups+1)); !os.IsNotExist(err) {
		t.Fatalf("backup beyond cap should not exist: %v", err)
	}
}

func TestOpenRotatesOversizedFileAtStartup(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "adm-desktop.jsonl")
	if err := os.WriteFile(path, []byte(strings.Repeat("x", 300)), 0o644); err != nil {
		t.Fatalf("seed log: %v", err)
	}
	l, err := newLogger(path, 200)
	if err != nil {
		t.Fatalf("newLogger: %v", err)
	}
	defer closeLogger(t, l)

	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatalf("expected oversized file rotated at startup: %v", err)
	}
	if st, err := os.Stat(path); err != nil || st.Size() != 0 {
		t.Fatalf("active file should start empty after startup rotation: size=%v err=%v", st, err)
	}
}

func TestLoggerSchemaFields(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "adm-desktop.jsonl")
	l, err := newLogger(path, logFileMaxBytes)
	if err != nil {
		t.Fatalf("newLogger: %v", err)
	}
	defer closeLogger(t, l)

	l.emit(Info, "desktop.app", "desktop.app.start", "started", nil, nil)
	l.emit(Debug, "SSE", "ui.SSE.debug", "hidden when debug is off", nil, nil)
	l.emit(Info, "SSE", "ui.sse.event", "event", map[string]any{"origin": "ui", "doc": "doc-1", "bytes": 12}, map[string]any{"ws": "w1"})

	entries := readLogLines(t, path)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries (debug filtered), got %d", len(entries))
	}
	first := entries[0]
	for _, key := range []string{"v", "ts", "ts_ms", "seq", "lvl", "proc", "pid", "boot", "origin", "comp", "evt", "msg"} {
		if _, ok := first[key]; !ok {
			t.Fatalf("missing required schema field %q in %v", key, first)
		}
	}
	if first["proc"] != "adm-desktop" {
		t.Fatalf("proc = %v", first["proc"])
	}
	if first["boot"] == "" || len(fmt.Sprint(first["boot"])) != 36 {
		t.Fatalf("boot should be a uuid, got %v", first["boot"])
	}
	if first["seq"].(float64) != 1 || entries[1]["seq"].(float64) != 2 {
		t.Fatalf("seq should increment from 1: %v, %v", first["seq"], entries[1]["seq"])
	}
	second := entries[1]
	if second["origin"] != "ui" || second["doc"] != "doc-1" {
		t.Fatalf("UI batch must keep origin/doc, got origin=%v doc=%v", second["origin"], second["doc"])
	}
	trace, ok := second["trace"].(map[string]any)
	if !ok || trace["ws"] != "w1" {
		t.Fatalf("trace not preserved: %v", second["trace"])
	}
	if _, nested := second["attrs"]; nested {
		t.Fatalf("attrs should be flattened, got nested attrs: %v", second["attrs"])
	}
}

func TestRouteForLogAndID(t *testing.T) {
	cases := map[string]string{
		"/v1/workspaces/60be3a3c-7f5f-48aa-b7e7-c6b48787eee8/agent":                                                      "/v1/workspaces/{id}/agent",
		"/v1/workspaces/60be3a3c-7f5f-48aa-b7e7-c6b48787eee8/agent/sessions/67ad8aa7-d323-4751-97ca-23a767b4a780/cancel": "/v1/workspaces/{id}/agent/sessions/{sid}/cancel",
		"/v1/workspaces/60be3a3c-7f5f-48aa-b7e7-c6b48787eee8/lsps/start?x=1":                                             "/v1/workspaces/{id}/lsps/start",
		"/v1/workspaces/60be3a3c-7f5f-48aa-b7e7-c6b48787eee8/lsps/gopls/restart":                                         "/v1/workspaces/{id}/lsps/{lsp}/restart",
		"/v1/config/providers/openai":  "/v1/config/providers/{key}",
		"/v1/lsp/jobs/lspjob_abc12345": "/v1/lsp/jobs/{job_id}",
		"/v1/health":                   "/v1/health",
		"/foo/bar":                     "/other",
	}
	for input, want := range cases {
		if got := RouteForLog(input); got != want {
			t.Fatalf("RouteForLog(%q) = %q, want %q", input, got, want)
		}
	}
	if id := NewID("r"); !strings.HasPrefix(id, "r_") || len(id) != 38 {
		t.Fatalf("unexpected request id: %q", id)
	}
}

func TestLoggerReopensAfterFailedRuntimeRotation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "adm-desktop.jsonl")
	l, err := newLogger(path, logFileMaxBytes)
	if err != nil {
		t.Fatalf("newLogger: %v", err)
	}
	defer closeLogger(t, l)

	l.mu.Lock()
	_ = l.file.Close()
	l.file = nil
	l.mu.Unlock()

	l.emit(Info, "desktop.app", "desktop.app.recovered", "after failed rotation", nil, nil)
	entries := readLogLines(t, path)
	if len(entries) != 1 || entries[0]["evt"] != "desktop.app.recovered" {
		t.Fatalf("expected the entry to be written after reopening, got %v", entries)
	}
}

func TestSetDebugEnabledThresholdAndDedup(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "adm-desktop.jsonl")
	l, err := newLogger(path, logFileMaxBytes)
	if err != nil {
		t.Fatalf("newLogger: %v", err)
	}
	defer closeLogger(t, l)
	oldDefault := defaultLogger
	defaultLogger = l
	defer func() { defaultLogger = oldDefault }()

	l.SetDebugEnabled(false)
	l.SetDebugEnabled(false)
	l.emit(Info, "desktop.http", "desktop.http.response", "hidden info at warn", nil, nil)
	l.emit(Debug, "desktop.http", "desktop.http.request", "hidden debug at warn", nil, nil)
	l.emit(Warn, "desktop.http", "desktop.http.response", "visible warn", nil, nil)
	l.SetDebugEnabled(true)
	l.SetDebugEnabled(true)
	l.emit(Debug, "desktop.http", "desktop.http.request", "visible debug", nil, nil)
	l.emit(Info, "desktop.http", "desktop.http.response", "visible info", nil, nil)

	entries := readLogLines(t, path)
	var msgs []string
	for _, e := range entries {
		msgs = append(msgs, fmt.Sprint(e["msg"]))
	}
	want := []string{"Log level changed", "visible warn", "Log level changed", "visible debug", "visible info"}
	if strings.Join(msgs, "|") != strings.Join(want, "|") {
		t.Fatalf("msgs = %v, want %v", msgs, want)
	}
	if entries[0]["from"] != "info" || entries[0]["to"] != "warn" {
		t.Fatalf("first level change = %v", entries[0])
	}
	if entries[2]["from"] != "warn" || entries[2]["to"] != "debug" {
		t.Fatalf("second level change = %v", entries[2])
	}
}
