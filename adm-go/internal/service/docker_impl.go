package service

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"admgo/internal/config"
	"admgo/internal/logging"
	"admgo/internal/platform"
)

const (
	dockerImagePort     = 64646
	dockerTTSPort       = 50000
	dockerImageInternal = 8188
	dockerTTSInternal   = 50000
)

type dockerKind struct {
	image bool
}

func dockerKindFromType(modelType string) dockerKind {
	t := strings.TrimSpace(modelType)
	if strings.Contains(t, "语音") || strings.Contains(strings.ToUpper(t), "TTS") {
		return dockerKind{image: false}
	}
	return dockerKind{image: true}
}

func (k dockerKind) hostPort() uint16 {
	if k.image {
		return dockerImagePort
	}
	return dockerTTSPort
}

func (k dockerKind) containerPort() uint16 {
	if k.image {
		return dockerImageInternal
	}
	return dockerTTSInternal
}

func (k dockerKind) dataSubdir() string {
	if k.image {
		return "comfyui"
	}
	return "cosyvoice"
}

func (k dockerKind) mounts() [][2]string {
	if k.image {
		return [][2]string{{"output", "/opt/ComfyUI/output"}, {"input", "/opt/ComfyUI/input"}, {"user", "/opt/ComfyUI/user"}}
	}
	return [][2]string{{"data", "/data"}}
}

func (k dockerKind) healthPath() string {
	if k.image {
		return "/"
	}
	return "/health"
}

func (k dockerKind) label() string {
	if k.image {
		return "ComfyUI"
	}
	return "语音服务"
}

func dockerCLI() (string, error) {
	path, err := exec.LookPath("docker")
	if err != nil {
		return "", fmt.Errorf("未检测到 Docker，请先安装 Docker Desktop（https://www.docker.com/products/docker-desktop/）")
	}
	return path, nil
}

func (d *DockerService) CheckDockerEnv() map[string]any {
	env := map[string]any{
		"platform":           runtime.GOOS,
		"installed":          false,
		"version":            "",
		"daemon_running":     false,
		"supported":          false,
		"unsupported_reason": "",
	}
	path, err := dockerCLI()
	if err != nil {
		env["unsupported_reason"] = "未安装 Docker Desktop"
		return env
	}
	env["installed"] = true
	cmd := exec.Command(path, "--version")
	platform.ConfigureHidden(cmd)
	if out, err := cmd.Output(); err == nil {
		env["version"] = strings.TrimSpace(string(out))
	}
	infoCmd := exec.Command(path, "info", "--format", "{{.ServerVersion}}")
	platform.ConfigureHidden(infoCmd)
	if out, err := infoCmd.Output(); err == nil && strings.TrimSpace(string(out)) != "" {
		env["daemon_running"] = true
	}
	if _, err := exec.LookPath("nvidia-smi"); err != nil {
		env["unsupported_reason"] = "未检测到可用的 NVIDIA 显卡驱动"
		return env
	}
	env["supported"] = true
	return env
}

func (d *DockerService) CheckDockerImage(image string) bool {
	if strings.TrimSpace(image) == "" {
		return false
	}
	cmd := exec.Command("docker", "image", "inspect", image)
	platform.ConfigureHidden(cmd)
	return cmd.Run() == nil
}

func (d *DockerService) GetDockerTasks() map[string]DockerTask {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := map[string]DockerTask{}
	for k, v := range d.tasks {
		out[k] = *v
	}
	return out
}

func (d *DockerService) RunningStatus() (bool, string, uint16) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.runningModelID != "", d.runningModelID, d.runningPort
}

func (d *DockerService) setTask(modelID, stage string, progress uint8, message string) {
	d.mu.Lock()
	d.tasks[modelID] = &DockerTask{Stage: stage, Progress: progress, Message: message}
	d.mu.Unlock()
	emitEvent("docker-progress", map[string]any{"model_id": modelID, "stage": stage, "progress": progress, "message": message})
}

func (d *DockerService) clearTask(modelID string) {
	d.mu.Lock()
	delete(d.tasks, modelID)
	d.mu.Unlock()
}

func (d *DockerService) beginCancel(modelID string) *dockerCancel {
	c := &dockerCancel{}
	d.mu.Lock()
	d.cancels[modelID] = c
	d.mu.Unlock()
	return c
}

func (d *DockerService) endCancel(modelID string) {
	d.mu.Lock()
	delete(d.cancels, modelID)
	d.mu.Unlock()
}

func (d *DockerService) isCancelled(modelID string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	c := d.cancels[modelID]
	return c != nil && c.flag
}

func (d *DockerService) setCancelCmd(modelID string, cmd *exec.Cmd) {
	d.mu.Lock()
	if c := d.cancels[modelID]; c != nil {
		c.cmd = cmd
	}
	d.mu.Unlock()
}

func (d *DockerService) SetupDockerModel(modelID, image string) error {
	d.beginCancel(modelID)
	defer d.endCancel(modelID)
	if strings.TrimSpace(image) == "" {
		return fmt.Errorf("镜像地址为空")
	}
	if _, err := dockerCLI(); err != nil {
		return err
	}
	d.setTask(modelID, "engine", 5, "正在检查 Docker 引擎…")
	if err := d.waitDaemon(modelID, 180*time.Second); err != nil {
		return err
	}
	if d.CheckDockerImage(image) {
		d.setTask(modelID, "done", 100, "镜像已存在")
		d.clearTask(modelID)
		return nil
	}
	if err := d.checkNvidiaRuntime(); err != nil {
		d.clearTask(modelID)
		return err
	}
	if err := d.pullImage(modelID, image); err != nil {
		d.clearTask(modelID)
		return err
	}
	emitEvent("docker-progress", map[string]any{"model_id": modelID, "stage": "done", "progress": 100, "message": "镜像已就绪"})
	d.clearTask(modelID)
	return nil
}

func (d *DockerService) pullImage(modelID, image string) error {
	cmd := exec.Command("docker", "pull", image)
	platform.ConfigureHidden(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 docker pull 失败: %w", err)
	}
	d.setCancelCmd(modelID, cmd)
	var lines atomic.Int64
	scan := func(r io.Reader) {
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			progress := uint8(10 + lines.Add(1)*3)
			if progress > 92 {
				progress = 92
			}
			msg := line
			if len([]rune(msg)) > 120 {
				msg = string([]rune(msg)[:120])
			}
			d.setTask(modelID, "pull", progress, msg)
		}
	}
	done := make(chan struct{}, 2)
	go func() { scan(stdout); done <- struct{}{} }()
	go func() { scan(stderr); done <- struct{}{} }()
	<-done
	<-done
	err = cmd.Wait()
	if d.isCancelled(modelID) {
		return fmt.Errorf("已取消")
	}
	if err != nil {
		return fmt.Errorf("拉取镜像失败: %w", err)
	}
	d.setTask(modelID, "pull", 95, "镜像拉取完成")
	return nil
}

func (d *DockerService) StartDockerModel(modelID, image, modelType string) error {
	if strings.TrimSpace(image) == "" {
		return fmt.Errorf("镜像地址为空")
	}
	if d.CheckDockerImage(image) == false {
		return fmt.Errorf("镜像尚未下载完成，请先点击「下载」")
	}
	if _, err := dockerCLI(); err != nil {
		return err
	}
	kind := dockerKindFromType(modelType)
	if err := d.waitDaemon(modelID, 180*time.Second); err != nil {
		return err
	}
	if err := d.checkNvidiaRuntime(); err != nil {
		return err
	}
	name := dockerContainerName(modelID)
	state, imageName := d.containerState(name)
	if state == "running" && imageName == image {
		d.setTask(modelID, "start", 90, "容器已在运行")
	} else {
		if state != "" {
			_, _ = d.runDocker("rm", "-f", name)
		}
		d.setTask(modelID, "start", 30, "正在创建并启动容器…")
		args := []string{"run", "-d", "--name", name, "-p", fmt.Sprintf("%d:%d", kind.hostPort(), kind.containerPort()), "--restart", "unless-stopped", "--gpus", "all"}
		dataDir, err := config.DataDir()
		if err != nil {
			return err
		}
		base := filepath.Join(dataDir, kind.dataSubdir())
		for _, m := range kind.mounts() {
			dir := filepath.Join(base, m[0])
			_ = os.MkdirAll(dir, 0o755)
			args = append(args, "-v", dir+":"+m[1])
		}
		args = append(args, image)
		if _, err := d.runDocker(args...); err != nil {
			return fmt.Errorf("启动容器失败: %w", err)
		}
	}
	if err := d.waitReady(modelID, name, kind.hostPort(), kind.healthPath()); err != nil {
		_, _ = d.runDocker("rm", "-f", name)
		d.clearTask(modelID)
		return err
	}
	d.mu.Lock()
	d.runningContainer = name
	d.runningModelID = modelID
	d.runningPort = kind.hostPort()
	d.mu.Unlock()
	d.clearTask(modelID)
	emitEvent("model-started", map[string]any{"model_id": modelID, "port": kind.hostPort()})
	logging.Infof("model", "model.start", "Docker model started", map[string]any{"model": modelID, "port": kind.hostPort()})
	return nil
}

func (d *DockerService) waitReady(modelID, container string, port uint16, path string) error {
	deadline := time.Now().Add(300 * time.Second)
	client := &http.Client{Timeout: 2 * time.Second}
	for time.Now().Before(deadline) {
		if d.isCancelled(modelID) {
			return fmt.Errorf("已取消")
		}
		state, _ := d.containerState(container)
		if state == "" || state == "exited" || state == "dead" {
			return fmt.Errorf("容器已退出，模型启动失败：请确认显存/内存是否充足，或打开 Docker Desktop 查看该容器日志")
		}
		url := fmt.Sprintf("http://127.0.0.1:%d%s", port, path)
		if resp, err := client.Get(url); err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == 200 || resp.StatusCode == 302 {
				return nil
			}
		}
		d.setTask(modelID, "start", 60, "等待服务就绪…")
		time.Sleep(2 * time.Second)
	}
	return fmt.Errorf("等待服务就绪超时（%s）", path)
}

func (d *DockerService) StopDockerModel() error {
	d.mu.Lock()
	name := d.runningContainer
	modelID := d.runningModelID
	port := d.runningPort
	d.runningContainer = ""
	d.runningModelID = ""
	d.runningPort = 0
	d.mu.Unlock()
	if name == "" {
		return nil
	}
	_, _ = d.runDocker("stop", name)
	emitEvent("model-stopped", map[string]any{"model_id": modelID, "port": port})
	return nil
}

func (d *DockerService) CancelDockerTask(modelID string) error {
	d.mu.Lock()
	c := d.cancels[modelID]
	if c != nil {
		c.flag = true
		if c.cmd != nil && c.cmd.Process != nil {
			platform.KillProcessTree(c.cmd.Process.Pid)
		}
	}
	d.mu.Unlock()
	return nil
}

func (d *DockerService) PruneDockerContainers() int {
	out, err := d.runDocker("ps", "-a", "--filter", "name=adm-", "--format", "{{.Names}} {{.Status}}")
	if err != nil {
		return 0
	}
	count := 0
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 2 {
			continue
		}
		if strings.HasPrefix(strings.ToLower(fields[1]), "exited") || strings.HasPrefix(strings.ToLower(fields[1]), "created") {
			if _, err := d.runDocker("rm", "-f", fields[0]); err == nil {
				count++
			}
		}
	}
	return count
}

func (d *DockerService) SyncDockerContainer(modelID, modelType string) bool {
	name := dockerContainerName(modelID)
	state, _ := d.containerState(name)
	if state != "running" {
		return false
	}
	kind := dockerKindFromType(modelType)
	d.mu.Lock()
	d.runningContainer = name
	d.runningModelID = modelID
	d.runningPort = kind.hostPort()
	d.mu.Unlock()
	return true
}

func (d *DockerService) DeleteDockerImage(image string) error {
	if strings.TrimSpace(image) == "" {
		return fmt.Errorf("镜像为空")
	}
	_, err := d.runDocker("rmi", image)
	return err
}

func (d *DockerService) containerState(name string) (string, string) {
	out, err := d.runDocker("inspect", "-f", "{{.State.Status}}|{{.Config.Image}}", name)
	if err != nil {
		return "", ""
	}
	parts := strings.SplitN(strings.TrimSpace(out), "|", 2)
	if len(parts) != 2 {
		return "", ""
	}
	return parts[0], parts[1]
}

func (d *DockerService) waitDaemon(modelID string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		cmd := exec.Command("docker", "info", "--format", "{{.ServerVersion}}")
		platform.ConfigureHidden(cmd)
		if out, err := cmd.Output(); err == nil && strings.TrimSpace(string(out)) != "" {
			return nil
		}
		if d.isCancelled(modelID) {
			return fmt.Errorf("已取消")
		}
		d.setTask(modelID, "engine", 10, "等待 Docker 引擎启动…")
		time.Sleep(2 * time.Second)
	}
	return fmt.Errorf("Docker 引擎未运行，请启动 Docker Desktop 后重试")
}

func (d *DockerService) checkNvidiaRuntime() error {
	if _, err := exec.LookPath("nvidia-smi"); err != nil {
		return fmt.Errorf("未检测到可用的 NVIDIA 显卡驱动，无法运行 Docker 模型")
	}
	out, err := d.runDocker("info", "--format", "{{json .Runtimes}}")
	if err != nil || !strings.Contains(strings.ToLower(out), "nvidia") {
		return fmt.Errorf("Docker 未启用 NVIDIA runtime：请确认 Docker Desktop 使用 WSL 2 后端并安装 NVIDIA Container Toolkit")
	}
	return nil
}

func (d *DockerService) runDocker(args ...string) (string, error) {
	cmd := exec.Command("docker", args...)
	platform.ConfigureHidden(cmd)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func dockerContainerName(modelID string) string {
	var b strings.Builder
	b.WriteString("adm-")
	for _, r := range modelID {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else if r >= 'A' && r <= 'Z' {
			b.WriteRune(r + 32)
		} else {
			b.WriteByte('-')
		}
	}
	return b.String()
}
