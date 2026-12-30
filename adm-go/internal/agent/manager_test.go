package agent

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestIsSubAgentEvent(t *testing.T) {
	sub := map[string]any{
		"payload": map[string]any{
			"payload": map[string]any{"session_id": "parent$$child"},
		},
	}
	if !isSubAgentEvent(sub) {
		t.Fatal("expected sub-agent event")
	}
	normal := map[string]any{
		"payload": map[string]any{
			"payload": map[string]any{"session_id": "normal"},
		},
	}
	if isSubAgentEvent(normal) {
		t.Fatal("normal event classified as sub-agent")
	}
}

func TestTruncateRunComplete(t *testing.T) {
	long := strings.Repeat("x", 200001)
	payload := map[string]any{
		"type": "run_complete",
		"payload": map[string]any{
			"payload": map[string]any{"text": long},
		},
	}
	out := truncateRunComplete(payload).(map[string]any)
	text := out["payload"].(map[string]any)["payload"].(map[string]any)["text"].(string)
	if !strings.HasPrefix(text, long[:200000]) || !strings.Contains(text, "正文过长已截断") {
		t.Fatalf("truncation failed: %d", len([]rune(text)))
	}
}

func TestIsExitReason(t *testing.T) {
	for _, reason := range []string{"app_exit", "tray_quit"} {
		if !isExitReason(reason) {
			t.Fatalf("%q should be treated as desktop exit", reason)
		}
	}
	for _, reason := range []string{"user_stop", "start", "start_failed", ""} {
		if isExitReason(reason) {
			t.Fatalf("%q must keep the force-stop semantics", reason)
		}
	}
}

func TestLeaveSharedServer(t *testing.T) {
	if !leaveSharedServer(http.StatusConflict, nil) {
		t.Fatal("409 (server not idle) must leave the shared server running")
	}
	if leaveSharedServer(http.StatusOK, nil) {
		t.Fatal("200 must not leave the server running as shared")
	}
	if leaveSharedServer(0, errors.New("dial failed")) {
		t.Fatal("transport error must not be treated as other clients still attached")
	}
}

func TestParseAgentVersion(t *testing.T) {
	cases := map[string]string{
		"admAgent version 0.5.8-e5d28b\n": "0.5.8-e5d28b",
		"  admAgent version 0.5.8  ":      "0.5.8",
		"v1.2.3\n":                        "v1.2.3",
		"":                                "",
		"unknown output":                  "",
	}
	for input, want := range cases {
		if got := parseAgentVersion(input); got != want {
			t.Fatalf("parseAgentVersion(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestParseServerVersion(t *testing.T) {
	if got := parseServerVersion([]byte(`{"version":"0.5.8-e5d28b","commit":"e5d28b"}`)); got != "0.5.8-e5d28b" {
		t.Fatalf("unexpected version: %q", got)
	}
	if got := parseServerVersion([]byte("not json")); got != "" {
		t.Fatalf("invalid json must yield empty version, got %q", got)
	}
}

func TestServerVersionMismatch(t *testing.T) {
	if serverVersionMismatch("0.5.8-e5d28b", "0.5.8-e5d28b") {
		t.Fatal("matching versions must not be stale")
	}
	if !serverVersionMismatch("0.5.7-abc123", "0.5.8-e5d28b") {
		t.Fatal("different versions must be stale")
	}
	if serverVersionMismatch("", "0.5.8-e5d28b") || serverVersionMismatch("0.5.8-e5d28b", "") {
		t.Fatal("unknown version must not be treated as stale")
	}
}
