package service

import (
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"

	"admgo/internal/config"
	"admgo/internal/platform"
)

type SystemService struct{}

func NewSystemService() *SystemService {
	return &SystemService{}
}

func (s *SystemService) GetSystemInfo() (platform.SystemInfo, error) {
	return platform.GetSystemInfo()
}

func (s *SystemService) GetPlatformOS() string {
	return runtime.GOOS
}

func (s *SystemService) GetPlatformArch() string {
	arch := runtime.GOARCH
	if arch == "arm64" {
		return "aarch64"
	}
	if arch == "amd64" {
		return "x86_64"
	}
	return arch
}

func (s *SystemService) GetAppVersion() string {
	return config.Version
}

func (s *SystemService) GetDesktopRuntimeVersion() string {
	return "wails/v3.1.0"
}

func (s *SystemService) GetLlamaCppVersion() (string, error) {
	if _, err := config.LlamaServerPath(); err != nil {
		return "", err
	}
	if runtime.GOOS == "windows" && !platform.CheckVCRedist() {
		return "", fmt.Errorf("系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll），无法读取 llama-server 版本。请先安装 VC++ 2015-2022 运行库后重试。")
	}
	text, err := llamaServerVersionOutput()
	if err != nil && text == "" {
		return "", fmt.Errorf("执行 llama-server --version 失败: %w", err)
	}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.Contains(strings.ToLower(line), "version") {
			return line, nil
		}
	}
	if text == "" {
		return "未知", nil
	}
	return strings.Split(text, "\n")[0], nil
}

func parseLlamaVersion(text string) string {
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		lower := strings.ToLower(trimmed)
		idx := strings.Index(lower, "version")
		if idx < 0 {
			continue
		}
		after := strings.TrimSpace(trimmed[idx+len("version"):])
		after = strings.TrimPrefix(after, ":")
		after = strings.TrimSpace(after)
		if after == "" {
			continue
		}
		v := strings.Fields(after)[0]
		if i := strings.IndexAny(v, "("); i >= 0 {
			v = v[:i]
		}
		if v != "" {
			return v
		}
	}
	return ""
}

func (s *SystemService) CheckVCRedist() bool {
	return platform.CheckVCRedist()
}

func (s *SystemService) CheckLlamaCppRuntime() *string {
	return platform.CheckLlamaCppRuntime()
}

func (s *SystemService) CheckGitRepo(path string) platform.GitRepoInfo {
	return platform.CheckGitRepo(path)
}

func (s *SystemService) IsDirectory(path string) bool {
	return platform.IsDirectory(path)
}

func (s *SystemService) OpenURL(url string) error {
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return fmt.Errorf("只允许打开 http(s) 链接")
	}
	return platform.OpenURL(url)
}

func (s *SystemService) RevealInDir(path string) error {
	return platform.RevealInDir(path)
}

func (s *SystemService) GetHwinfo(kind string) (map[string]any, error) {
	return platform.GetHwinfo(kind)
}

func (s *SystemService) PickWorkdirFolder() (string, error) {
	switch runtime.GOOS {
	case "windows":

		script := `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq 'OK'){Write-Output $d.SelectedPath}`
		cmd := exec.Command("powershell", "-NoProfile", "-STA", "-Command", script)
		platform.ConfigureHidden(cmd)
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("选择目录对话框失败: %w", err)
		}
		return cleanPickedPath(out)
	case "darwin":
		cmd := exec.Command("osascript", "-e", `POSIX path of (choose folder)`)
		platform.ConfigureHidden(cmd)
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("用户取消了选择")
		}
		return cleanPickedPath(out)
	default:
		cmd := exec.Command("zenity", "--file-selection", "--directory")
		platform.ConfigureHidden(cmd)
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("用户取消了选择")
		}
		return cleanPickedPath(out)
	}
}

func cleanPickedPath(out []byte) (string, error) {
	path := strings.TrimSpace(string(out))
	if path == "" {
		return "", fmt.Errorf("用户取消了选择")
	}
	if !utf8.ValidString(path) {
		return "", fmt.Errorf("选择目录对话框返回了无效的路径编码")
	}
	return path, nil
}

func (s *SystemService) PickFile(title string) (string, error) {
	app := application.Get()
	if app == nil {
		return "", fmt.Errorf("应用未初始化")
	}
	dialog := app.Dialog.OpenFile()
	if strings.TrimSpace(title) != "" {
		dialog.SetTitle(title)
	}
	path, err := dialog.PromptForSingleSelection()
	if err != nil {

		if isDialogCancelError(err) {
			return "", nil
		}
		return "", err
	}
	return path, nil
}

func isDialogCancelError(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "cancel")
}

func (s *SystemService) ClipboardReadText() (string, error) {
	app := application.Get()
	if app == nil {
		return "", fmt.Errorf("应用未初始化")
	}
	text, ok := app.Clipboard.Text()
	if !ok {
		return "", nil
	}
	return text, nil
}

func (s *SystemService) ClipboardWriteText(text string) error {
	app := application.Get()
	if app == nil {
		return fmt.Errorf("应用未初始化")
	}
	if !app.Clipboard.SetText(text) {
		return fmt.Errorf("写入剪贴板失败")
	}
	return nil
}

func (s *SystemService) ReadClipboardFiles() []string {
	return readClipboardFiles()
}
