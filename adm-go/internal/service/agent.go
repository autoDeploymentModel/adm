package service

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"admgo/internal/agent"
)

type AgentService struct {
	agent *agent.Manager
}

func NewAgentService(m *agent.Manager) *AgentService {
	return &AgentService{agent: m}
}

func (s *AgentService) CreateWorkspace(path, clientID string) (agent.Info, error) {
	return s.agent.CreateWorkspace(path, clientID)
}

func (s *AgentService) SwitchWorkspace(workspaceID string) error {
	return s.agent.SwitchWorkspace(workspaceID)
}

func (s *AgentService) StopAgentServer() error {
	s.agent.Stop("user_stop")
	return nil
}

func (s *AgentService) AgentHTTPRequest(method, path string, body any) (any, error) {
	return s.agent.HTTPRequest(method, path, body)
}

func (s *AgentService) AgentSubscribeEvents(workspaceID, clientID string) error {
	return s.agent.Subscribe(workspaceID, clientID)
}

func (s *AgentService) CheckAdmAgent() agent.AdmAgentInfo {
	return s.agent.CheckBinary()
}

func (s *AgentService) GetAdmAgentVersion() (*string, error) {
	return s.agent.Version()
}

func (s *AgentService) EnsureAgentServer() (map[string]any, error) {
	return s.agent.EnsureAgentServer()
}

func (s *AgentService) ReadProjectMemory(workspaceID string) (any, error) {
	dataDir, err := s.workspaceDataDir(workspaceID)
	if err != nil || dataDir == "" {
		return []any{}, nil
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, "project_memory.json"))
	if err != nil {
		return []any{}, nil
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return []any{}, nil
	}
	return v, nil
}

func (s *AgentService) UpdateProjectMemory(workspaceID string, anchors []map[string]any) error {
	dataDir, err := s.workspaceDataDir(workspaceID)
	if err != nil {
		return err
	}
	if dataDir == "" {
		return fmt.Errorf("workspace data_dir 为空")
	}
	now := time.Now().Unix()
	seen := map[string]bool{}
	out := make([]map[string]any, 0, len(anchors))
	for _, item := range anchors {
		kind, _ := item["kind"].(string)
		if kind != "constraint" && kind != "decision" {
			continue
		}
		value, _ := item["value"].(string)
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		key, _ := item["key"].(string)
		key = strings.TrimSpace(key)
		if key == "" {
			key = kind + ":" + value
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		o := map[string]any{"kind": kind, "key": key, "value": value}
		if why, _ := item["why"].(string); strings.TrimSpace(why) != "" {
			o["why"] = strings.TrimSpace(why)
		}
		if src, _ := item["source"].(string); strings.TrimSpace(src) != "" {
			o["source"] = strings.TrimSpace(src)
		}
		o["updated_at"] = now
		out = append(out, o)
	}
	raw, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(dataDir, "project_memory.json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	_ = os.Remove(path)
	return os.Rename(tmp, path)
}

func (s *AgentService) workspaceDataDir(workspaceID string) (string, error) {
	if workspaceID == "" {
		return "", fmt.Errorf("workspace_id 为空")
	}
	v, err := s.agent.HTTPRequest(http.MethodGet, "/v1/workspaces/"+workspaceID, nil)
	if err != nil {
		return "", err
	}
	obj, _ := v.(map[string]any)
	if obj == nil {
		return "", fmt.Errorf("workspace 响应异常")
	}
	dir, _ := obj["data_dir"].(string)
	return dir, nil
}

func slugifyProvider(name string) string {
	var b strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z':
			b.WriteRune(r)
		case r >= 'A' && r <= 'Z':
			b.WriteRune(r + ('a' - 'A'))
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "cloud"
	}
	return b.String()
}

func (s *AgentService) ensureServer() error {
	return s.agent.EnsureServer()
}

func (s *AgentService) AddCloudProvider(input map[string]any) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	name, _ := input["name"].(string)
	key := slugifyProvider(name)
	if err := s.putCloudProvider(key, input); err != nil {
		return nil, err
	}
	return map[string]any{"key": key, "success": true}, nil
}

func cloudProviderView(item map[string]any) (map[string]any, bool) {
	key, _ := item["key"].(string)
	if key == "" || key == "local" {
		return nil, false
	}
	name, _ := item["name"].(string)
	if name == "" {
		name = key
	}
	baseURL, _ := item["base_url"].(string)
	apiKey, _ := item["api_key"].(string)
	ctxSize := numberValue(item["ctx_size"])
	if ctxSize == 0 {
		ctxSize = numberValue(item["context_window"])
	}
	modelID, _ := item["model_id"].(string)
	supportsImages, _ := item["supports_images"].(bool)
	canReason, _ := item["can_reason"].(bool)
	return map[string]any{
		"key":             key,
		"name":            name,
		"base_url":        baseURL,
		"api_key":         apiKey,
		"context_window":  ctxSize,
		"model_id":        modelID,
		"supports_images": supportsImages,
		"can_reason":      canReason,
	}, true
}

func (s *AgentService) ListCloudProviders() ([]map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	list, err := s.agent.GetProviders()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(list))
	for _, item := range list {
		if view, ok := cloudProviderView(item); ok {
			out = append(out, view)
		}
	}
	return out, nil
}

func (s *AgentService) UpdateCloudProvider(key string, input map[string]any) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	if err := s.putCloudProvider(key, input); err != nil {
		return nil, err
	}
	return map[string]any{"key": key, "success": true}, nil
}

func (s *AgentService) putCloudProvider(key string, input map[string]any) error {
	modelID, _ := input["model_id"].(string)
	modelID = strings.TrimSpace(modelID)
	if modelID == "" {
		return fmt.Errorf("模型ID不能为空")
	}
	body := map[string]any{
		"name":            input["name"],
		"base_url":        input["base_url"],
		"api_key":         input["api_key"],
		"model_id":        modelID,
		"ctx_size":        input["context_window"],
		"supports_images": input["supports_images"],
		"can_reason":      input["can_reason"],
	}
	return s.mustOK(http.MethodPut, "/v1/config/providers/"+key, body)
}

func (s *AgentService) DeleteCloudProvider(key string) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	if err := s.mustOK(http.MethodDelete, "/v1/config/providers/"+key, nil); err != nil {
		return nil, err
	}
	return map[string]any{"key": key, "success": true}, nil
}

func (s *AgentService) LLMPoolAuthStart(input map[string]any) (any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	baseURL, _ := input["base_url"].(string)
	name, _ := input["name"].(string)
	return s.agent.HTTPRequest(http.MethodPost, "/v1/config/llmpool/authorize", map[string]any{
		"base_url": baseURL,
		"name":     name,
	})
}

func (s *AgentService) LLMPoolAuthStatus(flowID string) (any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	flowID = strings.TrimSpace(flowID)
	if flowID == "" {
		return nil, fmt.Errorf("flow_id 不能为空")
	}
	return s.agent.HTTPRequest(http.MethodGet, "/v1/config/llmpool/authorize/"+flowID, nil)
}

func (s *AgentService) LLMPoolAuthCancel(flowID string) (any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	flowID = strings.TrimSpace(flowID)
	if flowID == "" {
		return nil, fmt.Errorf("flow_id 不能为空")
	}
	return s.agent.HTTPRequest(http.MethodPost, "/v1/config/llmpool/authorize/"+flowID+"/cancel", nil)
}

func (s *AgentService) LLMPoolAuthRevoke() (any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	return s.agent.HTTPRequest(http.MethodPost, "/v1/config/llmpool/revoke", nil)
}

func (s *AgentService) ProbeModelsEndpoint(baseURL, apiKey string) ([]string, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return nil, fmt.Errorf("Base URL 不能为空")
	}
	req, err := http.NewRequest(http.MethodGet, base+"/models", nil)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(apiKey) != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("请求模型列表失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var raw any
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, fmt.Errorf("响应不是 OpenAI 兼容的模型列表")
	}
	items, _ := raw.([]any)
	if obj, isObj := raw.(map[string]any); isObj {
		items, _ = obj["data"].([]any)
	}
	if items == nil {
		return nil, fmt.Errorf("响应不是 OpenAI 兼容的模型列表")
	}
	out := []string{}
	for _, item := range items {
		switch v := item.(type) {
		case string:
			if v != "" {
				out = append(out, v)
			}
		case map[string]any:
			if id, _ := v["id"].(string); id != "" {
				out = append(out, id)
			}
		}
	}
	return out, nil
}

func (s *AgentService) ListMcpServers() ([]map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	status, raw, err := s.agentHTTPStatus(http.MethodGet, "/v1/config/mcp", nil)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("HTTP %d", status)
	}
	var arr []map[string]any
	if json.Unmarshal(raw, &arr) != nil {
		return []map[string]any{}, nil
	}
	return arr, nil
}

func (s *AgentService) AddMcpServer(input map[string]any) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	return s.putMcp(input, "")
}

func (s *AgentService) UpdateMcpServer(originalName string, input map[string]any) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	return s.putMcp(input, originalName)
}

func (s *AgentService) putMcp(input map[string]any, originalName string) (map[string]any, error) {
	body := map[string]any{
		"original_name": originalName,
		"name":          input["name"],
		"type":          input["type"],
		"command":       input["command"],
		"args":          input["args"],
		"env":           input["env"],
		"url":           input["url"],
		"headers":       input["headers"],
		"timeout":       input["timeout"],
		"disabled":      input["disabled"],
	}
	if err := s.mustOK(http.MethodPut, "/v1/config/mcp", body); err != nil {
		return nil, err
	}
	return map[string]any{"name": input["name"], "success": true}, nil
}

func (s *AgentService) DeleteMcpServer(name string) (map[string]any, error) {
	if err := s.ensureServer(); err != nil {
		return nil, err
	}
	if err := s.mustOK(http.MethodPost, "/v1/config/mcp/remove", map[string]any{"name": name}); err != nil {
		return nil, err
	}
	return map[string]any{"name": name, "success": true}, nil
}

func (s *AgentService) mustOK(method, path string, body any) error {
	status, raw, err := s.agentHTTPStatus(method, path, body)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("HTTP %d %s", status, string(raw))
	}
	return nil
}

func (s *AgentService) agentHTTPStatus(method, path string, body any) (int, []byte, error) {
	return s.agent.RawRequest(method, path, body, 15*time.Second)
}

func numberValue(v any) uint64 {
	switch n := v.(type) {
	case float64:
		return uint64(n)
	case int:
		return uint64(n)
	case json.Number:
		u, _ := n.Int64()
		return uint64(u)
	case string:
		var u uint64
		_, _ = fmt.Sscanf(strings.TrimSpace(n), "%d", &u)
		return u
	default:
		return 0
	}
}
