package service

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"admgo/internal/agent"
	"admgo/internal/config"
	"admgo/internal/logging"
	"admgo/internal/platform"
)

type DockerTask struct {
	Stage    string `json:"stage"`
	Progress uint8  `json:"progress"`
	Message  string `json:"message"`
}

type dockerCancel struct {
	flag bool
	cmd  *exec.Cmd
}

type DockerService struct {
	mu               sync.Mutex
	tasks            map[string]*DockerTask
	cancels          map[string]*dockerCancel
	runningContainer string
	runningModelID   string
	runningPort      uint16
}

func NewDockerService() *DockerService {
	return &DockerService{tasks: map[string]*DockerTask{}, cancels: map[string]*dockerCancel{}}
}

type SkillService struct {
	agent *agent.Manager
}

func NewSkillService(m *agent.Manager) *SkillService { return &SkillService{agent: m} }

func (s *SkillService) projectWorkdir() string {
	if s.agent == nil {
		return ""
	}
	wd, err := s.agent.DefaultWorkdir()
	if err != nil {
		return ""
	}
	return wd
}

type SkillStoreItem struct {
	SkillName string `json:"skill_name"`
	SkillType string `json:"skill_type"`
	SkillURL  string `json:"skill_url"`
	SkillInfo string `json:"skill_info"`
}

func (s *SkillService) FetchSkillStore() ([]SkillStoreItem, error) {
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Get("https://adm.tuduoduo.top/skills.json")
	if err != nil {
		return nil, fmt.Errorf("获取技能商店失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("技能商店返回 HTTP %d", resp.StatusCode)
	}
	var items []SkillStoreItem
	if err := json.NewDecoder(resp.Body).Decode(&items); err != nil {
		return nil, fmt.Errorf("解析技能商店失败: %w", err)
	}
	return items, nil
}

type InstalledSkill struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Label         string `json:"label"`
	Description   string `json:"description"`
	Source        string `json:"source"`
	UserInvocable bool   `json:"user_invocable"`
	Path          string `json:"path"`
}

func (s *SkillService) ListInstalledSkills() ([]InstalledSkill, error) {
	out := []InstalledSkill{}
	dirs := []struct {
		source string
		path   string
	}{}
	for _, path := range globalSkillDirs() {
		dirs = append(dirs, struct{ source, path string }{"user", path})
	}
	if wd := s.projectWorkdir(); wd != "" {
		dirs = append(dirs, struct{ source, path string }{"project", filepath.Join(wd, ".agents", "skills")})
	}
	seen := map[string]bool{}
	for _, d := range dirs {
		entries, err := os.ReadDir(d.path)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() || seen[e.Name()] {
				continue
			}
			seen[e.Name()] = true
			desc := ""
			if raw, err := os.ReadFile(filepath.Join(d.path, e.Name(), "SKILL.md")); err == nil {
				desc = firstDescription(string(raw))
			}
			out = append(out, InstalledSkill{
				ID: e.Name(), Name: e.Name(), Label: e.Name(), Description: desc,
				Source: d.source, UserInvocable: true, Path: filepath.Join(d.path, e.Name()),
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func firstDescription(content string) string {
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "description:") {
			return strings.TrimSpace(strings.TrimPrefix(line, "description:"))
		}
	}
	return ""
}

func (s *SkillService) InstallSkill(skillName, skillURL, target string, overwrite bool) (map[string]any, error) {
	return installSkillFromStore(skillName, skillURL, target, overwrite, s.projectWorkdir())
}

func (s *SkillService) InstallSkillFromZip(zipPath, target string, overwrite bool) (map[string]any, error) {
	return installSkillZip(zipPath, target, overwrite, "", s.projectWorkdir())
}

func (s *SkillService) UninstallSkill(skillName, target string) error {
	return uninstallSkillDir(skillName, target, s.projectWorkdir())
}

func (s *SkillService) OpenSkillDir(skillName, target string) error {
	return openSkillDir(skillName, target, s.projectWorkdir())
}

type LogService struct{}

func NewLogService() *LogService { return &LogService{} }

func (l *LogService) DebugLog(line string)                   { logging.DebugLog(line) }
func (l *LogService) DebugLogBatch(entries []map[string]any) { logging.DebugLogBatch(entries) }
func (l *LogService) DebugLogFlush()                         { logging.Flush() }
func (l *LogService) OpenDesktopLogDir() error               { return logging.OpenDesktopLogDir() }
func (l *LogService) OpenServerLogDir() error                { return logging.OpenServerLogDir() }
func (l *LogService) ClearAllLogs() error                    { return logging.ClearAllLogs() }

type UpdateService struct{}

func NewUpdateService() *UpdateService { return &UpdateService{} }

type updateManifest struct {
	Version         string          `json:"version"`
	LlamacppVersion string          `json:"llamacppVersion"`
	Windows         *platformUpdate `json:"windows"`
	Mac             *platformUpdate `json:"mac"`
	Linux           *platformUpdate `json:"linux"`
}

type platformUpdate struct {
	AppURL  string `json:"appUrl"`
	Content string `json:"content"`
}

func (u *UpdateService) CheckUpdate() (map[string]any, error) {
	manifestURL := strings.TrimSpace(os.Getenv("ADM_GO_UPDATE_URL"))
	if manifestURL == "" {
		manifestURL = "https://adm.tuduoduo.top/update-adm-go.json"
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Get(manifestURL)
	if err != nil {
		return nil, fmt.Errorf("检查更新失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("检查更新失败: HTTP %d", resp.StatusCode)
	}
	var manifest updateManifest
	if err := json.NewDecoder(resp.Body).Decode(&manifest); err != nil {
		return nil, fmt.Errorf("解析更新清单失败: %w", err)
	}
	localLlama := u.llamacppLocalVersion()
	result := map[string]any{
		"has_update":              false,
		"current_version":         config.Version,
		"remote_version":          manifest.Version,
		"download_url":            "",
		"changelog_url":           "",
		"llamacpp_needs_update":   manifest.LlamacppVersion != "" && compareVersion(manifest.LlamacppVersion, localLlama) > 0,
		"llamacpp_local_version":  localLlama,
		"llamacpp_remote_version": manifest.LlamacppVersion,
		"llamacpp_download_url":   "",
		"vc_redist_installed":     platform.CheckVCRedist(),
	}
	var pu *platformUpdate
	switch runtime.GOOS {
	case "windows":
		pu = manifest.Windows
	case "darwin":
		pu = manifest.Mac
	default:
		pu = manifest.Linux
	}
	if url, err := u.llamacppDownloadURL(); err == nil {
		result["llamacpp_download_url"] = url
	}
	hasUpdate := false
	if pu != nil && compareVersion(manifest.Version, config.Version) > 0 {
		hasUpdate = strings.TrimSpace(os.Getenv("ADM_GO_UPDATE_URL")) != "" || isAdmGoArtifact(pu.AppURL)
	}
	if hasUpdate && pu != nil {
		result["download_url"] = pu.AppURL
		result["changelog_url"] = pu.Content
	}
	result["has_update"] = hasUpdate
	return result, nil
}

func isAdmGoArtifact(raw string) bool {
	lower := strings.ToLower(raw)
	return strings.Contains(lower, "adm-go") || strings.Contains(lower, "admgo") || strings.Contains(lower, "adm_go")
}

func isSafeUpdateURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return false
	}
	if parsed.Scheme == "https" {
		return true
	}
	if parsed.Scheme == "http" {
		host := strings.ToLower(parsed.Hostname())
		return host == "localhost" || host == "127.0.0.1" || host == "::1"
	}
	return false
}

func compareVersion(a, b string) int {
	pa := strings.Split(strings.TrimPrefix(a, "v"), ".")
	pb := strings.Split(strings.TrimPrefix(b, "v"), ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		if i < len(pa) {
			x, _ = strconvAtoi(pa[i])
		}
		if i < len(pb) {
			y, _ = strconvAtoi(pb[i])
		}
		if x != y {
			if x > y {
				return 1
			}
			return -1
		}
	}
	return 0
}

func strconvAtoi(s string) (int, error) {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			break
		}
		n = n*10 + int(r-'0')
	}
	return n, nil
}

func (u *UpdateService) DownloadAppUpdate(version, rawURL string) (string, error) {
	if !isSafeUpdateURL(rawURL) {
		return "", fmt.Errorf("更新地址不安全，仅允许 HTTPS 或本机地址")
	}
	dir, err := config.UpdatesDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("创建更新目录失败: %w", err)
	}
	ext, err := updateFileExt(rawURL)
	if err != nil {
		return "", err
	}
	safeVersion := sanitizeFileToken(version)
	if safeVersion == "" {
		safeVersion = "latest"
	}
	dest := filepath.Join(dir, "ADM-Go-"+safeVersion+ext)
	tmp := dest + ".part"

	client := &http.Client{Timeout: 0}
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return "", fmt.Errorf("创建下载请求失败: %w", err)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("下载更新失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载更新失败: HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(tmp)
	if err != nil {
		return "", fmt.Errorf("创建更新文件失败: %w", err)
	}
	defer func() { _ = f.Close() }()

	total := resp.ContentLength
	var done int64
	buf := make([]byte, 32*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := f.Write(buf[:n]); err != nil {
				_ = os.Remove(tmp)
				return "", fmt.Errorf("写入更新文件失败: %w", err)
			}
			done += int64(n)
			progress := 0
			if total > 0 {
				progress = int(done * 100 / total)
			}
			emitEvent("app-update-progress", map[string]any{
				"status": "downloading", "progress": progress,
				"downloaded": done, "total": total,
			})
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = os.Remove(tmp)
			return "", fmt.Errorf("下载更新中断: %w", readErr)
		}
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return "", fmt.Errorf("关闭更新文件失败: %w", err)
	}
	if total > 0 && done != total {
		_ = os.Remove(tmp)
		return "", fmt.Errorf("下载不完整: %d/%d", done, total)
	}
	if err := os.Rename(tmp, dest); err != nil {
		_ = os.Remove(tmp)
		return "", fmt.Errorf("保存更新文件失败: %w", err)
	}
	emitEvent("app-update-progress", map[string]any{"status": "done", "progress": 100, "path": dest})
	return dest, nil
}

func (u *UpdateService) InstallAppUpdate(path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return fmt.Errorf("无效的安装包路径: %w", err)
	}
	info, err := os.Stat(abs)
	if err != nil || info.IsDir() {
		return fmt.Errorf("安装包不存在: %s", abs)
	}
	dir, err := config.UpdatesDir()
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(dir, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("拒绝安装更新目录之外的文件")
	}

	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("cmd", "/c", "start", "", abs)
	case "darwin":
		cmd = exec.Command("open", abs)
	default:
		if strings.HasSuffix(strings.ToLower(abs), ".deb") {
			out, err := exec.Command("pkexec", "dpkg", "-i", abs).CombinedOutput()
			if err != nil {
				msg := strings.TrimSpace(string(out))
				if msg == "" {
					msg = err.Error()
				}
				return fmt.Errorf("deb 安装失败: %s", msg)
			}
			return nil
		}
		if err := os.Chmod(abs, 0o755); err != nil {
			return fmt.Errorf("设置安装包执行权限失败: %w", err)
		}
		cmd = exec.Command(abs)
	}

	platform.ConfigureHidden(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动安装程序失败: %w", err)
	}
	go func() {
		time.Sleep(1500 * time.Millisecond)
		if app := application.Get(); app != nil {
			app.Quit()
		}
	}()
	return nil
}

func updateFileExt(rawURL string) (string, error) {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", fmt.Errorf("解析更新地址失败: %w", err)
	}
	lower := strings.ToLower(parsed.Path)
	for _, ext := range []string{".tar.gz", ".appimage", ".exe", ".msi", ".dmg", ".pkg", ".deb", ".rpm", ".zip"} {
		if strings.HasSuffix(lower, ext) {
			return ext, nil
		}
	}
	return "", fmt.Errorf("不支持的更新包类型: %s", parsed.Path)
}

func sanitizeFileToken(s string) string {
	s = strings.TrimSpace(s)
	var b strings.Builder
	for _, r := range s {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (u *UpdateService) DownloadAndExtractLlamaCpp(url string) error {
	return u.installLlamaCpp(url)
}

func (u *UpdateService) ReinstallLlamaCpp() error {
	if runtime.GOOS == "windows" && !platform.CheckVCRedist() {
		return fmt.Errorf("系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll），请先安装 VC++ 2015-2022 运行库后重试。")
	}
	url, err := u.llamacppDownloadURL()
	if err != nil {
		return err
	}
	dir, err := config.LlamaCppDir()
	if err != nil {
		return err
	}
	if err := os.RemoveAll(dir); err != nil {
		return fmt.Errorf("删除旧版 llamacpp 文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: %w", err)
	}
	return u.installLlamaCpp(url)
}

type AttachmentService struct{}

func NewAttachmentService() *AttachmentService { return &AttachmentService{} }

func (a *AttachmentService) ReadAttachmentFile(path string) (map[string]any, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("读取文件失败: %w", err)
	}
	if st.IsDir() {
		return nil, fmt.Errorf("不是文件: %s", path)
	}
	if st.Size() > int64(config.MaxAttachmentMB)*1024*1024 {
		return nil, fmt.Errorf("文件过大: %s (最大 %dMB)", path, config.MaxAttachmentMB)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读取文件失败: %w", err)
	}
	name := filepath.Base(path)
	return map[string]any{"name": name, "base64": base64.StdEncoding.EncodeToString(raw)}, nil
}

func (a *AttachmentService) SaveAttachmentFile(fileName, base64Content string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(base64Content)
	if err != nil {
		return "", fmt.Errorf("附件 base64 解码失败: %w", err)
	}
	safe := make([]rune, 0, len(fileName))
	for _, r := range fileName {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' || r == ' ' {
			safe = append(safe, r)
		} else {
			safe = append(safe, '_')
		}
	}
	name := strings.TrimSpace(string(safe))
	if name == "" {
		name = "attachment"
	}
	dir, err := config.AttachmentsDir()
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, fmt.Sprintf("%d_%s", time.Now().UnixMilli(), name))
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		return "", fmt.Errorf("写入附件文件失败: %w", err)
	}
	return path, nil
}
