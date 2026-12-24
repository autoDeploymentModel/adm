package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

const (
	AppIdentifier   = "com.adm.admgo"
	AppName         = "ADM-GO"
	ProductName     = "ADM-Go"
	SingleInstance  = "com.adm.admgo"
	DefaultPort     = 5678
	DefaultCtxSize  = 128000
	MaxAttachmentMB = 20
)

var Version string

type LaunchParams struct {
	CtxSize           *int     `json:"ctx_size"`
	Port              *uint16  `json:"port"`
	Host              *string  `json:"host"`
	MultiGPU          bool     `json:"multi_gpu"`
	SplitMode         *string  `json:"split_mode"`
	TensorSplit       *string  `json:"tensor_split"`
	MainGPU           *int     `json:"main_gpu"`
	Device            *string  `json:"device"`
	ExcludeIntegrated bool     `json:"exclude_integrated"`
	Reasoning         *string  `json:"reasoning"`
	Temperature       *float64 `json:"temperature"`
}

type Settings struct {
	LaunchParams LaunchParams
	Theme        string
	Language     string
	extra        map[string]json.RawMessage
}

type settingsKnown struct {
	LaunchParams LaunchParams `json:"launch_params"`
	Theme        string       `json:"theme"`
	Language     string       `json:"language"`
}

func DefaultSettings() Settings {
	ctx := DefaultCtxSize
	return Settings{
		LaunchParams: LaunchParams{CtxSize: &ctx},
		Theme:        "vscode",
		Language:     "zh",
	}
}

func normalizeSettings(s Settings) Settings {
	if s.LaunchParams.CtxSize == nil || *s.LaunchParams.CtxSize <= 0 {
		ctx := DefaultCtxSize
		s.LaunchParams.CtxSize = &ctx
	}
	if strings.TrimSpace(s.Theme) == "" {
		s.Theme = "vscode"
	}
	if s.Language != "en" && s.Language != "zh" {
		s.Language = "zh"
	}
	return s
}

func (s *Settings) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	var known settingsKnown
	if err := json.Unmarshal(data, &known); err != nil {
		return err
	}
	s.LaunchParams = known.LaunchParams
	s.Theme = known.Theme
	s.Language = known.Language
	delete(raw, "launch_params")
	delete(raw, "theme")
	delete(raw, "language")
	s.extra = raw
	return nil
}

func (s Settings) MarshalJSON() ([]byte, error) {
	raw := make(map[string]json.RawMessage, len(s.extra)+3)
	for k, v := range s.extra {
		raw[k] = v
	}
	known := settingsKnown{LaunchParams: s.LaunchParams, Theme: s.Theme, Language: s.Language}
	rawKnown, err := json.Marshal(known)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(rawKnown, &fields); err != nil {
		return nil, err
	}
	for k, v := range fields {
		raw[k] = v
	}
	return json.Marshal(raw)
}

var configWriteMu sync.Mutex

func LoadSettings() (Settings, error) {
	path, err := ConfigPath()
	if err != nil {
		return DefaultSettings(), err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return DefaultSettings(), nil
		}
		return DefaultSettings(), err
	}
	settings := DefaultSettings()
	if err := json.Unmarshal(data, &settings); err != nil {
		return DefaultSettings(), err
	}
	return normalizeSettings(settings), nil
}

func SaveSettings(settings Settings) (Settings, error) {
	settings = normalizeSettings(settings)
	path, err := ConfigPath()
	if err != nil {
		return settings, err
	}
	configWriteMu.Lock()
	defer configWriteMu.Unlock()
	raw, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return settings, err
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		return settings, err
	}
	if f, err := os.OpenFile(path, os.O_RDWR, 0o644); err == nil {
		_ = f.Sync()
		_ = f.Close()
	}
	return settings, nil
}

type WorkDirEntry struct {
	Path      string `json:"path"`
	IsDefault bool   `json:"is_default"`
}

func exeDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(exe), nil
}

func homeDir() (string, error) {
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		return h, nil
	}
	return "", errors.New("无法确定用户主目录")
}

func localAppDataDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); v != "" {
		return v, nil
	}
	if v := strings.TrimSpace(os.Getenv("USERPROFILE")); v != "" {
		return filepath.Join(v, "AppData", "Local"), nil
	}
	return "", errors.New("无法确定本地应用数据目录（LOCALAPPDATA）")
}

var (
	installDirWritableOnce sync.Once
	installDirWritable     bool
)

func canWriteInstallDir(exe string) bool {
	installDirWritableOnce.Do(func() {
		f, err := os.CreateTemp(exe, ".adm-go-write-*")
		if err != nil {
			return
		}
		name := f.Name()
		_ = f.Close()
		_ = os.Remove(name)
		installDirWritable = true
	})
	return installDirWritable
}

func admUserDataDir() (string, error) {
	base, err := localAppDataDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, ProductName)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

func windowsRootDir() (string, error) {
	exe, err := exeDir()
	if err != nil {
		return "", err
	}
	return pickWindowsRoot(exe, canWriteInstallDir(exe))
}

func pickWindowsRoot(exe string, writable bool) (string, error) {
	if writable {
		return exe, nil
	}
	return admUserDataDir()
}

func DataDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_GO_DATA_DIR")); v != "" {
		abs, err := filepath.Abs(v)
		if err != nil {
			return "", err
		}
		_ = os.MkdirAll(abs, 0o755)
		return abs, nil
	}
	if runtime.GOOS == "windows" {
		return windowsRootDir()
	}
	home, err := homeDir()
	if err != nil {
		return "", err
	}
	var dir string
	if runtime.GOOS == "darwin" {
		dir = filepath.Join(home, "Library", "Application Support", AppIdentifier)
	} else {
		base := strings.TrimSpace(os.Getenv("XDG_DATA_HOME"))
		if base == "" {
			base = filepath.Join(home, ".local", "share")
		}
		dir = filepath.Join(base, AppIdentifier)
	}
	_ = os.MkdirAll(dir, 0o755)
	return dir, nil
}

func BaseDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_GO_BASE_DIR")); v != "" {
		abs, err := filepath.Abs(v)
		if err != nil {
			return "", err
		}
		_ = os.MkdirAll(abs, 0o755)
		return abs, nil
	}
	if runtime.GOOS != "windows" {
		return DataDir()
	}
	exe, err := exeDir()
	if err != nil {
		return "", err
	}

	if !canWriteInstallDir(exe) {
		return admUserDataDir()
	}
	if st, err := os.Stat(filepath.Join(exe, "llamacpp")); err == nil && st.IsDir() {
		return exe, nil
	}
	if cwd, err := os.Getwd(); err == nil {
		dir := cwd
		for {
			if st, err := os.Stat(filepath.Join(dir, "llamacpp")); err == nil && st.IsDir() {
				return dir, nil
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	return exe, nil
}

func ConfigPath() (string, error) {
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

func ModelsDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_GO_MODELS_DIR")); v != "" {
		_ = os.MkdirAll(v, 0o755)
		return v, nil
	}
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, "models")
	_ = os.MkdirAll(p, 0o755)
	return p, nil
}

func LlamaCppDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_GO_LLAMACPP_DIR")); v != "" {
		return v, nil
	}
	dir, err := BaseDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "llamacpp"), nil
}

func UpdatesDir() (string, error) {
	dir, err := DataDir()
	if err != nil {
		if base, e := BaseDir(); e == nil {
			return filepath.Join(base, "updates"), nil
		}
		return "", err
	}
	return filepath.Join(dir, "updates"), nil
}

func AttachmentsDir() (string, error) {
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, "attachments")
	_ = os.MkdirAll(p, 0o755)
	return p, nil
}

func DesktopLogDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_LOG_DIR")); v != "" {
		_ = os.MkdirAll(v, 0o755)
		return v, nil
	}
	if runtime.GOOS == "windows" {
		base, err := localAppDataDir()
		if err != nil {
			return "", err
		}
		p := filepath.Join(base, "ADM", "logs")
		_ = os.MkdirAll(p, 0o755)
		return p, nil
	}
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, "logs")
	_ = os.MkdirAll(p, 0o755)
	return p, nil
}

func ServerLogDir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADMAGENT_LOG_DIR")); v != "" {
		return v, nil
	}
	if runtime.GOOS == "windows" {
		base, err := localAppDataDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(base, "admAgent", "log"), nil
	}
	home, err := homeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".cache", "admAgent"), nil
}

func AgentConfigDir() (string, error) {
	if runtime.GOOS == "windows" {
		base, err := localAppDataDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(base, "admAgent"), nil
	}
	home, err := homeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "admAgent"), nil
}

func agentExeName() string {
	if runtime.GOOS == "windows" {
		return "admAgent.exe"
	}
	return "admAgent"
}

func AgentBinaryPath() (string, error) {
	if v := strings.TrimSpace(os.Getenv("ADM_AGENT_PATH")); v != "" {
		return v, nil
	}
	candidates := []string{}
	if exe, err := exeDir(); err == nil {
		candidates = append(candidates, filepath.Join(exe, agentExeName()))
		if runtime.GOOS == "darwin" {
			candidates = append(candidates, filepath.Join(exe, "..", "Resources", agentExeName()))
		}
	}
	if runtime.GOOS == "linux" {
		if appdir := strings.TrimSpace(os.Getenv("APPDIR")); appdir != "" {
			candidates = append(candidates, filepath.Join(appdir, "usr", "bin", agentExeName()))
		}
		candidates = append(candidates, filepath.Join("/usr", "lib", "adm-go", agentExeName()))
	}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, filepath.Join(cwd, "binaries", agentExeName()))
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c, nil
		}
	}
	if len(candidates) > 0 {
		return candidates[0], nil
	}
	return "", errors.New("未找到 admAgent 工具")
}

func FindLlamaServerInDir(dir string) (string, bool) {
	target := "llama-server"
	if runtime.GOOS == "windows" {
		target = "llama-server.exe"
	}
	var found string
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && d.Name() == target {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	return found, found != ""
}

func LlamaServerPath() (string, error) {
	dir, err := LlamaCppDir()
	if err != nil {
		return "", err
	}
	if p, ok := FindLlamaServerInDir(dir); ok {
		return p, nil
	}
	return "", errors.New("未找到 llama-server 在目录: " + dir)
}

func AgentProcessCwd() (string, error) {
	if runtime.GOOS == "windows" {
		if p, err := AgentBinaryPath(); err == nil {
			return filepath.Dir(p), nil
		}
		return exeDir()
	}
	return DataDir()
}
