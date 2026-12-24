package service

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"admgo/internal/config"
	"admgo/internal/logging"
	"admgo/internal/platform"
)

const (
	modelListURL     = "https://adm.tuduoduo.top/model.json"
	modelListCache   = "model_list_cache.json"
	readyProbeWindow = 120 * time.Second
)

type RemoteModel struct {
	ModelID          string  `json:"model_id"`
	ModelURL         string  `json:"model_url"`
	ModelSize        string  `json:"model_size"`
	ModelType        string  `json:"model_type"`
	ModelDescription string  `json:"model_description"`
	NeedRAM          string  `json:"need_ram"`
	SupportTools     bool    `json:"support_tools"`
	SupportReasoning bool    `json:"support_reasoning"`
	SupportImages    bool    `json:"support_images"`
	ModelMmproj      *string `json:"model_mmproj"`
	ModelImages      *string `json:"model_images"`
}

type ModelListCache struct {
	FetchedAt uint64        `json:"fetched_at"`
	Hash      string        `json:"hash"`
	Models    []RemoteModel `json:"models"`
}

type LocalModel struct {
	ModelID string   `json:"model_id"`
	Files   []string `json:"files"`
}

type PartFileProgress struct {
	ModelID      string `json:"model_id"`
	ExistingSize uint64 `json:"existing_size"`
}

type ModelStatus struct {
	Running bool    `json:"running"`
	ModelID *string `json:"model_id"`
	PID     *int    `json:"pid"`
	Port    *uint16 `json:"port"`
}

type modelLaunch struct {
	modelID       string
	params        config.LaunchParams
	supportImages bool
	modelFilename string
}

type ModelService struct {
	mu             sync.Mutex
	startMu        sync.Mutex
	runningPID     int
	runningModelID string
	runningPort    uint16
	downloads      map[string]uint8
	phases         map[string]string
	stopIntent     bool
	exiting        bool
	startedAt      time.Time
	lastLaunch     modelLaunch
	lastAutoStart  time.Time
}

func NewModelService() *ModelService {
	return &ModelService{downloads: map[string]uint8{}, phases: map[string]string{}}
}

func validModelID(modelID string) bool {
	if modelID == "" || modelID != strings.TrimSpace(modelID) || modelID == "." || modelID == ".." {
		return false
	}
	if strings.ContainsAny(modelID, `/\`) {
		return false
	}
	return filepath.Base(modelID) == modelID
}

func (s *ModelService) Shutdown() {
	s.mu.Lock()
	pid := s.runningPID
	s.stopIntent = true
	s.exiting = true
	s.runningPID = 0
	s.runningModelID = ""
	s.runningPort = 0
	s.mu.Unlock()
	if pid != 0 {
		platform.KillProcessTree(pid)
	}
	platform.KillProcessByName("llama-server.exe")
	platform.KillProcessByName("llama-server")
}

func (s *ModelService) ScanLocalModels() ([]LocalModel, error) {
	dir, err := config.ModelsDir()
	if err != nil {
		return nil, err
	}
	out := []LocalModel{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	for _, e := range entries {
		path := filepath.Join(dir, e.Name())
		if e.IsDir() {
			files := []string{}
			sub, err := os.ReadDir(path)
			if err != nil {
				continue
			}
			for _, f := range sub {
				if f.IsDir() || strings.HasSuffix(f.Name(), ".part") {
					continue
				}
				files = append(files, f.Name())
			}
			if len(files) > 0 {
				out = append(out, LocalModel{ModelID: e.Name(), Files: files})
			}
		} else if strings.EqualFold(filepath.Ext(e.Name()), ".gguf") {
			out = append(out, LocalModel{ModelID: strings.TrimSuffix(e.Name(), filepath.Ext(e.Name())), Files: []string{e.Name()}})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModelID < out[j].ModelID })
	return out, nil
}

func (s *ModelService) ScanPartFiles() ([]PartFileProgress, error) {
	dir, err := config.ModelsDir()
	if err != nil {
		return nil, err
	}
	out := []PartFileProgress{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out, nil
	}
	for _, e := range entries {
		path := filepath.Join(dir, e.Name())
		if e.IsDir() {
			sub, err := os.ReadDir(path)
			if err != nil {
				continue
			}
			for _, f := range sub {
				if f.IsDir() || !strings.HasSuffix(f.Name(), ".part") {
					continue
				}
				st, err := f.Info()
				if err != nil {
					continue
				}
				out = append(out, PartFileProgress{ModelID: e.Name(), ExistingSize: uint64(st.Size())})
			}
		} else if strings.HasSuffix(e.Name(), ".part") {
			st, err := e.Info()
			if err != nil {
				continue
			}
			id := strings.TrimSuffix(e.Name(), ".part")
			id = strings.TrimSuffix(id, ".gguf")
			out = append(out, PartFileProgress{ModelID: id, ExistingSize: uint64(st.Size())})
		}
	}
	return out, nil
}

func (s *ModelService) cachePath() (string, error) {
	dir, err := config.DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, modelListCache), nil
}

func (s *ModelService) GetCachedModelList() (*ModelListCache, error) {
	path, err := s.cachePath()
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil
	}
	var cache ModelListCache
	if json.Unmarshal(raw, &cache) != nil {
		return nil, nil
	}
	return &cache, nil
}

func (s *ModelService) FetchModelList() ([]RemoteModel, error) {
	cache, _ := s.GetCachedModelList()
	timeout := 30 * time.Second
	if cache != nil {
		timeout = 10 * time.Second
	}
	client := &http.Client{Timeout: timeout}
	resp, err := client.Get(modelListURL)
	if err != nil {
		if cache != nil {
			return cache.Models, nil
		}
		return nil, fmt.Errorf("获取模型列表失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if cache != nil {
			return cache.Models, nil
		}
		return nil, fmt.Errorf("服务器返回错误状态码: %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		if cache != nil {
			return cache.Models, nil
		}
		return nil, fmt.Errorf("读取响应文本失败: %w", err)
	}
	var models []RemoteModel
	if err := json.Unmarshal(raw, &models); err != nil {
		if cache != nil {
			return cache.Models, nil
		}
		return nil, fmt.Errorf("解析模型列表失败: %w", err)
	}
	if len(models) == 0 && cache != nil && len(cache.Models) > 0 {
		return cache.Models, nil
	}
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:])
	if cache != nil && cache.Hash == hash {
		return models, nil
	}
	path, err := s.cachePath()
	if err == nil {
		newCache := ModelListCache{FetchedAt: uint64(time.Now().Unix()), Hash: hash, Models: models}
		if encoded, err := json.Marshal(newCache); err == nil {
			_ = os.WriteFile(path, encoded, 0o644)
		}
	}
	return models, nil
}

func (s *ModelService) DownloadModel(modelID, modelURL string, modelMmproj *string, modelType string) error {
	if !validModelID(modelID) {
		return fmt.Errorf("非法模型 ID: %s", modelID)
	}
	s.mu.Lock()
	if _, exists := s.downloads[modelID]; exists {
		s.mu.Unlock()
		return fmt.Errorf("该模型正在下载中，请勿重复点击")
	}
	s.downloads[modelID] = 0
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.downloads, modelID)
		delete(s.phases, modelID)
		s.mu.Unlock()
	}()

	modelsDir, err := config.ModelsDir()
	if err != nil {
		return err
	}
	modelDir := filepath.Join(modelsDir, modelID)
	if err := os.MkdirAll(modelDir, 0o755); err != nil {
		return fmt.Errorf("创建模型目录失败: %w", err)
	}
	modelURL = strings.ReplaceAll(modelURL, "https://huggingface.co/", "https://hf-mirror.com/")
	filename := filepath.Base(strings.Split(modelURL, "?")[0])
	if filename == "." || filename == "/" || filename == "" {
		filename = modelID
	}
	finalPath := filepath.Join(modelDir, filename)
	partPath := finalPath + ".part"
	client := &http.Client{}
	if err := downloadWithResume(client, modelURL, finalPath, partPath, func(progress uint8, downloaded, total uint64) {
		s.mu.Lock()
		s.downloads[modelID] = progress
		s.mu.Unlock()
		emitEvent("download-progress", map[string]any{"model_id": modelID, "progress": progress, "downloaded": downloaded, "total": total, "type": "model"})
	}); err != nil {
		return err
	}
	emitEvent("download-complete", map[string]any{"model_id": modelID, "type": "model"})

	if modelType == "视觉多模态理解" && modelMmproj != nil && strings.TrimSpace(*modelMmproj) != "" {
		s.mu.Lock()
		s.phases[modelID] = "mmproj"
		s.mu.Unlock()
		url := strings.ReplaceAll(*modelMmproj, "https://huggingface.co/", "https://hf-mirror.com/")
		mmName := filepath.Base(strings.Split(url, "?")[0])
		mmFinal := filepath.Join(modelDir, mmName)
		mmPart := mmFinal + ".part"
		emitEvent("download-progress", map[string]any{"model_id": modelID, "progress": 0, "downloaded": 0, "total": 0, "type": "mmproj"})
		if err := downloadWithResume(client, url, mmFinal, mmPart, func(progress uint8, downloaded, total uint64) {
			emitEvent("download-progress", map[string]any{"model_id": modelID, "progress": progress, "downloaded": downloaded, "total": total, "type": "mmproj"})
		}); err != nil {
			return err
		}
		emitEvent("download-complete", map[string]any{"model_id": modelID, "type": "mmproj"})
	}
	return nil
}

func downloadWithResume(client *http.Client, url, finalPath, partPath string, onProgress func(uint8, uint64, uint64)) error {
	if st, err := os.Stat(finalPath); err == nil && st.Size() > 0 {
		_ = os.Remove(partPath)
		onProgress(100, uint64(st.Size()), uint64(st.Size()))
		return nil
	}
	var existing uint64
	if st, err := os.Stat(partPath); err == nil {
		existing = uint64(st.Size())
	}
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "*/*")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
	if existing > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", existing))
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("下载请求失败: %w", err)
	}
	defer resp.Body.Close()
	if existing > 0 && resp.StatusCode != http.StatusPartialContent {
		_ = os.Remove(partPath)
		return fmt.Errorf("续传失败 (HTTP %d), 请重新下载", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("下载失败，HTTP 状态码: %d", resp.StatusCode)
	}
	var total uint64
	if existing > 0 {
		if cr := resp.Header.Get("Content-Range"); cr != "" {
			if i := strings.LastIndex(cr, "/"); i >= 0 {
				total, _ = strconv.ParseUint(strings.TrimSpace(cr[i+1:]), 10, 64)
			}
		}
	}
	if total == 0 {
		total = uint64(resp.ContentLength)
	}
	flags := os.O_CREATE | os.O_WRONLY
	if existing > 0 {
		flags |= os.O_APPEND
	} else {
		flags |= os.O_TRUNC
	}
	f, err := os.OpenFile(partPath, flags, 0o644)
	if err != nil {
		return fmt.Errorf("创建文件失败: %w", err)
	}
	downloaded := existing
	buf := make([]byte, 64*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := f.Write(buf[:n]); err != nil {
				_ = f.Close()
				return fmt.Errorf("写入文件失败: %w", err)
			}
			downloaded += uint64(n)
			progress := uint8(0)
			if total > 0 {
				progress = uint8(float64(downloaded) / float64(total) * 100)
				if progress > 99 {
					progress = 99
				}
			}
			onProgress(progress, downloaded, total)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = f.Close()
			return fmt.Errorf("下载数据读取失败: %w", readErr)
		}
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	_ = f.Close()
	if err := os.Rename(partPath, finalPath); err != nil {
		return fmt.Errorf("重命名文件失败: %w", err)
	}
	onProgress(100, downloaded, total)
	return nil
}

func (s *ModelService) StartModel(modelID string, params config.LaunchParams, supportImages bool, modelFilename *string) error {
	if !validModelID(modelID) {
		return fmt.Errorf("非法模型 ID: %s", modelID)
	}
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.runningPID != 0 || s.exiting {
		s.mu.Unlock()
		if s.exiting {
			return fmt.Errorf("应用正在退出")
		}
		return fmt.Errorf("已有模型在运行，请先停止")
	}
	s.mu.Unlock()

	serverPath, err := config.LlamaServerPath()
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" && !platform.CheckVCRedist() {
		return fmt.Errorf("系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll 等），无法启动 llama-server。请先安装 VC++ 2015-2022 运行库")
	}
	modelsDir, err := config.ModelsDir()
	if err != nil {
		return err
	}
	modelDir := filepath.Join(modelsDir, modelID)
	modelPath := ""
	if modelFilename != nil && strings.TrimSpace(*modelFilename) != "" {
		modelPath = filepath.Join(modelDir, *modelFilename)
	} else {
		entries, _ := os.ReadDir(modelDir)
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".gguf") {
				continue
			}
			if strings.Contains(strings.ToLower(e.Name()), "mmproj") {
				continue
			}
			modelPath = filepath.Join(modelDir, e.Name())
			break
		}
	}
	if modelPath == "" {
		return fmt.Errorf("未找到模型文件: %s", modelDir)
	}

	args := []string{"-m", modelPath}
	if supportImages {
		if entries, err := os.ReadDir(modelDir); err == nil {
			for _, e := range entries {
				name := strings.ToLower(e.Name())
				if !e.IsDir() && strings.Contains(name, "mmproj") && strings.HasSuffix(name, ".gguf") {
					args = append(args, "--mmproj", filepath.Join(modelDir, e.Name()))
					break
				}
			}
		}
	}
	if params.Reasoning != nil {
		r := strings.TrimSpace(*params.Reasoning)
		if r == "on" || r == "off" {
			args = append(args, "--reasoning", r)
		}
	}
	if params.CtxSize != nil && *params.CtxSize > 0 {
		args = append(args, "-c", strconv.Itoa(*params.CtxSize))
	}
	if params.Temperature != nil && *params.Temperature >= 0 && *params.Temperature <= 2 {
		args = append(args, "--temp", strconv.FormatFloat(*params.Temperature, 'f', -1, 64))
	}
	if params.MultiGPU {
		split := "layer"
		if params.SplitMode != nil && strings.TrimSpace(*params.SplitMode) != "" {
			split = strings.TrimSpace(*params.SplitMode)
		}
		args = append(args, "--split-mode", split)
		if params.TensorSplit != nil && strings.TrimSpace(*params.TensorSplit) != "" {
			args = append(args, "--tensor-split", strings.TrimSpace(*params.TensorSplit))
		}
		if (split == "row" || split == "none") && params.MainGPU != nil {
			args = append(args, "--main-gpu", strconv.Itoa(*params.MainGPU))
		}
	}
	if params.Device != nil && strings.TrimSpace(*params.Device) != "" {
		args = append(args, "--device", strings.TrimSpace(*params.Device))
	}
	if strings.Contains(strings.ToLower(modelID), "mtp") {
		args = append(args, "--spec-draft-n-max", "2", "--spec-type", "draft-mtp")
	}
	port := config.DefaultPort
	if params.Port != nil && *params.Port != 0 {
		port = int(*params.Port)
	}
	host := "127.0.0.1"
	if params.Host != nil && strings.TrimSpace(*params.Host) != "" {
		host = strings.TrimSpace(*params.Host)
	}
	args = append(args, "--port", strconv.Itoa(port), "--host", host, "--verbose")

	cmd := exec.Command(serverPath, args...)
	platform.ConfigureHidden(cmd)
	if dir, err := config.LlamaCppDir(); err == nil {
		cmd.Dir = dir
	}
	applyLlamaCppEnv(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 llama-server 失败: %w", err)
	}
	pid := cmd.Process.Pid
	filename := ""
	if modelFilename != nil {
		filename = *modelFilename
	}
	s.mu.Lock()
	s.runningPID = pid
	s.runningModelID = modelID
	s.runningPort = uint16(port)
	s.stopIntent = false
	s.startedAt = time.Now()
	s.lastLaunch = modelLaunch{modelID: modelID, params: params, supportImages: supportImages, modelFilename: filename}
	s.mu.Unlock()

	go s.pipeModelLog(stdout, modelID, "stdout")
	go s.pipeModelLog(stderr, modelID, "stderr")
	emitEvent("model-started", map[string]any{"model_id": modelID, "port": port})
	logging.Infof("model", "model.start", "Local model started", map[string]any{"model": modelID, "port": port})

	go func() {
		err := cmd.Wait()
		s.mu.Lock()
		stopIntent := s.stopIntent
		started := s.startedAt
		current := s.runningPID == pid
		if current {
			s.runningPID = 0
			s.runningModelID = ""
			s.runningPort = 0
		}
		s.mu.Unlock()
		if !current {
			return
		}
		exitCode := 0
		if err != nil {
			if ee, ok := err.(*exec.ExitError); ok {
				exitCode = ee.ExitCode()
			}
		}
		if stopIntent {
			emitEvent("model-stopped", map[string]any{"model_id": modelID})
			return
		}
		if time.Since(started) < readyProbeWindow {
			emitEvent("model-error", map[string]any{"model_id": modelID, "error": "推理引擎进程异常退出", "exit_code": exitCode, "port_busy": false})
			return
		}
		s.mu.Lock()
		launch := s.lastLaunch
		canRestart := !s.exiting && launch.modelID != "" && (s.lastAutoStart.IsZero() || time.Since(s.lastAutoStart) >= 10*time.Minute)
		if canRestart {
			s.lastAutoStart = time.Now()
		}
		s.mu.Unlock()

		reason := "进程退出"
		if exitCode != 0 {
			reason = fmt.Sprintf("进程退出（exit %d）", exitCode)
		}
		emitEvent("model-crashed", map[string]any{"model_id": modelID, "exit_code": exitCode, "reason": reason, "auto_restart": canRestart})
		logging.Errorf("model", "model.crash", "Local model crashed", map[string]any{"model": modelID, "exit_code": exitCode, "auto_restart": canRestart})
		if canRestart {
			go func() {
				time.Sleep(2 * time.Second)
				var filename *string
				if launch.modelFilename != "" {
					filename = &launch.modelFilename
				}
				if err := s.StartModel(launch.modelID, launch.params, launch.supportImages, filename); err != nil {
					emitEvent("model-error", map[string]any{"model_id": launch.modelID, "error": "自动重启失败: " + err.Error(), "exit_code": exitCode, "port_busy": false})
					logging.Errorf("model", "model.restart_failed", "Local model auto restart failed", map[string]any{"model": launch.modelID, "error": err.Error()})
				}
			}()
		}
	}()
	return nil
}

func (s *ModelService) pipeModelLog(r io.Reader, modelID, source string) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			continue
		}
		emitEvent("model-log", map[string]any{"model_id": modelID, "line": line, "source": source})
	}
}

func (s *ModelService) StopModel() error {
	s.mu.Lock()
	pid := s.runningPID
	modelID := s.runningModelID
	if pid == 0 {
		s.mu.Unlock()
		return fmt.Errorf("没有正在运行的模型")
	}
	s.stopIntent = true
	s.runningPID = 0
	s.runningModelID = ""
	s.runningPort = 0
	s.mu.Unlock()
	platform.KillProcessTree(pid)
	emitEvent("model-stopped", map[string]any{"model_id": modelID})
	return nil
}

func (s *ModelService) GetModelStatus() ModelStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := ModelStatus{Running: s.runningPID != 0}
	if s.runningPID != 0 {
		pid := s.runningPID
		id := s.runningModelID
		port := s.runningPort
		st.PID = &pid
		st.ModelID = &id
		st.Port = &port
	}
	return st
}

func (s *ModelService) IsModelRunning() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.runningPID != 0
}

func (s *ModelService) GetDownloadingModels() map[string]uint8 {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]uint8{}
	for k, v := range s.downloads {
		out[k] = v
	}
	return out
}

func (s *ModelService) GetDownloadingPhases() map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]string{}
	for k, v := range s.phases {
		out[k] = v
	}
	return out
}

func (s *ModelService) DeleteLocalModel(modelID string) error {
	if !validModelID(modelID) {
		return fmt.Errorf("非法模型 ID: %s", modelID)
	}
	s.mu.Lock()
	running := s.runningModelID == modelID && s.runningPID != 0
	s.mu.Unlock()
	if running {
		return fmt.Errorf("模型正在运行中，请先关闭后再删除")
	}
	dir, err := config.ModelsDir()
	if err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(dir, modelID)); err != nil {
		return fmt.Errorf("删除模型目录失败: %w", err)
	}
	_ = os.Remove(filepath.Join(dir, modelID+".gguf"))
	return nil
}

func emitEvent(name string, payload any) {
	app := application.Get()
	if app == nil {
		return
	}
	app.Event.Emit(name, payload)
}
