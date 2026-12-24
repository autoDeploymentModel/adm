//go:build !windows

package platform

import (
	"os/exec"
	"syscall"
)

func ConfigureHidden(cmd *exec.Cmd) {}

func KillProcessTree(pid int) {
	if pid <= 0 {
		return
	}
	if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil {
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
}

func KillProcessByName(name string) {
	cmd := exec.Command("pkill", "-f", name)
	_ = cmd.Run()
}

func checkVCRedistWindows() bool { return true }
