# 构建与发布

> 范围：CI、内置 admAgent 二进制的选包与推送、各平台打包与更新链路。

---

## 内置 admAgent 分发

- **admAgent 内置分发**：admAgent 本地编译（`admAgent/build.ps1` / `build.sh`）产出的压缩包（`admAgent_{ver}_Windows_x86_64.zip` / `admAgent_{ver}_Darwin_arm64.tar.gz` / `admAgent_{ver}_Linux_x86_64.tar.gz`）直接写入 `adm-binaries/`（二进制仓库，与 admAgent 共用同一本地 clone）。推送脚本 `adm-binaries/push.mjs` 的 `ARCHIVE_RE` 只决定日志输出与版本号统计（实际提交是 `git add -A`，目录内所有文件都会被推送），新增平台包名时必须同步更新该正则，否则会出现"日志只列了 N 个、远端却多出别的包"。`beforeDevCommand`/`beforeBuildCommand` 运行 `scripts/prepare-agent-binary.mjs`：按构建目标在 `adm-binaries/` 下选版本号最大的包、解压到临时目录、把二进制放到 `src-tauri/binaries/admAgent-<target-triple>`（git 忽略），再由 `bundle.externalBin`（sidecar）打进安装包。运行时路径：Windows 为 ADM.exe 同目录的 `admAgent.exe`，macOS 为 `ADM.app/Contents/MacOS/admAgent`；macOS 启动时会清理旧版下载模式遗留在 app_data_dir 的 admAgent。`adm-binaries/` **不入库**（.gitignore）：推送用 `pnpm agent:push`（转发 `adm-binaries/push.mjs`，每次以单个提交强制覆盖远端，历史不堆积旧二进制）；CI 构建时自动 checkout 该仓库到 `adm-binaries/`。

## Linux 打包与更新链路

- **Linux 打包 / 更新链路**：`tauri.conf.json` 的 `bundle.linux.deb.depends` 必须显式写（Tauri 2 不再用 dpkg-shlibdeps 自动推导依赖，留空会导致 `apt install ./adm.deb` 后缺 webkit2gtk 起不来）：`libwebkit2gtk-4.1-0`、`libgtk-3-0 | libgtk-3-0t64`（24.04 起改名为 t64，用 alternative 兼容）、`libayatana-appindicator3-1`（托盘，dlopen 加载，推导不到）。`lib.rs` 的托盘创建失败**不再阻断启动**（Linux 无 StatusNotifier 宿主时只打日志）。`types.rs` 的 `UpdateInfo` 有 `linux` 字段（`check_update` 的 linux 分支取它），update.json 需补 `"linux": {"appUrl","content"}` 才能在 Linux 上提示更新。

## 构建与发布

- CI：`.github/workflows/build.yml` — 标签触发（`v*`），构建前从 `adm-binaries` 仓库检出内置 admAgent 二进制到 `adm-binaries/`。三个平台：Windows x64（NSIS，自签名）、macOS aarch64（DMG，自签名）、Linux x86_64（`ubuntu-22.04` + deb/AppImage；用 22.04 是因为 AppImage 的 linuxdeploy 需要较老 glibc，构建前 apt 安装 webkit2gtk-4.1 等系统依赖）。
- **ADM-Go 同仓发布**：`adm-go/` 已并入 `adm` 仓库（不再维护独立仓库），根 `.github/workflows/build.yml` 的 `build-adm-go` 矩阵任务（Windows x64 / macOS arm64 `macos-15` / Linux x64 `ubuntu-24.04`）与 ADM 的 `build` 一同 `needs: create-release`，资产上传到同一个 Release；`publish-release` 同时依赖 `build` 与 `build-adm-go`，任一失败 Release 保持草稿。ADM-Go 不再单独 checkout 上游 `adm` 前端（`ADM_GO_UPSTREAM_SRC` 指向仓库根 `src/`），只额外 checkout `adm-binaries/`；`go test` 前先跑 `adm-go/scripts/sync-frontend.mjs` 准备内嵌前端，Linux 先装 GTK4 / WebKitGTK 6.0 开发包再 `go install wails3` 并把 `PKG_CONFIG_PATH` 写入 `GITHUB_ENV`。
- **双产品版本线**：Release tag 与 name 仍由 `src-tauri/tauri.conf.json` 决定；ADM-Go 安装包元数据继续以 `adm-go/version.go` 为准（`sync-version.mjs` 同步到 Wails 打包配置），`create-release` 额外输出 `adm_go_version`，上传资产名 `adm-go-{adm_go_version}-{platform}-{arch}.{ext}`（如 `adm-go-0.0.7-windows-amd64.exe`），因此不再校验 tag 与 `version.go` 一致。
- **macOS 构建宿主改用 Intel 而非 arm64**：`macos-latest` 是 arm64 镜像，GitHub 托管的 macOS arm64 runner 容量紧张，v0.8.7 的 Release 构建中该 job 排队约 15 分钟后因未被分配 runner 而取消（annotation：`The job was not acquired by Runner of type hosted even after multiple attempts`），连带 `publish-release` 被跳过、Release 停在草稿。现改在 `macos-15-intel`（x64）上交叉编译 `aarch64-apple-darwin`：rustup 目标加同一套 Xcode SDK 即可，Tauri 支持跨架构构建，产物与原生构建一致；构建后用 `lipo -archs` 校验 `.app/Contents/MacOS/` 下主程序与内置 admAgent 均为 arm64，防止交叉编译退化时把 x86_64 产物发出去（产物路径取自 `tauri-action` 的 `artifactPaths` 出参，不写死 `target/<triple>`；找不到 `.app` 时挂载 DMG 校验其内部应用）。
- 发布分三步：`create-release` 任务按 `tauri.conf.json` 版本查找或创建 `v<version>` 的 Release（新建时先建成**草稿**）并输出 release id 与 `adm_go_version`；`build`（ADM）与 `build-adm-go`（ADM-Go）矩阵任务 `needs` 它、只上传资产到同一 release；`publish-release` 任务 `needs` 两者，全部成功后 PATCH `draft=false` 正式发布。任一平台失败时 Release 保持草稿，不会对外暴露缺资产的版本。不能让三个平台各自用 `tagName` 创建 Release —— 并发创建同一 tag 会撞 GitHub 的 `already_exists`（422），构建全部成功却在发布阶段失败。
- **Release 正文 = 上个版本到当前版本的全部提交**：`create-release` 检出时用 `fetch-depth: 0` 拿全量 tag 与历史，按 `git tag --sort=-v:refname` 找到上一个版本 tag（排除当前 `v<version>`），用 `git log --no-merges` 生成「从 `vA` 到 `vB` 的更新」列表并附 compare 链接；重跑时 PATCH 已存在的 Release 正文，避免沿用旧内容。tag 触发的构建取 tag 本身作终点，`workflow_dispatch` 取 `HEAD`（版本号可能已打过 tag，之后的提交也要计入）。admAgent 仓库用 GoReleaser 生成同类正文（`.goreleaser.yml`），范围同样是上个 tag → 当前 tag，且已去掉过滤规则，保留全部提交。
- **查找 Release 的两个坑**（v0.8.7 构建全绿却没有 Release 的原因）：① `GET /releases/tags/<tag>` 对草稿 Release 返回 404，重跑时草稿已存在也会被误判为不存在；必须用列表接口 `releases?per_page=100` 过滤 `tag_name`（会在草稿中找）。② `gh api` 在 HTTP 错误时把错误 JSON 打到 **stdout**（`--jq` 不生效），若配 `|| true` 会把 `{"message":"Not Found",...}` 当成 id 继续执行，`tauri-action` 收到非数字 `releaseId` 后只打印 `No releaseId or tagName provided, skipping all uploads...` 并让构建成功 —— 表面全绿、实际没传任何资产。因此取到的 id 必须用 `^[0-9]+$` 校验，为空时任务失败退出。
- 内置 admAgent 按平台选包（`scripts/prepare-agent-binary.mjs` 的 `platformSpec`）：Windows `_Windows_x86_64.zip`、macOS `_Darwin_arm64.tar.gz`、Linux `_Linux_x86_64.tar.gz`（仅 x86_64），新增平台需同时加匹配规则与 CI matrix。
- 更新内置二进制：编译 admAgent（压缩包自动写入 `adm-binaries/`）→ `pnpm agent:push` 强制覆盖远端（CI 下次构建即用）。
- **发布前手动跑一次 agent 行为 eval**：`admAgent/scripts/eval.sh`（Windows `admAgent\scripts\eval.ps1`），退出码 `0` 通过 / `1` 回归（需查 `out/eval/summary.md` 的翻转表再决定是否发） / `2` 跳过（无云端模型）。**eval 不接入构建链路**，`build.ps1` / `build.sh` 不会自动调用它，漏跑等于没有门禁。规则见 [admAgent-eval-harness-plan.md](../plans/admAgent-eval-harness-plan.md)。
- 发布：`pnpm tauri:build:<平台>` 然后 `pnpm sign:<平台>`。
- 图标：`python scripts/generate-icons.py` 从 `src-tauri/icons/source.png` 生成。
