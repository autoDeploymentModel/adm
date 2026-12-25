//go:build linux

package service

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"admgo/internal/logging"
)

const debInstallTimeout = 10 * time.Minute

func installDebPackage(path string) error {
	logPath := strings.TrimSuffix(path, filepath.Ext(path)) + ".install.log"
	logFile, err := os.Create(logPath)
	if err != nil {
		return fmt.Errorf("创建安装日志失败: %w", err)
	}
	defer func() { _ = logFile.Close() }()

	logging.Infof("update", "update.install.start", "Installing deb package", map[string]any{"path": path})

	cmd := exec.Command("pkexec",
		"--disable-internal-agent",
		"env", "DEBIAN_FRONTEND=noninteractive",
		"apt-get", "install", "-y", "--allow-downgrades", "--no-install-recommends",
		path,
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			msg := fmt.Sprintf("系统缺少 pkexec（polkit），无法自动提权安装。\n请手动执行升级：\nsudo apt install \"%s\"", path)
			logging.Errorf("update", "update.install.failed", "pkexec not found", map[string]any{"path": path, "err": err.Error()})
			return errors.New(msg)
		}
		return fmt.Errorf("启动安装程序失败: %w", err)
	}

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	select {
	case waitErr := <-done:
		_ = logFile.Sync()
		tail := readInstallLogTail(logPath, 800)
		if waitErr == nil {
			logging.Infof("update", "update.install.done", "Deb package installed", map[string]any{"path": path})
			return nil
		}
		code := "未知"
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) && exitErr.ExitCode() >= 0 {
			code = fmt.Sprintf("%d", exitErr.ExitCode())
		}
		msg := fmt.Sprintf("自动安装未能完成（安装程序退出码 %s，可能是授权被取消或系统未运行 polkit 授权代理）。\n请手动执行升级：\nsudo apt install \"%s\"\n\n%s", code, path, tail)
		logging.Errorf("update", "update.install.failed", "Deb package installation failed", map[string]any{"path": path, "exit_code": code, "err": waitErr.Error(), "tail": tail})
		return errors.New(msg)
	case <-time.After(debInstallTimeout):
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		_ = cmd.Process.Kill()
		_ = logFile.Sync()
		tail := readInstallLogTail(logPath, 800)
		msg := fmt.Sprintf("安装超时（超过 10 分钟）。请手动执行升级：\nsudo apt install \"%s\"\n\n%s", path, tail)
		logging.Errorf("update", "update.install.timeout", "Deb package installation timed out", map[string]any{"path": path})
		return errors.New(msg)
	}
}

func readInstallLogTail(path string, maxChars int) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	text := strings.TrimSpace(string(raw))
	runes := []rune(text)
	if len(runes) <= maxChars {
		return text
	}
	return string(runes[len(runes)-maxChars:])
}
