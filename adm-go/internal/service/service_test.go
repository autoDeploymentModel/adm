package service

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"admgo/internal/config"
)

func TestCompareVersion(t *testing.T) {
	if compareVersion("0.10.0", "0.9.9") <= 0 {
		t.Fatal("0.10.0 should be newer than 0.9.9")
	}
	if compareVersion("v0.8.7", "0.8.7") != 0 {
		t.Fatal("v prefix should be ignored")
	}
	if compareVersion("1.0", "1.0.1") >= 0 {
		t.Fatal("1.0 should be older than 1.0.1")
	}
}

func TestSelectGitCodeRelease(t *testing.T) {
	releases := []gitcodeRelease{
		{TagName: "v0.9.3-beta.1", Prerelease: true},
		{TagName: "v0.9.1"},
		{TagName: "v0.9.2"},
		{TagName: "nightly"},
		{TagName: "v0.9.1/../x"},
	}
	version, rel := selectGitCodeRelease(releases)
	if version != "0.9.2" || rel == nil || rel.TagName != "v0.9.2" {
		t.Fatalf("selectGitCodeRelease = %q, %+v", version, rel)
	}
	if got := gitcodeReleasePageURL(rel.TagName); got != "https://gitcode.com/AutoDeployModel/adm/releases/tag/v0.9.2" {
		t.Fatalf("gitcodeReleasePageURL = %q", got)
	}
	if version, rel := selectGitCodeRelease(nil); version != "" || rel != nil {
		t.Fatalf("empty releases = %q, %+v", version, rel)
	}
}

func TestSelectAdmGoAsset(t *testing.T) {
	assets := []gitcodeReleaseAsset{
		{Name: "ADM_0.9.2_x64-setup.exe", BrowserDownloadURL: "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/ADM_0.9.2_x64-setup.exe"},
		{Name: "adm-go-0.9.2-windows-amd64.exe", BrowserDownloadURL: "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/adm-go-0.9.2-windows-amd64.exe"},
		{Name: "adm-go-0.9.2-darwin-arm64.dmg", BrowserDownloadURL: "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/adm-go-0.9.2-darwin-arm64.dmg"},
		{Name: "adm-go-0.9.2-linux-amd64.deb", BrowserDownloadURL: "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/adm-go-0.9.2-linux-amd64.deb"},
		{Name: "adm-go-0.9.2-linux-amd64.AppImage", BrowserDownloadURL: "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/adm-go-0.9.2-linux-amd64.AppImage"},
	}
	cases := []struct {
		goos, goarch string
		preferImage  bool
		want         string
	}{
		{"windows", "amd64", false, "adm-go-0.9.2-windows-amd64.exe"},
		{"darwin", "arm64", false, "adm-go-0.9.2-darwin-arm64.dmg"},
		{"linux", "amd64", false, "adm-go-0.9.2-linux-amd64.deb"},
		{"linux", "amd64", true, "adm-go-0.9.2-linux-amd64.AppImage"},
		{"windows", "arm64", false, ""},
		{"linux", "arm64", false, ""},
	}
	for _, c := range cases {
		got := ""
		if asset := selectAdmGoAsset(assets, c.goos, c.goarch, c.preferImage); asset != nil {
			got = asset.Name
		}
		if got != c.want {
			t.Fatalf("selectAdmGoAsset(%s/%s, appimage=%v) = %q want %q", c.goos, c.goarch, c.preferImage, got, c.want)
		}
	}
}

func TestCheckUpdateUsesGitCodeReleases(t *testing.T) {
	origVersion := config.Version
	config.Version = "0.9.1"
	t.Cleanup(func() { config.Version = origVersion })

	ext := ".deb"
	switch runtime.GOOS {
	case "windows":
		ext = ".exe"
	case "darwin":
		ext = ".dmg"
	}
	assetName := "adm-go-0.9.2-" + runtime.GOOS + "-" + runtime.GOARCH + ext
	assetURL := "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/" + assetName
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"tag_name":"v0.9.2","prerelease":false,"assets":[{"name":"` + assetName + `","browser_download_url":"` + assetURL + `"}]}]`))
	}))
	defer srv.Close()
	t.Setenv("ADM_GO_UPDATE_URL", srv.URL)

	result, err := (&UpdateService{}).CheckUpdate()
	if err != nil {
		t.Fatalf("CheckUpdate: %v", err)
	}
	if hits != 1 {
		t.Fatalf("requests = %d", hits)
	}
	if result["has_update"] != true || result["remote_version"] != "0.9.2" || result["current_version"] != "0.9.1" {
		t.Fatalf("unexpected version fields: %+v", result)
	}
	if result["download_url"] != assetURL {
		t.Fatalf("download_url = %v", result["download_url"])
	}
	if result["changelog_url"] != "https://gitcode.com/AutoDeployModel/adm/releases/tag/v0.9.2" {
		t.Fatalf("changelog_url = %v", result["changelog_url"])
	}
	if result["llamacpp_remote_version"] != "" {
		t.Fatalf("llamacpp_remote_version = %v", result["llamacpp_remote_version"])
	}
}

func TestParseLlamaVersion(t *testing.T) {
	cases := map[string]string{
		"version: 1.0.6 (build 1, commit c9b77c4)":                "1.0.6",
		"banner line\nversion: 1.0.6 (build 1, commit c9b77c4)\n": "1.0.6",
		"llama-server version: 1.0.6":                             "1.0.6",
		"version:b10506 (7c94959)":                                "b10506",
		"no build metadata":                                       "",
	}
	for in, want := range cases {
		if got := parseLlamaVersion(in); got != want {
			t.Fatalf("parseLlamaVersion(%q)=%q want %q", in, got, want)
		}
	}

	if compareVersion("1.0.6", parseLlamaVersion("version: 1.0.6 (build 1, commit c9b77c4)")) != 0 {
		t.Fatal("local version should equal remote version 1.0.6")
	}
}

func TestCleanPickedPath(t *testing.T) {

	if got, err := cleanPickedPath([]byte("C:\\Users\\admin\\Desktop\\新建文件夹\r\n")); err != nil || got != `C:\Users\admin\Desktop\新建文件夹` {
		t.Fatalf("cleanPickedPath(utf8)=%q,%v", got, err)
	}

	if _, err := cleanPickedPath([]byte{0xd0, 0xc2, 0xbd, 0xa8, 0xce, 0xc4, 0xbc, 0xfe, 0xbc, 0xd0, '\r', '\n'}); err == nil {
		t.Fatal("cleanPickedPath(gbk) should fail")
	}
	if _, err := cleanPickedPath([]byte("  \r\n")); err == nil {
		t.Fatal("cleanPickedPath(empty) should fail")
	}
}

func TestIsDialogCancelError(t *testing.T) {
	cases := []struct {
		err  error
		want bool
	}{
		{nil, false},
		{errors.New("cancelled by user"), true},
		{errors.New("user canceled"), true},
		{errors.New("应用未初始化"), false},
	}
	for _, c := range cases {
		if got := isDialogCancelError(c.err); got != c.want {
			t.Fatalf("isDialogCancelError(%v)=%v want %v", c.err, got, c.want)
		}
	}
}

func TestSlugifyProvider(t *testing.T) {
	cases := map[string]string{
		"DeepSeek Flash":           "deepseekflash",
		"DeepSeek-V4.1-Flash-1214": "deepseekv41flash1214",
		"  My Provider!!":          "myprovider",
		"":                         "cloud",
		"中文模型":                     "cloud",
	}
	for in, want := range cases {
		if got := slugifyProvider(in); got != want {
			t.Fatalf("slugifyProvider(%q)=%q want %q", in, got, want)
		}
	}
}

func TestDownloadWithResume(t *testing.T) {
	body := []byte("hello-adm-go")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "12")
		_, _ = w.Write(body)
	}))
	defer srv.Close()

	dir := t.TempDir()
	final := filepath.Join(dir, "file.bin")
	part := final + ".part"
	var last uint8
	err := downloadWithResume(srv.Client(), srv.URL, final, part, func(progress uint8, downloaded, total uint64) {
		last = progress
	})
	if err != nil {
		t.Fatalf("downloadWithResume: %v", err)
	}
	raw, err := os.ReadFile(final)
	if err != nil || string(raw) != string(body) {
		t.Fatalf("unexpected file: %q %v", raw, err)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("part file should be renamed")
	}
	if last != 100 {
		t.Fatalf("final progress = %d", last)
	}
}

func TestBridgeUnknownCommand(t *testing.T) {
	b := &BridgeService{}
	if _, err := b.Invoke("definitely_not_a_command", nil); err == nil {
		t.Fatal("expected unknown command error")
	}
}

func TestUninstallSkillGlobalDirs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	local := filepath.Join(home, "localappdata")
	t.Setenv("LOCALAPPDATA", local)
	xdg := filepath.Join(home, "xdgconfig")
	t.Setenv("XDG_CONFIG_HOME", xdg)

	primaryRoot := filepath.Join(xdg, "admAgent", "skills")
	if runtimeIsWindows() {
		primaryRoot = filepath.Join(local, "admAgent", "skills")
	}
	primary := filepath.Join(primaryRoot, "officecli")
	claude := filepath.Join(home, ".claude", "skills", "officecli")
	agents := filepath.Join(home, ".agents", "skills", "officecli")
	for _, dir := range []string{primary, claude, agents} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
	}
	if err := uninstallSkillDir("officecli", "global", ""); err != nil {
		t.Fatalf("uninstallSkillDir: %v", err)
	}
	for _, dir := range []string{primary, claude, agents} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatalf("skill dir should be removed: %s", dir)
		}
	}
	if err := uninstallSkillDir("officecli", "global", ""); err == nil {
		t.Fatal("second uninstall should fail")
	}

	workdir := t.TempDir()
	proj := filepath.Join(workdir, ".agents", "skills", "officecli")
	if err := os.MkdirAll(proj, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := uninstallSkillDir("officecli", "project", workdir); err != nil {
		t.Fatalf("uninstallSkillDir project: %v", err)
	}
	if _, err := os.Stat(proj); !os.IsNotExist(err) {
		t.Fatalf("project skill dir should be removed: %s", proj)
	}
}

func TestOpenSkillDirInvalidInputs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("LOCALAPPDATA", filepath.Join(home, "localappdata"))
	if err := openSkillDir("missing-skill", "global", ""); err == nil {
		t.Fatal("openSkillDir should fail for missing skill")
	}
	if err := openSkillDir("missing-skill", "project", ""); err == nil {
		t.Fatal("openSkillDir project should fail without workdir")
	}
	if err := openSkillDir("bad name", "global", ""); err == nil {
		t.Fatal("openSkillDir should reject invalid name")
	}
}

func TestCloudProviderView(t *testing.T) {

	item := map[string]any{
		"key":             "deepseekv41flash1214",
		"name":            "DeepSeek-V4.1-Flash-d",
		"base_url":        "https://opencode.ai/zen/go/v1",
		"api_key":         "sk-x",
		"ctx_size":        float64(768000),
		"model_id":        "deepseek-v4.1-flash",
		"supports_images": true,
		"can_reason":      true,
	}
	view, ok := cloudProviderView(item)
	if !ok {
		t.Fatal("expected provider view")
	}
	if view["model_id"] != "deepseek-v4.1-flash" || view["supports_images"] != true ||
		view["can_reason"] != true || view["context_window"] != uint64(768000) {
		t.Fatalf("unexpected view: %#v", view)
	}
	if _, ok := cloudProviderView(map[string]any{"key": "local"}); ok {
		t.Fatal("local provider must be skipped")
	}
	fallback, ok := cloudProviderView(map[string]any{"key": "myprov", "context_window": "5000"})
	if !ok || fallback["name"] != "myprov" || fallback["supports_images"] != false ||
		fallback["model_id"] != "" || fallback["context_window"] != uint64(5000) {
		t.Fatalf("unexpected fallback view: %#v", fallback)
	}
}
