package service

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"admgo/internal/config"
	"admgo/internal/logging"
	"admgo/internal/platform"
)

func (u *UpdateService) llamacppDownloadURL() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		return "https://adm.tuduoduo.top/llamacpp/macos.tar.gz", nil
	case "linux":
		return "https://adm.tuduoduo.top/llamacpp/ubuntu-vulkan.tar.gz", nil
	case "windows":

		nvCmd := exec.Command("nvidia-smi")
		platform.ConfigureHidden(nvCmd)
		if nvCmd.Run() == nil {
			return "https://adm.tuduoduo.top/llamacpp/windows-CUDA12.zip", nil
		}
		return "https://adm.tuduoduo.top/llamacpp/vulkan.zip", nil
	default:
		return "", fmt.Errorf("当前平台暂未适配 llama.cpp 构建")
	}
}

func (u *UpdateService) llamacppLocalVersion() string {
	text, err := llamaServerVersionOutput()
	if err != nil {
		return "未安装"
	}
	if text == "" {
		return "未知"
	}
	if v := parseLlamaVersion(text); v != "" {
		return v
	}
	return strings.Split(text, "\n")[0]
}

func applyLlamaCppEnv(cmd *exec.Cmd) {
	if dir, err := config.LlamaCppDir(); err == nil {
		switch runtime.GOOS {
		case "darwin":
			cmd.Env = append(os.Environ(), "DYLD_LIBRARY_PATH="+dir)
		case "linux":
			cmd.Env = append(os.Environ(), "LD_LIBRARY_PATH="+dir)
		}
	}
}

func llamaServerVersionOutput() (string, error) {
	serverPath, err := config.LlamaServerPath()
	if err != nil {
		return "", err
	}
	cmd := exec.Command(serverPath, "--version")
	platform.ConfigureHidden(cmd)
	applyLlamaCppEnv(cmd)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func (u *UpdateService) installLlamaCpp(url string) (err error) {
	defer func() {
		if err != nil {
			logging.Errorf("update", "llamacpp.install.fail", "llama.cpp 安装失败", map[string]any{"url": url, "err": err.Error()})
		}
	}()
	if strings.TrimSpace(url) == "" || !strings.HasPrefix(url, "http") {
		return fmt.Errorf("下载地址无效: %s", url)
	}
	dir, err := config.LlamaCppDir()
	if err != nil {
		return err
	}
	logging.Infof("update", "llamacpp.install.start", "开始安装 llama.cpp", map[string]any{"url": url, "dir": dir})
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("创建 llamacpp 目录失败: %w", err)
	}
	tempDir := filepath.Join(dir, ".tmp_download")
	_ = os.RemoveAll(tempDir)
	if err := os.MkdirAll(tempDir, 0o755); err != nil {
		return fmt.Errorf("创建临时目录失败: %w", err)
	}
	defer os.RemoveAll(tempDir)

	name := filepath.Base(strings.Split(url, "?")[0])
	if name == "." || name == "/" || name == "" {
		name = "llamacpp-archive"
	}
	archivePath := filepath.Join(tempDir, name)
	partPath := archivePath + ".part"

	emitEvent("llamacpp-download-progress", map[string]any{"status": "downloading", "progress": 0})
	client := &http.Client{Timeout: 10 * time.Minute}
	if err := downloadHTTP(client, url, archivePath, partPath, func(progress uint8) {
		emitEvent("llamacpp-download-progress", map[string]any{"status": "downloading", "progress": progress})
	}); err != nil {
		return err
	}
	emitEvent("llamacpp-download-progress", map[string]any{"status": "extracting", "progress": 0})

	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		p := filepath.Join(dir, entry.Name())
		if p == tempDir {
			continue
		}
		if entry.IsDir() {
			if err := os.RemoveAll(p); err != nil {
				return fmt.Errorf("删除旧版本文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: %w", err)
			}
		} else if err := os.Remove(p); err != nil {
			return fmt.Errorf("删除旧版本文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: %w", err)
		}
	}

	var copied int
	if strings.HasSuffix(strings.ToLower(archivePath), ".zip") {
		copied, err = extractZipFlat(archivePath, dir)
	} else {
		copied, err = extractTarGzFlat(archivePath, dir)
	}
	if err != nil {
		return err
	}
	if copied == 0 {
		return fmt.Errorf("解压后未找到任何文件\n压缩包: %s\n请检查压缩包是否完整", archivePath)
	}
	if runtime.GOOS != "windows" {
		if server, ok := config.FindLlamaServerInDir(dir); ok {
			_ = os.Chmod(server, 0o755)
		}
	}
	emitEvent("llamacpp-download-progress", map[string]any{"status": "done", "progress": 100})
	logging.Infof("update", "llamacpp.install.done", "llama.cpp 安装完成", map[string]any{"dir": dir, "files": copied})
	return nil
}

func downloadHTTP(client *http.Client, url, finalPath, partPath string, onProgress func(uint8)) error {
	return downloadWithResume(client, url, finalPath, partPath, func(progress uint8, _, _ uint64) {
		onProgress(progress)
	})
}

func extractZipFlat(archivePath, dest string) (int, error) {
	zr, err := zip.OpenReader(archivePath)
	if err != nil {
		return 0, fmt.Errorf("解析zip文件失败: %w", err)
	}
	defer zr.Close()
	count := 0
	for _, f := range zr.File {
		name := filepath.Base(f.Name)
		if name == "" || name == "." || strings.Contains(f.Name, "__MACOSX") || strings.HasSuffix(name, ".DS_Store") {
			continue
		}
		if f.FileInfo().IsDir() {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return count, err
		}
		out, err := os.Create(filepath.Join(dest, name))
		if err != nil {
			rc.Close()
			return count, err
		}
		_, err = io.Copy(out, rc)
		rc.Close()
		_ = out.Close()
		if err != nil {
			return count, err
		}
		count++
	}
	return count, nil
}

func extractTarGzFlat(archivePath, dest string) (int, error) {
	f, err := os.Open(archivePath)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return 0, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	count := 0
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return count, err
		}
		if strings.Contains(hdr.Name, "__MACOSX") || strings.Contains(hdr.Name, ".DS_Store") {
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		name := filepath.Base(hdr.Name)
		if name == "" || name == "." {
			continue
		}
		out, err := os.Create(filepath.Join(dest, name))
		if err != nil {
			return count, err
		}
		if _, err := io.Copy(out, tr); err != nil {
			_ = out.Close()
			return count, err
		}
		_ = out.Close()
		count++
	}
	return count, nil
}
