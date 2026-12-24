package service

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"admgo/internal/platform"
)

const maxSkillZipBytes = 50 * 1024 * 1024

type skillPack struct {
	Name      string
	NeedsWrap bool
	EntryRoot string
}

func installSkillFromStore(skillName, skillURL, target string, overwrite bool, workdir string) (map[string]any, error) {
	if strings.TrimSpace(skillURL) == "" {
		return nil, fmt.Errorf("[skill:invalid] 技能下载地址为空")
	}
	tmpDir, err := os.MkdirTemp("", "adm-skill-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)
	zipPath := filepath.Join(tmpDir, "skill.zip")
	client := &http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Get(skillURL)
	if err != nil {
		return nil, fmt.Errorf("下载技能失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("下载技能失败: HTTP %d", resp.StatusCode)
	}
	out, err := os.Create(zipPath)
	if err != nil {
		return nil, err
	}
	_, err = io.Copy(out, io.LimitReader(resp.Body, maxSkillZipBytes+1))
	_ = out.Close()
	if err != nil {
		return nil, err
	}
	return installSkillZip(zipPath, target, overwrite, skillName, workdir)
}

func installSkillZip(zipPath, target string, overwrite bool, expectedName, workdir string) (map[string]any, error) {
	pack, err := validateSkillZip(zipPath, expectedName)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(target) == "" {
		return map[string]any{"ok": true, "name": pack.Name}, nil
	}
	root, err := skillTargetRoot(target, workdir)
	if err != nil {
		return nil, err
	}
	finalDir := filepath.Join(root, pack.Name)
	if _, err := os.Stat(finalDir); err == nil && !overwrite {
		return nil, fmt.Errorf("[skill:exists] 已存在，是否覆盖？")
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return nil, fmt.Errorf("创建技能目录失败: %w", err)
	}
	staging := filepath.Join(root, fmt.Sprintf(".adm_skill_tmp_%d_%s", os.Getpid(), pack.Name))
	_ = os.RemoveAll(staging)
	if err := os.MkdirAll(staging, 0o755); err != nil {
		return nil, fmt.Errorf("创建暂存目录失败: %w", err)
	}
	defer os.RemoveAll(staging)
	if err := extractSkillZip(zipPath, staging, pack); err != nil {
		return nil, err
	}
	contentDir := filepath.Join(staging, pack.Name)
	if st, err := os.Stat(contentDir); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("解压失败: 未找到技能目录「%s」", pack.Name)
	}
	if overwrite {
		_ = os.RemoveAll(finalDir)
	}
	if _, err := os.Stat(finalDir); err == nil {
		return nil, fmt.Errorf("[skill:exists] 已存在，是否覆盖？")
	}
	if err := os.Rename(contentDir, finalDir); err != nil {
		return nil, fmt.Errorf("移动到目标目录失败: %w", err)
	}
	return map[string]any{"ok": true, "dir": finalDir, "name": pack.Name}, nil
}

func validateSkillZip(zipPath, expectedName string) (skillPack, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 1 未通过 — 文件不是有效的 zip 包: %w", err)
	}
	defer zr.Close()
	var rootSkill *zip.File
	topDirs := map[string]bool{}
	total := int64(0)
	for _, f := range zr.File {
		clean := filepath.ToSlash(f.Name)
		if strings.Contains(clean, "../") || strings.HasPrefix(clean, "/") || strings.Contains(clean, "..\\") {
			return skillPack{}, fmt.Errorf("[skill:invalid] 规则 6 未通过 — zip 包含非法路径: %s", f.Name)
		}
		total += int64(f.UncompressedSize64)
		if total > maxSkillZipBytes {
			return skillPack{}, fmt.Errorf("[skill:invalid] 技能包解压后过大")
		}
		if strings.HasPrefix(clean, "__MACOSX/") || strings.HasSuffix(clean, ".DS_Store") {
			continue
		}
		parts := strings.Split(clean, "/")
		if len(parts) > 1 && parts[0] != "" {
			topDirs[parts[0]] = true
		}
		if len(parts) == 1 && parts[0] == "SKILL.md" {
			rootSkill = f
		}
	}
	if rootSkill != nil {
		content, err := readZipFile(rootSkill)
		if err != nil {
			return skillPack{}, err
		}
		name := frontmatterName(content)
		if name == "" {
			name = strings.TrimSuffix(filepath.Base(zipPath), filepath.Ext(zipPath))
		}
		if !validSkillName(name) {
			return skillPack{}, fmt.Errorf("[skill:invalid] 规则 3 未通过 — 非法技能名: %s", name)
		}
		if expectedName != "" && expectedName != name {
			return skillPack{}, fmt.Errorf("[skill:invalid] 规则 4 未通过 — 商店名「%s」与包内名称「%s」不一致", expectedName, name)
		}
		return skillPack{Name: name, NeedsWrap: true}, nil
	}
	if len(topDirs) != 1 {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 2 未通过 — zip 根级缺少 SKILL.md，且顶层目录不唯一")
	}
	var name string
	for d := range topDirs {
		name = d
	}
	skillFile := findZipEntry(zr, name+"/SKILL.md")
	if skillFile == nil {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 2 未通过 — 顶层目录 %s 缺少 SKILL.md", name)
	}
	if !validSkillName(name) {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 3 未通过 — 非法技能名: %s", name)
	}
	content, err := readZipFile(skillFile)
	if err != nil {
		return skillPack{}, err
	}
	if fm := frontmatterName(content); fm != "" && fm != name {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 5 未通过 — 目录名「%s」与 SKILL.md name「%s」不一致", name, fm)
	}
	if expectedName != "" && expectedName != name {
		return skillPack{}, fmt.Errorf("[skill:invalid] 规则 4 未通过 — 商店名「%s」与包内目录名「%s」不一致", expectedName, name)
	}
	return skillPack{Name: name, NeedsWrap: false, EntryRoot: name}, nil
}

func extractSkillZip(zipPath, staging string, pack skillPack) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()
	for _, f := range zr.File {
		clean := filepath.ToSlash(f.Name)
		if strings.HasPrefix(clean, "__MACOSX/") || strings.HasSuffix(clean, ".DS_Store") {
			continue
		}
		rel := clean
		if pack.NeedsWrap {
			rel = filepath.ToSlash(filepath.Join(pack.Name, clean))
		}
		dest := filepath.Join(staging, filepath.FromSlash(rel))
		if !strings.HasPrefix(filepath.Clean(dest), filepath.Clean(staging)+string(os.PathSeparator)) {
			return fmt.Errorf("[skill:invalid] 规则 6 未通过 — zip 路径穿越: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(dest, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.Create(dest)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(out, rc)
		rc.Close()
		_ = out.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func uninstallSkillDir(skillName, target, workdir string) error {
	if !validSkillName(skillName) {
		return fmt.Errorf("非法技能名: %s", skillName)
	}
	roots, err := skillDirsForTarget(target, workdir)
	if err != nil {
		return err
	}
	removed := false
	for _, root := range roots {
		dir := filepath.Join(root, skillName)
		if _, err := os.Stat(dir); err != nil {
			continue
		}
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
		removed = true
	}
	if !removed {
		return fmt.Errorf("未找到技能「%s」", skillName)
	}
	return nil
}

func openSkillDir(skillName, target, workdir string) error {
	if !validSkillName(skillName) {
		return fmt.Errorf("非法技能名: %s", skillName)
	}
	roots, err := skillDirsForTarget(target, workdir)
	if err != nil {
		return err
	}
	for _, root := range roots {
		dir := filepath.Join(root, skillName)
		if st, err := os.Stat(dir); err == nil && st.IsDir() {
			return platform.OpenPath(dir)
		}
	}
	return fmt.Errorf("未找到技能目录「%s」", skillName)
}

func skillDirsForTarget(target, workdir string) ([]string, error) {
	switch target {
	case "global", "user":
		return globalSkillDirs(), nil
	case "project":
		if strings.TrimSpace(workdir) == "" {
			return nil, fmt.Errorf("未配置项目工作目录，无法定位当前项目技能目录")
		}
		return []string{filepath.Join(workdir, ".agents", "skills")}, nil
	default:
		return nil, fmt.Errorf("无效的安装位置: %s", target)
	}
}

func primaryGlobalSkillDir() (string, error) {
	if runtimeIsWindows() {
		base := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
		if base == "" {
			return "", fmt.Errorf("无法确定全局技能目录")
		}
		return filepath.Join(base, "admAgent", "skills"), nil
	}
	if base := os.Getenv("XDG_CONFIG_HOME"); base != "" {
		return filepath.Join(base, "admAgent", "skills"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("无法确定全局技能目录")
	}
	return filepath.Join(home, ".config", "admAgent", "skills"), nil
}

func globalSkillDirs() []string {
	dirs := []string{}
	if primary, err := primaryGlobalSkillDir(); err == nil {
		dirs = append(dirs, primary)
	}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs,
			filepath.Join(home, ".agents", "skills"),
			filepath.Join(home, ".claude", "skills"),
		)
	}
	return dirs
}

func skillTargetRoot(target, workdir string) (string, error) {
	switch target {
	case "global", "user":
		return primaryGlobalSkillDir()
	case "project":
		if strings.TrimSpace(workdir) == "" {
			return "", fmt.Errorf("未配置项目工作目录，无法安装到当前项目")
		}
		return filepath.Join(workdir, ".agents", "skills"), nil
	default:
		return "", fmt.Errorf("无效的安装位置: %s", target)
	}
}

func runtimeIsWindows() bool {
	return os.PathSeparator == '\\'
}

func readZipFile(f *zip.File) (string, error) {
	rc, err := f.Open()
	if err != nil {
		return "", err
	}
	defer rc.Close()
	raw, err := io.ReadAll(io.LimitReader(rc, 1024*1024))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func findZipEntry(zr *zip.ReadCloser, name string) *zip.File {
	for _, f := range zr.File {
		if filepath.ToSlash(f.Name) == name {
			return f
		}
	}
	return nil
}

func frontmatterName(content string) string {
	lines := strings.Split(content, "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return ""
	}
	for _, line := range lines[1:] {
		trimmed := strings.TrimSpace(line)
		if trimmed == "---" {
			break
		}
		if strings.HasPrefix(trimmed, "name:") {
			v := strings.TrimSpace(strings.TrimPrefix(trimmed, "name:"))
			v = strings.Trim(v, `"'`)
			if i := strings.Index(v, " #"); i >= 0 {
				v = strings.TrimSpace(v[:i])
			}
			return v
		}
	}
	return ""
}

func validSkillName(s string) bool {
	if s == "" {
		return false
	}
	expectAlphaNum := true
	for i, r := range s {
		if expectAlphaNum {
			if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')) {
				return false
			}
			expectAlphaNum = false
		} else if r == '-' {
			if i+1 >= len(s) {
				return false
			}
			expectAlphaNum = true
		} else if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')) {
			return false
		}
	}
	return !expectAlphaNum
}
