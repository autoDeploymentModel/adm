package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSettingsConfigRoundTrip(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ADM_GO_DATA_DIR", dir)
	defaults, err := LoadSettings()
	if err != nil {
		t.Fatalf("LoadSettings default: %v", err)
	}
	if defaults.LaunchParams.CtxSize == nil || *defaults.LaunchParams.CtxSize != DefaultCtxSize || defaults.Theme != "vscode" || defaults.Language != "zh" {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	path, err := ConfigPath()
	if err != nil {
		t.Fatalf("ConfigPath: %v", err)
	}
	raw := `{"launch_params":{"ctx_size":null,"port":6000},"theme":"","language":"fr","agent_workdir":"F:\\legacy","custom_key":{"keep":true}}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	loaded, err := LoadSettings()
	if err != nil {
		t.Fatalf("LoadSettings: %v", err)
	}
	if loaded.LaunchParams.CtxSize == nil || *loaded.LaunchParams.CtxSize != DefaultCtxSize || loaded.LaunchParams.Port == nil || *loaded.LaunchParams.Port != 6000 {
		t.Fatalf("launch params not normalized: %+v", loaded.LaunchParams)
	}
	if loaded.Theme != "vscode" || loaded.Language != "zh" {
		t.Fatalf("theme/language not normalized: %+v", loaded)
	}
	if _, err := SaveSettings(loaded); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	saved, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read saved config: %v", err)
	}
	for _, key := range []string{`"agent_workdir"`, `"custom_key"`, `"ctx_size"`, `"theme"`, `"language"`} {
		if !strings.Contains(string(saved), key) {
			t.Fatalf("saved config lost %s: %s", key, saved)
		}
	}
	var check map[string]any
	if err := json.Unmarshal(saved, &check); err != nil {
		t.Fatalf("saved config invalid json: %v", err)
	}
}

func TestAdmUserDataDir(t *testing.T) {
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", base)
	got, err := admUserDataDir()
	if err != nil {
		t.Fatalf("admUserDataDir: %v", err)
	}
	want := filepath.Join(base, ProductName)
	if got != want {
		t.Fatalf("admUserDataDir()=%q want %q", got, want)
	}
	if st, err := os.Stat(got); err != nil || !st.IsDir() {
		t.Fatalf("admUserDataDir() did not create directory: %v", err)
	}
}

func TestPickWindowsRoot(t *testing.T) {
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", base)
	exe := filepath.Join(base, "Program Files", "ADM-Go")

	got, err := pickWindowsRoot(exe, true)
	if err != nil || got != exe {
		t.Fatalf("pickWindowsRoot(writable)=%q, %v; want %q", got, err, exe)
	}

	got, err = pickWindowsRoot(exe, false)
	if err != nil {
		t.Fatalf("pickWindowsRoot(read-only): %v", err)
	}
	if want := filepath.Join(base, ProductName); got != want {
		t.Fatalf("pickWindowsRoot(read-only)=%q want %q", got, want)
	}
}
