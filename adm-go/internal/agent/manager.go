package agent

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"admgo/internal/config"
	"admgo/internal/logging"
	"admgo/internal/platform"
)

const (
	eventSSE           = "agent-sse-event"
	eventServerReady   = "agent-server-ready"
	eventServerDied    = "agent-server-died"
	eventConfigRestore = "agent-config-restored"
	eventModelLog      = "model-log"
)

type Session struct {
	WorkspaceID string
	ClientID    string
	cancel      context.CancelFunc
}

type Info struct {
	Host        string `json:"host"`
	WorkspaceID string `json:"workspace_id"`
	ClientID    string `json:"client_id"`
}

type AdmAgentInfo struct {
	Exists bool   `json:"exists"`
	Path   string `json:"path"`
}

type Manager struct {
	mu            sync.Mutex
	startMu       sync.Mutex
	child         *exec.Cmd
	childDone     chan struct{}
	childStarted  time.Time
	sessions      map[string]*Session
	active        string
	exiting       atomic.Bool
	migrateOnce   sync.Once
	importDone    atomic.Bool
	leaseClientID string
	leaseStop     chan struct{}
	versionMu     sync.Mutex
	versionPath   string
	versionMod    int64
	versionValue  string
}

const (
	leaseTTLSeconds        = 45
	leaseHeartbeatInterval = 15 * time.Second
	settingsImportSource   = "adm-go"
)

func NewManager() *Manager {
	return &Manager{sessions: map[string]*Session{}}
}

func (m *Manager) SetExiting(v bool) { m.exiting.Store(v) }

func NewClientID(fallback string) string {
	if strings.TrimSpace(fallback) != "" {
		return strings.TrimSpace(fallback)
	}
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("client-%d", time.Now().UnixNano())
	}
	return fmt.Sprintf("%s-%s-%s-%s-%s", hex.EncodeToString(b[0:4]), hex.EncodeToString(b[4:6]), hex.EncodeToString(b[6:8]), hex.EncodeToString(b[8:10]), hex.EncodeToString(b[10:16]))
}

func (m *Manager) CheckBinary() AdmAgentInfo {
	path, err := config.AgentBinaryPath()
	if err != nil {
		return AdmAgentInfo{}
	}
	st, err := os.Stat(path)
	return AdmAgentInfo{Exists: err == nil && !st.IsDir(), Path: path}
}

func (m *Manager) Version() (*string, error) {
	path, err := config.AgentBinaryPath()
	if err != nil {
		return nil, nil
	}
	if _, err := os.Stat(path); err != nil {
		return nil, nil
	}
	cmd := exec.Command(path, "-v")
	platform.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, err
	}
	if v := parseAgentVersion(string(out)); v != "" {
		return &v, nil
	}
	return nil, nil
}

func parseAgentVersion(text string) string {
	text = strings.TrimSpace(text)
	marker := "admAgent version "
	if idx := strings.Index(text, marker); idx >= 0 {
		if v := strings.TrimSpace(text[idx+len(marker):]); v != "" {
			return v
		}
	}
	if strings.HasPrefix(text, "v") && strings.Contains(text, ".") {
		return text
	}
	return ""
}

func (m *Manager) bundledAgentVersion() string {
	path, err := config.AgentBinaryPath()
	if err != nil {
		return ""
	}
	st, err := os.Stat(path)
	if err != nil {
		return ""
	}
	mod := st.ModTime().UnixNano()
	m.versionMu.Lock()
	defer m.versionMu.Unlock()
	if m.versionPath == path && m.versionMod == mod && m.versionValue != "" {
		return m.versionValue
	}
	cmd := exec.Command(path, "-v")
	platform.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	v := parseAgentVersion(string(out))
	if v != "" {
		m.versionPath = path
		m.versionMod = mod
		m.versionValue = v
	}
	return v
}

func parseServerVersion(raw []byte) string {
	var vi struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &vi) != nil {
		return ""
	}
	return strings.TrimSpace(vi.Version)
}

func serverVersionMismatch(serverVersion, bundledVersion string) bool {
	serverVersion = strings.TrimSpace(serverVersion)
	bundledVersion = strings.TrimSpace(bundledVersion)
	return serverVersion != "" && bundledVersion != "" && serverVersion != bundledVersion
}

func (m *Manager) serverStaleVersion() string {
	bundled := m.bundledAgentVersion()
	if bundled == "" {
		return ""
	}
	status, raw, err := m.request(http.MethodGet, "/v1/version", nil, 2*time.Second)
	if err != nil || status != http.StatusOK {
		return ""
	}
	serverVersion := parseServerVersion(raw)
	if serverVersionMismatch(serverVersion, bundled) {
		return serverVersion
	}
	return ""
}

func (m *Manager) ActiveWorkspace() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active
}

func (m *Manager) health() bool {
	client := HTTPClient(2 * time.Second)
	req, err := http.NewRequest(http.MethodGet, "http://localhost/v1/health", nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (m *Manager) childAlive() bool {
	m.mu.Lock()
	done := m.childDone
	m.mu.Unlock()
	if done == nil {
		return false
	}
	select {
	case <-done:
		return false
	default:
		return true
	}
}

func (m *Manager) ownChildExited() bool {
	m.mu.Lock()
	child := m.child
	done := m.childDone
	m.mu.Unlock()
	if child == nil || done == nil {
		return false
	}
	select {
	case <-done:
		return true
	default:
		return false
	}
}

func (m *Manager) serverUsable() bool {
	if m.health() {
		return true
	}
	return m.childAlive()
}

func (m *Manager) request(method, path string, body any, timeout time.Duration) (int, []byte, error) {
	return m.requestWithID(method, path, body, timeout, "")
}

func (m *Manager) requestWithID(method, path string, body any, timeout time.Duration, reqID string) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, "http://localhost"+path, reader)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if reqID != "" {
		req.Header.Set("x-adm-req-id", reqID)
	}
	client := HTTPClient(timeout)
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, raw, nil
}

func (m *Manager) Start(clientID string) (Info, error) {
	m.startMu.Lock()
	defer m.startMu.Unlock()

	daemon, err := m.ensureDaemonLocked()
	if err != nil {
		return Info{}, err
	}

	m.mu.Lock()
	active := m.active
	existing := m.sessions[active]
	m.mu.Unlock()
	if existing != nil && m.serverUsable() {
		return Info{Host: DefaultEndpointDisplay(), WorkspaceID: existing.WorkspaceID, ClientID: existing.ClientID}, nil
	}

	workdir, _ := m.defaultWorkdirFromServer()
	if strings.TrimSpace(workdir) == "" {
		workdir, _ = config.AgentProcessCwd()
	}

	clientID = NewClientID(clientID)
	wsID, err := m.postWorkspace(workdir, clientID, 10*time.Second)
	if err != nil {
		return Info{}, err
	}
	m.startSSE(wsID, clientID)
	m.mu.Lock()
	m.active = wsID
	m.mu.Unlock()

	info := Info{Host: daemon.Host, WorkspaceID: wsID, ClientID: clientID}
	emit(eventServerReady, map[string]any{"host": info.Host, "workspace_id": wsID})
	return info, nil
}

func (m *Manager) EnsureServer() error {
	m.startMu.Lock()
	defer m.startMu.Unlock()
	_, err := m.ensureDaemonLocked()
	return err
}

func (m *Manager) EnsureAgentServer() (map[string]any, error) {
	m.startMu.Lock()
	defer m.startMu.Unlock()
	info, err := m.ensureDaemonLocked()
	if err != nil {
		return nil, err
	}
	return map[string]any{"host": info.Host, "client_id": info.ClientID}, nil
}

func (m *Manager) WarmDaemon() {
	go func() {
		m.startMu.Lock()
		_, err := m.ensureDaemonLocked()
		m.startMu.Unlock()
		if err != nil {
			logging.Warnf("desktop.server", "desktop.server.warm_failed", "Warm admAgent daemon failed", map[string]any{"err": err.Error()})
		}
	}()
}

func (m *Manager) ensureDaemonLocked() (Info, error) {
	if err := m.ensureServerLocked(); err != nil {
		return Info{}, err
	}
	m.mu.Lock()
	if m.leaseClientID == "" {
		m.leaseClientID = NewClientID("")
	}
	id := m.leaseClientID
	var stop chan struct{}
	if m.leaseStop == nil {
		stop = make(chan struct{})
		m.leaseStop = stop
	}
	m.mu.Unlock()
	if stop != nil {
		m.startLeaseHeartbeat(id, stop)
	}
	if err := m.putLease(id); err != nil {
		return Info{}, err
	}
	m.importLegacyConfig()
	m.syncDebugLoggingFromSettings()
	return Info{Host: DefaultEndpointDisplay(), ClientID: id}, nil
}

func (m *Manager) ensureServerLocked() error {
	m.runConfigMigrateLegacy()
	m.ensureConfigValid()

	if m.health() {
		var staleVersion string
		if m.hasSettingsAPI() {
			staleVersion = m.serverStaleVersion()
			if staleVersion == "" {
				return nil
			}
			logging.Warnf("desktop.server", "desktop.server.stale", "Stale admAgent server version detected", map[string]any{
				"reason":         "version_mismatch",
				"server_version": staleVersion,
				"binary_version": m.bundledAgentVersion(),
			})
		} else {
			logging.Warnf("desktop.server", "desktop.server.stale", "Stale admAgent server version detected", map[string]any{
				"reason": "settings_api_missing",
			})
		}

		status, _, err := m.request(http.MethodPost, "/v1/control", map[string]any{"command": "shutdown_if_idle"}, 2*time.Second)
		if err == nil && status == http.StatusOK {
			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				if !m.health() {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
		}
		if m.health() {
			return fmt.Errorf("检测到旧版 admAgent 服务正在运行且仍有活跃工作区，请退出旧版 Agent 服务后重启桌面端")
		}
	}

	m.stopInternal("start")
	agentPath, err := config.AgentBinaryPath()
	if err != nil {
		return err
	}
	if _, err := os.Stat(agentPath); err != nil {
		return fmt.Errorf("未找到 admAgent 工具: %s", agentPath)
	}
	if err := m.spawn(agentPath); err != nil {
		return err
	}
	if !m.waitHealthy(5 * time.Second) {
		m.stopInternal("start_failed")
		return fmt.Errorf("等待 admAgent server 启动超时（5秒），请检查 admAgent 是否正常")
	}
	_, _, _ = m.request(http.MethodPost, "/v1/log/source", map[string]any{
		"desktop_log": logging.Path(),
		"schema":      1,
	}, 3*time.Second)
	return nil
}

func (m *Manager) hasSettingsAPI() bool {
	status, _, err := m.request(http.MethodGet, "/v1/settings", nil, 2*time.Second)
	return err == nil && status != http.StatusNotFound
}

func (m *Manager) putLease(clientID string) error {
	status, raw, err := m.request(http.MethodPut, "/v1/clients/"+clientID+"/lease", map[string]any{"ttl_sec": leaseTTLSeconds}, 5*time.Second)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("续期 Agent 服务租约失败: HTTP %d %s", status, strings.TrimSpace(string(raw)))
	}
	return nil
}

func (m *Manager) startLeaseHeartbeat(id string, stop chan struct{}) {
	go func() {
		ticker := time.NewTicker(leaseHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				if m.exiting.Load() {
					return
				}
				if err := m.putLease(id); err != nil {
					logging.Warnf("desktop.server", "desktop.server.lease_renew_failed", "Lease renewal failed", map[string]any{"err": err.Error()})
					if !m.health() {
						emit(eventServerDied, map[string]any{"reason": "lease_renew_failed"})
					}
				}
			}
		}
	}()
}

func (m *Manager) syncDebugLoggingFromSettings() {
	status, raw, err := m.request(http.MethodGet, "/v1/settings", nil, 5*time.Second)
	if err != nil || status < 200 || status >= 300 {
		return
	}
	var view map[string]any
	if json.Unmarshal(raw, &view) != nil {
		return
	}
	enabled := false
	if dbg, ok := view["debug"].(map[string]any); ok {
		if v, ok := dbg["logging"].(bool); ok {
			enabled = v
		}
	}
	logging.SetDebugEnabled(enabled)
}

func (m *Manager) importLegacyConfig() {
	if m.importDone.Load() {
		return
	}
	path, err := config.ConfigPath()
	if err != nil {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	cfg := map[string]any{}
	if json.Unmarshal(raw, &cfg) != nil {
		return
	}
	hasLegacyAgentFields := false
	for _, key := range []string{"agent_workdirs", "agent_default_provider", "agent_vision_model", "agent_allow_all_tools", "agent_proxy", "agent_lsp_enabled", "agent_project_memory_sync", "agent_browser_enabled", "agent_browser_headless"} {
		if _, ok := cfg[key]; ok {
			hasLegacyAgentFields = true
			break
		}
	}
	if !hasLegacyAgentFields {
		m.importDone.Store(true)
		return
	}
	res, err := m.settingsJSON(http.MethodPost, "/v1/settings/import", map[string]any{
		"source": settingsImportSource,
		"config": cfg,
	})
	if err != nil {
		logging.Warnf("desktop.config", "desktop.config.import_failed", "Legacy config import failed", map[string]any{"err": err.Error()})
		return
	}
	m.importDone.Store(true)
	if imported, _ := res["imported"].(bool); !imported {
		return
	}
}

func (m *Manager) settingsJSON(method, path string, body any) (map[string]any, error) {
	status, raw, err := m.request(method, path, body, 10*time.Second)
	if err != nil {
		return nil, fmt.Errorf("Agent 配置请求失败: %w", err)
	}
	if status < 200 || status >= 300 {
		snippet := strings.TrimSpace(string(raw))
		if r := []rune(snippet); len(r) > 300 {
			snippet = string(r[:300])
		}
		return nil, fmt.Errorf("Agent 配置接口 HTTP %d %s: %s", status, path, snippet)
	}
	if len(raw) == 0 {
		return map[string]any{}, nil
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("解析 Agent 配置响应失败: %w", err)
	}
	return out, nil
}

func parseWorkdirsResponse(res map[string]any) []config.WorkDirEntry {
	out := []config.WorkDirEntry{}
	arr, _ := res["workdirs"].([]any)
	for _, item := range arr {
		obj, _ := item.(map[string]any)
		if obj == nil {
			continue
		}
		path, _ := obj["path"].(string)
		if strings.TrimSpace(path) == "" {
			continue
		}
		isDefault, _ := obj["is_default"].(bool)
		out = append(out, config.WorkDirEntry{Path: path, IsDefault: isDefault})
	}
	return out
}

func (m *Manager) fetchWorkdirs() ([]config.WorkDirEntry, error) {
	res, err := m.settingsJSON(http.MethodGet, "/v1/settings/workdirs", nil)
	if err != nil {
		return nil, err
	}
	return parseWorkdirsResponse(res), nil
}

func (m *Manager) defaultWorkdirFromServer() (string, error) {
	dirs, err := m.fetchWorkdirs()
	if err != nil {
		return "", err
	}
	for _, d := range dirs {
		if d.IsDefault {
			return d.Path, nil
		}
	}
	if len(dirs) > 0 {
		return dirs[0].Path, nil
	}
	return "", nil
}

func (m *Manager) DefaultWorkdir() (string, error) {
	if err := m.EnsureServer(); err != nil {
		return "", err
	}
	return m.defaultWorkdirFromServer()
}

func (m *Manager) CreateWorkspace(path, clientID string) (Info, error) {
	m.startMu.Lock()
	defer m.startMu.Unlock()

	if !m.health() {
		return Info{}, fmt.Errorf("admAgent server 未运行")
	}
	clientID = NewClientID(clientID)
	wsID, err := m.postWorkspace(path, clientID, 10*time.Second)
	if err != nil {
		return Info{}, err
	}
	m.mu.Lock()
	if s := m.sessions[wsID]; s != nil {
		info := Info{Host: DefaultEndpointDisplay(), WorkspaceID: s.WorkspaceID, ClientID: s.ClientID}
		m.mu.Unlock()
		return info, nil
	}
	m.mu.Unlock()
	m.startSSE(wsID, clientID)
	return Info{Host: DefaultEndpointDisplay(), WorkspaceID: wsID, ClientID: clientID}, nil
}

func (m *Manager) Subscribe(workspaceID, clientID string) error {
	if workspaceID == "" {
		return fmt.Errorf("workspace 为空")
	}
	m.mu.Lock()
	if m.active == "" {
		m.active = workspaceID
	}
	if s := m.sessions[workspaceID]; s != nil {
		m.mu.Unlock()
		return nil
	}
	m.mu.Unlock()
	m.startSSE(workspaceID, NewClientID(clientID))
	return nil
}

func (m *Manager) SwitchWorkspace(workspaceID string) error {
	m.mu.Lock()
	if _, ok := m.sessions[workspaceID]; !ok {
		m.mu.Unlock()
		return fmt.Errorf("workspace %s 不存在", workspaceID)
	}
	previous := m.active
	m.active = workspaceID
	candidates := []string{}
	for id := range m.sessions {
		if id != workspaceID && id != previous {
			candidates = append(candidates, id)
		}
	}
	m.mu.Unlock()
	go m.evictIdle(candidates)
	return nil
}

func (m *Manager) Stop(reason string) {
	m.stopInternal(reason)
}

func (m *Manager) stopInternal(reason string) {
	m.mu.Lock()
	sessions := m.sessions
	m.sessions = map[string]*Session{}
	m.active = ""
	child := m.child
	done := m.childDone
	started := m.childStarted
	m.child = nil
	m.childDone = nil
	leaseID := ""
	if isExitReason(reason) {
		leaseID = m.leaseClientID
		m.leaseClientID = ""
		if m.leaseStop != nil {
			close(m.leaseStop)
			m.leaseStop = nil
		}
	}
	m.mu.Unlock()

	clientIDs := make([]string, 0, len(sessions)+1)
	seen := map[string]bool{}
	for _, s := range sessions {
		if s.cancel != nil {
			s.cancel()
		}
		if s.ClientID != "" && !seen[s.ClientID] {
			seen[s.ClientID] = true
			clientIDs = append(clientIDs, s.ClientID)
		}
	}

	if leaseID != "" && !seen[leaseID] {
		clientIDs = append(clientIDs, leaseID)
	}
	if isExitReason(reason) {
		m.gracefulExit(reason, child, done, started, clientIDs)
		return
	}
	m.killOwnedChild(child, done, started, reason)
}

func isExitReason(reason string) bool {
	return reason == "app_exit" || reason == "tray_quit"
}

func leaveSharedServer(status int, err error) bool {
	return err == nil && status == http.StatusConflict
}

func (m *Manager) gracefulExit(reason string, child *exec.Cmd, done chan struct{}, started time.Time, clientIDs []string) {
	owned := child != nil && child.Process != nil
	if !owned && len(clientIDs) == 0 {
		return
	}
	if !m.health() {

		m.killOwnedChild(child, done, started, reason)
		return
	}
	for _, id := range clientIDs {
		_, _, _ = m.request(http.MethodDelete, "/v1/clients/"+id, nil, 800*time.Millisecond)
	}
	status, _, err := m.request(http.MethodPost, "/v1/control", map[string]any{"command": "shutdown_if_idle"}, 1500*time.Millisecond)
	if !owned {

		return
	}
	pid := child.Process.Pid
	uptime := int64(0)
	if !started.IsZero() {
		uptime = time.Since(started).Milliseconds()
	}
	if leaveSharedServer(status, err) {
		logging.Infof("desktop.server", "desktop.server.detach", "Leaving shared admAgent server running", map[string]any{"child_pid": pid, "reason": "other_clients", "uptime_ms": uptime})
		return
	}
	deadline := time.Now().Add(1500 * time.Millisecond)
	for time.Now().Before(deadline) {
		select {
		case <-done:
			logging.Infof("desktop.server", "desktop.server.stop", "Owned admAgent server exited after idle shutdown", map[string]any{"child_pid": pid, "reason": reason, "uptime_ms": uptime})
			return
		default:
			time.Sleep(30 * time.Millisecond)
		}
	}
	m.killOwnedChild(child, done, started, reason)
}

func (m *Manager) killOwnedChild(child *exec.Cmd, done chan struct{}, started time.Time, reason string) {
	if child == nil || child.Process == nil {
		return
	}
	pid := child.Process.Pid
	uptime := int64(0)
	if !started.IsZero() {
		uptime = time.Since(started).Milliseconds()
	}
	select {
	case <-done:
		logging.Errorf("desktop.server", "desktop.server.died", "Owned admAgent server died", map[string]any{"child_pid": pid, "uptime_ms": uptime, "evidence": "child_exit"})
	default:
		logging.Infof("desktop.server", "desktop.server.stop", "Stopping owned admAgent server", map[string]any{"child_pid": pid, "reason": reason, "uptime_ms": uptime})
		platform.KillProcessTree(pid)
	}
}

func (m *Manager) spawn(agentPath string) error {
	cmd := exec.Command(agentPath, "server")
	platform.ConfigureHidden(cmd)
	env := os.Environ()
	env = append(env, "ADM_DESKTOP_LOG="+logging.Path())
	if osPath := os.Getenv("PATH"); osPath != "" {
		env = append(env, "PATH="+osPath)
	}
	if configDir, err := config.AgentConfigDir(); err == nil && os.Getenv("OS") != "Windows_NT" {
		env = append(env, "ADMAGENT_GLOBAL_DATA="+configDir)
	}
	cmd.Env = env
	if cwd, err := config.AgentProcessCwd(); err == nil {
		cmd.Dir = cwd
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 admAgent server 失败: %w", err)
	}
	done := make(chan struct{})
	m.mu.Lock()
	m.child = cmd
	m.childDone = done
	m.childStarted = time.Now()
	m.mu.Unlock()

	go m.pipeLines(stdout, "stdout")
	go m.pipeLines(stderr, "stderr")
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	logging.Infof("desktop.server", "desktop.server.spawn", "Spawned admAgent server", map[string]any{
		"binary_path": agentPath,
		"arg_count":   1,
		"known_flags": []string{"server"},
		"args_hash":   logging.HashForLog(agentPath + " server"),
		"child_pid":   cmd.Process.Pid,
		"log_dir":     filepathDir(logging.Path()),
	})
	return nil
}

func filepathDir(p string) string {
	if i := strings.LastIndexAny(p, `\/`); i >= 0 {
		return p[:i]
	}
	return ""
}

func (m *Manager) pipeLines(r io.Reader, source string) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			continue
		}
		excerpt := []rune(line)
		if len(excerpt) > 500 {
			excerpt = excerpt[:500]
		}
		logging.Emit(logging.Info, "sidecar", "raw.line", "Raw log line", map[string]any{
			"stream": source, "bytes": len(line), "line_hash": logging.HashForLog(line),
			"excerpt": string(excerpt), "sensitive": true, "origin": "sidecar",
		}, nil)
		emit(eventModelLog, map[string]any{"line": "[Agent] " + line, "source": source})
	}
}

func (m *Manager) waitHealthy(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if m.health() {
			return true
		}
		if !m.childAlive() {
			return false
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func (m *Manager) postWorkspace(path, clientID string, timeout time.Duration) (string, error) {
	status, raw, err := m.request(http.MethodPost, "/v1/workspaces", map[string]any{"path": path, "client_id": clientID}, timeout)
	if err != nil {
		return "", fmt.Errorf("创建工作区失败: %w", err)
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("创建工作区失败: HTTP %d", status)
	}
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	if id, _ := body["id"].(string); id != "" {
		return id, nil
	}
	return "default", nil
}

func (m *Manager) startSSE(workspaceID, clientID string) {
	ctx, cancel := context.WithCancel(context.Background())
	m.mu.Lock()
	m.sessions[workspaceID] = &Session{WorkspaceID: workspaceID, ClientID: clientID, cancel: cancel}
	m.mu.Unlock()
	go m.forwardSSE(ctx, workspaceID, clientID)
}

const sharedServerDeathThreshold = 3

func (m *Manager) forwardSSE(ctx context.Context, workspaceID, clientID string) {
	path := fmt.Sprintf("/v1/workspaces/%s/events?client_id=%s&delta=1", workspaceID, clientID)
	sharedUnreachable := 0
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}
		attempt++
		client := HTTPClient(0)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://localhost"+path, nil)
		if err != nil {
			return
		}
		resp, err := client.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if m.ownChildExited() {
				emit(eventServerDied, map[string]any{})
				return
			}

			if !m.childAlive() {
				sharedUnreachable++
				if sharedUnreachable >= sharedServerDeathThreshold {
					logging.Errorf("desktop.server", "desktop.server.died", "Shared admAgent server unreachable", map[string]any{"evidence": "transport_unreachable", "failures": sharedUnreachable})
					emit(eventServerDied, map[string]any{})
					return
				}
			}
			logging.Warnf("desktop.sse", "desktop.sse.disconnect", "Desktop SSE disconnected", map[string]any{"reason": "network", "attempt": attempt, "reconnect_in_ms": 3000, "ws": workspaceID, "err": err.Error()})
			logging.Infof("desktop.sse", "desktop.sse.reconnect", "Desktop SSE reconnecting", map[string]any{"reason": "network", "attempt": attempt, "delay_ms": 3000, "ws": workspaceID})
			time.Sleep(3 * time.Second)
			continue
		}
		sharedUnreachable = 0
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			status := resp.StatusCode
			_ = resp.Body.Close()
			logging.Warnf("desktop.sse", "desktop.sse.disconnect", "Desktop SSE disconnected", map[string]any{"reason": "http_status", "status": status, "attempt": attempt, "reconnect_in_ms": 3000, "ws": workspaceID})
			time.Sleep(3 * time.Second)
			continue
		}
		logging.Infof("desktop.sse", "desktop.sse.connect", "Desktop SSE connected", map[string]any{"ws": workspaceID, "client": clientID, "status": resp.StatusCode, "attempt": attempt})
		m.consumeSSE(ctx, resp.Body, workspaceID)
		_ = resp.Body.Close()
		if ctx.Err() != nil {
			return
		}
		time.Sleep(time.Second)
	}
}

func (m *Manager) consumeSSE(ctx context.Context, body io.Reader, workspaceID string) {
	reader := bufio.NewReaderSize(body, 1024*1024)
	var eventType, data string
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			if data != "" {
				m.dispatchSSE(eventType, data, workspaceID)
			}
			eventType, data = "", ""
			continue
		}
		if strings.HasPrefix(line, "event:") {
			eventType = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		} else if strings.HasPrefix(line, "data:") {
			if data != "" {
				data += "\n"
			}
			data += strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		}
	}
}

func (m *Manager) dispatchSSE(eventType, data, workspaceID string) {
	var payload any
	if err := json.Unmarshal([]byte(data), &payload); err != nil {
		payload = map[string]any{"raw": data}
	}
	if isSubAgentEvent(payload) {
		return
	}
	payload = truncateRunComplete(payload)
	emit(eventSSE, map[string]any{"type": eventType, "data": payload, "workspace_id": workspaceID})
}

func isSubAgentEvent(payload any) bool {
	obj, _ := payload.(map[string]any)
	if obj == nil {
		return false
	}
	if p1, _ := obj["payload"].(map[string]any); p1 != nil {
		if p2, _ := p1["payload"].(map[string]any); p2 != nil {
			if sid, _ := p2["session_id"].(string); strings.Contains(sid, "$$") {
				return true
			}
		}
	}
	return false
}

func truncateRunComplete(payload any) any {
	obj, _ := payload.(map[string]any)
	if obj == nil {
		return payload
	}
	if typ, _ := obj["type"].(string); typ != "run_complete" {
		return payload
	}
	p1, _ := obj["payload"].(map[string]any)
	if p1 == nil {
		return payload
	}
	p2, _ := p1["payload"].(map[string]any)
	if p2 == nil {
		return payload
	}
	text, _ := p2["text"].(string)
	if len([]rune(text)) <= 200000 {
		return payload
	}
	runes := []rune(text)
	total := len(runes)
	head := string(runes[:200000])
	p2["text"] = fmt.Sprintf("%s...[正文过长已截断 %d 字符]", head, total-200000)
	logging.Warnf("desktop.sse", "desktop.sse.truncate", "run_complete text truncated", map[string]any{"len": total})
	return payload
}

func (m *Manager) evictIdle(candidates []string) {
	for _, id := range candidates {
		m.mu.Lock()
		s := m.sessions[id]
		m.mu.Unlock()
		if s == nil {
			continue
		}
		busy := m.workspaceBusy(id)
		if busy {
			continue
		}
		m.mu.Lock()
		cur := m.sessions[id]
		if cur == s && m.active != id {
			delete(m.sessions, id)
			if cur.cancel != nil {
				cur.cancel()
			}
		}
		m.mu.Unlock()
	}
}

func (m *Manager) workspaceBusy(id string) bool {
	status, raw, err := m.request(http.MethodGet, "/v1/workspaces/"+id+"/agent", nil, 2*time.Second)
	if err != nil || status < 200 || status >= 300 {
		return true
	}
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil {
		return true
	}
	if v, ok := obj["is_busy"].(bool); ok {
		return v
	}
	if v, ok := obj["busy"].(bool); ok {
		return v
	}
	return false
}

func (m *Manager) RawRequest(method, path string, body any, timeout time.Duration) (int, []byte, error) {
	return m.request(method, path, body, timeout)
}

func (m *Manager) HTTPRequest(method, path string, body any) (any, error) {
	if !m.health() {
		if !m.childAlive() {
			return nil, fmt.Errorf("admAgent server 未运行")
		}
	}
	method = strings.ToUpper(method)
	started := time.Now()
	reqID := logging.NewID("r")
	route := logging.RouteForLog(path)
	reqTrace := map[string]any{"req": reqID}
	level := logging.Debug
	var requestBytes int
	if body != nil {
		if raw, err := json.Marshal(body); err == nil {
			requestBytes = len(raw)
		}
	}
	logging.Emit(level, "desktop.http", "desktop.http.request", "Desktop HTTP request", map[string]any{
		"req": reqID, "method": method, "route": route, "bytes": requestBytes,
	}, reqTrace)
	status, raw, err := m.requestWithID(method, path, body, 180*time.Second, reqID)
	dur := time.Since(started)
	if err != nil {
		logging.Emit(logging.Warn, "desktop.http", "desktop.http.response", "Desktop HTTP transport failed", map[string]any{
			"req": reqID, "method": method, "route": route, "status": 0, "dur_ms": dur.Milliseconds(), "bytes": 0, "err": err.Error(),
		}, reqTrace)
		return nil, fmt.Errorf("HTTP 请求失败: %w", err)
	}
	responseLevel := level
	if status >= 500 {
		responseLevel = logging.Error
	} else if status >= 400 {
		responseLevel = logging.Warn
	}
	logging.Emit(responseLevel, "desktop.http", "desktop.http.response", "Desktop HTTP response", map[string]any{
		"req": reqID, "method": method, "route": route, "status": status, "dur_ms": dur.Milliseconds(), "bytes": len(raw),
	}, reqTrace)
	switch status {
	case 200, 202:
		if len(raw) == 0 {
			return map[string]any{}, nil
		}
		var v any
		if err := json.Unmarshal(raw, &v); err != nil {
			return map[string]any{}, nil
		}
		return v, nil
	case 204:
		return map[string]any{}, nil
	default:
		snippet := string(raw)
		if len([]rune(snippet)) > 300 {
			snippet = string([]rune(snippet)[:300])
		}
		return nil, fmt.Errorf("HTTP %d %s %s: %s", status, method, path, snippet)
	}
}

func (m *Manager) GetProviders() ([]map[string]any, error) {
	status, raw, err := m.request(http.MethodGet, "/v1/config/providers", nil, 10*time.Second)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("HTTP %d", status)
	}
	var arr []map[string]any
	if err := json.Unmarshal(raw, &arr); err != nil {
		return nil, err
	}
	return arr, nil
}

func (m *Manager) runConfigMigrateLegacy() {
	m.migrateOnce.Do(func() {
		path, err := config.AgentBinaryPath()
		if err != nil {
			return
		}
		if _, err := os.Stat(path); err != nil {
			return
		}
		cmd := exec.Command(path, "config", "migrate-legacy")
		platform.ConfigureHidden(cmd)
		if dir, err := config.AgentConfigDir(); err == nil {
			cmd.Env = append(os.Environ(), "ADMAGENT_GLOBAL_DATA="+dir)
		}
		_ = cmd.Run()
	})
}

func (m *Manager) ensureConfigValid() {
	path, err := config.AgentBinaryPath()
	if err != nil {
		return
	}
	if _, err := os.Stat(path); err != nil {
		return
	}
	cmd := exec.Command(path, "config", "check", "--json")
	platform.ConfigureHidden(cmd)
	if dir, err := config.AgentConfigDir(); err == nil {
		cmd.Env = append(os.Environ(), "ADMAGENT_GLOBAL_DATA="+dir)
	}
	out, err := cmd.Output()
	if err != nil {
		return
	}
	var status map[string]any
	if json.Unmarshal(out, &status) != nil {
		return
	}
	if action, _ := status["action"].(string); action == "restore" {
		restore := exec.Command(path, "config", "restore")
		platform.ConfigureHidden(restore)
		if dir, err := config.AgentConfigDir(); err == nil {
			restore.Env = append(os.Environ(), "ADMAGENT_GLOBAL_DATA="+dir)
		}
		if err := restore.Run(); err == nil {
			emit(eventConfigRestore, map[string]any{"ok": true})
		} else {
			emit(eventConfigRestore, map[string]any{"ok": false, "error": err.Error()})
		}
	}
}

func emit(name string, payload any) {
	app := application.Get()
	if app == nil {
		return
	}
	app.Event.Emit(name, payload)
}
