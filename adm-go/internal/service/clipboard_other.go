//go:build !windows

package service

func readClipboardFiles() []string {
	return []string{}
}
